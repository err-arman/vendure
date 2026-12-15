# My Shop — Production Docker Deployment Plan

**Repository:** `/media/arman/E/project/my-shop`  
**Target VPS application root:** `/var/www/east-bengal/last_attempt`  
**Document status:** Updated after local-project and production-VPS inspection  
**Deployment target:** GitHub Actions → GHCR → Docker Compose on the existing VPS

> This is a migration of the existing production application delivery process. It is not a fresh installation. The existing PostgreSQL database, application environment files, secrets, uploaded assets, public URLs, reverse proxy, and unrelated VPS workloads must be preserved.

## 1. Goals and non-negotiable rules

Automate production builds and deployments without rebuilding the application on the VPS:

1. GitHub Actions builds the Vendure and Next.js images.
2. Images are tagged with the exact Git commit SHA and pushed to GitHub Container Registry (GHCR).
3. The VPS pulls those exact images and runs them using Docker Compose.
4. The existing PostgreSQL 14 cluster remains host-managed and unchanged.
5. The existing production environment files remain byte-for-byte unchanged: no renaming, moving, adding/removing variables, or changing values.
6. Existing uploaded assets and runtime files remain persistent.
7. The old DeployGuard/systemd services remain available until the Docker deployment is tested and cutover is approved.
8. The previous image release remains available for rollback.

If any implementation step conflicts with these rules, stop and report the issue. Do not silently alter production data or configuration.

## 2. Verified local repository structure

Repository root:

```text
/media/arman/E/project/my-shop/
├── .github/
│   └── workflows/                 # Exists but currently contains no workflow files
├── apps/
│   ├── server/
│   │   ├── src/
│   │   ├── dist/
│   │   │   ├── index.js
│   │   │   ├── index-worker.js
│   │   │   ├── vendure-config.js
│   │   │   ├── dashboard/
│   │   │   └── migrations/
│   │   ├── static/                 # Local copy approximately 45 MB
│   │   ├── Dockerfile              # Existing starter; not yet suitable/approved
│   │   ├── docker-compose.yml      # Vendure-generated development stack; DO NOT use in production
│   │   └── package.json
│   └── storefront/
│       ├── src/
│       ├── public/
│       ├── .env.example
│       ├── .env.local              # Local only; ignored by Git
│       ├── next.config.ts          # output: "standalone"
│       └── package.json
├── docs/
│   └── deployment/
│       └── DEPLOYMENT_PLAN.md
├── package.json
├── bun.lock
└── .gitignore
```

### Verified build and runtime details

- Root workspace uses `bun.lock` with Bun workspace metadata.
- Root `package.json` declares `packageManager: pnpm@11.15.1`, but the repository has a `bun.lock` and the current local workflow uses Bun. Resolve this metadata/tooling mismatch deliberately before CI; do not silently switch package managers or regenerate the lockfile.
- Local Bun version previously reported: `1.3.14`.
- Production VPS Node version used by current services: `v24.18.0`.
- Local Node version previously reported: `v26.13.0`.
- Vendure version: `3.7.1`.
- Storefront Next.js version in the local package manifest: `16.2.1` (the live VPS process reported Next.js `16.2.12`; investigate this version difference before release).
- Storefront uses Next.js standalone output.
- The compiled Vendure files exist:
  - `apps/server/dist/index.js`
  - `apps/server/dist/index-worker.js`
  - `apps/server/dist/vendure-config.js`
  - `apps/server/dist/migrations/*.js`
  - `apps/server/dist/dashboard/index.html`
- The server entry point currently calls `runMigrations(config)` before `bootstrap(config)`. Therefore server startup currently performs migrations automatically.
- The worker entry point calls `bootstrapWorker(config)` and starts the job queue.
- Compiled migrations currently observed:
  - `1765070000000-AddDynamicDeliveryAreas.js`
  - `1780000000000-AddPathaoChannelCredentials.js`
  - `1780100000000-MigrateCourierProviderTables.js`
- Local `apps/server/static` is approximately 45 MB.
- The live VPS static directory is 87 MB. The VPS copy is authoritative and must be preserved; do not replace it with the smaller local directory.
- Existing `apps/server/docker-compose.yml` provisions development dependencies including multiple database services. It must not be used for production.
- Existing `apps/server/Dockerfile` uses the server directory as its build context, although the workspace lockfile and root package manifest are at the repository root. Do not use it unchanged.
- `server-deploy-file/` is ignored by Git and contains artifacts from the previous deployment approach. Do not use it as the new tracked deployment configuration location.

### Current relevant application behavior

From the inspected Vendure configuration:

- `APP_ENV === "dev"` controls development mode; absent `APP_ENV` means `IS_DEV` is false.
- Vendure port is `process.env.PORT || 3000`.
- PostgreSQL connection uses `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SCHEMA`, `DB_USERNAME`, and `DB_PASSWORD`.
- Asset upload directory is derived from `__dirname` as `../static/assets`.
- Asset URL prefix uses `ASSET_URL_PREFIX`.
- Vendure migrations are loaded from the compiled migrations directory.
- `DefaultJobQueuePlugin` uses the database for buffering.
- Dashboard assets are loaded from the compiled dashboard directory.
- `EmailPlugin` currently appears configured with `devMode: true` and local mailbox/test-email paths. Verify the full production email behavior and agree on the intended email setup separately; do not silently change it as part of containerization.
- Confirm production `synchronize` is false before any deployment. Do not enable TypeORM schema synchronization in production.

## 3. Verified production VPS architecture

### 3.1 Existing application processes

The live application is managed by DeployGuard-created systemd services, not PM2.

| Component | Existing systemd unit | User/group | Port/role | Current state |
|---|---|---|---|---|
| Vendure HTTP server | `deployguard-eastbengal-server.service` | `eastbengal-server` / `eastbengal-server` | TCP `3000` | Active |
| Vendure worker | `deployguard-eastbengal-worker.service` | `eastbengal-server` / `eastbengal-server` | Background jobs; no public HTTP route | Active |
| Next.js storefront | `deployguard-storefront.service` | `storefront` / `storefront` | TCP `3005` | Active |

Current service execution:

```text
Server:
WorkingDirectory=/var/www/east-bengal/last_attempt/server
EnvironmentFile=/etc/eastbengal-server.env
ExecStart=/root/.nvm/versions/node/v24.18.0/bin/node dist/index.js

Worker:
WorkingDirectory=/var/www/east-bengal/last_attempt/server
EnvironmentFile=/etc/eastbengal-server.env
ExecStart=/root/.nvm/versions/node/v24.18.0/bin/node dist/index-worker.js

Storefront:
WorkingDirectory=/var/www/east-bengal/last_attempt/standalone/apps/storefront
EnvironmentFile=/var/www/east-bengal/last_attempt/standalone/apps/storefront/.env
Environment=PORT=3005
Environment=HOSTNAME=0.0.0.0
Environment=NODE_ENV=production
ExecStart=/root/.nvm/versions/node/v24.18.0/bin/node server.js
```

The storefront unit is `deployguard-storefront.service`, not `deployguard-eastbengal-storefront.service`.

### 3.2 Existing environment files

**Do not edit these files. Preserve their paths, contents, permissions, variable names, and values.**

| Service | Existing environment file | Observed variables (names only) |
|---|---|---|
| Vendure server and worker | `/etc/eastbengal-server.env` | `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SCHEMA`, `DB_USERNAME`, `DB_PASSWORD`, `COOKIE_SECRET`, `SUPERADMIN_USERNAME`, `SUPERADMIN_PASSWORD`, `ASSET_URL_PREFIX`, `COURIER_CREDENTIALS_ENCRYPTION_KEY` |
| Storefront | `/var/www/east-bengal/last_attempt/standalone/apps/storefront/.env` | `VENDURE_SHOP_API_URL`, `VENDURE_CHANNEL_TOKEN`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SITE_NAME`, `NEXT_PUBLIC_WHATSAPP_NUMBER`, `REVALIDATION_SECRET` |

Known non-secret storefront URL values:

```text
VENDURE_SHOP_API_URL=http://localhost:3000/shop-api
NEXT_PUBLIC_SITE_URL=http://localhost:3005
```

Do not request, print, commit, or include any secret values in documentation, build logs, GitHub Actions summaries, or support output.

The existing server environment file currently does not show `PORT` or `APP_ENV`. Vendure therefore uses its default port `3000`, and `IS_DEV` is false because `APP_ENV` is not equal to `dev`.

For containers, reference the existing environment files read-only. Compose `env_file` passes values into the container environment; it does not require editing the source file. Verify that this matches the application's actual configuration/loading behavior. Do not create replacement application `.env` files.

The storefront has `NEXT_PUBLIC_*` variables. Inspect which values are embedded during `next build`. The build must receive the same production values without changing the existing file or exposing private values in the final image. Use protected GitHub Environment secrets or temporary BuildKit secrets as appropriate. Never commit the production `.env`.

### 3.3 Existing PostgreSQL — must remain untouched

The existing production database is **PostgreSQL 14 on the VPS host**, not the Docker `postgres:16` container.

Verified facts:

- PostgreSQL cluster unit: `postgresql@14-main.service`
- Cluster: `14-main`
- Process executable: `/usr/lib/postgresql/14/bin/postgres`
- Data directory: `/var/lib/postgresql/14/main`
- Configuration: `/etc/postgresql/14/main/postgresql.conf`
- Database port: `5433`
- Listening addresses observed: `127.0.0.1:5433` and `127.0.1.1:5433`
- Existing application database name: `eastbengal`
- Schema: `public`
- Existing application DB host in its environment file: `127.0.0.1`
- Existing application DB port in its environment file: `5433`

The generic `postgresql.service` unit is inactive, but `postgresql@14-main.service` is active. Do not stop, disable, restart, upgrade, containerize, recreate, or otherwise alter this cluster as part of the application deployment.

There is also an unrelated Docker container named `postgres` using `postgres:16`, published on port `5432`. **It is not the production database identified above.** Do not connect My Shop to it, alter it, or remove it.

Other unrelated running containers include Redis, MySQL and MongoDB. Do not change or remove them.

### 3.4 Networking decision

The current environment values require:

```text
Vendure DB_HOST=127.0.0.1
Vendure DB_PORT=5433
Storefront VENDURE_SHOP_API_URL=http://localhost:3000/shop-api
```

On an ordinary Docker bridge network, `127.0.0.1` refers to the container itself. Changing the application environment values is prohibited.

**Candidate approach: host networking for the My Shop application containers.** With host networking, the containers share the VPS network namespace, so the existing loopback database and storefront API URLs can continue to work without changing their values.

Before adopting host networking, verify all port bindings and confirm no conflict with existing applications. Host networking means Compose `ports:` mappings are not used. The Vendure server will bind its existing port `3000`; the storefront will bind `3005`. During staging tests, use temporary Compose-level port overrides on unused ports, without modifying any `.env` file. Do not start old and new services on the same ports simultaneously.

If host networking cannot meet the security or operational requirements, stop and present an alternative that preserves all existing `.env` contents. Do not silently change `DB_HOST` or `VENDURE_SHOP_API_URL`.

### 3.5 Persistent assets and runtime files

Authoritative live directory:

```text
/var/www/east-bengal/last_attempt/server/static
```

Observed size: approximately 87 MB.

Observed subdirectories:

```text
static/
├── assets/
│   ├── cache/
│   ├── preview/
│   └── source/
└── email/
    ├── test-emails/
    └── templates/
```

Vendure's compiled configuration resolves `../static/assets` relative to `dist`, so with a container working directory such as `/app`, the expected runtime asset path is `/app/static/assets`. Mount the existing VPS `static` directory at `/app/static` (or the exact verified runtime path) so uploaded assets, email templates and other required files persist across image replacements.

Do not mount a newly created empty volume over this directory. Do not copy the smaller local `apps/server/static` directory over the VPS copy. Back up the live static directory before cutover and verify the backup.

### 3.6 Existing security and resource controls

DeployGuard currently applies these controls:

- Server and worker run as UID/GID `991` (`eastbengal-server`).
- Storefront runs as UID/GID `990` (`storefront`).
- Server/worker AppArmor profile:
  `deployguard.var.www.east.bengal.last.attempt.server`
- Storefront AppArmor profile:
  `deployguard.var.www.east.bengal.last.attempt.standalone`
- Both profiles are loaded in enforce mode.
- Docker reports AppArmor, seccomp (`builtin`) and cgroup namespace security options.
- Each current systemd application service has:
  - `CPUQuota=30%`
  - `MemoryMax=2440182989` bytes (approximately 2.27 GiB)

The current AppArmor profiles contain host paths under `/var/www/east-bengal/last_attempt/...`; they cannot be assumed to protect containers correctly. Create and test dedicated container-appropriate AppArmor profiles before production cutover. Do not simply attach the old path-specific profiles to containers.

Run containers as non-root with the matching numeric UID/GID where feasible. The existing server and static directories currently have permissive mode `777`; do not carry that broad permission into the new deployment. First inspect all required write paths and ownership, then tighten permissions safely without disrupting the live system. Do not change ownership or permissions on live directories until the effect is understood and a rollback is available.

Preserve equivalent CPU and memory limits per service, adjusted only after measuring Docker/cgroup behavior. Do not assume the Compose limit mapping is identical without verification.

### 3.7 Existing reverse proxy and public URLs

The current reverse proxy and TLS setup must remain unchanged during discovery and image preparation. Inspect the active proxy configuration and record the current upstreams before cutover. Change upstreams only during the approved cutover after container health checks pass.

Do not invent public domains or change DNS, TLS certificates, or application public URL values.

## 4. Proposed target architecture

```text
GitHub repository
    |
    v
GitHub Actions
    |-- install locked dependencies
    |-- run checks
    |-- build Vendure image
    |-- build Next.js standalone image
    `-- push immutable SHA-tagged images
             |
             v
      GitHub Container Registry
             |
             v
        Existing VPS
        Docker Compose
          |-- server   (Vendure HTTP, port 3000)
          |-- worker   (Vendure background jobs)
          `-- storefront (Next.js, port 3005)

        Existing host PostgreSQL 14
        127.0.0.1:5433 — unchanged

        Existing persistent static directory
        /var/www/east-bengal/last_attempt/server/static — unchanged

        Existing reverse proxy and TLS — retained
```

The production Compose project must contain only My Shop application services and, after migration preflight, a one-off migration service. It must not define a PostgreSQL service, a Redis service, or any other database/cache service.

## 5. Proposed tracked repository files

The intended deployment files are:

```text
my-shop/
├── .github/
│   └── workflows/
│       ├── ci.yml
│       └── deploy-production.yml
├── apps/
│   ├── server/
│   │   └── Dockerfile                 # Or a root-level Dockerfile.server; choose one convention
│   └── storefront/
│       └── Dockerfile                 # Or a root-level Dockerfile.storefront; choose one convention
├── deploy/
│   ├── compose.production.yml
│   ├── server.apparmor
│   └── storefront.apparmor
├── docs/
│   └── deployment/
│       └── DEPLOYMENT_PLAN.md
└── .gitignore
```

The repository currently ignores `deploy/`, `deploy-two/`, and `server-deploy-file/`. If `deploy/` is used for tracked deployment configuration, update `.gitignore` carefully so the new `deploy/` files are committed while existing ignored build artifacts remain ignored. Do not unignore `server-deploy-file/` accidentally.

The root `.github/workflows/` directory currently exists but is empty.

The VPS deployment directory should be separate from the existing live release directory until cutover. A candidate is `/opt/my-shop/`, but inspect existing paths and permissions before creating it. Keep deployment metadata (image SHA values) separate from the existing application environment files. For example, a release metadata file may contain image tags only; it must never replace or be confused with an application `.env`.

## 6. Docker image and build requirements

### 6.1 Monorepo build context

The Bun lockfile and root workspace package manifest are at the repository root. Build with the repository root as Docker build context. Do not use `apps/server` as the build context if that prevents access to `bun.lock` and root workspace configuration.

Use the committed lockfile with frozen installation. Resolve the `packageManager: pnpm` versus Bun lockfile metadata mismatch before finalizing CI. Do not regenerate or replace the lockfile without approval and successful local validation.

### 6.2 Vendure image

The image must include:

- Compiled Vendure server and worker entry points.
- Compiled Vendure config.
- Compiled migrations.
- Dashboard build output.
- Production runtime dependencies.
- Required static email/template files.
- No production `.env` file or user-uploaded assets baked into the image.

Run the same image with separate commands for HTTP server, worker, and a controlled one-off migration process. Confirm all native/runtime dependencies work in the chosen Node runtime.

### 6.3 Migration behavior must be addressed

Current `apps/server/dist/index.js` runs `runMigrations(config)` automatically before `bootstrap(config)`. If the deployment also runs a one-off migration container, this creates two possible migration entry points.

Before implementation, inspect `apps/server/src/index.ts` and the installed Vendure APIs. Design one authoritative migration mechanism. Prefer an explicit, single one-off migration step before starting the new server, but do not change application startup behavior until it has been tested and reviewed. Ensure the server cannot race with the migration job or another server replica.

Do not run production migrations automatically on the first Docker cutover until the migration-history/schema preflight in Section 8 is complete.

### 6.4 Storefront image

Build the Next.js app with its standalone output. Include all required runtime artifacts:

- `.next/standalone`
- `public`
- `.next/static`

Do not copy only `.next/standalone`; the public and static assets are also required. Keep production `.env` files out of the image. Supply build-time `NEXT_PUBLIC_*` values securely if required by the app.

Use a Node runtime compatible with the current Next.js version. The live process reports Next.js `16.2.12`, while the local package manifest previously showed `16.2.1`; reconcile this discrepancy before producing the production image.

### 6.5 Runtime versions

Use a pinned Bun version for dependency installation/building and a pinned, compatible Node runtime for production. The current VPS runs Node `24.18.0`. Verify the exact Next.js and Vendure runtime requirements before selecting image tags. Do not use floating `latest` tags.

## 7. Production Compose requirements

Compose must define these application services only:

| Service | Runtime command | Network | Data |
|---|---|---|---|
| `server` | `node dist/index.js` or reviewed replacement entry point | Candidate: host | Existing server env file; existing `/static` bind mount |
| `worker` | `node dist/index-worker.js` | Candidate: host | Same existing server env file |
| `storefront` | Next.js standalone `server.js` | Candidate: host | Existing storefront env file |
| `migrate` | Reviewed one-off migration command | Candidate: host | Same existing server env file; run only when approved |

Requirements:

- No PostgreSQL service in this Compose file.
- No new database volume.
- No Redis/MySQL/MongoDB services.
- Mount the two existing environment files read-only.
- Preserve existing variable names and values.
- Run server/worker as UID/GID `991`; storefront as UID/GID `990`, after confirming image filesystem ownership.
- Run as non-root.
- Use `read_only` root filesystems where compatible, with narrowly scoped writable `tmpfs` or persistent mounts for required runtime writes.
- Drop unnecessary Linux capabilities; do not use `privileged: true`.
- Configure restart policies and health checks based on endpoints/commands verified for the installed application versions.
- Preserve per-service CPU/memory limits, and verify the effective cgroup values after startup.
- Do not publish additional public ports. The existing reverse proxy remains the public entry point.
- Host networking means Compose `ports:` mappings do not apply.
- Do not start new services on ports `3000` or `3005` while the old systemd services are still listening there.

## 8. Database migration safety

This production database already contains live business data. The repository's current migration files do not prove that production has applied them or that the database schema matches the current source.

Before any live migration:

1. Confirm the current running server's database target without exposing credentials.
2. Query the actual PostgreSQL 14 cluster and confirm database, schema and migration-history table.
3. Record applied migrations and compare them with source migrations.
4. Review the current production schema and identify changes made outside committed migrations.
5. Take a full PostgreSQL backup using the established backup process.
6. Verify that the backup can be restored into a separate disposable database. Never test by restoring over production.
7. Restore a copy of production into staging and test the application and pending migrations there.
8. Review each pending migration for effects on existing products, customers, orders, custom fields, plugin data and other production records.
9. Obtain explicit approval before the first migration execution against production.

If migration history is inconsistent or the schema does not match the expected migration sequence, stop. Do not fabricate migration records, mark migrations applied without proof, or run generated migrations blindly.

Normal releases that do not change persisted schema/data should not alter the database. Once the first migration baseline has been reconciled and the runner validated, a controlled migration check may run on releases and should report no pending migrations when no schema change exists.

Never use `synchronize: true`, reset, drop, truncate, seed, or database initialization commands against the production database as part of deployment.

## 9. CI/CD workflow

### 9.1 Pull request CI

For pull requests:

1. Check out the exact commit.
2. Install the pinned Bun version.
3. Resolve and validate the Bun/`packageManager` metadata mismatch.
4. Run frozen dependency installation.
5. Run the verified backend test and storefront lint/type-check scripts.
6. Build both production images.
7. Do not publish production images or deploy.
8. Do not expose production database credentials or production `.env` files to pull-request jobs.

Verify all scripts against the actual package manifests before adding them to workflows. The root package currently has a combined build script; backend/storefront filtered scripts should be checked before use.

### 9.2 Production deployment

Recommended policy: merge to protected `main` triggers the release workflow, but the GitHub Production Environment requires manual approval before VPS deployment.

After approval:

1. Build Vendure and storefront images from the exact commit.
2. Push private GHCR images tagged with the commit SHA.
3. Connect to the VPS using a restricted SSH deployment key.
4. Pull the exact immutable image tags.
5. Verify required database and asset backups before a release involving migrations.
6. Run the approved one-off migration step only after Section 8 is complete.
7. Perform the controlled service cutover.
8. Verify health and existing public URLs.
9. Record the deployed commit SHA.
10. Retain the previous image tags and release metadata for rollback.

The VPS must not clone the Git repository or build application images during normal deployment.

Use GitHub Environments and protected secrets. Do not print secret values in logs. Prefer a restricted deploy account/SSH command surface over unrestricted root SSH where practical.

## 10. Controlled first cutover

Do not perform this procedure until the images have passed staging tests and backups are verified.

### Phase A — preparation

- [ ] Record current Git SHA and current live application release details.
- [ ] Record reverse-proxy upstreams and validate the existing proxy configuration.
- [ ] Verify PostgreSQL 14 cluster status, database identity, backups and restore test.
- [ ] Verify both existing environment files remain unchanged.
- [ ] Verify the live asset directory backup.
- [ ] Complete migration-history/schema reconciliation.
- [ ] Build and test images against a restored staging database.
- [ ] Test storefront, API, Dashboard, login, checkout, assets, revalidation, delivery/courier behavior and worker jobs.
- [ ] Create and test container-specific AppArmor profiles.
- [ ] Verify resource limits, UID/GID, filesystem mounts and health checks.

### Phase B — staging on the production VPS (without taking over live ports)

If staging on the VPS is required, use temporary ports and isolated test configuration. Do not use the production database for full staging tests. Use a separate restored disposable database. Do not edit production `.env` files. Do not expose staging publicly.

### Phase C — approved production cutover

1. Announce the maintenance window or enable an appropriate maintenance mode.
2. Stop/drain writes as appropriate for the application.
3. Take a fresh PostgreSQL backup and static-assets backup.
4. Pull the approved immutable image SHA tags.
5. Stop the old worker first and ensure it is no longer processing jobs.
6. Stop the old server and storefront services at the agreed cutover point. Do not run old and new versions on the same ports.
7. If an approved migration is required, execute the single reviewed migration process.
8. Start the new Vendure server and verify it connects to the same PostgreSQL 14 database.
9. Start exactly one new Vendure worker.
10. Start the new storefront.
11. Validate container health, logs and local endpoints.
12. Update existing reverse-proxy upstreams only if necessary, validate proxy config, then reload.
13. Test existing public storefront/API/Admin URLs, login, checkout, assets, revalidation and background jobs.
14. Keep old systemd unit files, old application directories and previous release artifacts intact but stopped until the Docker deployment is stable.

Do not delete the old release directory or old systemd units during the first deployment.

## 11. Rollback

### If deployment fails before a database migration

- Stop the failed new application containers.
- Restore the previous image SHA/release metadata.
- Start the existing systemd services using their unchanged unit files and existing environment files.
- Restore previous proxy upstreams if they were changed.
- Verify the old application and public URLs.

### If deployment fails after a database migration

Do not automatically start the old application version. First determine whether the migration is backward-compatible with that version. If not, follow the reviewed database recovery plan. Restoring a database backup can discard writes made after the backup and requires an explicit recovery decision.

Never delete or recreate the existing PostgreSQL cluster/data directory or unrelated Docker volumes as a rollback action.

Keep previous images, old systemd services, environment files and the old application release available until the new deployment has been confirmed stable.

## 12. Operational verification

After deployment, verify:

- `server`, `worker`, and `storefront` are running and healthy.
- Exactly one worker is processing the production queue.
- Server is reachable on the expected local port.
- Storefront can reach `http://localhost:3000/shop-api` without changing its `.env`.
- Vendure can reach the existing PostgreSQL 14 cluster at `127.0.0.1:5433`.
- The database name remains `eastbengal` and schema remains `public`.
- Product assets load from the existing persistent static directory.
- Dashboard and Admin API work.
- Existing public domains and TLS continue to work.
- Existing environment files are unchanged.
- Container processes run as the intended non-root UIDs.
- AppArmor is in enforce mode for the new container profiles.
- Seccomp and capability restrictions are active.
- CPU/memory limits are effective.
- Logs do not contain secret values.
- Backups and rollback procedure remain available.

Useful Compose commands (replace paths/project options with the final approved deployment directory):

```bash
docker compose -f /opt/my-shop/compose.production.yml ps
docker compose -f /opt/my-shop/compose.production.yml logs --tail=200 server
docker compose -f /opt/my-shop/compose.production.yml logs --tail=200 worker
docker compose -f /opt/my-shop/compose.production.yml logs --tail=200 storefront
```

## 13. Open items to verify before implementation

These items are not yet fully verified. Do not assume their answers:

- [ ] Inspect the actual reverse-proxy service/configuration and record upstreams/domains.
- [ ] Confirm the precise production storefront and API public domains.
- [ ] Compare local Next.js package version `16.2.1` with live process version `16.2.12`; establish the intended release version.
- [ ] Resolve root `packageManager: pnpm@11.15.1` metadata versus actual Bun lockfile/workspace usage.
- [ ] Verify the current Vendure production email configuration; `EmailPlugin` appears to use `devMode: true` and local mailbox/test-email paths.
- [ ] Inspect migration history in the existing PostgreSQL 14 database and compare with all source migrations.
- [ ] Verify current production `synchronize` behavior is false.
- [ ] Inspect exact ownership and required write paths beneath the live `static` directory before changing permissions.
- [ ] Inspect existing DeployGuard update/verification automation and decide how it will coexist with or be retired after Docker cutover.
- [ ] Design and test container-specific AppArmor profiles; current profiles are tied to old host filesystem paths.
- [ ] Confirm whether host networking is approved after reviewing all host ports and security implications.
- [ ] Confirm GitHub repository visibility, GHCR access and protected Environment approval settings.
- [ ] Confirm VPS disk space and image-retention policy.

## 14. Final acceptance criteria

The migration is complete only when:

- [ ] GitHub Actions builds and publishes immutable SHA-tagged images.
- [ ] Production deployment is approval-gated.
- [ ] VPS pulls images and does not build or clone the application during normal releases.
- [ ] Vendure uses the same existing PostgreSQL 14 cluster, database and schema.
- [ ] No PostgreSQL service/container/volume is created or replaced by the My Shop Compose project.
- [ ] Both existing production environment files remain byte-for-byte unchanged.
- [ ] Existing secrets and encryption keys are preserved.
- [ ] Existing 87 MB production static/assets data remains persistent and accessible.
- [ ] Existing public domains, reverse proxy and TLS continue working.
- [ ] Server, worker and storefront run as separate non-root containers.
- [ ] Only one production worker is active.
- [ ] Migrations are controlled, reviewed and never run concurrently.
- [ ] Resource limits and container AppArmor restrictions are verified.
- [ ] Health checks, logs, backups and rollback are tested.
- [ ] Old DeployGuard/systemd deployment remains available until the new release is confirmed stable.

**Final rule:** This project changes how the application is built and delivered. It must not silently change the production database, environment files, secret values, uploaded assets, public URLs, or unrelated VPS workloads.
