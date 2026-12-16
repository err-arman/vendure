# East Bengal Coffee — Production Docker Deployment Plan

**Repository:** `/media/arman/E/project/my-shop`
**Deployment branch:** `east-bengal-coffee`

| Item | Value |
|---|---|
| Deployment root | `/var/www/east-bengal-coffee` |
| Compose project | `east-bengal-coffee` |
| Deployment user | `user-east-bengal` (non-root, key-only SSH) |
| Preserved legacy release | `/var/www/east-bengal/last_attempt` (never overwritten, renamed, deleted or modified) |
| Delivery | GitHub Actions → GHCR → Docker Compose on the existing VPS |
| Database | existing host PostgreSQL 14 (`postgresql@14-main.service`), `127.0.0.1:5433` |

> This document describes the implementation as it exists in the repository.
> It is a migration of the delivery process, not a fresh installation. The
> existing database, environment files, secrets, uploaded assets, public URLs,
> reverse proxy and unrelated VPS workloads must be preserved.

Related documents:

| Document | Purpose |
|---|---|
| [`README.md`](./README.md) | Operational guide: architecture, lifecycle, GitHub/VPS config, first deploy, troubleshooting |
| [`VPS-DEPLOY-USER.md`](./VPS-DEPLOY-USER.md) | One-time VPS setup for `user-east-bengal` |
| [`ROLLBACK.md`](./ROLLBACK.md) | Exact rollback behaviour and its limits |

---

## 1. Goals and non-negotiable rules

1. GitHub Actions builds the Vendure and Next.js images; the VPS never builds or
   clones the application.
2. Images are tagged with the exact commit SHA and pushed to GHCR.
3. The VPS pulls those exact images and runs them with Docker Compose.
4. The existing PostgreSQL 14 cluster stays host-managed and untouched.
5. The existing production environment files stay byte-for-byte unchanged.
6. Uploaded assets and runtime files stay persistent.
7. The legacy DeployGuard/systemd services stay available until cutover is
   explicitly approved.
8. The previous image release remains available for rollback.

If any step conflicts with these rules, stop and report it. Do not silently
alter production data or configuration.

---

## 2. Implementation status

### 2.1 Tracked deployment files

```text
.github/workflows/ci.yml                    PR validation + image build (no publish)
.github/workflows/deploy-production.yml     test, build, publish, deploy
.dockerignore                               build-context exclusions
apps/server/Dockerfile                      Vendure server/worker/migrate image
apps/storefront/Dockerfile                  Next.js standalone image
apps/storefront/scripts/build-storefront.mjs Build wrapper reading the BuildKit secret
apps/server/src/run-migrations.ts           Only migration entry point + --check preflight
deploy/compose.production.yml               Production Compose definition
deploy/vps-deploy.sh                        Script executed on the VPS
deploy/server.apparmor                      Server/worker container profile
deploy/storefront.apparmor                  Storefront container profile
deploy/sudoers.d-east-bengal-deploy         Eight pinned NOPASSWD rules
docs/deployment/README.md                   Operational guide
docs/deployment/VPS-DEPLOY-USER.md          One-time VPS setup
docs/deployment/ROLLBACK.md                 Rollback behaviour
docs/deployment/DEPLOYMENT_PLAN.md          This document
```

`deploy/` is **tracked**. The repository's `.gitignore` ignores
`deploy-two` and `server-deploy-file`, not `deploy/`.

### 2.2 What has been verified locally

- `bash -n deploy/vps-deploy.sh` passes.
- Both AppArmor profiles parse with `apparmor_parser -Q -T -K -r`.
- `visudo -cf deploy/sudoers.d-east-bengal-deploy` prints `parsed OK`.
- `docker compose config` renders 4 services, host networking, users `991:991`
  and `990:990`, pinned images, a writable static mount and read-only env-file
  mounts, using temporary empty files; no containers were started.
- `bun run --filter server test` passes.
- `bun run --filter storefront typegen` and `bun run --filter storefront lint`
  pass.
- `bun run --filter storefront check-types` passes after the order-detail page
  began declaring its required `locale` and `code` route parameters explicitly.
  This avoids a stale local Next dev-route declaration without introducing an
  untyped route parameter.
- `deploy-production.yml` exports `vars.IMAGE_PREFIX` into its configuration
  step. Custom lowercase image prefixes now produce the documented GHCR names.
- Both Dockerfiles pass `docker buildx build --check`; this is a lint/config
  check only, not an image build or runtime test.

### 2.3 What has **not** been verified

- No image has been built locally in this environment. The Dockerfiles are
  verified by inspection only; the CI `build-images` job has not been run as
  part of this audit.
- The VPS has not been contacted: sudo rule resolution, AppArmor enforcement,
  real GHCR pulls, host static-directory contents, and env-file readability by
  the deploy user are unconfirmed.
- Live database migration history has not been compared with the repository.
- Reverse-proxy upstreams, public domains and GHCR package visibility are
  unconfirmed.
- GitHub Actions workflow syntax was inspected structurally, but no GitHub
  Actions runner or dedicated workflow linter was available locally.

---

## 3. Repository facts that drive the design

- Bun workspace, `bun.lock`, root `packageManager: bun@1.3.14`.
- Vendure `3.7.1`, TypeScript `5.8.2`.
- Storefront `next@^16.2.1` with `output: "standalone"`.
- Node runtime `24.18.0`, Bun `1.3.14` (build only).
- `apps/server/src/index.ts` now only calls `bootstrap(config)`. It no longer
  runs migrations at startup.
- `apps/server/src/index-worker.ts` calls `bootstrapWorker(config)`,
  `startJobQueue()` and `startHealthCheckServer({ port: 3020, hostname:
  "127.0.0.1", route: "/health" })`.
- `apps/server/src/vendure-config.ts`:
  - `synchronize: IS_DEV`, where `IS_DEV` is `APP_ENV === "dev"`;
  - database from `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SCHEMA`, `DB_USERNAME`,
    `DB_PASSWORD`;
  - asset upload directory is `../static/assets` relative to `dist`, i.e.
    `/app/apps/server/static/assets` in the container;
  - `EmailPlugin` uses `devMode: true` and writes to `static/email/test-emails`;
  - `assetUrlPrefix` falls back to a hard-coded plain-HTTP address when
    `ASSET_URL_PREFIX` is unset (pre-existing behaviour, not changed here).
- The compiled migrations currently in the tree:
  - `1765070000000-AddDynamicDeliveryAreas.js`
  - `1780000000000-AddPathaoChannelCredentials.js`
  - `1780100000000-MigrateCourierProviderTables.js`
- Local `apps/server/static` is ~45 MB; the live VPS copy is ~87 MB and is
  authoritative. Never replace the VPS copy with the local one.
- `apps/server/docker-compose.yml` is the Vendure development stack. It is not
  used in production.

---

## 4. Legacy production state (pre-cutover)

> **Legacy.** Everything in this section describes the system that is running
> today and is being replaced. It is recorded because cutover and rollback
> depend on it. It is not the new deployment method.

### 4.1 Legacy services

| Component | systemd unit | User/group | Port/role |
|---|---|---|---|
| Vendure HTTP server | `deployguard-eastbengal-server.service` | `eastbengal-server` (991) | TCP `3000` |
| Vendure worker | `deployguard-eastbengal-worker.service` | `eastbengal-server` (991) | background jobs |
| Next.js storefront | `deployguard-storefront.service` | `storefront` (990) | TCP `3005` |

The storefront unit is `deployguard-storefront.service`, **not**
`deployguard-eastbengal-storefront.service`.

Legacy execution model:

```text
Server:     WorkingDirectory=/var/www/east-bengal/last_attempt/server
            EnvironmentFile=/etc/eastbengal-server.env
            ExecStart=/root/.nvm/versions/node/v24.18.0/bin/node dist/index.js
Worker:     WorkingDirectory=/var/www/east-bengal/last_attempt/server
            EnvironmentFile=/etc/eastbengal-server.env
            ExecStart=/root/.nvm/versions/node/v24.18.0/bin/node dist/index-worker.js
Storefront: WorkingDirectory=/var/www/east-bengal/last_attempt/standalone/apps/storefront
            EnvironmentFile=/var/www/east-bengal/last_attempt/standalone/apps/storefront/.env
            Environment=PORT=3005 HOSTNAME=0.0.0.0 NODE_ENV=production
            ExecStart=/root/.nvm/versions/node/v24.18.0/bin/node server.js
```

### 4.2 Legacy environment files

**Do not edit these files.** Preserve paths, contents, permissions, variable
names and values.

| Service | Legacy file | Variables (names only) |
|---|---|---|
| Vendure server and worker | `/etc/eastbengal-server.env` | `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SCHEMA`, `DB_USERNAME`, `DB_PASSWORD`, `COOKIE_SECRET`, `SUPERADMIN_USERNAME`, `SUPERADMIN_PASSWORD`, `ASSET_URL_PREFIX`, `COURIER_CREDENTIALS_ENCRYPTION_KEY` |
| Storefront | `/var/www/east-bengal/last_attempt/standalone/apps/storefront/.env` | `VENDURE_SHOP_API_URL`, `VENDURE_CHANNEL_TOKEN`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SITE_NAME`, `NEXT_PUBLIC_WHATSAPP_NUMBER`, `REVALIDATION_SECRET` |

Known non-secret URL values:

```text
VENDURE_SHOP_API_URL=http://localhost:3000/shop-api
NEXT_PUBLIC_SITE_URL=http://localhost:3005
```

The server file does not currently contain `PORT` or `APP_ENV`. Vendure therefore
defaults to port `3000`, and `IS_DEV` is false because `APP_ENV` is not `dev`.
Both facts must be re-checked before cutover, read-only:

```bash
grep -E '^(APP_ENV|PORT)=' /etc/eastbengal-server.env
```

An `APP_ENV=dev` in production would enable `synchronize: true` and let TypeORM
reshape the schema. That is the single most dangerous misconfiguration
available in this design.

Never print `DB_PASSWORD`, `COOKIE_SECRET`, `SUPERADMIN_PASSWORD`,
`COURIER_CREDENTIALS_ENCRYPTION_KEY`, `VENDURE_CHANNEL_TOKEN` or
`REVALIDATION_SECRET` in logs, docs or Actions output.

### 4.3 Legacy PostgreSQL

- Unit: `postgresql@14-main.service`; cluster `14-main`.
- Data directory `/var/lib/postgresql/14/main`, config
  `/etc/postgresql/14/main/postgresql.conf`.
- Listening on `127.0.0.1:5433` and `127.0.1.1:5433`.
- Application database `eastbengal`, schema `public`.
- The generic `postgresql.service` unit is inactive; `postgresql@14-main.service`
  is active.

There is also an unrelated container named `postgres` (`postgres:16`) on port
`5432`. It is **not** the production database. Other unrelated containers
(Redis, MySQL, MongoDB) must not be changed or removed.

### 4.4 Legacy static directory

```text
/var/www/east-bengal/last_attempt/server/static
├── assets/{cache,preview,source}
└── email/{test-emails,templates}
```

Size ~87 MB. It is authoritative. Back it up and verify the backup before
cutover.

### 4.5 Legacy security controls

- Server/worker run as UID/GID `991`; storefront as `990`.
- Legacy AppArmor profiles
  `deployguard.var.www.east.bengal.last.attempt.server` and
  `deployguard.var.www.east.bengal.last.attempt.standalone` are loaded in
  enforce mode. They are tied to legacy host paths and are **not** reused for
  containers.
- Each legacy unit has `CPUQuota=30%` and `MemoryMax=2440182989`.

### 4.6 Legacy reverse proxy

The reverse proxy and TLS are unchanged. Its upstreams must keep pointing at
`localhost:3000` and `localhost:3005`. Do not invent public domains or change
DNS/TLS as part of this work.

---

## 5. Target architecture (implemented)

```text
GitHub repository
    |
    v
GitHub Actions (ubuntu-latest)
    |-- install locked dependencies
    |-- server tests, storefront typegen/lint/type-check
    |-- build Vendure image, build Next.js image
    `-- push immutable SHA-tagged images to GHCR
             |
             | ssh user-east-bengal (key only)
             v
      /var/www/east-bengal-coffee
      docker compose -p east-bengal-coffee
        |-- server      Vendure HTTP      0.0.0.0:3000
        |-- worker      jobs + /health    127.0.0.1:3020
        |-- storefront  Next.js           0.0.0.0:3005
        `-- migrate     one-off runner    only with --profile migrate

      host PostgreSQL 14        127.0.0.1:5433  (unchanged)
      shared static directory   /var/www/east-bengal/last_attempt/server/static
      reverse proxy + TLS       unchanged
```

### 5.1 Why host networking

The existing env files contain `DB_HOST=127.0.0.1`, `DB_PORT=5433` and
`VENDURE_SHOP_API_URL=http://localhost:3000/shop-api`, and must not be edited.
On a bridge network `127.0.0.1` would mean the container itself. With
`network_mode: host` the containers share the host network namespace, so
loopback keeps working and the reverse proxy keeps pointing at the same ports.
There are no `ports:` mappings and no container-to-container network.

### 5.2 Runtime configuration paths

| Consumer | Runtime file | Source of truth |
|---|---|---|
| server, worker, migrate | `/etc/eastbengal-server.env` | existing production file, read-only |
| storefront | `/etc/eastbengal-storefront.env` | one-time root-owned copy of the legacy storefront `.env` |
| server, worker | `/var/www/east-bengal/last_attempt/server/static` | existing directory, mounted **read-write** |

The legacy storefront `.env` is read once by a human to create the copy. It is
never read by a container and is never modified.

These paths are fixed in `deploy/vps-deploy.sh` and
`deploy/compose.production.yml` (both use the same defaults). They are not
driven by GitHub variables; changing them requires editing both files.

### 5.3 Services

| Service | Image | User | Port | Health check |
|---|---|---|---|---|
| `server` | `…-server:<sha>` | `991:991` | 3000 | `POST /shop-api` with `{ activeChannel { id } }`; needs HTTP 200 **and** `data.activeChannel.id` |
| `worker` | `…-server:<sha>` | `991:991` | 3020 loopback | `GET /health` → 200 |
| `storefront` | `…-storefront:<sha>` | `990:990` | 3005 | `GET /` → 200 (next-intl redirects to `/en`, which renders the homepage against the API) |
| `migrate` | `…-server:<sha>` | `991:991` | — | none; `restart: "no"`, `--profile migrate` only |

Common settings: `read_only: true`, `cap_drop: ALL`, `no-new-privileges`, a
dedicated AppArmor profile, `restart: unless-stopped`,
`stop_grace_period: 30s`, CPU `0.30`, memory `2440182989` bytes, json-file logs
capped at 5 × 10 MB, and a `tmpfs` for `/tmp`.

The Vendure server has **no** `/health` route. The health check is a real
GraphQL query, so it verifies the API and the database connection, not just the
HTTP listener.

---

## 6. Images and build

### 6.1 Build context

Both images build from the repository root so the workspace lockfile and root
manifest are available. `bun install --frozen-lockfile` is used. The lockfile is
not regenerated in CI.

### 6.2 Vendure image (`apps/server/Dockerfile`)

- Base `node:24.18.0-bookworm-slim`, Bun copied in for build only.
- Build stage runs `bun run build` (which is `tsc -p tsconfig.json
  --noEmitOnError` plus the dashboard build), producing `dist/index.js`,
  `dist/index-worker.js`, `dist/run-migrations.js`, `dist/migrations/*.js` and
  `dist/dashboard/`.
- Runtime stage installs production dependencies only, creates UID/GID `991`,
  creates the static subdirectories, copies `dist`, and copies
  `apps/server/static/email/templates` into the image.
- No `.env` and no uploaded assets are baked in.
- `CMD ["node", "dist/index.js"]`; the worker and migration service override it.

### 6.3 Storefront image (`apps/storefront/Dockerfile`)

- Base `node:24.18.0-bookworm-slim`, Bun for build only.
- Runs `node scripts/build-storefront.mjs` with
  `--mount=type=secret,id=storefront_build_env,required=true`.
- The script validates the secret file: required keys
  (`VENDURE_SHOP_API_URL`, `VENDURE_CHANNEL_TOKEN`, `NEXT_PUBLIC_SITE_URL`,
  `NEXT_PUBLIC_SITE_NAME`, `NEXT_PUBLIC_WHATSAPP_NUMBER`), URL syntax, an
  allow-list of keys, and `real`/`stub` mode. It then runs `bun run build` with
  those values in the environment.
- Runtime copies `.next/standalone`, `public` and `.next/static`, creates
  UID/GID `990`, and runs `node server.js` as `990:990`.
- `NEXT_PUBLIC_*` values are inlined into the client bundle by Next.js and are
  therefore public. Everything else stays runtime-only.

### 6.4 Image naming

```text
ghcr.io/<owner>/<IMAGE_PREFIX>-server:<sha>
ghcr.io/<owner>/<IMAGE_PREFIX>-storefront:<sha>
```

`<owner>` is the repository owner lowercased, `IMAGE_PREFIX` defaults to
`east-bengal-coffee`, `<sha>` is `GITHUB_SHA`. There is no `latest` tag. Each
image carries `org.opencontainers.image.revision=<sha>`; the deploy script
rejects any image reference that does not end in `:<release-sha>`.

`IMAGE_PREFIX` must stay lowercase: the release-file regex is
`^ghcr\.io/[a-z0-9._/-]+:<sha>$`, so an uppercase prefix fails at deploy time.

---

## 7. Compose definition

`deploy/compose.production.yml` defines exactly four services (server, worker,
storefront, migrate) and no data service.

Requirements met:

- no PostgreSQL, Redis, MySQL or MongoDB service;
- no new database volume;
- the two runtime env files mounted read-only;
- server/worker as `991:991`, storefront as `990:990`;
- non-root, `read_only` root filesystem, `cap_drop: ALL`,
  `no-new-privileges`, dedicated AppArmor profiles;
- health checks verified against the installed application;
- per-service CPU/memory limits;
- no additional public ports, no `ports:` mappings (host networking);
- no new services started while the legacy units still hold 3000/3005.

One deliberate exception to "read-only": the static directory is mounted
**read-write**. Vendure needs it for uploads and `EmailPlugin` writes mail
there. This is documented as a temporary shared-writable limitation in
`README.md` §12, with a future action to move it to
`/var/www/east-bengal-coffee/static`.

Because the bind mount replaces `/app/apps/server/static`, the host copy must
contain `email/templates`; the copy baked into the image is hidden. The server
fails to start (or mail rendering fails) if that directory is missing.

---

## 8. Database and migration safety

The production database already contains live business data. The repository's
migration files do not prove that production has applied them, or that the
schema matches the source.

### 8.1 Single migration entry point

- `apps/server/src/index.ts` no longer migrates at startup.
- `apps/server/src/run-migrations.ts` is the only entry point.
- `node dist/run-migrations.js --check` is read-only and runs on every deploy
  before anything is stopped.
- `node dist/run-migrations.js` applies pending migrations and then re-runs the
  check. It runs only when the approval gates pass.

### 8.2 Preflight exit codes

| Exit | Meaning | Deploy behaviour |
|---|---|---|
| 0 | history matches, no pending migrations | continue |
| 2 | pending migrations | continue only with `ALLOW_MIGRATIONS=true`, `APPROVED_MIGRATION_SHA=<sha>`, `BACKUP_VERIFIED_SHA=<sha>` |
| 1 | `migrations` table missing, recorded migration unknown to this release, or required schema objects missing | abort before stopping anything |

The preflight also runs a TypeORM schema diff. Differences that TypeORM would
only *drop* (extra constraints/indexes created by custom migration SQL) are
reported as warnings and do not block. Any other difference (missing/changed
table, column or type) exits `1`.

### 8.3 Before the first cutover (mandatory)

1. Confirm the running server's database target without exposing credentials.
2. Query the PostgreSQL 14 cluster and confirm database, schema and the
   `migrations` table.
3. Record applied migrations and compare them with the source migrations.
4. Review the production schema for changes made outside committed migrations.
5. Take a full PostgreSQL backup with the established process.
6. Prove the backup restores into a **disposable** database. Never restore over
   production.
7. Optionally restore a copy into staging and test the application and pending
   migrations there.
8. Review each pending migration for its effect on products, customers, orders,
   custom fields, plugin data and other records.
9. Back up the static directory and verify that backup.

If migration history is inconsistent or the schema does not match the expected
sequence, stop. Do not fabricate migration records, mark migrations applied
without proof, or run generated migrations blindly.

`BACKUP_VERIFIED_SHA` is an **attestation**. The pipeline checks only that the
value equals the deployed commit; it does not inspect or test a backup.

Never use `synchronize: true`, reset, drop, truncate, seed or database
initialization against production as part of deployment.

---

## 9. CI/CD workflow

### 9.1 Pull request CI (`ci.yml`)

- Triggers on `pull_request` targeting `east-bengal-coffee` and on
  `workflow_dispatch`.
- `validate`: frozen install, server tests, `typegen`, lint, `check-types`.
- `build-images`: builds both images with `--load` and **no** secrets from
  production. The storefront build uses stub mode with a loopback URL, served by
  a tiny in-process stub inside `build-storefront.mjs`.
- No push, no GHCR login, no deploy. This is the way to test CI without touching
  production.

### 9.2 Production deployment (`deploy-production.yml`)

- Triggers on `push` to `east-bengal-coffee` and on `workflow_dispatch`.
- `permissions: contents: read`; the deploy job adds `packages: write`.
- `concurrency: deploy-production-east-bengal-coffee`, `cancel-in-progress:
  false` — deploys never overlap.
- `verify` job: same checks as CI, on the exact `github.sha`.
- `deploy` job (only when `github.ref == 'refs/heads/east-bengal-coffee'`):
  1. validate configuration and write temporary files (`umask 077`);
  2. log in to GHCR with `GITHUB_TOKEN`;
  3. build and push the server image, then the storefront image;
  4. SSH as `VPS_USER` with `BatchMode=yes`, `IdentitiesOnly=yes`,
     `StrictHostKeyChecking=yes` and a temporary `known_hosts`;
  5. `mkdir -p` the deploy directory, upload four files, write
     `release.env.new`;
  6. run `vps-deploy.sh` (GHCR credentials, if any, on stdin);
  7. optionally verify `PRODUCTION_PUBLIC_URLS`;
  8. always delete the temporary key, known_hosts and build env file.

### 9.3 Approval routing

The job's environment is chosen by expression:

```text
(ALLOW_FIRST_CUTOVER == 'true' && APPROVED_FIRST_CUTOVER_SHA == github.sha && BACKUP_VERIFIED_SHA == github.sha)
|| (ALLOW_MIGRATIONS == 'true' && APPROVED_MIGRATION_SHA == github.sha && BACKUP_VERIFIED_SHA == github.sha)
   ? production-approval : production-auto
```

- `production-auto`: no protection rules; normal automatic deploys.
- `production-approval`: required reviewers; selected only for an explicitly
  approved first cutover or migration.

Because the SHA must equal the deployed commit, the gate clears itself on the
next push. If `production-approval` does not exist with required reviewers,
GitHub creates it without protection rules and the gate silently disappears —
create both environments up front.

### 9.4 What one deploy does on the VPS

`vps-deploy.sh`, as `user-east-bengal`, in this order:

1. refuse to run as root; require Docker access;
2. refuse a deploy directory equal to or inside `last_attempt`;
3. verify compose/release files exist, directory ownership and writability,
   both env files readable, static directory present, AppArmor prerequisites;
4. take an exclusive `flock` on `.deploy.lock`;
5. parse `release.env.new`, rejecting anything not tagged with that exact SHA;
6. refuse if legacy units **and** project containers are both active;
7. first cutover or normal deploy decision (below);
8. log in to GHCR from stdin in a temporary `0700` `DOCKER_CONFIG`;
9. `docker compose pull server storefront`; verify both images exist;
10. run the read-only migration preflight with
    `SERVER_APPARMOR_PROFILE=docker-default`;
11. require approvals if migrations are pending;
12. load the AppArmor profiles;
13. if migrating: stop services, run the migration container;
14. write `release.env` (old one kept as `release.env.previous`);
15. stop the old services (systemd units on first cutover, Compose otherwise);
16. wait for ports 3000/3005/3020 to be free;
17. start `server` → wait healthy → `worker` → wait healthy → `storefront` →
    wait healthy;
18. require exactly one running container per service;
19. re-check the static directory and both env-file hashes;
20. log `Deployment succeeded for release <sha>`.

| State found | Behaviour |
|---|---|
| No container with label `com.docker.compose.project=east-bengal-coffee` | **First cutover**: requires `ALLOW_FIRST_CUTOVER=true`, `APPROVED_FIRST_CUTOVER_SHA=<sha>`, `BACKUP_VERIFIED_SHA=<sha>`; stops the three legacy units |
| Project containers exist | **Normal deploy**: reads `release.env` as the previous release; stops Compose services |
| Legacy units **and** project containers active | Refuses to change anything |
| Pending migrations | Requires the three migration values, or aborts before stopping anything |

Downtime: services are stopped before the new ones start, so a deploy is **not**
zero-downtime. The image pull happens first, so the stop window is normally
short.

---

## 10. First cutover procedure

> Do not start until §8.3 is complete and both backups have been verified.

1. **[VPS deploy user]** confirm the environment:

   ```bash
   id -un
   docker info >/dev/null && echo docker-ok
   test -r /etc/eastbengal-server.env && echo server-env-ok
   test -r /etc/eastbengal-storefront.env && echo storefront-env-ok
   test -d /var/www/east-bengal/last_attempt/server/static && echo static-ok
   sudo -n -l | sed -n '1,40p'
   ```

2. **[local]** push the release. The run fails safely at the cutover gate
   because no approval values are set yet. Nothing on the VPS changes.
3. Read the SHA of that commit.
4. **[GitHub]** set `ALLOW_FIRST_CUTOVER=true`,
   `APPROVED_FIRST_CUTOVER_SHA=<sha>`, `BACKUP_VERIFIED_SHA=<sha>`.
5. Re-run the failed workflow. It now routes to `production-approval` and waits.
6. Approve. The script stops the three legacy units, starts the containers,
   waits for health, writes `release.env` and keeps `release.env.previous`.
7. **[VPS deploy user]** verify (§11).
8. **[GitHub]** clear the three approval values so the next push is automatic.

The reverse proxy does not change: it already points at 3000 and 3005.

Do not delete the legacy units or `/var/www/east-bengal/last_attempt` during or
after the first deployment.

---

## 11. Operational verification after deployment

- `server`, `worker`, `storefront` healthy; exactly one container per service.
- Server reachable on 3000; storefront on 3005; worker health on 3020.
- Storefront can reach `http://localhost:3000/shop-api` without env changes.
- Vendure reaches PostgreSQL at `127.0.0.1:5433`; database `eastbengal`, schema
  `public`.
- Product assets load from the shared static directory.
- Dashboard and Admin API work.
- Existing public domains and TLS still work.
- Both env files still match their recorded SHA-256 values.
- Containers run as `991:991` / `990:990`; AppArmor is enforcing; capabilities
  are dropped; CPU/memory limits are effective.
- Logs contain no secret values.

Useful commands (**[VPS deploy user]**):

```bash
cd /var/www/east-bengal-coffee
docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env ps -a
docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env logs --tail=200 server
docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env logs --tail=200 worker
docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env logs --tail=200 storefront
ss -ltnp | grep -E ':(3000|3005|3020)\b'
systemctl is-active deployguard-eastbengal-server.service deployguard-eastbengal-worker.service deployguard-storefront.service
```

---

## 12. Remaining items before production cutover

**Next step before production cutover:** run the pull-request CI workflow, then
complete the required GitHub and VPS setup. Do not weaken the CI type-check
gate.

**Blocking before production cutover:** configure the host firewall so public
traffic cannot reach host-networked ports 3000, 3005, or 3020 directly; retain
the active and `release.env.previous` image pairs in GHCR; then complete every
VPS and GitHub configuration item in this plan.

- [ ] Complete the one-time VPS setup in `VPS-DEPLOY-USER.md` (user, key,
      directory, docker group, env-file access, static write access, sudoers).
- [ ] Create `/etc/eastbengal-storefront.env` and confirm it matches the legacy
      file.
- [ ] Set every required GitHub secret and variable; create both environments
      with reviewers on `production-approval`.
- [ ] Make `STOREFRONT_BUILD_API_URL` publicly reachable from GitHub runners
      (a `localhost` URL fails the build).
- [ ] Confirm GHCR package visibility; add `GHCR_PULL_TOKEN` +
      `GHCR_PULL_USERNAME` if private.
- [ ] Reconcile live migration history with the source migrations (§8.3).
- [ ] Take and restore-test a PostgreSQL backup; back up the static directory.
- [ ] Confirm `APP_ENV` is not `dev` and `DB_PORT`/`DB_HOST` are as documented.
- [ ] Confirm UID `991` can write `assets/` and `email/test-emails/`, and that
      `email/templates` exists on the host.
- [ ] Inspect the reverse proxy and record upstreams/domains.
- [ ] Decide an image-retention policy (no pruning exists today).
- [ ] Decide when to separate the static directory from `last_attempt`
      (documented follow-up, not part of the first cutover).

---

## 13. Acceptance criteria

The migration is complete only when:

- [ ] GitHub Actions builds and publishes immutable SHA-tagged images.
- [ ] Normal deploys are automatic; only the first cutover and pending
      migrations require approval.
- [ ] GitHub Actions connects as `user-east-bengal`, never root.
- [ ] The VPS pulls images and never builds or clones the application.
- [ ] Vendure uses the same PostgreSQL 14 cluster, database and schema.
- [ ] No PostgreSQL service/container/volume is created by this project.
- [ ] Both runtime environment files are byte-for-byte unchanged after a deploy.
- [ ] Existing secrets and encryption keys are preserved.
- [ ] The existing static assets remain persistent and accessible.
- [ ] Existing public domains, reverse proxy and TLS keep working.
- [ ] Server, worker and storefront run as separate non-root containers.
- [ ] Exactly one worker is active.
- [ ] Migrations are controlled, reviewed and never run concurrently.
- [ ] Resource limits and container AppArmor restrictions are verified.
- [ ] Health checks, logs, backups and rollback are tested.
- [ ] The legacy DeployGuard/systemd deployment remains available until the new
      release is confirmed stable.

**Final rule:** this project changes how the application is built and delivered.
It must not silently change the production database, environment files, secret
values, uploaded assets, public URLs, or unrelated VPS workloads.
