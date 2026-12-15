# East Bengal Coffee — Production Deployment Guide

This is the operational guide for the Docker + GitHub Actions deployment of
east-bengal-coffee. It describes **what the code actually does**, not an
intended future design. Every path, variable name and command here was checked
against the repository.

> **Audit status:** **READY FOR CI TESTING; NOT READY FOR PRODUCTION CUTOVER.**
> The system has **not** been deployed. The first production cutover remains
> blocked on completing the
> one-time VPS setup in
> [`VPS-DEPLOY-USER.md`](./VPS-DEPLOY-USER.md) and the database reconciliation
> described in [`DEPLOYMENT_PLAN.md`](./DEPLOYMENT_PLAN.md). Do not treat a
> green CI run as permission to cut over.

Related documents:

| Document | Purpose |
|---|---|
| [`VPS-DEPLOY-USER.md`](./VPS-DEPLOY-USER.md) | One-time VPS setup: user, SSH, directories, Docker, env files, sudoers, AppArmor |
| [`DEPLOYMENT_PLAN.md`](./DEPLOYMENT_PLAN.md) | Architecture, implementation status, legacy systemd notes, migration safety |
| [`ROLLBACK.md`](./ROLLBACK.md) | Exactly what rollback the code supports, and what it does not |

---

## 1. Architecture

```
Developer push to east-bengal-coffee
        |
        v
GitHub Actions (ubuntu-latest)
  verify job  -> tests, typegen, lint, type-check
  deploy job  -> build server image, build storefront image, push to GHCR
        |
        | ssh user-east-bengal@VPS (key only, no root)
        v
/var/www/east-bengal-coffee          owned by user-east-bengal
  compose.production.yml             uploaded each deploy
  server.apparmor / storefront.apparmor
  vps-deploy.sh
  release.env / release.env.previous / release.env.new
        |
        v
Docker Compose project "east-bengal-coffee"   (network_mode: host)
  server      Vendure API       0.0.0.0:3000
  worker      Vendure jobs      127.0.0.1:3020 (health only)
  storefront  Next.js           0.0.0.0:3005
  migrate     one-off runner    only with the "migrate" profile
        |
        +--> host PostgreSQL 14 at 127.0.0.1:5433  (not a container)
        +--> /var/www/east-bengal/last_attempt/server/static (shared, writable)
        +--> existing reverse proxy / TLS (unchanged)
```

### Why host networking

The existing production environment files contain `DB_HOST=127.0.0.1`,
`DB_PORT=5433` and `VENDURE_SHOP_API_URL=http://localhost:3000/shop-api`.
Those files must not be edited. On a Docker bridge network, `127.0.0.1` would
point at the container itself, so the containers join the host network
namespace instead. There is no container-to-container network and no published
port mapping; the reverse proxy keeps talking to `localhost:3000` and
`localhost:3005` exactly as before.

### Services and fixed settings

| Service | Image | User | Port | Health check |
|---|---|---|---|---|
| `server` | `…-server:<sha>` | `991:991` | 3000 | `POST /shop-api` with `{ activeChannel { id } }`, requires HTTP 200 **and** `data.activeChannel.id` |
| `worker` | `…-server:<sha>` | `991:991` | 3020 (loopback) | `GET /health`, expects 200 |
| `storefront` | `…-storefront:<sha>` | `990:990` | 3005 | `GET /`, expects 200 (next-intl redirects `/` to `/en`, which renders the homepage against the API) |
| `migrate` | `…-server:<sha>` | `991:991` | — | none; `restart: "no"`, only started with `--profile migrate` |

All services: `read_only: true`, `cap_drop: ALL`, `no-new-privileges`, a
dedicated AppArmor profile, `restart: unless-stopped`, `stop_grace_period: 30s`,
CPU limit `0.30`, memory limit `2440182989` bytes (~2.27 GiB), and json-file
logging capped at 5 × 10 MB.

There is deliberately **no PostgreSQL, Redis or other data service** in the
Compose file.

### Repository files that make this work

| Path | Role |
|---|---|
| `.github/workflows/ci.yml` | PR validation + image build without publishing |
| `.github/workflows/deploy-production.yml` | Tests, build, publish, deploy |
| `apps/server/Dockerfile` | Vendure server/worker/migrate image |
| `apps/storefront/Dockerfile` | Next.js standalone image |
| `apps/storefront/scripts/build-storefront.mjs` | Build wrapper that reads the BuildKit secret |
| `apps/server/src/run-migrations.ts` | The only migration entry point, plus `--check` preflight |
| `deploy/compose.production.yml` | Production Compose definition |
| `deploy/vps-deploy.sh` | The deploy script executed on the VPS |
| `deploy/server.apparmor`, `deploy/storefront.apparmor` | Container AppArmor profiles |
| `deploy/sudoers.d-east-bengal-deploy` | Minimum sudo grants, installed once |
| `.dockerignore` | Build-context exclusions |

---

## 2. Deployment lifecycle

### 2.1 What one push does

1. **Trigger.** `push` to `east-bengal-coffee`, or a manual `workflow_dispatch`.
2. **verify job** (`needs` for deploy): checkout of `github.sha`, Bun 1.3.14,
   Node 24.18.0, `bun install --frozen-lockfile`, `bun run --filter server test`,
   `bun run --filter storefront typegen`, `lint`, `check-types`.
3. **deploy job** (only on `refs/heads/east-bengal-coffee`):
   - checkout the same SHA, set up Docker Buildx;
   - validate configuration and write temporary files;
   - `docker login ghcr.io` with the workflow `GITHUB_TOKEN`;
   - build and push the server image, then the storefront image;
   - SSH to the VPS, upload four files, write `release.env.new`, run `vps-deploy.sh`;
   - optionally check `PRODUCTION_PUBLIC_URLS`;
   - always delete the temporary key, known_hosts and build env files.
4. **On the VPS** (`vps-deploy.sh`, as `user-east-bengal`):
   1. refuse to run as root; require Docker access;
   2. verify deploy directory ownership/writability, both env files readable,
      static directory present, AppArmor prerequisites;
   3. take an exclusive `flock` on `.deploy.lock`;
   4. parse `release.env.new`, rejecting any image not tagged with that exact SHA;
   5. decide first cutover vs normal deploy (see below);
   6. log in to GHCR from stdin, `docker compose pull server storefront`;
   7. run the read-only migration preflight (`run-migrations.js --check`);
   8. require approvals if migrations are pending;
   9. load the AppArmor profiles;
   10. if migrating: stop services, run the migration container;
   11. write `release.env` (old one kept as `release.env.previous`);
   12. stop the old services, wait for ports 3000/3005/3020 to be free;
   13. start `server` → wait healthy → `worker` → wait healthy → `storefront` → wait healthy;
   14. require exactly one container per service;
   15. re-hash both env files and fail if either changed;
   16. log `Deployment succeeded for release <sha>`.

### 2.2 First cutover vs normal deploy

| Condition | Behaviour |
|---|---|
| No container with label `com.docker.compose.project=east-bengal-coffee` | **First cutover.** Requires `ALLOW_FIRST_CUTOVER=true`, `APPROVED_FIRST_CUTOVER_SHA=<sha>`, `BACKUP_VERIFIED_SHA=<sha>`. Stops the three legacy systemd units instead of Compose services. |
| Project containers exist | **Normal deploy.** Reads `release.env` as the previous release, stops the Compose services, starts the new images. |
| Legacy units **and** project containers both active | Refuses to change anything (ambiguous state). |
| Pending migrations | Requires `ALLOW_MIGRATIONS=true`, `APPROVED_MIGRATION_SHA=<sha>`, `BACKUP_VERIFIED_SHA=<sha>`, or aborts before stopping anything. |

### 2.3 Downtime

The script stops the running services before starting the new ones, so a deploy
is **not zero-downtime**. Expect a short outage (image pull happens first, so
the stop window is normally seconds to a couple of minutes, bounded by the
health-check waits).

---

## 3. Prerequisites

### 3.1 Repository and GitHub

- The repository has Actions enabled.
- The branch `east-bengal-coffee` exists and is the deployment branch.
- You can push to it and you understand that **pushing deploys**.
- Branch protection is strongly recommended (see §10).

### 3.2 VPS

- Docker Engine with the Compose v2 plugin, usable by `user-east-bengal`.
- AppArmor enabled; `apparmor_parser` installed.
- systemd, with the three legacy units still present until cutover.
- PostgreSQL 14 running as a host service on `127.0.0.1:5433`.
- The one-time setup in [`VPS-DEPLOY-USER.md`](./VPS-DEPLOY-USER.md) completed.

### 3.3 Environment files

| Consumer | Path | Ownership |
|---|---|---|
| server, worker, migrate | `/etc/eastbengal-server.env` | existing; must not be edited |
| storefront | `/etc/eastbengal-storefront.env` | new root-owned copy of the legacy storefront `.env`; must not be edited by the pipeline |

The legacy file
`/var/www/east-bengal/last_attempt/standalone/apps/storefront/.env` is **read
only once** by a human to create the copy. It is never used by the new
containers and must not be modified, moved or deleted.

---

## 4. GitHub configuration

All secrets and variables are **repository level**. The workflow selects one of
two environments dynamically, so environment-scoped values would not be
visible.

### 4.1 Environments

Create both before the first run. If you do not, GitHub creates them on first
use **without any protection rules**.

| Environment | Protection rules | Used when |
|---|---|---|
| `production-auto` | none. Recommended: restrict deployment branches to `east-bengal-coffee` | every normal deploy |
| `production-approval` | **required reviewers** (at least one, ideally someone other than the person pushing), restrict deployment branches to `east-bengal-coffee` | only when `ALLOW_FIRST_CUTOVER` or `ALLOW_MIGRATIONS` is `true` **and** the approval SHA equals the deployed commit |

The selection expression (in `deploy-production.yml`) is:

```text
(ALLOW_FIRST_CUTOVER == 'true' && APPROVED_FIRST_CUTOVER_SHA == github.sha && BACKUP_VERIFIED_SHA == github.sha)
|| (ALLOW_MIGRATIONS == 'true' && APPROVED_MIGRATION_SHA == github.sha && BACKUP_VERIFIED_SHA == github.sha)
   ? production-approval : production-auto
```

Because the SHA must match, the gate clears itself on the next push.

### 4.2 Secrets

| Name | Required | Purpose |
|---|---|---|
| `VPS_SSH_KEY` | yes | private key for `user-east-bengal`, written to a `0600` temp file |
| `VPS_KNOWN_HOSTS` | yes | pinned host keys for `VPS_HOST` |
| `STOREFRONT_BUILD_API_URL` | yes | publicly reachable Shop API URL used by `next build` (real mode) |
| `STOREFRONT_BUILD_CHANNEL_TOKEN` | yes | Vendure channel token for that API |
| `GHCR_PULL_TOKEN` | only if the GHCR packages are private | token with package read access, piped over SSH stdin |

`GITHUB_TOKEN` is provided automatically and is used to push images
(`packages: write` on the deploy job).

### 4.3 Variables

| Name | Required | Value / purpose |
|---|---|---|
| `VPS_HOST` | yes | VPS hostname or IP |
| `VPS_USER` | yes | `user-east-bengal`; `root` and non-lowercase values are rejected |
| `NEXT_PUBLIC_SITE_URL` | yes | inlined into the storefront bundle at build time |
| `NEXT_PUBLIC_SITE_NAME` | yes | inlined |
| `NEXT_PUBLIC_WHATSAPP_NUMBER` | yes | inlined |
| `VPS_DEPLOY_DIR` | no | default `/var/www/east-bengal-coffee`; must not be inside `last_attempt` |
| `VPS_SSH_PORT` | no | default `22` |
| `IMAGE_PREFIX` | no | default `east-bengal-coffee`; passed into the build/deploy workflow and must remain lowercase |
| `GHCR_PULL_USERNAME` | required iff `GHCR_PULL_TOKEN` is set | account that owns the token |
| `PRODUCTION_PUBLIC_URLS` | no | space-separated `http(s)` URLs checked after deploy |
| `ALLOW_FIRST_CUTOVER` | for cutover | `true` |
| `APPROVED_FIRST_CUTOVER_SHA` | for cutover | full 40-char SHA being deployed |
| `ALLOW_MIGRATIONS` | for migrations | `true` |
| `APPROVED_MIGRATION_SHA` | for migrations | full 40-char SHA being deployed |
| `BACKUP_VERIFIED_SHA` | for cutover/migrations | full 40-char SHA being deployed |

### 4.4 Image names

```
ghcr.io/<owner>/<IMAGE_PREFIX>-server:<sha>
ghcr.io/<owner>/<IMAGE_PREFIX>-storefront:<sha>
```

`<owner>` is the repository owner lowercased. `<sha>` is the commit SHA. There
is no `latest` tag; the deploy script rejects any image reference that does not
end in `:<release-sha>`.

### 4.5 How to test CI without deploying

| Action | Result |
|---|---|
| Open a pull request **targeting** `east-bengal-coffee` | `ci.yml` runs tests and builds both images locally with `--load`. No secrets, no push, no deploy. Storefront uses a CI-only stub API. |
| Actions → **CI** → *Run workflow* on any branch | Same validation, manual trigger. |
| Push to any branch other than `east-bengal-coffee` | Neither workflow runs. |
| Push to `east-bengal-coffee` | **Builds and deploys to production.** |
| Actions → **Deploy production** → *Run workflow* | **Deploys** (when run on `east-bengal-coffee`). Do not use it just to "test". |

---

## 5. VPS configuration

The full procedure is in [`VPS-DEPLOY-USER.md`](./VPS-DEPLOY-USER.md). Summary
of the end state:

| Item | Expected value |
|---|---|
| Linux user | `user-east-bengal`, real shell, key-only login |
| Home | `/home/user-east-bengal` |
| Deploy directory | `/var/www/east-bengal-coffee`, mode `0750`, owner `user-east-bengal:user-east-bengal` |
| Docker access | member of the `docker` group (root-equivalent; see §10) |
| Env access | read ACL on `/etc/eastbengal-server.env`; `/etc/eastbengal-storefront.env` created once as `0640 root:user-east-bengal` from the legacy storefront `.env` |
| Static access | search (`x`) on the parents of `/var/www/east-bengal/last_attempt/server/static` |
| sudo | only the 8 pinned rules in `/etc/sudoers.d/east-bengal-deploy` |
| AppArmor | profiles loaded by `apparmor_parser -r` from the deploy directory |

---

## 6. First deployment (controlled cutover)

> Do not start this until §8 of [`DEPLOYMENT_PLAN.md`](./DEPLOYMENT_PLAN.md)
> (migration history reconciliation, verified PostgreSQL backup, verified
> static-asset backup) is complete.

1. **Confirm the environment is safe** (VPS, deployment user):

   ```bash
   id -un
   docker info >/dev/null && echo docker-ok
   test -r /etc/eastbengal-server.env && echo server-env-ok
   test -r /etc/eastbengal-storefront.env && echo storefront-env-ok
   test -d /var/www/east-bengal/last_attempt/server/static && echo static-ok
   sudo -n -l | sed -n '1,40p'
   ```

2. **Push the release** (local). The first run will fail safely at the cutover
   gate because no approval variables are set yet. That is expected: it does
   not touch legacy services, the database, legacy environment files, or the
   shared static directory. It does upload the current deployment files to
   `/var/www/east-bengal-coffee` and writes `release.env.new`; that directory
   is intentionally the new deployment workspace.

3. **Read the SHA** of the failed run (or `git rev-parse HEAD` before pushing).

4. **Set the approval variables** (GitHub → Settings → Secrets and variables →
   Actions → Variables):

   ```
   ALLOW_FIRST_CUTOVER        = true
   APPROVED_FIRST_CUTOVER_SHA = <sha>
   BACKUP_VERIFIED_SHA        = <sha>
   ```

5. **Re-run the failed workflow.** The job now routes to `production-approval`
   and waits.

6. **Approve** in the GitHub UI. The script then:
   - stops `deployguard-eastbengal-worker.service`,
     `deployguard-eastbengal-server.service`, `deployguard-storefront.service`;
   - starts `server`, `worker`, `storefront` and waits for health;
   - writes `release.env` and keeps `release.env.previous`.

7. **Verify** (VPS, deployment user):

   ```bash
   cd /var/www/east-bengal-coffee
   docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env ps
   curl -fsS http://127.0.0.1:3000/shop-api -H 'content-type: application/json' \
     -d '{"query":"{ activeChannel { id } }"}'
   curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3005/
   curl -fsS http://127.0.0.1:3020/health
   ```

8. **Clear the approval variables** so the next push is automatic again:

   ```
   ALLOW_FIRST_CUTOVER        = false   (or delete)
   APPROVED_FIRST_CUTOVER_SHA = (empty)
   BACKUP_VERIFIED_SHA        = (empty)
   ```

The reverse proxy does not change: it already points at ports 3000 and 3005.

---

## 7. Normal automatic deployment

1. Merge/push to `east-bengal-coffee`.
2. `verify` runs; `deploy` builds and pushes both images.
3. The script pulls, checks migrations, stops the old containers, starts the new
   ones, verifies health and exits 0.
4. The workflow finishes green. No approval is required.

If migrations are pending, the run fails at the migration gate instead and you
must follow §8.

---

## 8. Migration approval procedure

1. Push (or re-run) and read the deploy log. The preflight prints something
   like `Migration check: 12 in source, 12 recorded, 1 pending.` and the script
   fails with `Pending migrations detected.`
2. Review the pending migration(s) in `apps/server/src/migrations/`.
3. Take a PostgreSQL backup and **prove it restores** into a disposable
   database. Take a static-asset backup.
4. Set the variables for the SHA being deployed:

   ```
   ALLOW_MIGRATIONS        = true
   APPROVED_MIGRATION_SHA  = <sha>
   BACKUP_VERIFIED_SHA     = <sha>
   ```

5. Re-run the workflow and approve it in `production-approval`.
6. The script stops the services, runs `node dist/run-migrations.js` in the
   `migrate` profile, then starts the new release.
7. Clear `ALLOW_MIGRATIONS` and the two SHAs afterwards.

`BACKUP_VERIFIED_SHA` is an **attestation**. The pipeline does not inspect or
test your backup; it only checks that the value matches the deployed commit.

Preflight exit codes from `run-migrations.js --check`:

| Exit | Meaning | Deploy behaviour |
|---|---|---|
| 0 | history matches, no pending migrations | continue |
| 2 | pending migrations | continue only with the three approval values |
| 1 | `migrations` table missing, recorded migrations unknown to this release, or schema objects missing | abort before stopping anything |

---

## 9. Rollback

See [`ROLLBACK.md`](./ROLLBACK.md). In short:

- automatic rollback exists **only** for failures before a migration ran;
- after a migration, nothing is restarted automatically;
- the supported way to undo a healthy but bad release is to re-run the previous
  commit's workflow run;
- only one previous release is retained in `release.env.previous`.

---

## 10. Security considerations

1. **Docker group membership is root-equivalent.** A member can mount the host
   filesystem into a container. The pinned sudo rules reduce accidents, not a
   malicious deploy account. Treat `VPS_SSH_KEY` as a root credential: dedicated
   key, no reuse, no agent forwarding, rotate on suspicion.
2. **The deploy user can change `vps-deploy.sh` and the AppArmor profiles**,
   because the workflow uploads them each deploy. Protect the branch.
3. **The static directory is shared and writable.** See §12.
4. **Build secrets.** `STOREFRONT_BUILD_CHANNEL_TOKEN` and the build API URL are
   passed as a BuildKit secret, not as image `ENV` or build args, and the temp
   file is deleted in an `always()` step. `NEXT_PUBLIC_*` values are inlined
   into the client bundle by design, so they are public.
5. **Container hardening.** Non-root UIDs, read-only root filesystem, all
   capabilities dropped, `no-new-privileges`, dedicated AppArmor profiles that
   deny `/var/www/**`, both env files, `/run/eastbengal/**`, `/etc/sudoers*` and
   the Docker socket.
6. **No root SSH.** The workflow rejects `VPS_USER=root`, and the script refuses
   to run as root.
7. **Env-file integrity.** Both env files are hashed before and after each
   deploy; a change fails the run.
8. **Pre-existing, unchanged by this work:** `EmailPlugin` uses `devMode: true`
   (mail is written to disk and the `/mailbox` route is exposed), and
   `ASSET_URL_PREFIX` falls back to a plain-HTTP address if unset. Review these
   separately.
9. **Host networking exposes the listeners on the host network namespace.**
   Before cutover, the VPS firewall must deny public inbound TCP access to
   ports `3000`, `3005`, and `3020`; permit the existing reverse proxy to use
   loopback for ports `3000` and `3005`. The worker health server binds to
   `127.0.0.1`, but the server and storefront do not have an explicit
   loopback-only bind setting.
10. **Image retention is operationally required.** GHCR retention must keep at
    least the active image pair and the pair named by `release.env.previous`.
    The deployment code does not pin GHCR retention and cannot roll back after
    a registry cleanup removes those images.

---

## 11. Troubleshooting

Workflow errors (GitHub):

| Message | Cause / fix |
|---|---|
| `Required production environment configuration is missing: <NAME>` | Add that secret/variable. The SSH key alone is not enough. |
| `VPS_USER must be the dedicated deployment user … never root` | Set `VPS_USER=user-east-bengal`. |
| `VPS_USER must be a valid lowercase Linux username` | Lowercase only; no dots or uppercase. |
| `VPS_DEPLOY_DIR must not be the preserved production directory` | Use `/var/www/east-bengal-coffee`. |
| `VPS_SSH_PORT must be numeric` | Use digits only. |
| `PRODUCTION_PUBLIC_URLS contains an invalid URL: <url>` | Every entry must start with `http://` or `https://`. |
| `GHCR_PULL_USERNAME is required when GHCR_PULL_TOKEN is set` | Add the username, or remove the token. |
| `Missing required key in build env secret file: <KEY>` | A required `NEXT_PUBLIC_*` or build URL variable is empty. |
| `Invalid URL in build env key: VENDURE_SHOP_API_URL` | `STOREFRONT_BUILD_API_URL` must be an absolute `http(s)` URL. |
| `Stub build mode requires a loopback http VENDURE_SHOP_API_URL` | Only the CI stub job uses stub mode; do not set it in the deploy workflow. |
| `Permission denied (publickey)` | The public key is not in `authorized_keys`, or the wrong key is in `VPS_SSH_KEY`. |
| `Host key verification failed` | `VPS_KNOWN_HOSTS` does not match the VPS. Regenerate and verify the fingerprint. |

Script errors on the VPS (search the deploy log for these strings):

| Message | Cause / fix |
|---|---|
| `Refusing to run as root.` | The remote command ran as root. Use `user-east-bengal`. |
| `Docker is not accessible for user …` | `usermod -aG docker user-east-bengal`, then reconnect. |
| `Deploy directory not found` | Run the one-time `install -d` step. |
| `Deploy directory must be owned by …` | `chown user-east-bengal:user-east-bengal /var/www/east-bengal-coffee`. |
| `Deploy directory is not writable` | Fix the mode (`0750`) or ownership. |
| `Existing server env file is not readable by …` / `… storefront env file …` | Grant a read ACL (see `VPS-DEPLOY-USER.md` §2.6). |
| `Existing static directory not found` | Grant `x` on the parent directories of the static path. |
| `apparmor_parser is not installed` | Install `apparmor-utils`, or set the profile variables to `docker-default` deliberately. |
| `Another deployment is already running` | A previous run still holds `.deploy.lock`; wait for it to finish. |
| `Both old DeployGuard systemd services and project containers are active` | Decide which system is live before deploying. |
| `No existing containers found. First Docker cutover requires ALLOW_FIRST_CUTOVER=true` | Follow §6. |
| `APPROVED_FIRST_CUTOVER_SHA must exactly match the release SHA …` | Set the variable to this run's SHA. |
| `First cutover requires BACKUP_VERIFIED_SHA=…` | Set it after verifying backups. |
| `Migration preflight failed with exit code 1` | Read the printed reason; usually the `migrations` table is missing or history is unknown. Do not force it. |
| `Pending migrations detected.` | Follow §8. |
| `Pending migrations require APPROVED_MIGRATION_SHA=…` / `BACKUP_VERIFIED_SHA=…` | Set both to this run's SHA. |
| `Migration failed. Old services were stopped …` | The database may be partially migrated. Do not restart blindly; inspect PostgreSQL and the backups. |
| `Required application ports are still in use` | Something still listens on 3000/3005/3020. Find it with `ss -ltnp`. |
| `New server failed to become healthy; rolled back.` | Inspect `docker compose logs server`. The release file was restored. |
| `New server failed to start after migration.` | No automatic rollback by design. Recover manually. |
| `Expected exactly one running container for …` | A duplicate/leftover container exists. Inspect `docker compose ps -a`. |
| `… environment file changed unexpectedly` | Something modified an env file mid-deploy. Investigate before retrying. |
| `Deployment succeeded for release …` | Success. |

Useful read-only diagnostics (VPS, deployment user):

```bash
cd /var/www/east-bengal-coffee
docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env ps -a
docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env logs --tail=100 server
docker inspect --format '{{.State.Health.Status}}' east-bengal-coffee-server-1
ss -ltnp | grep -E ':(3000|3005|3020)\b'
systemctl is-active deployguard-eastbengal-server.service deployguard-eastbengal-worker.service deployguard-storefront.service
```

---

## 12. Known limitations

1. **Shared writable static directory (temporary).** The server and worker bind
   mount `/var/www/east-bengal/last_attempt/server/static` read-write. Vendure
   uploads to `assets/`, writes previews to `assets/cache`, and (with
   `devMode: true`) writes mail to `email/test-emails`. So the new deployment
   **does write inside `last_attempt`**, contrary to the older "never written"
   wording. The rest of `last_attempt` (code, `.env`, standalone build) is not
   touched.
   - Risk: a bug or an admin action in the new app can modify or delete assets
     the old app still serves; container UID `991` must be able to write, or
     uploads fail silently from the user's point of view.
   - Future action: create a dedicated directory
     (e.g. `/var/www/east-bengal-coffee/static`), copy the current tree during a
     maintenance window, set `SERVER_STATIC_DIR` to it, verify assets and email
     templates, then remove the `last_attempt` mount. Do **not** do this during
     the first cutover.
2. **Downtime during deploy** (services are stopped before the new ones start).
3. **One previous release only.** `release.env.previous` is overwritten on every
   deploy.
4. **No automatic rollback after a migration.**
5. **No image retention policy.** Every SHA image stays in GHCR until deleted
   manually. Deleting a tag breaks rollback to that release.
6. **Public URL checks are optional** and run after the release is already
   live; a failure marks the run red but does not roll back.
7. **Host networking** means containers share the host network namespace and
   there is no per-container network isolation.
8. **`NEXT_PUBLIC_*` changes require a rebuild**; editing the storefront env
   file at runtime has no effect on those values.
9. **Email `devMode` and the asset URL fallback** are pre-existing application
   settings that this deployment does not change.

---

## 13. Local checks you can run before pushing

### Audit results on 2026-12-16

| Check | Result | Notes |
|---|---|---|
| `bash -n deploy/vps-deploy.sh` | Passed | Syntax only. |
| `docker compose … config` with temporary empty env files | Passed | Compose interpolation/configuration only; no container was started. |
| `visudo -cf deploy/sudoers.d-east-bengal-deploy` | Passed | The host emitted an unrelated `/etc/sudo.conf` ownership warning, then reported `parsed OK`. |
| `apparmor_parser -Q -T -K -r` for both profiles | Passed | Parse-only; profiles were not loaded. |
| `bun run --filter server test` | Passed | No images or VPS were involved. |
| `bun run --filter storefront lint` | Passed | |
| `bun run --filter storefront typegen` | Passed | |
| `bun run --filter storefront check-types` | Passed | The order-detail page now declares its required `locale` and `code` parameters explicitly, avoiding stale Next dev-route declarations while retaining exact parameter types. |
| `IMAGE_PREFIX` workflow wiring | Passed | `vars.IMAGE_PREFIX` is now exported to the configuration step and produces the documented image names. |
| Dockerfile `buildx --check` | Passed | Both Dockerfiles passed Buildx lint/configuration checks; no image was built or pushed. |
| Docker image build/run | Not tested | Deliberately not run during this audit. |
| GitHub Actions execution, GHCR pull, VPS access, database preflight | Not tested | Require GitHub/VPS configuration and were intentionally not contacted. |

The local validation gates now match both workflows. Run the pull-request CI
workflow next; do not bypass or remove the `check-types` step.

Local development machine, from the repository root:

```bash
bash -n deploy/vps-deploy.sh
apparmor_parser -Q -T -K -r deploy/server.apparmor
apparmor_parser -Q -T -K -r deploy/storefront.apparmor
visudo -cf deploy/sudoers.d-east-bengal-deploy
docker compose -p east-bengal-coffee -f deploy/compose.production.yml \
  --env-file /tmp/release.env --env-file /tmp/runtime.env config
bun run --filter server test
bun run --filter storefront typegen
bun run --filter storefront lint
bun run --filter storefront check-types
```

`/tmp/release.env` and `/tmp/runtime.env` are throwaway files containing the
same keys the script generates; never put real secrets in them.

Note: if a `next dev` server has been running, `apps/storefront/.next/dev/types`
can contain stale route types that make `check-types` fail locally. CI is not
affected (`.next` is gitignored). Stop the dev server or remove
`apps/storefront/.next/dev` before type-checking.
