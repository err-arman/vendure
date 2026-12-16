# Rollback

What the implementation actually does, and what it does not. Everything below
was read from `deploy/vps-deploy.sh`; no rollback capability is assumed beyond
that code.

Command labels: **[VPS deploy user]** runs as `user-east-bengal`; **[GitHub]**
is the GitHub UI.

---

## 1. The short version

| Situation | Automatic rollback? | What to do |
|---|---|---|
| Failure **before** the old services are stopped (config, env access, image pull, migration preflight, missing approvals) | Not needed — nothing changed | Fix the cause and re-run |
| Failure **after** stopping services, **no migration ran** | **Yes** | Nothing, the script restores the previous release |
| Migration **failed** | **No** | Manual recovery; the database may be partially migrated |
| Migration succeeded, new release then failed | **No** | Manual recovery; check backward compatibility first |
| Release is healthy but wrong | **No** | Re-deploy the previous commit (§5) |

---

## 2. When rollback is armed

`vps-deploy.sh` runs with `set -Eeuo pipefail` and an `ERR` trap:

```bash
DEPLOYMENT_CHANGED_SERVICES=false
...
if [ "$MIGRATION_ATTEMPTED" = false ]; then
  DEPLOYMENT_CHANGED_SERVICES=true
fi
```

`DEPLOYMENT_CHANGED_SERVICES` becomes `true` only immediately before the old
services are stopped, and only when no migration is going to run. The trap then
calls `rollback_without_migration` when:

```bash
[ "$ROLLBACK_IN_PROGRESS" = false ] && [ "$MIGRATION_ATTEMPTED" = false ] && [ "$DEPLOYMENT_CHANGED_SERVICES" = true ]
```

There are also three explicit rollback call sites, all guarded by the same
"no migration ran" rule:

1. required ports still in use after stopping the old services;
2. `server` failed to start or failed to become healthy;
3. `worker` or `storefront` failed the same way.

Everything before that point — root refusal, Docker access, deploy-directory
ownership, env-file readability, static directory, AppArmor prerequisites,
lock, release-file parsing, GHCR login, image pull, `image inspect`, the
read-only migration preflight, and the approval gates — exits **without**
touching a running service. That is why a rejected release leaves production
untouched.

---

## 3. Rollback of a normal deploy (containers already existed)

```bash
rollback_without_migration() {
  ROLLBACK_IN_PROGRESS=true
  log "Deployment failed before any migration ran; restoring previous release"
  ...
  restore_previous_release_file
  dc "$RELEASE_FILE" up -d --force-recreate --no-deps server || true
  wait_for_healthy server || true
  dc "$RELEASE_FILE" up -d --force-recreate --no-deps worker || true
  wait_for_healthy worker || true
  dc "$RELEASE_FILE" up -d --force-recreate --no-deps storefront || true
  wait_for_healthy storefront || true
}
```

In order:

1. `release.env` is restored from `release.env.previous`.
2. `server`, then `worker`, then `storefront` are recreated from the previous
   image tags with `--force-recreate --no-deps`.
3. Health is awaited for each, but every command ends in `|| true`, so a
   rollback that itself fails does **not** change the job's failure message and
   does **not** stop the remaining steps.

What this means in practice:

- The previous images must still exist locally. They do unless someone ran
  `docker image prune` since the last deploy.
- The rollback does not re-run the migration preflight or the env-file hash
  check. It is a best-effort restore, not a second deployment.
- The deployment still fails, with the original error message, after the
  rollback attempt.

---

## 4. Rollback of the first cutover

On the first cutover there is no `release.env.previous`, because no container
release existed before. The script therefore takes the other branch:

```bash
dc "$RELEASE_FILE" down --remove-orphans >/dev/null 2>&1 || true
restore_previous_release_file
if [ "$OLD_SYSTEMD_ACTIVE" = true ]; then
  start_old_systemd_units
fi
```

In order:

1. The new Compose project's containers are removed (`down --remove-orphans`).
2. `release.env` is deleted (there was no previous release file to restore).
3. If the three legacy systemd units were active when the script started, they
   are started again, in order worker → server → storefront, with
   `|| true` on each.

Limits:

- The legacy units are restarted only if `OLD_SYSTEMD_ACTIVE` was `true` at the
  start of the run. If someone had already stopped them manually, the rollback
  leaves the application down and the error message says so.
- `down --remove-orphans` removes containers of the `east-bengal-coffee` project
  only. Unrelated containers are never touched.
- The new release's AppArmor profiles stay loaded. That is harmless; they are
  unused once the containers are gone.
- `release.env.new` is not deleted. The next deploy overwrites it.

---

## 5. Manual rollback to a previous release

There is **no** built-in "roll back one release" command. Two supported ways
exist.

### 5.1 Re-deploy the previous commit (recommended)

**[GitHub]** Actions → **Deploy production** → select the earlier successful run
for the commit you want → **Re-run all jobs**.

- It rebuilds from that exact commit and deploys it through the normal gates.
- Because containers already exist, the first-cutover gate does not apply.
- Pending migrations are evaluated against the *older* source tree. If the newer
  release already applied migrations that the older tree does not contain, the
  preflight exits `1` (`recorded migrations missing from this release`) and
  refuses to deploy. That refusal is correct — see §7.

### 5.2 Use `release.env.previous` on the VPS

Only valid when no migration has run and the previous images are still present
locally. **[VPS deploy user]**:

```bash
cd /var/www/east-bengal-coffee

# keep the failed release metadata for diagnosis
cp -p release.env "release.env.failed-$(date -u +%Y%m%dT%H%M%SZ)"

# activate the previous release
cp -p release.env.previous release.env

docker compose -p east-bengal-coffee -f compose.production.yml \
  --env-file release.env up -d --force-recreate --no-deps server
docker compose -p east-bengal-coffee -f compose.production.yml \
  --env-file release.env up -d --force-recreate --no-deps worker
docker compose -p east-bengal-coffee -f compose.production.yml \
  --env-file release.env up -d --force-recreate --no-deps storefront
```

Then verify:

```bash
docker compose -p east-bengal-coffee -f compose.production.yml --env-file release.env ps
docker inspect --format '{{.State.Health.Status}}' east-bengal-coffee-server-1
curl -fsS http://127.0.0.1:3000/shop-api -H 'content-type: application/json' \
  -d '{"query":"{ activeChannel { id } }"}'
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3005/
curl -fsS http://127.0.0.1:3020/health
```

Caveats:

- This bypasses the migration preflight, the env-file hash check and the
  single-container-per-service check. It is a manual operation, not a deploy.
- The Compose defaults for `SERVER_ENV_FILE`, `STOREFRONT_ENV_FILE` and
  `SERVER_STATIC_DIR` match what the script uses, so a plain `docker compose`
  invocation is valid. Do not add `--profile migrate` here.
- The next automated deploy will read this `release.env` as the previous
  release, so the manual choice becomes the new baseline.

---

## 6. What rollback never restores

- **The database.** No rollback path touches PostgreSQL. A migration is never
  reversed automatically.
- **The static directory.** Uploaded assets and mail written during the failed
  release stay. Restore from your static backup if that matters.
- **The environment files.** They are hashed and never written, so there is
  nothing to restore.
- **The reverse proxy / TLS.** The script does not touch them.
- **The legacy release directory.** Never modified, so nothing to roll back.
- **More than one release.** `release.env.previous` holds exactly one previous
  release and is overwritten on every deploy.

---

## 7. After a migration

If `MIGRATION_ATTEMPTED=true`, every automatic rollback is disabled by design.
The script stops the services, runs the migration container, and then:

| Outcome | Behaviour |
|---|---|
| Migration fails | `Migration failed. Old services were stopped and will not be restarted automatically because the database may be partially migrated.` Exit 1. |
| Migration succeeds, `server` fails | `New server failed to start after migration. Old application was not restarted automatically.` Exit 1. |
| Migration succeeds, `worker`/`storefront` fails | Same message for that service. Exit 1. |
| Ports still in use | `... database migration already ran.` Exit 1. |

Recovery is a human decision, in this order:

1. Read the full deploy log and the migration output.
2. Inspect the database state (`migrations` table, affected tables) without
   writing to it.
3. Decide whether the previous application version is compatible with the
   migrated schema.
   - If yes, start the previous release (§5.1 or §5.2).
   - If no, restore the verified PostgreSQL backup and the static-asset backup,
     then deploy the previous release. Restoring a backup discards every write
     made after it — treat that as a data-loss decision, not a routine step.
4. Never delete or recreate the PostgreSQL cluster or its data directory as a
   recovery action.

The preflight protects you before this point: pending migrations require
`ALLOW_MIGRATIONS=true`, `APPROVED_MIGRATION_SHA=<sha>` and
`BACKUP_VERIFIED_SHA=<sha>`, and an inconsistent migration history exits `1`
before any service is stopped.

---

## 8. Rollback checklist

- [ ] Identify whether a migration ran (search the log for `Migrations completed`
      or `Migration failed`).
- [ ] If no migration ran: confirm the script's rollback restored
      `release.env` and all three services are healthy.
- [ ] If a migration ran: do not restart anything until the schema/version
      compatibility question is answered.
- [ ] Confirm the reverse proxy still points at ports 3000 and 3005 (unchanged
      by this pipeline).
- [ ] Confirm both env files still match the recorded SHA-256 values.
- [ ] Confirm the legacy systemd units are either fully stopped (Docker is
      live) or fully started (cutover was rolled back) — never a mix.
- [ ] Record the incident, the release SHAs involved, and whether a backup
      restore was required.
