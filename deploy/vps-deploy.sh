#!/usr/bin/env bash
# Production deploy script for the east-bengal-coffee VPS.
#
# Copied to the deploy directory and executed over SSH by the
# deploy-production GitHub Actions workflow. It never edits application env
# files, PostgreSQL, reverse-proxy config, or old systemd unit files. The VPS
# pulls immutable images; it never builds or clones application code.
#
# Deployment metadata lives in DEPLOY_DIR (/var/www/east-bengal-coffee).
#
# Runtime configuration comes from /etc/eastbengal-server.env and
# /etc/eastbengal-storefront.env. Both are mounted read-only and are hashed
# before and after the deploy; a change fails the deployment.
#
# TEMPORARY: the server and worker share the existing writable static
# directory /var/www/east-bengal/last_attempt/server/static (uploads, preview
# cache and email output). That mount is intentionally read-write, so this
# script does write into that directory tree. The rest of last_attempt is not
# touched. See docs/deployment/README.md "Known limitations".

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DEPLOY_DIR="${DEPLOY_DIR:-/var/www/east-bengal-coffee}"
COMPOSE_FILE="${COMPOSE_FILE:-$DEPLOY_DIR/compose.production.yml}"
RELEASE_FILE="${RELEASE_FILE:-$DEPLOY_DIR/release.env}"
INCOMING_RELEASE_FILE="${INCOMING_RELEASE_FILE:-$DEPLOY_DIR/release.env.new}"
SERVER_APPARMOR_FILE="${SERVER_APPARMOR_FILE:-$DEPLOY_DIR/server.apparmor}"
STOREFRONT_APPARMOR_FILE="${STOREFRONT_APPARMOR_FILE:-$DEPLOY_DIR/storefront.apparmor}"

export SERVER_ENV_FILE="${SERVER_ENV_FILE:-/etc/eastbengal-server.env}"
export STOREFRONT_ENV_FILE="${STOREFRONT_ENV_FILE:-/etc/eastbengal-storefront.env}"
export SERVER_STATIC_DIR="${SERVER_STATIC_DIR:-/var/www/east-bengal/last_attempt/server/static}"
export SERVER_APPARMOR_PROFILE="${SERVER_APPARMOR_PROFILE:-eastbengal-server-container}"
export STOREFRONT_APPARMOR_PROFILE="${STOREFRONT_APPARMOR_PROFILE:-eastbengal-storefront-container}"
export SERVER_PORT="${SERVER_PORT:-3000}"
export STOREFRONT_PORT="${STOREFRONT_PORT:-3005}"
export STOREFRONT_HOSTNAME="${STOREFRONT_HOSTNAME:-0.0.0.0}"
export WORKER_HEALTH_PORT="${WORKER_HEALTH_PORT:-3020}"
export PROJECT_NAME="${PROJECT_NAME:-east-bengal-coffee}"

# Resolve privileged binaries to absolute paths so the pinned sudoers rules
# match deterministically regardless of the caller's PATH.
SYSTEMCTL_BIN="$(command -v systemctl || true)"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-/usr/bin/systemctl}"
APPARMOR_PARSER_BIN="$(command -v apparmor_parser || true)"
APPARMOR_PARSER_BIN="${APPARMOR_PARSER_BIN:-/usr/sbin/apparmor_parser}"

ALLOW_MIGRATIONS="${ALLOW_MIGRATIONS:-false}"
APPROVED_MIGRATION_SHA="${APPROVED_MIGRATION_SHA:-}"
ALLOW_FIRST_CUTOVER="${ALLOW_FIRST_CUTOVER:-false}"
APPROVED_FIRST_CUTOVER_SHA="${APPROVED_FIRST_CUTOVER_SHA:-}"
BACKUP_VERIFIED_SHA="${BACKUP_VERIFIED_SHA:-}"
PULL_IMAGES="${PULL_IMAGES:-true}"
GHCR_CREDENTIALS_FILE="${GHCR_CREDENTIALS_FILE:-}"
GHCR_CREDENTIALS_STDIN="${GHCR_CREDENTIALS_STDIN:-false}"
WAIT_TIMEOUT="${WAIT_TIMEOUT:-180}"
DEPLOYMENT_CHANGED_SERVICES=false
ROLLBACK_IN_PROGRESS=false

SYSTEMD_UNITS=(
  deployguard-eastbengal-worker.service
  deployguard-eastbengal-server.service
  deployguard-storefront.service
)

DOCKER_CONFIG_TMP=""
COMPOSE_ENV_FILE=""
COMPOSE_ENV_OVERRIDE_FILE=""
cleanup() {
  if [ -n "$DOCKER_CONFIG_TMP" ]; then
    rm -rf "$DOCKER_CONFIG_TMP"
  fi
  if [ -n "$COMPOSE_ENV_FILE" ]; then
    rm -f "$COMPOSE_ENV_FILE"
  fi
  if [ -n "$COMPOSE_ENV_OVERRIDE_FILE" ]; then
    rm -f "$COMPOSE_ENV_OVERRIDE_FILE"
  fi
}
trap cleanup EXIT INT TERM HUP

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

# This script runs as the dedicated deployment user over SSH. Running it as
# root would bypass the least-privilege design (no root SSH login, pinned sudo
# rules) and is refused outright.
if [ "$(id -u)" -eq 0 ]; then
  fail "Refusing to run as root. Run as the dedicated deployment user (for example user-east-bengal) with the documented sudo rules."
fi

log "Deployment user: $(id -un) (uid $(id -u))"

run_privileged() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo -n "$@"
  else
    fail "Privilege escalation is required to run: $*"
  fi
}

file_sha256() {
  local file="$1"
  # Preflight requires these files to be readable by the deployment user, so
  # hashing never needs privilege escalation.
  [ -r "$file" ] || fail "Cannot read $file as $(id -un); the deployment user needs read access to hash and mount it."
  sha256sum "$file" | awk '{print $1}'
}

require_readable_file() {
  local file="$1"
  local label="$2"
  [ -e "$file" ] || fail "$label does not exist: $file"
  [ -s "$file" ] || fail "$label is empty: $file"
  if [ ! -r "$file" ]; then
    fail "$label is not readable by $(id -un): $file. Docker Compose reads env_file on the client, so grant read access, e.g. setfacl -m u:$(id -un):r -- '$file'"
  fi
}

# Docker access is granted through the `docker` group, which is equivalent to
# root on the host. Set DEPLOY_USE_SUDO_DOCKER=true only if you deliberately
# chose a sudo-based Docker grant instead of the docker group.
USE_SUDO_DOCKER="${DEPLOY_USE_SUDO_DOCKER:-false}"
if [ "$USE_SUDO_DOCKER" != "true" ]; then
  if ! docker info >/dev/null 2>&1; then
    fail "Docker is not accessible for user $(id -un). Add the user to the docker group (see docs/deployment/VPS-DEPLOY-USER.md) or set DEPLOY_USE_SUDO_DOCKER=true with a documented sudo grant."
  fi
elif ! sudo -n docker info >/dev/null 2>&1; then
  fail "DEPLOY_USE_SUDO_DOCKER=true but 'sudo -n docker info' failed. Check the sudoers rule for the docker binary."
fi

run_docker() {
  if [ "$USE_SUDO_DOCKER" = true ]; then
    if [ -n "${DOCKER_CONFIG:-}" ]; then
      sudo -n docker --config "$DOCKER_CONFIG" "$@"
    else
      sudo -n docker "$@"
    fi
  else
    docker "$@"
  fi
}

write_compose_env_file() {
  local file="$1"
  local apparmor_profile="${2:-$SERVER_APPARMOR_PROFILE}"
  (
    umask 077
    {
      printf 'SERVER_ENV_FILE=%s\n' "$SERVER_ENV_FILE"
      printf 'STOREFRONT_ENV_FILE=%s\n' "$STOREFRONT_ENV_FILE"
      printf 'SERVER_STATIC_DIR=%s\n' "$SERVER_STATIC_DIR"
      printf 'SERVER_APPARMOR_PROFILE=%s\n' "$apparmor_profile"
      printf 'STOREFRONT_APPARMOR_PROFILE=%s\n' "$STOREFRONT_APPARMOR_PROFILE"
      printf 'SERVER_PORT=%s\n' "$SERVER_PORT"
      printf 'STOREFRONT_PORT=%s\n' "$STOREFRONT_PORT"
      printf 'STOREFRONT_HOSTNAME=%s\n' "$STOREFRONT_HOSTNAME"
      printf 'WORKER_HEALTH_PORT=%s\n' "$WORKER_HEALTH_PORT"
    } > "$file"
  )
  chmod 600 "$file"
}

dc() {
  local env_file="$1"
  shift
  local -a override_args=()
  if [ -n "${COMPOSE_ENV_OVERRIDE_FILE:-}" ]; then
    override_args+=(--env-file "$COMPOSE_ENV_OVERRIDE_FILE")
  fi
  run_docker compose \
    -p "$PROJECT_NAME" \
    -f "$COMPOSE_FILE" \
    --env-file "$env_file" \
    --env-file "$COMPOSE_ENV_FILE" \
    "${override_args[@]}" \
    "$@"
}

stop_existing_services() {
  log "Stopping container services (worker, server, storefront)"
  dc "$RELEASE_FILE" stop -t 30 worker
  dc "$RELEASE_FILE" stop -t 30 server
  dc "$RELEASE_FILE" stop -t 30 storefront
}

parse_release_file() {
  local file="$1"
  RELEASE_SHA=""
  SERVER_IMAGE=""
  STOREFRONT_IMAGE=""

  [ -f "$file" ] || fail "Release file not found: $file"
  while IFS='=' read -r key value || [ -n "${key:-}" ]; do
    case "$key" in
      RELEASE_SHA) RELEASE_SHA="$value" ;;
      SERVER_IMAGE) SERVER_IMAGE="$value" ;;
      STOREFRONT_IMAGE) STOREFRONT_IMAGE="$value" ;;
      "") ;;
      *) fail "Unexpected key '$key' in release file $file" ;;
    esac
  done < "$file"

  [[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || fail "Invalid or missing RELEASE_SHA in $file"
  [[ "$SERVER_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+:${RELEASE_SHA}$ ]] || fail "Invalid SERVER_IMAGE in $file"
  [[ "$STOREFRONT_IMAGE" =~ ^ghcr\.io/[a-z0-9._/-]+:${RELEASE_SHA}$ ]] || fail "Invalid STOREFRONT_IMAGE in $file"
}

systemd_unit_active() {
  local unit="$1"
  [ -n "$SYSTEMCTL_BIN" ] || return 1
  "$SYSTEMCTL_BIN" is-active --quiet "$unit" 2>/dev/null
}

any_old_systemd_active() {
  local unit
  for unit in "${SYSTEMD_UNITS[@]}"; do
    if systemd_unit_active "$unit"; then
      return 0
    fi
  done
  return 1
}

stop_old_systemd_units() {
  local unit
  for unit in "${SYSTEMD_UNITS[@]}"; do
    if systemd_unit_active "$unit"; then
      log "Stopping old systemd unit: $unit"
      run_privileged "$SYSTEMCTL_BIN" stop "$unit"
    fi
  done
}

start_old_systemd_units() {
  local unit
  for unit in "${SYSTEMD_UNITS[@]}"; do
    if [ -n "$SYSTEMCTL_BIN" ]; then
      log "Starting old systemd unit: $unit"
      run_privileged "$SYSTEMCTL_BIN" start "$unit" || true
    fi
  done
}

project_has_containers() {
  local ids
  ids="$(run_docker ps -aq --filter "label=com.docker.compose.project=$PROJECT_NAME" 2>/dev/null || true)"
  [ -n "$ids" ]
}

wait_for_port_free() {
  local port="$1"
  local deadline=$((SECONDS + 30))
  command -v ss >/dev/null 2>&1 || return 0
  while [ "$SECONDS" -lt "$deadline" ]; do
    if ! ss -ltn 2>/dev/null | awk 'NR > 1 { print $4 }' | grep -qE "[:.]${port}$"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

wait_for_healthy() {
  local service="$1"
  local deadline=$((SECONDS + WAIT_TIMEOUT))
  while [ "$SECONDS" -lt "$deadline" ]; do
    local cid status
    cid="$(dc "$RELEASE_FILE" ps -aq "$service" 2>/dev/null | head -n 1 || true)"
    if [ -n "$cid" ]; then
      status="$(run_docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo unknown)"
      case "$status" in
        healthy)
          log "Service $service is healthy"
          return 0
          ;;
        unhealthy|exited|dead)
          printf 'Service %s reported state: %s\n' "$service" "$status" >&2
          dc "$RELEASE_FILE" logs --tail=100 "$service" >&2 || true
          return 1
          ;;
      esac
    fi
    sleep 3
  done
  printf 'Timed out waiting for service %s to become healthy\n' "$service" >&2
  dc "$RELEASE_FILE" ps >&2 || true
  dc "$RELEASE_FILE" logs --tail=100 "$service" >&2 || true
  return 1
}

validate_apparmor_prerequisites() {
  if [ "$SERVER_APPARMOR_PROFILE" != "docker-default" ] || [ "$STOREFRONT_APPARMOR_PROFILE" != "docker-default" ]; then
    command -v apparmor_parser >/dev/null 2>&1 || fail "apparmor_parser is not installed (expected at /usr/sbin/apparmor_parser)"
  fi
  if [ "$SERVER_APPARMOR_PROFILE" != "docker-default" ]; then
    [ -f "$SERVER_APPARMOR_FILE" ] || fail "AppArmor profile file not found: $SERVER_APPARMOR_FILE"
  fi
  if [ "$STOREFRONT_APPARMOR_PROFILE" != "docker-default" ]; then
    [ -f "$STOREFRONT_APPARMOR_FILE" ] || fail "AppArmor profile file not found: $STOREFRONT_APPARMOR_FILE"
  fi
}

load_apparmor_profiles() {
  if [ "$SERVER_APPARMOR_PROFILE" != "docker-default" ]; then
    log "Loading AppArmor profile: $SERVER_APPARMOR_PROFILE"
    run_privileged "$APPARMOR_PARSER_BIN" -r "$SERVER_APPARMOR_FILE"
  fi
  if [ "$STOREFRONT_APPARMOR_PROFILE" != "docker-default" ]; then
    log "Loading AppArmor profile: $STOREFRONT_APPARMOR_PROFILE"
    run_privileged "$APPARMOR_PARSER_BIN" -r "$STOREFRONT_APPARMOR_FILE"
  fi
}

# --- Preconditions ---------------------------------------------------------

# The previous production release directory is preserved untouched. Refuse to
# use it (or anything inside it) as the deployment directory so no compose
# file, release metadata, or lock file can ever land there.
PRESERVED_PRODUCTION_DIR="${PRESERVED_PRODUCTION_DIR:-/var/www/east-bengal/last_attempt}"
case "$DEPLOY_DIR" in
  /*) ;;
  *) fail "DEPLOY_DIR must be an absolute path: $DEPLOY_DIR" ;;
esac
case "$DEPLOY_DIR/" in
  "$PRESERVED_PRODUCTION_DIR"/*)
    fail "DEPLOY_DIR must not be the preserved production directory or inside it: $DEPLOY_DIR"
    ;;
esac

[ -f "$COMPOSE_FILE" ] || fail "Compose file not found: $COMPOSE_FILE"
[ -f "$INCOMING_RELEASE_FILE" ] || fail "Incoming release file not found: $INCOMING_RELEASE_FILE"

[ -d "$DEPLOY_DIR" ] || fail "Deploy directory not found: $DEPLOY_DIR (create it once, owned by $(id -un):$(id -ng))"
DEPLOY_DIR_OWNER="$(stat -c '%U:%G' "$DEPLOY_DIR" 2>/dev/null || echo unknown)"
DEPLOY_DIR_EXPECTED_OWNER="$(id -un):$(id -ng)"
log "Deploy directory: $DEPLOY_DIR (owner $DEPLOY_DIR_OWNER, expected $DEPLOY_DIR_EXPECTED_OWNER)"
if [ "$DEPLOY_DIR_OWNER" != "$DEPLOY_DIR_EXPECTED_OWNER" ] && [ "${ALLOW_DEPLOY_DIR_OWNER_MISMATCH:-false}" != "true" ]; then
  fail "Deploy directory must be owned by $DEPLOY_DIR_EXPECTED_OWNER, found $DEPLOY_DIR_OWNER. Run: sudo chown $DEPLOY_DIR_EXPECTED_OWNER '$DEPLOY_DIR' (set ALLOW_DEPLOY_DIR_OWNER_MISMATCH=true to override)."
fi
[ -w "$DEPLOY_DIR" ] || fail "Deploy directory is not writable by $(id -un): $DEPLOY_DIR"

require_readable_file "$SERVER_ENV_FILE" "Existing server env file"
require_readable_file "$STOREFRONT_ENV_FILE" "Existing storefront env file"

if [ ! -d "$SERVER_STATIC_DIR" ]; then
  if [ -e "$SERVER_STATIC_DIR" ]; then
    fail "Static path exists but is not a directory: $SERVER_STATIC_DIR"
  fi
  fail "Existing static directory not found: $SERVER_STATIC_DIR. The deployment user needs search (x) permission on every parent directory, e.g. setfacl -m u:$(id -un):x /var/www/east-bengal/last_attempt"
fi

validate_apparmor_prerequisites

LOCK_FILE="$DEPLOY_DIR/.deploy.lock"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE" || fail "Cannot open deployment lock: $LOCK_FILE"
  flock -n 9 || fail "Another deployment is already running for $DEPLOY_DIR"
fi

parse_release_file "$INCOMING_RELEASE_FILE"
NEW_RELEASE_SHA="$RELEASE_SHA"

COMPOSE_ENV_FILE="$(mktemp "${TMPDIR:-/tmp}/eastbengal-compose-env.XXXXXX")"
write_compose_env_file "$COMPOSE_ENV_FILE"

SERVER_ENV_HASH_BEFORE="$(file_sha256 "$SERVER_ENV_FILE")"
STOREFRONT_ENV_HASH_BEFORE="$(file_sha256 "$STOREFRONT_ENV_FILE")"

HAS_EXISTING_CONTAINERS=false
if project_has_containers; then
  HAS_EXISTING_CONTAINERS=true
fi

OLD_SYSTEMD_ACTIVE=false
if any_old_systemd_active; then
  OLD_SYSTEMD_ACTIVE=true
fi

if [ "$OLD_SYSTEMD_ACTIVE" = true ] && [ "$HAS_EXISTING_CONTAINERS" = true ]; then
  fail "Both old DeployGuard systemd services and project containers are active. Refusing to change anything."
fi

FIRST_CUTOVER=false
if [ "$HAS_EXISTING_CONTAINERS" = false ]; then
  FIRST_CUTOVER=true
  if [ "$ALLOW_FIRST_CUTOVER" != "true" ]; then
    fail "No existing containers found. First Docker cutover requires ALLOW_FIRST_CUTOVER=true after staging and backups are approved."
  fi
  if [ "$APPROVED_FIRST_CUTOVER_SHA" != "$NEW_RELEASE_SHA" ]; then
    fail "APPROVED_FIRST_CUTOVER_SHA must exactly match the release SHA $NEW_RELEASE_SHA."
  fi
  if [ "$BACKUP_VERIFIED_SHA" != "$NEW_RELEASE_SHA" ]; then
    fail "First cutover requires BACKUP_VERIFIED_SHA=$NEW_RELEASE_SHA after fresh PostgreSQL and static-asset backups are verified."
  fi
else
  parse_release_file "$RELEASE_FILE"
  PREVIOUS_RELEASE_SHA="$RELEASE_SHA"
fi

# --- Authenticate and pull the exact immutable images ---------------------

GHCR_LOGIN_USERNAME=""
GHCR_LOGIN_TOKEN=""
if [ "$GHCR_CREDENTIALS_STDIN" = true ]; then
  IFS= read -r GHCR_LOGIN_USERNAME || fail "Failed to read GHCR username from stdin."
  IFS= read -r GHCR_LOGIN_TOKEN || fail "Failed to read GHCR token from stdin."
  GHCR_LOGIN_USERNAME="${GHCR_LOGIN_USERNAME%$'\r'}"
  GHCR_LOGIN_TOKEN="${GHCR_LOGIN_TOKEN%$'\r'}"
  [ -n "$GHCR_LOGIN_USERNAME" ] && [ -n "$GHCR_LOGIN_TOKEN" ] || fail "GHCR stdin must contain username and token lines."
fi
if [ -n "$GHCR_CREDENTIALS_FILE" ]; then
  [ -r "$GHCR_CREDENTIALS_FILE" ] || fail "GHCR credentials file is not readable: $GHCR_CREDENTIALS_FILE"
  GHCR_LOGIN_USERNAME="$(sed -n '1p' "$GHCR_CREDENTIALS_FILE" | tr -d '\r')"
  GHCR_LOGIN_TOKEN="$(sed -n '2p' "$GHCR_CREDENTIALS_FILE" | tr -d '\r')"
  [ -n "$GHCR_LOGIN_USERNAME" ] && [ -n "$GHCR_LOGIN_TOKEN" ] || fail "GHCR credentials file must contain username and token lines."
fi
if [ -n "$GHCR_LOGIN_TOKEN" ]; then
  DOCKER_CONFIG_TMP="$(mktemp -d)"
  chmod 700 "$DOCKER_CONFIG_TMP"
  export DOCKER_CONFIG="$DOCKER_CONFIG_TMP"
  printf '%s' "$GHCR_LOGIN_TOKEN" | run_docker login ghcr.io --username "$GHCR_LOGIN_USERNAME" --password-stdin >/dev/null
  GHCR_LOGIN_TOKEN=""
fi

if [ "$PULL_IMAGES" = true ]; then
  log "Pulling release $NEW_RELEASE_SHA images"
  dc "$INCOMING_RELEASE_FILE" pull server storefront
else
  log "PULL_IMAGES=false; using locally available images (test mode)"
fi

run_docker image inspect "$SERVER_IMAGE" >/dev/null || fail "Server image not present: $SERVER_IMAGE"
run_docker image inspect "$STOREFRONT_IMAGE" >/dev/null || fail "Storefront image not present: $STOREFRONT_IMAGE"

# --- Read-only migration and schema preflight -----------------------------

# Use Docker's default profile for the read-only diagnostic container so a
# rejected release cannot mutate host AppArmor state before approval checks.
COMPOSE_ENV_OVERRIDE_FILE="$(mktemp "${TMPDIR:-/tmp}/eastbengal-compose-override.XXXXXX")"
printf 'SERVER_APPARMOR_PROFILE=docker-default\n' > "$COMPOSE_ENV_OVERRIDE_FILE"
chmod 600 "$COMPOSE_ENV_OVERRIDE_FILE"
set +e
CHECK_OUTPUT="$(dc "$INCOMING_RELEASE_FILE" --profile migrate run --rm --no-deps -T migrate node dist/run-migrations.js --check 2>&1)"
CHECK_STATUS=$?
set -e
rm -f "$COMPOSE_ENV_OVERRIDE_FILE"
COMPOSE_ENV_OVERRIDE_FILE=""
if [ -n "$CHECK_OUTPUT" ]; then
  printf '%s\n' "$CHECK_OUTPUT"
fi
if [ "$CHECK_STATUS" -ne 0 ] && [ "$CHECK_STATUS" -ne 2 ]; then
  fail "Migration preflight failed with exit code $CHECK_STATUS. No live services were changed."
fi

PENDING_MIGRATIONS=false
if [ "$CHECK_STATUS" -eq 2 ]; then
  PENDING_MIGRATIONS=true
fi

MIGRATION_ATTEMPTED=false
if [ "$PENDING_MIGRATIONS" = true ]; then
  if [ "$ALLOW_MIGRATIONS" != "true" ]; then
    fail "Pending migrations detected. Refusing to migrate or replace services without ALLOW_MIGRATIONS=true."
  fi
  if [ "$APPROVED_MIGRATION_SHA" != "$NEW_RELEASE_SHA" ]; then
    fail "Pending migrations require APPROVED_MIGRATION_SHA=$NEW_RELEASE_SHA after review and approval."
  fi
  if [ "$BACKUP_VERIFIED_SHA" != "$NEW_RELEASE_SHA" ]; then
    fail "Pending migrations require BACKUP_VERIFIED_SHA=$NEW_RELEASE_SHA after backups are verified and restorable."
  fi
  MIGRATION_ATTEMPTED=true
fi

# --- Apply approved migration and swap services ---------------------------

load_apparmor_profiles

swap_release_file() {
  if [ -f "$RELEASE_FILE" ]; then
    cp -p "$RELEASE_FILE" "$RELEASE_FILE.previous"
  fi
  install -m 0644 "$INCOMING_RELEASE_FILE" "$RELEASE_FILE.tmp"
  mv -f "$RELEASE_FILE.tmp" "$RELEASE_FILE"
}

restore_previous_release_file() {
  if [ -f "$RELEASE_FILE.previous" ]; then
    cp -p "$RELEASE_FILE.previous" "$RELEASE_FILE"
  else
    rm -f "$RELEASE_FILE"
  fi
}

if [ "$MIGRATION_ATTEMPTED" = true ]; then
  log "Stopping application services before running approved migrations"
  if [ "$FIRST_CUTOVER" = true ]; then
    stop_old_systemd_units
  else
    stop_existing_services
  fi

  if dc "$INCOMING_RELEASE_FILE" --profile migrate run --rm --no-deps -T migrate; then
    log "Migrations completed"
  else
    fail "Migration failed. Old services were stopped and will not be restarted automatically because the database may be partially migrated. Inspect PostgreSQL and backups before recovery."
  fi
fi

log "Activating release $NEW_RELEASE_SHA"
swap_release_file

rollback_without_migration() {
  ROLLBACK_IN_PROGRESS=true
  log "Deployment failed before any migration ran; restoring previous release"
  if [ "$FIRST_CUTOVER" = true ]; then
    dc "$RELEASE_FILE" down --remove-orphans >/dev/null 2>&1 || true
    restore_previous_release_file
    if [ "$OLD_SYSTEMD_ACTIVE" = true ]; then
      start_old_systemd_units
    fi
  else
    restore_previous_release_file
    dc "$RELEASE_FILE" up -d --force-recreate --no-deps server || true
    wait_for_healthy server || true
    dc "$RELEASE_FILE" up -d --force-recreate --no-deps worker || true
    wait_for_healthy worker || true
    dc "$RELEASE_FILE" up -d --force-recreate --no-deps storefront || true
    wait_for_healthy storefront || true
  fi
}

rollback_on_unexpected_error() {
  local status=$?
  trap - ERR
  if [ "$ROLLBACK_IN_PROGRESS" = false ] && [ "$MIGRATION_ATTEMPTED" = false ] && [ "$DEPLOYMENT_CHANGED_SERVICES" = true ]; then
    log "Unexpected deployment command failed (exit $status); restoring previous release"
    rollback_without_migration || true
  fi
  exit "$status"
}
trap rollback_on_unexpected_error ERR

if [ "$MIGRATION_ATTEMPTED" = false ]; then
  DEPLOYMENT_CHANGED_SERVICES=true
fi

if [ "$FIRST_CUTOVER" = true ]; then
  stop_old_systemd_units
else
  if [ "$MIGRATION_ATTEMPTED" = false ]; then
    stop_existing_services
  fi
fi

if ! wait_for_port_free "$SERVER_PORT" || ! wait_for_port_free "$STOREFRONT_PORT" || ! wait_for_port_free "$WORKER_HEALTH_PORT"; then
  if [ "$MIGRATION_ATTEMPTED" = true ]; then
    fail "Required application ports are still in use after stopping old services. New services were not started; database migration already ran."
  fi
  rollback_without_migration
  fail "Required application ports are still in use after stopping old services."
fi

if ! dc "$RELEASE_FILE" up -d --force-recreate --no-deps server || ! wait_for_healthy server; then
  if [ "$MIGRATION_ATTEMPTED" = true ]; then
    fail "New server failed to start after migration. Old application was not restarted automatically."
  fi
  rollback_without_migration
  fail "New server failed to become healthy; rolled back."
fi

if ! dc "$RELEASE_FILE" up -d --force-recreate --no-deps worker || ! wait_for_healthy worker; then
  if [ "$MIGRATION_ATTEMPTED" = true ]; then
    fail "New worker failed to start after migration. Old application was not restarted automatically."
  fi
  rollback_without_migration
  fail "New worker failed to become healthy; rolled back."
fi

if ! dc "$RELEASE_FILE" up -d --force-recreate --no-deps storefront || ! wait_for_healthy storefront; then
  if [ "$MIGRATION_ATTEMPTED" = true ]; then
    fail "New storefront failed to start after migration. Old application was not restarted automatically."
  fi
  rollback_without_migration
  fail "New storefront failed to become healthy; rolled back."
fi

for service in server worker storefront; do
  count="$(dc "$RELEASE_FILE" ps -q "$service" 2>/dev/null | wc -l | tr -d ' ')"
  if [ "$count" != "1" ]; then
    fail "Expected exactly one running container for $service, found $count"
  fi
done

if [ ! -d "$SERVER_STATIC_DIR" ]; then
  fail "Persistent static directory disappeared during deployment: $SERVER_STATIC_DIR"
fi
if [ "$(file_sha256 "$SERVER_ENV_FILE")" != "$SERVER_ENV_HASH_BEFORE" ]; then
  fail "Server environment file changed unexpectedly: $SERVER_ENV_FILE"
fi
if [ "$(file_sha256 "$STOREFRONT_ENV_FILE")" != "$STOREFRONT_ENV_HASH_BEFORE" ]; then
  fail "Storefront environment file changed unexpectedly: $STOREFRONT_ENV_FILE"
fi

log "Deployment succeeded for release $NEW_RELEASE_SHA"
if [ -n "${PREVIOUS_RELEASE_SHA:-}" ]; then
  log "Previous release metadata retained at $RELEASE_FILE.previous (SHA $PREVIOUS_RELEASE_SHA)"
fi
dc "$RELEASE_FILE" ps
