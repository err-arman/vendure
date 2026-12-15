# My Shop: Existing Production Migration and CI/CD Deployment Plan

## Goal

Automate deployment of the existing My Shop application using GitHub Actions and Docker, while migrating from the current manual/PM2 deployment process.

**This is not a fresh production installation.** The current production PostgreSQL database, existing application environment files, existing secrets, uploaded assets, public domains, and customer-facing data must be preserved.

The intended production shape is:

- `storefront`: the public Next.js site.
- `server`: the Vendure HTTP server, including Shop API, Admin API, Dashboard and asset/email endpoints.
- `worker`: the Vendure background job and scheduler process. It must run continuously and must not receive public HTTP traffic.
- The **existing PostgreSQL database**: reused as-is; it is not created, initialized, replaced, moved, or reset by this deployment.
- The existing Nginx/Caddy reverse proxy and TLS configuration: retained and updated only for the controlled application cutover.

GitHub Actions builds immutable Docker images. The production VPS pulls and runs those images. The VPS does not clone the repository or build application images.

---

## 1. Non-negotiable preservation requirements

The implementation agent must follow these requirements. If any requirement cannot be met, stop and report the blocker instead of silently changing production configuration.

### 1.1 Existing PostgreSQL database

- Reuse the exact PostgreSQL instance/container/service and database currently used by the live Vendure application.
- Preserve the existing database name, schema, database user, password, data, PostgreSQL volume, and backup configuration.
- Do **not** add a new PostgreSQL service to the new application Compose stack.
- Do **not** create a replacement database, initialize an empty database, restore over the live database, delete/recreate the PostgreSQL container, delete/recreate its volume, or run database reset/seed commands.
- Do not change the database connection values currently used by Vendure. The new containers must receive the same existing connection values through the existing environment configuration.
- A Docker networking change may be necessary so the new containers can reach the existing PostgreSQL service. If so, change only the networking/Compose configuration; do not change the database identity or credentials. Discover the correct existing Docker network, hostname and internal port from the VPS. Do not assume that `localhost` or a published host port is correct from inside a container.
- Before deployment, prove that the new application configuration points to the same existing database. Do not print database passwords or other secret values in logs.

### 1.2 Existing `.env` files and variables

**Use the existing production `.env` files exactly as they are. Do not edit them.**

- First inspect the repository and production VPS to identify every existing environment file, its exact filename/path, which application process loads it, and which variables it contains.
- Preserve each existing environment file byte-for-byte: do not rename it, move it, replace it, split it, merge it, regenerate it, or change any variable name or value.
- Do not create replacement files such as `/etc/my-shop/server.env` or `/etc/my-shop/storefront.env` if they do not already exist. The Compose configuration must reference the actual existing files at their discovered paths.
- Do not introduce new required application variables or rename existing variables to match examples in this plan. Inspect `vendure-config.ts`, Next.js configuration and current process-manager configuration to confirm how the current variables are read.
- Pass the appropriate existing variables into each container using Compose `env_file`, or mount the original file read-only at the exact path expected by the application if the application loads the file itself. Choose the correct method after inspecting the code. Do not assume these two methods are interchangeable.
- Keep secret files outside Git and outside Docker images. Keep restrictive file permissions (normally `0600`) and ensure deployment logs never print their contents.
- A separate deployment metadata file such as `/opt/my-shop/release.env` may be created solely to hold immutable image tags/release SHA values. It is **not** an application environment file and must not replace, overwrite, or be confused with any existing application `.env` file.
- If the existing storefront `.env` contains `NEXT_PUBLIC_*` values, inspect how Next.js uses them. These values are normally embedded during `next build`. The CI build must receive the same existing values securely, without changing their names or values and without copying private secrets into the image. Use a protected GitHub Environment secret or a temporary BuildKit secret as appropriate. Never commit an `.env` file. If the current build requires a value that cannot be supplied securely without changing the existing configuration, stop and report the issue before implementation.
- Do not add a new variable to an existing `.env` file just to make the Docker deployment work. If a container-specific setting is needed, first determine whether it can safely be set in the Compose service configuration without changing the existing application environment contract.

### 1.3 Existing application secrets

Preserve all existing secret values, particularly the current Vendure cookie/session secret, courier credential encryption key, revalidation secret, database credentials, payment/courier credentials and any other keys used to encrypt or validate existing data/tokens.

Do not generate replacement secrets during deployment. Changing an encryption key may make previously encrypted courier credentials unreadable. Changing cookie/session secrets may invalidate existing sessions.

### 1.4 Existing uploaded assets and files

- Locate the exact directory or object-storage bucket currently holding uploaded product assets.
- Keep that data persistent and make it available to the new Vendure server at the correct path/configuration.
- Do not mount a newly created empty Docker volume over the existing asset directory.
- Do not delete, rename or move the existing asset directory as part of the first cutover.
- Preserve email templates and other runtime files required by the current application.
- Back up the existing uploaded assets and verify the backup before cutover.

### 1.5 Existing public access

- Preserve the currently used storefront/API domains, DNS records, TLS certificates, Nginx/Caddy configuration and public URL paths.
- Do not create replacement domains or change public URLs as part of the deployment migration.
- Inspect and record the current reverse-proxy configuration before changing upstreams.
- Only change the proxy upstreams during the planned cutover, after the new containers have passed staging tests.

---

## 2. Current project structure

```text
my-shop/
├── apps/
│   ├── server/                         # Vendure backend
│   │   ├── src/
│   │   │   ├── index.ts                # Starts the Vendure HTTP server
│   │   │   ├── index-worker.ts         # Starts the Vendure job worker
│   │   │   ├── vendure-config.ts       # Database, jobs, email, assets, plugins
│   │   │   ├── migrations/             # Committed TypeORM/Vendure migrations
│   │   │   └── plugins/                # Delivery, courier, pre-order, storefront hooks
│   │   ├── static/                     # Static files/email templates; inspect asset location
│   │   └── Dockerfile                  # Existing starter; inspect but do not assume it is suitable
│   └── storefront/                     # Next.js storefront
│       ├── src/
│       ├── public/
│       └── .next/standalone/           # Created by production build
├── server-deploy-file/                 # Deployment documentation and files
├── package.json                        # Workspace scripts
└── bun.lock                            # Workspace lockfile
```

Confirm the actual repository structure and scripts before writing Dockerfiles. This document describes the intended structure; the implementation must not invent files or commands that do not exist.

### Relevant project commands to verify

| Purpose | Command from the current project plan |
| --- | --- |
| Build backend, worker and Dashboard | `bun run build:server` |
| Build storefront | `bun run build:storefront` |
| Start Vendure HTTP server | `bun run --filter server start:server` |
| Start Vendure worker | `bun run --filter server start:worker` |
| Start storefront after build | `bun run --filter storefront start` |
| Run backend tests | `bun run --filter server test` |

Verify these scripts against the current root and workspace `package.json` files before using them. Do not use `bun run start` in production if it starts the HTTP server and worker together. The server and worker must be independently monitored and restarted.

---

## 3. Mandatory production-server discovery (before implementation)

The existing production application is already deployed manually. Before creating or changing Docker/CI files, inspect the live VPS without modifying it and record the following. Do not expose secret values in the report.

1. Current application directory, release/source location and Git commit/version if available.
2. PM2 process names, commands, working directories, ports, startup configuration and which process is the Vendure worker. Record the current process state; do not stop anything during discovery.
3. Current Nginx/Caddy virtual hosts, upstreams, domains, TLS configuration and public ports.
4. Existing PostgreSQL container/service name, Docker network, internal port, published port (if any), database name, schema, application database user, persistent volume and backup location. Record identifiers and paths, but never passwords.
5. Exact existing `.env` filenames and paths, the processes that load them, and a **variable-name-only** mapping of which service needs which variables. Do not copy their values into reports.
6. Existing asset upload path or object-storage configuration, volume mounts, ownership and permissions.
7. Current Vendure version, Node/Bun versions, package manager lockfile and production start commands.
8. Current Vendure migration history and actual database schema state.
9. Current job queue and scheduler configuration, and whether a worker is already running.
10. Available CPU, memory and disk space, so container resource limits can be chosen without destabilizing the existing VPS.

Save this inventory in deployment notes without secrets. Do not proceed to a production cutover until all points are understood.

---

## 4. Production configuration and existing environment files

The new Compose services must use the existing application environment files and existing variable names. The implementation must discover their actual paths; do not assume they are named `server.env` or `storefront.env`.

Example only: after discovery, the Compose file may reference the existing files using their real paths:

```yaml
services:
  server:
    env_file:
      - /absolute/path/to/the/existing/server-environment-file

  worker:
    env_file:
      - /absolute/path/to/the/existing/server-environment-file

  storefront:
    env_file:
      - /absolute/path/to/the/existing/storefront-environment-file
```

The paths above are illustrative placeholders, not proposed filenames. Use the real existing paths and only pass each service the variables it already needs. If the same file is currently used by multiple processes, preserve that arrangement unless code inspection proves a safe service-specific mapping is required. Do not edit the source `.env` files to implement the mapping.

### Production safety checks

- Inspect `apps/server/src/vendure-config.ts` and verify that production schema synchronization is disabled (`synchronize: false`). Production schema changes must be handled through reviewed migrations, not automatic synchronization.
- Do not add or require a new `APP_ENV` or other application variable merely because an example deployment file uses it. Determine which existing variable(s) the current code uses to select production behavior. If the current configuration cannot guarantee `synchronize: false` without editing an existing `.env` file, stop and report the exact code/configuration issue before proceeding.
- Verify the actual production `EmailPlugin` configuration. The original deployment review identified `devMode: true`, a local mailbox and localhost URLs as settings to investigate. If they are still present, document the required code/configuration change and agree on the production email provider before enabling transactional email. Do not modify `.env` files or invent email variables.
- Verify the public asset URL prefix and storefront revalidation URL against the existing domains. Preserve their current environment-variable names and values unless the user separately approves a configuration change.
- Verify the existing cookie, session, courier encryption and revalidation secrets remain unchanged.
- Run the Vendure production configuration diagnostic if supported by the installed version. Review warnings; do not treat the diagnostic as a substitute for reviewing email, asset, environment and database configuration.

### Next.js build-time environment values

Next.js `NEXT_PUBLIC_*` variables are commonly embedded into the browser bundle at build time. A storefront image built by GitHub Actions must therefore receive the same current public values that the existing production storefront build uses.

- First inspect the source code and current build process to identify which variables are actually build-time inputs.
- Supply those same values securely to the image build. Do not rename them or change their values.
- Do not copy private environment values into image layers, build logs or public browser code.
- Use BuildKit secrets or protected GitHub Environment secrets for build inputs where appropriate. A secret mount should be temporary and must not remain in the final image.
- Runtime-only values should continue to come from the existing storefront environment file at container start.
- If the current app already has a runtime public-config approach, use it as implemented; do not introduce a different configuration mechanism without approval.

---

## 5. Target infrastructure

Use the existing Ubuntu production VPS and existing data services. The application containers should be isolated from the public internet except through the existing reverse proxy.

```text
Internet
  └── Existing Nginx/Caddy (TLS termination; preserve current domains/certificates)
        ├── Existing storefront domain → new storefront container
        └── Existing API domain        → new Vendure server container
                                             │
                                             ├── Existing PostgreSQL service/database
                                             │   (same database and persistent volume)
                                             │
                                             └── Existing persistent asset storage

                                      Vendure worker container
                                      (private; no public HTTP route)
```

The existing PostgreSQL service must remain outside the new application Compose stack. Connect the application containers to it using its existing Docker network or a safely configured host connection. Do not recreate the database service or volume.

Configure the reverse proxy to forward the required `Host`, `X-Forwarded-For` and `X-Forwarded-Proto` headers. Confirm the existing Vendure trusted-proxy configuration before changing it.

### Persistent asset storage

Preserve the current storage strategy and data location for the first deployment. Do not change from local storage to S3/R2 as part of the deployment automation project unless separately approved. If the current strategy is local storage, bind-mount the existing data directory into the new server container at the exact path Vendure expects. Confirm ownership and write permissions. If the current strategy is object storage, preserve its existing bucket and credentials.

Back up uploaded assets to storage outside the VPS and verify that the backup can be read. A backup stored only on the same VPS disk is not sufficient disaster recovery.

---

## 6. CI/CD design

Use a Docker-based release:

- GitHub Actions installs dependencies using the committed lockfile, runs checks and builds the release images.
- Publish immutable images to a private container registry such as GitHub Container Registry (GHCR).
- Tag production images with the exact Git commit SHA. Do not deploy using a mutable `latest` tag.
- The VPS pulls the exact images and starts them with Docker Compose. It must not run `git pull`, `bun install`, or application builds during normal deployment.
- Build one Vendure image and run it with separate commands for the HTTP server and worker.
- Build a separate Next.js storefront image.
- Use Bun for locked dependency installation/building and a compatible supported Node.js runtime for the production processes, after verifying the project's current runtime requirements.
- Do not use the current `apps/server/Dockerfile` unchanged unless its monorepo build context, dependencies, migrations, static files and runtime commands have been verified. The workspace lockfile and root package file are at the repository root.

### Files to create

Create these files only after completing the production-server discovery and resolving the database/environment/asset requirements:

```text
Dockerfile.server
Dockerfile.storefront
docker-compose.production.yml
.github/workflows/ci.yml
.github/workflows/deploy-production.yml
apps/server/src/run-migrations.ts
deploy/nginx.conf or deploy/Caddyfile  # only if a proxy config is needed; otherwise update existing config carefully
```

Also create a deployment metadata file such as `/opt/my-shop/release.env` for image SHA/tag values only. Do not overwrite or repurpose any existing application `.env` file. The Compose command must explicitly load this deployment metadata file, for example:

```bash
docker compose --env-file /opt/my-shop/release.env -f /opt/my-shop/docker-compose.production.yml ...
```

The actual deployment directory must be chosen after inspecting the existing VPS paths. Do not overwrite the current manual deployment directory during preparation.

### Runtime image contents

| Image | Required runtime contents |
| --- | --- |
| Vendure server/worker | Compiled `apps/server/dist`, production runtime dependencies, required static email/template files, compiled migrations and migration runner |
| Storefront | Next.js standalone output, `public`, and `.next/static` |

Do not copy only `apps/server/dist` to the VPS: Vendure also needs production dependencies, required static files and migrations. Do not copy only `.next/standalone`: Next.js also needs `public` and `.next/static`. User-uploaded assets must remain in persistent storage outside the image.

### Docker Compose services

The new application Compose file should contain only the application services and one-off migration service. It must **not** define or provision PostgreSQL.

| Service | Command | Public access | Environment/data |
| --- | --- | --- | --- |
| `storefront` | Generated Next.js standalone entry point (verify exact path) | Through existing proxy only | Existing storefront environment file; public build values supplied securely at build time if required |
| `server` | `node ./dist/index.js` or the verified compiled entry point | Through existing proxy only | Existing server environment file; existing PostgreSQL network and asset storage |
| `worker` | `node ./dist/index-worker.js` or the verified compiled entry point | No public route | Same existing server environment file and same existing database as server |
| `migrate` | `node ./dist/run-migrations.js` | No public route; one-off only | Same existing server environment file and same existing database as server |

Use one worker replica initially. Do not run the old worker and new worker at the same time during cutover.

### Pull request CI

Every pull request should run in GitHub Actions:

1. Check out the exact commit.
2. Install the locked Bun version and run `bun install --frozen-lockfile`.
3. Run the production configuration diagnostic supported by the installed Vendure version. Verify that production schema synchronization is disabled. Review diagnostic warnings in the workflow summary.
4. Run backend tests using the verified repository script.
5. Run the storefront type check and lint using the verified repository scripts.
6. Build both deployable images. Do not publish or deploy from pull requests.

Do not place production database credentials or private production environment files in pull-request workflows. Only the protected production deployment/build process may access the minimum required protected secrets/build inputs.

### Production CD

After pull-request approval and merge to protected `main`, the deployment workflow should:

1. Build the Vendure and storefront images from the exact commit SHA.
2. Push both images to the private registry using immutable SHA tags.
3. Connect to the VPS using a restricted deployment SSH key.
4. Update only the image SHA/tag values in the new deployment metadata file (for example `/opt/my-shop/release.env`). Do not edit any existing application `.env` file.
5. Pull the exact SHA-tagged images.
6. Confirm that a current, restorable PostgreSQL backup and uploaded-asset backup exist before a release that may run migrations.
7. Run the one-off migration container only when the migration preflight requirements in Section 7 have been satisfied. The first migration run against the existing production database requires explicit review/approval.
8. Start/replace `server`, `worker` and `storefront` with Compose after the safe cutover sequence.
9. Check container health and test the existing public storefront and API URLs through the reverse proxy.
10. Record the deployed Git SHA in the workflow summary and retain the previous image tags for rollback.

Use GitHub Environments with required approval for production. Keep the deploy SSH key and registry credentials restricted to the required repository/environment.

---

## 7. Existing database compatibility and migration procedure

**This section is mandatory because the database is already populated and in production.** Do not assume that the current production schema matches the migrations currently present in the repository.

### 7.1 First-deployment migration preflight

Before running any migration against the existing production database:

1. Identify the exact database currently used by the running manual Vendure application. Compare its connection target with the connection target configured for the new containers. Confirm they resolve to the same existing database, schema and application user.
2. Inspect the current database migration-history table and record which migrations have been applied.
3. Inspect the migration files currently committed in `apps/server/src/migrations/`.
4. Compare the current database schema with the schema expected by the current application code and committed migrations.
5. Determine whether the live application has used TypeORM schema synchronization or manual schema changes. Identify any schema changes that are not represented by committed migrations.
6. Take a full PostgreSQL backup and verify that it can be restored to a separate, disposable database. Do not test restoration over the live database.
7. Restore a copy of production to a staging/disposable database and test the new application and migration procedure against that copy.
8. Review every pending migration for effects on existing products, customers, orders, custom fields, plugin data and other production records.

**Do not run `migrate --run` on the live database during the initial infrastructure cutover until this preflight is complete and the migration plan has been reviewed.** If migration history is missing, inconsistent or does not represent the live schema, stop. Do not fabricate migration history, mark migrations as applied, or run generated migrations blindly. Reconcile the live schema and migration history using a reviewed, tested procedure.

### 7.2 When a database structure change is needed

A migration is normally required for changes to database tables/columns, Vendure custom fields, plugin entities, relations, indexes, constraints, enums or persistent data formats.

1. Make the entity/custom-field change locally.
2. Generate a migration from `apps/server` using the installed Vendure CLI and current config:

   ```bash
   cd apps/server
   ./node_modules/.bin/vendure migrate --generate DescribeTheChange --config src/vendure-config.ts
   ```

3. Inspect the generated migration. Ensure it is safe for existing production data and add any required data backfill deliberately.
4. Test it against a disposable/staging database restored from a current production backup:

   ```bash
   cd apps/server
   ./node_modules/.bin/vendure migrate --run --config src/vendure-config.ts
   ```

5. Commit the reviewed migration with the application code.
6. Before production execution, take a fresh verified backup and obtain the required production approval.
7. Execute the migration once, using the one-off migration container and the existing server environment file.

Do not use `--revert` on production as a routine rollback. Application-image rollback is normally safe only when the new migration is backward compatible. Use expand → migrate/backfill → deploy → contract across separate releases for destructive or compatibility-sensitive changes.

### 7.3 When no database structure change is needed

A normal API/UI/business-logic change that does not change persisted schema/data does not require a database migration. The release can deploy new images while keeping the same database unchanged.

After the existing production migration history has been reconciled and the deployment migration runner is validated, the pipeline may run the one-off migration command on each release; it should report no pending migrations when no schema change exists. For the very first transition from manual deployment, do not enable automatic live migrations until Section 7.1 is complete.

### 7.4 One migration runner only

The deployment must have one authoritative migration execution step. Inspect the current `apps/server/src/index.ts` and Vendure bootstrap behavior to determine whether application startup also runs pending migrations. Do not allow multiple containers or processes to run migrations concurrently. The one-off migration container should complete successfully before the new server starts. If startup migration behavior remains enabled, ensure it cannot race with the deployment migration step or another server replica.

### 7.5 Manual emergency migration

Use only from a controlled release checkout/container, after a verified backup and confirmation that the environment resolves to the intended existing production database:

```bash
cd apps/server
./node_modules/.bin/vendure migrate --run --config src/vendure-config.ts
```

Never use `synchronize: true` against production. Never run database reset, drop, truncate, seed or initialization commands against the existing production database as part of deployment.

---

## 8. Worker operation

The worker uses the same Vendure configuration, existing database and plugin environment as the server. The worker must be deployed as a separate process and must not receive public HTTP traffic.

During implementation, inspect the installed Vendure version and worker bootstrap APIs. If the supported built-in worker health server is available, expose its health endpoint only on a private container port such as `3020`. Configure an internal Docker health check against the verified endpoint; do not route or publicly expose this port.

Use a restart policy such as `unless-stopped`. Monitor the worker separately and alert on unhealthy/stopped state and repeated restarts. Queue-depth/error-log alerts can be added when a monitoring service is selected.

Useful operational commands:

```bash
docker compose --env-file /opt/my-shop/release.env -f /opt/my-shop/docker-compose.production.yml ps
docker compose --env-file /opt/my-shop/release.env -f /opt/my-shop/docker-compose.production.yml logs --tail=200 worker
docker compose --env-file /opt/my-shop/release.env -f /opt/my-shop/docker-compose.production.yml restart worker
```

Use the actual deployment paths discovered during server inventory. Never run two workers accidentally during a manual release or cutover. Multiple workers can be introduced later only after queue behavior, job idempotency and resource limits have been tested.

---

## 9. First migration from manual deployment to Docker

This is the first production release procedure. It must preserve the current database and existing environment files.

### Phase A: Read-only discovery and backup

- [ ] Inspect the current PM2 processes and their commands, ports and working directories.
- [ ] Inspect current Nginx/Caddy configuration and record the existing public URLs/upstreams.
- [ ] Identify the exact existing PostgreSQL container/service, network, database, volume and backup process.
- [ ] Identify every existing `.env` file and how each current process loads it. Record variable names only; do not print secret values.
- [ ] Confirm that all existing `.env` files will remain unchanged and will be referenced from their current paths.
- [ ] Locate the existing uploaded assets and any other persistent files.
- [ ] Take and verify a PostgreSQL backup and uploaded-asset backup. Test database restore only into a separate disposable database.
- [ ] Complete the migration-history/schema preflight in Section 7.1.

### Phase B: Build and staging test

- [ ] Create the Dockerfiles and Compose file without adding a PostgreSQL service.
- [ ] Ensure Compose references the existing application environment files without modifying them.
- [ ] Ensure the new containers can reach the existing PostgreSQL service over the correct network.
- [ ] Ensure the existing uploaded assets are mounted or otherwise accessible at the expected path.
- [ ] Build and publish SHA-tagged images from GitHub Actions.
- [ ] Test the images against a separate staging database restored from production backup, not against the live production database.
- [ ] Test login, checkout, product/customer/order reads, Dashboard, assets, email, storefront revalidation, delivery/courier flows and worker jobs.
- [ ] Confirm that the production configuration disables automatic schema synchronization.

### Phase C: Controlled production cutover

- [ ] Announce/enable a suitable maintenance window or maintenance mode to avoid new writes during the cutover.
- [ ] Take a fresh verified backup of the existing production database and uploaded assets.
- [ ] Pull the approved SHA-tagged images to the VPS.
- [ ] Stop the old PM2 worker before starting the new worker. Ensure only one worker is processing the existing job queue.
- [ ] Stop/drain the old application processes at the agreed cutover point so old and new application versions do not concurrently write during a schema-changing release.
- [ ] If a migration is needed, run the reviewed one-off migration container only after the preflight and backup requirements are satisfied. If no migration is needed, do not change the database schema.
- [ ] Start the new Vendure server and verify it connects to the same existing database.
- [ ] Start exactly one new Vendure worker.
- [ ] Start the new storefront.
- [ ] Update the existing reverse-proxy upstreams to the new containers and reload the proxy after configuration validation.
- [ ] Verify the existing public storefront, API, Admin Dashboard, login, checkout, assets and background jobs.
- [ ] Keep the old PM2 deployment files and old release available but stopped until the new deployment is confirmed stable. Do not delete the old app directory during the first release.

Do not test a second application version against the live database if it could run incompatible migrations or write incompatible data. Use the restored staging database for full testing. During production cutover, avoid running old and new workers simultaneously.

### Phase D: Enable ongoing automated deployment

- [ ] Protect `main` and require CI checks.
- [ ] Configure the production GitHub Environment with approval and restricted secrets.
- [ ] Confirm that the deployment workflow only updates the new release metadata/image tags and does not edit existing application `.env` files.
- [ ] Confirm the pipeline keeps the same PostgreSQL database, environment file paths/contents, asset storage and public domains on every release.
- [ ] Confirm rollback instructions and the previous image SHA are available.

---

## 10. Rollback and recovery

- If deployment fails before a migration runs, restore the previous image SHA and previous Compose release configuration.
- If deployment fails after a migration runs, do not automatically restore the old application image until migration compatibility is understood.
- A database restore must only be performed from a verified backup and only after understanding the impact. Restoring a backup discards database writes made after that backup.
- Never delete or recreate the existing PostgreSQL volume as a rollback action.
- Keep the old PM2 application and its configuration available but stopped until the Docker deployment has been verified.
- Keep the previous images and deployment metadata so the previous application version can be redeployed.
- Preserve the existing `.env` files and their secret values during rollback as well as deployment.
- Document the exact cutover and rollback commands using the actual paths, PM2 process names, Compose project name, container names, proxy upstreams and environment-file paths discovered on the VPS.

---

## 11. Final acceptance criteria

The deployment is complete only when all of the following are true:

- [ ] GitHub Actions builds and publishes immutable SHA-tagged images.
- [ ] The VPS deploys those images without cloning the repository or building the application.
- [ ] The new Vendure server connects to the **same existing production PostgreSQL database** used by the previous manual deployment.
- [ ] No PostgreSQL database/container/volume has been recreated, reset, replaced or initialized by the new application Compose stack.
- [ ] Every existing application `.env` file remains unchanged, including its filename, path, variable names and values.
- [ ] Existing secret values are preserved.
- [ ] Existing uploaded assets remain available and persistent.
- [ ] Existing public domains and TLS configuration continue to work.
- [ ] The server and worker run as separate processes; exactly one worker is active.
- [ ] Production schema synchronization is disabled.
- [ ] Existing migration history and schema compatibility have been verified; migrations are run only through the reviewed procedure.
- [ ] Health checks, logs, backups and rollback have been tested.
- [ ] The old manual deployment remains available for rollback until the new deployment has been confirmed stable.

**Final rule:** This project changes the application delivery mechanism from manual deployment to automated Docker-based deployment. It must not silently change the existing production database, existing application `.env` files, their variables or values, stored data, uploaded assets, or public URLs.
