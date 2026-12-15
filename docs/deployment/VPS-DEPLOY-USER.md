# VPS deployment user (`user-east-bengal`)

One-time setup guide for the identity, permissions and privileges that the
east-bengal-coffee GitHub Actions pipeline uses on the production VPS.

- **Linux user:** `user-east-bengal`
- **Deployment directory:** `/var/www/east-bengal-coffee`
- **Directory owner:** `user-east-bengal:user-east-bengal`
- **GitHub Actions SSH user:** `user-east-bengal` (never `root`)
- **Preserved legacy release:** `/var/www/east-bengal/last_attempt`

> Nothing in this document has been executed against the VPS. Every command is
> a one-time operator action. Do not run the deploy pipeline until the
> checklist in §8 passes.

Command labels used below:

- **[VPS root]** — an existing sudo-capable administrator on the VPS.
- **[VPS deploy user]** — run as `user-east-bengal` (e.g. `sudo -u user-east-bengal -i`).
- **[GitHub]** — repository settings in the GitHub UI.

---

## 1. Architecture and privilege model

```
GitHub Actions runner
  |  ssh user-east-bengal@VPS (key only, BatchMode, pinned known_hosts)
  v
/var/www/east-bengal-coffee            owner user-east-bengal:user-east-bengal, 0750
  |-- compose.production.yml           uploaded every deploy
  |-- server.apparmor                  uploaded every deploy
  |-- storefront.apparmor              uploaded every deploy
  |-- vps-deploy.sh                    uploaded every deploy (0755)
  |-- release.env                      active release (SHA + two image tags)
  |-- release.env.new                  incoming release
  |-- release.env.previous             previous release (rollback)
  `-- .deploy.lock                     flock target

Docker daemon  <-- user-east-bengal is in the `docker` group (root-equivalent)
AppArmor       <-- pinned sudo: apparmor_parser -r <two fixed profile paths>
systemd        <-- pinned sudo: systemctl stop|start <three fixed legacy units>
```

### Inputs read at runtime

| Path | Consumer | Access |
|---|---|---|
| `/etc/eastbengal-server.env` | server, worker, migrate | read-only; existing file, never edited |
| `/etc/eastbengal-storefront.env` | storefront | read-only; created once from the legacy file (§2.5) |
| `/var/www/east-bengal/last_attempt/server/static` | server, worker | **read-write** bind mount (uploads + email output) |

The legacy file
`/var/www/east-bengal/last_attempt/standalone/apps/storefront/.env` is **only a
source** for the one-time copy in §2.5. No container reads it, and it must not
be modified, moved or deleted.

The static directory is intentionally shared and writable for the first
deployment: Vendure writes uploaded assets to `static/assets` and, because
`EmailPlugin` runs with `devMode: true`, writes mail to
`static/email/test-emails`. See `README.md` §12 for the risk and the future
action to separate it.

---

## 2. One-time VPS setup

Run §2.1–§2.7 once, in order, as **[VPS root]**. Do not enable SSH login as
root and do not reuse the deploy user for anything else.

### 2.1 Create the user

```bash
useradd --create-home --shell /bin/bash user-east-bengal
passwd -l user-east-bengal          # key-only; no password login
```

A real shell is required: the workflow runs a compound remote command
(`mkdir`, `tar`, then `bash vps-deploy.sh`). A `nologin` shell would block it.

### 2.2 Authorize the deployment key

Generate a **dedicated** key pair for this repository. Do not reuse a personal
key and do not enable agent forwarding. The private half goes into the
`VPS_SSH_KEY` secret (§7); the public half goes here:

```bash
install -d -m 0700 -o user-east-bengal -g user-east-bengal /home/user-east-bengal/.ssh
tee /home/user-east-bengal/.ssh/authorized_keys >/dev/null <<'KEY'
ssh-ed25519 AAAA...REPLACE... github-actions-east-bengal-coffee
KEY
chown user-east-bengal:user-east-bengal /home/user-east-bengal/.ssh/authorized_keys
chmod 0600 /home/user-east-bengal/.ssh/authorized_keys
```

Optional hardening: add `from="<GitHub Actions egress ranges>"` to the key.
A `command=` forced command is **not** compatible with the current upload step,
which needs `mkdir`, `tar` and `cat` before the deploy script runs.

### 2.3 Create the deployment directory

```bash
install -d -m 0750 -o user-east-bengal -g user-east-bengal /var/www/east-bengal-coffee
```

This must be done as root. The workflow runs `mkdir -p "$VPS_DEPLOY_DIR"` over
SSH as the deploy user, and `/var/www` is root-owned, so an automatic creation
would fail. `vps-deploy.sh` then refuses to run unless the directory exists, is
owned by `$(id -un):$(id -ng)`, and is writable.

### 2.4 Grant Docker access

Read §5 first — this is a root-equivalent grant.

```bash
usermod -aG docker user-east-bengal
# the user must open a new SSH session before the group applies
```

The script verifies this with `docker info` and aborts with a clear message if
the group is missing. A sudo-based alternative exists
(`DEPLOY_USE_SUDO_DOCKER=true`), but the workflow does not set it, so the
`docker` group is the supported path.

### 2.5 Provide the two runtime environment files

Docker Compose reads `env_file:` **client-side**, so the deploy user must be
able to read both files before the daemon is involved. It also needs search
(`x`) permission on the directories it traverses.

**a. Server file — add a read ACL only.** The file is existing production
configuration; do not change its owner, group or mode:

```bash
apt-get install -y acl                      # only if setfacl is missing
setfacl -m u:user-east-bengal:r /etc/eastbengal-server.env
```

**b. Storefront file — create it once from the legacy file.** This is the
intended new runtime path. The legacy file itself is not modified:

```bash
install -m 0640 -o root -g user-east-bengal \
  /var/www/east-bengal/last_attempt/standalone/apps/storefront/.env \
  /etc/eastbengal-storefront.env

cmp -s /var/www/east-bengal/last_attempt/standalone/apps/storefront/.env \
       /etc/eastbengal-storefront.env && echo identical
```

`0640 root:user-east-bengal` makes it readable by the deploy user without an
ACL. If you prefer a root:root file, use `0644` plus
`setfacl -m u:user-east-bengal:r /etc/eastbengal-storefront.env` instead.

This copy is now the **single runtime source** for the storefront. If
production storefront configuration changes later, update this file
deliberately; the legacy `.env` is not re-read.

**c. Traverse to the shared static directory.** The server bind-mounts it, and
the script checks that it exists:

```bash
setfacl -m u:user-east-bengal:x \
  /var/www/east-bengal/last_attempt \
  /var/www/east-bengal/last_attempt/server
```

This changes directory metadata only; contents, ownership and the running
services are unaffected, and `setfacl -x u:user-east-bengal <path>` reverts it.

**d. Verify before moving on:**

```bash
sudo -u user-east-bengal test -r /etc/eastbengal-server.env && echo server-env-readable
sudo -u user-east-bengal test -r /etc/eastbengal-storefront.env && echo storefront-env-readable
sudo -u user-east-bengal test -d /var/www/east-bengal/last_attempt/server/static && echo static-dir-visible
```

### 2.6 Verify static-directory write access for the container UID

The server and worker run as UID/GID `991`. Because the mount is writable, that
UID must be able to write the upload and mail directories, and the email
templates must exist on the host (the bind mount hides the copy baked into the
image):

```bash
sudo -u '#991' test -w /var/www/east-bengal/last_attempt/server/static/assets && echo assets-writable
sudo -u '#991' test -w /var/www/east-bengal/last_attempt/server/static/email/test-emails && echo mail-writable
ls -ld /var/www/east-bengal/last_attempt/server/static/email/templates
```

If a check fails, fix ownership or mode on the specific subdirectory **after**
backing it up. Do not widen permissions on the whole tree, and do not replace
the VPS directory with the smaller local `apps/server/static`.

### 2.7 Install the minimum sudo rules

The reviewed rule set lives in `deploy/sudoers.d-east-bengal-deploy` (8 rules):

```bash
install -o root -g root -m 0440 \
  /path/to/repo/deploy/sudoers.d-east-bengal-deploy \
  /etc/sudoers.d/east-bengal-deploy
visudo -cf /etc/sudoers.d/east-bengal-deploy     # must print "parsed OK"
sudo -l -U user-east-bengal                      # review the effective set
```

Confirm the binary paths the rules pin actually exist:

```bash
command -v systemctl          # expected /usr/bin/systemctl
command -v apparmor_parser    # expected /usr/sbin/apparmor_parser
```

If `apparmor_parser` lives elsewhere, edit the two profile rules **and** the
fallback path in `deploy/vps-deploy.sh` before installing, or profile loading
will be denied.

### 2.8 Verify the setup

```bash
sudo -u user-east-bengal docker info >/dev/null && echo docker-ok
sudo -u user-east-bengal sudo -n true 2>/dev/null || echo "sudo requires a password (expected: only the pinned rules are allowed)"
sudo -u user-east-bengal test -w /var/www/east-bengal-coffee && echo deploy-dir-writable
stat -c '%U:%G %a %n' /var/www/east-bengal-coffee
```

### 2.9 Restrict host-networked application ports

The containers use `network_mode: host`. The server and storefront therefore
can listen on the VPS network interfaces, not just on Docker's internal
network. Before the first cutover, configure the VPS firewall to block public
inbound TCP access to ports `3000`, `3005`, and `3020`. The existing reverse
proxy should continue to reach the server/storefront through loopback on 3000
and 3005. Use the firewall tooling already approved for this VPS; do not copy
an unreviewed firewall rule into production.

Verify the resulting listeners and firewall rules as **[VPS root]**:

```bash
ss -ltnp | grep -E ':(3000|3005|3020)\b' || true
# Then inspect the active firewall with the VPS's approved tool (for example,
# ufw status numbered or nft list ruleset).
```

The worker health endpoint is configured to bind `127.0.0.1:3020`, but that
does not protect the API or storefront listeners.

---

## 3. Every command in `vps-deploy.sh` that needs elevation

Exhaustive list, from `deploy/vps-deploy.sh`:

| # | Command | Code path | When it runs | Grant |
|---|---|---|---|---|
| 1 | `docker info`, `docker compose …` (`pull`, `run`, `up`, `stop`, `down`, `ps`, `logs`), `docker image inspect`, `docker ps`, `docker inspect`, `docker login` | `run_docker`, `dc`, `wait_for_healthy`, `project_has_containers` | every deploy | `docker` group (root-equivalent, no sudo) |
| 2 | `systemctl stop deployguard-eastbengal-worker.service` | `stop_old_systemd_units` | first cutover only | pinned sudo |
| 3 | `systemctl stop deployguard-eastbengal-server.service` | `stop_old_systemd_units` | first cutover only | pinned sudo |
| 4 | `systemctl stop deployguard-storefront.service` | `stop_old_systemd_units` | first cutover only | pinned sudo |
| 5 | `systemctl start deployguard-eastbengal-worker.service` | `start_old_systemd_units` | rollback of a failed first cutover | pinned sudo |
| 6 | `systemctl start deployguard-eastbengal-server.service` | `start_old_systemd_units` | rollback of a failed first cutover | pinned sudo |
| 7 | `systemctl start deployguard-storefront.service` | `start_old_systemd_units` | rollback of a failed first cutover | pinned sudo |
| 8 | `apparmor_parser -r …/server.apparmor` | `load_apparmor_profiles` | every deploy (skipped when the profile is `docker-default`) | pinned sudo |
| 9 | `apparmor_parser -r …/storefront.apparmor` | `load_apparmor_profiles` | every deploy (skipped when the profile is `docker-default`) | pinned sudo |

Rows 2–7 are six separate sudoers rules; rows 8–9 are two. Total: **8**.

Deliberately **not** privileged:

- `systemctl is-active --quiet <unit>` — read-only, no sudo.
- `sha256sum` of the two env files — the preflight requires them to be readable
  by the deploy user, so there is no privileged hashing fallback.
- `flock`, `stat`, `ss -ltn`, `install`, `cp`, `mv`, `mktemp` — inside the
  user-owned deployment directory or `/tmp`.
- `mkdir -p /var/www/east-bengal-coffee` — run by the workflow, not the script;
  it is a no-op once §2.3 has created the directory.

`vps-deploy.sh` refuses to run as root, so the root branch of `run_privileged`
is unreachable in practice.

---

## 4. Minimum sudo permission design

`deploy/sudoers.d-east-bengal-deploy` grants exactly eight `NOPASSWD` rules,
each pinned to an absolute binary and exact arguments:

- six `systemctl stop|start` rules naming the three legacy units;
- two `apparmor_parser -r` rules naming the two profile files in
  `/var/www/east-bengal-coffee`.

Properties:

- No wildcards, no `ALL`, no shell, no editors.
- `sudo -n` (non-interactive) is used everywhere, so a missing rule fails loudly
  instead of hanging an unattended GitHub Actions job.
- The script resolves `systemctl` and `apparmor_parser` to absolute paths at
  startup, so the pinned paths match even if `PATH` is unusual.

Known limits:

1. Sudoers pins the *profile file path*, but the deploy user owns that file and
   uploads it each deploy, so in principle they can load an arbitrary profile.
   This adds no capability beyond the `docker` group, which is already
   root-equivalent. Pinning still prevents accidental misuse such as stopping an
   unrelated unit.
2. The two `apparmor_parser` rules hard-code `/var/www/east-bengal-coffee`.
   Changing `VPS_DEPLOY_DIR` requires editing the sudoers file to match, or
   every deploy fails at profile loading.

If you want AppArmor loading to be genuinely restricted, stop uploading the
profiles per deploy: install them once as root into a root-owned directory and
point the sudoers rules (and `SERVER_APPARMOR_FILE`/`STOREFRONT_APPARMOR_FILE`)
at those paths. The trade-off is that profile changes then need an operator.

---

## 5. Docker group security implications

**Read this before running `usermod -aG docker`.**

Membership in the `docker` group is equivalent to unrestricted root on the host:

```bash
# any docker-group member can do this
docker run --rm -v /:/host -it alpine chroot /host sh
docker run --rm -v /var/run/docker.sock:/s alpine ...
```

Consequences:

- Everything in §4 becomes defense-in-depth against *accidents*, not a boundary
  against a malicious or compromised deploy account.
- Sudo's audit trail is bypassed for the largest class of privileged actions.
- The SSH key is effectively a root credential. Treat it accordingly: dedicated
  key, no reuse, no agent forwarding, rotation on any suspicion, and tight
  control over who can push to the deploying branch (a push can change
  `vps-deploy.sh`, which runs with these rights).

Alternatives considered and rejected:

| Option | Why rejected |
|---|---|
| Root SSH | Gives no accountability and no least privilege at all. |
| Rootless Docker | Cannot provide `network_mode: host`, so containers could not reach PostgreSQL at `127.0.0.1:5433` or bind ports 3000/3005. AppArmor loading would still need root. |
| `sudo NOPASSWD: /usr/bin/docker` | Same root-equivalence, plus it breaks `DOCKER_CONFIG` handling. Strictly worse. |
| Root-owned wrapper scripts per compose subcommand | Needs a wrapper for `pull`, `run`, `up`, `stop`, `down`, `ps`, `logs` and `inspect`; the aggregate capability is still root-equivalent. |

Decision: use the `docker` group, accept root-equivalence, keep the pinned sudo
rules for the two narrow non-Docker operations, and constrain access by
protecting the branch and the SSH key.

---

## 6. Verifying private GHCR pulls

The workflow authenticates to GHCR only when `GHCR_PULL_TOKEN` is set, and the
token travels over SSH **stdin**, never on a command line:

1. The workflow pipes `<username>\n<token>` into the SSH session.
2. `vps-deploy.sh` reads both lines from stdin.
3. It creates a `0700` temporary `DOCKER_CONFIG`, runs
   `docker login ghcr.io --username … --password-stdin`, and pulls the exact-SHA
   images.
4. The token variable is cleared, and the temporary config is removed by the
   exit trap.

Because the pull happens before any service is stopped, an authentication
failure aborts the deployment with the running system untouched.

Requirements:

- `GHCR_PULL_USERNAME`: a GitHub account that can read the packages.
- `GHCR_PULL_TOKEN`: a token for that account with package read access
  (classic PAT with `read:packages`, or a fine-grained token with *Packages:
  read*). The workflow's `GITHUB_TOKEN` is **not** usable from the VPS.
- If the packages are public the token is optional; if they are private it is
  mandatory.

Verify as **[VPS deploy user]** (replace `<owner>` and `<sha>`):

```bash
# 1. Confirm whether the package is private (expect 401 when private)
curl -s -o /dev/null -w '%{http_code}\n' \
  https://ghcr.io/v2/<owner>/east-bengal-coffee-server/manifests/<sha>

# 2. Authenticate (paste the PAT when prompted; it is not echoed)
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin

# 3. Pull and confirm the exact revision label
docker pull ghcr.io/<owner>/east-bengal-coffee-server:<sha>
docker image inspect --format \
  '{{index .Config.Labels "org.opencontainers.image.revision"}}' \
  ghcr.io/<owner>/east-bengal-coffee-server:<sha>

# 4. Remove the interactive login again (the pipeline uses a temp config)
docker logout ghcr.io
```

Step 3 must print the commit SHA you deployed. A mismatch means the tag does not
correspond to the source revision and the deploy must not proceed.

---

## 7. GitHub configuration

All values are **repository level**. The workflow selects one of two
environments dynamically, so environment-scoped secrets and variables would not
be visible.

### 7.1 Environments [GitHub]

Create both before the first run. If you do not, GitHub creates them on first
use **without any protection rules**.

| Environment | Protection rules | Used when |
|---|---|---|
| `production-auto` | none; recommended: restrict deployment branches to `east-bengal-coffee` | every normal deploy |
| `production-approval` | **required reviewers** (at least one, ideally not the person pushing); restrict deployment branches to `east-bengal-coffee` | only when an approval variable is `true` **and** its SHA equals the deployed commit |

### 7.2 Secrets [GitHub]

| Name | Required | Purpose |
|---|---|---|
| `VPS_SSH_KEY` | yes | private key for `user-east-bengal`; written to a `0600` temp file |
| `VPS_KNOWN_HOSTS` | yes | pinned host keys for `VPS_HOST` |
| `STOREFRONT_BUILD_API_URL` | yes | publicly reachable Shop API URL used by `next build` |
| `STOREFRONT_BUILD_CHANNEL_TOKEN` | yes | Vendure channel token for that API |
| `GHCR_PULL_TOKEN` | only if packages are private | token with package read access, piped over SSH stdin |

### 7.3 Variables [GitHub]

| Name | Required | Value / purpose |
|---|---|---|
| `VPS_HOST` | yes | VPS hostname or IP |
| `VPS_USER` | yes | `user-east-bengal`; `root`, `0` and non-lowercase values are rejected |
| `NEXT_PUBLIC_SITE_URL` | yes | inlined into the storefront bundle at build time |
| `NEXT_PUBLIC_SITE_NAME` | yes | inlined |
| `NEXT_PUBLIC_WHATSAPP_NUMBER` | yes | inlined |
| `VPS_DEPLOY_DIR` | no | default `/var/www/east-bengal-coffee`; must not be inside `last_attempt` |
| `VPS_SSH_PORT` | no | default `22` |
| `IMAGE_PREFIX` | no | default `east-bengal-coffee`; passed to the workflow configuration step and must stay lowercase |
| `GHCR_PULL_USERNAME` | required iff `GHCR_PULL_TOKEN` is set | account that owns the token |
| `PRODUCTION_PUBLIC_URLS` | no | space-separated `http(s)` URLs checked after deploy |
| `ALLOW_FIRST_CUTOVER` | for cutover | `true` (validated: `true` or `false`) |
| `APPROVED_FIRST_CUTOVER_SHA` | for cutover | full 40-char SHA being deployed |
| `ALLOW_MIGRATIONS` | for migrations | `true` (validated: `true` or `false`) |
| `APPROVED_MIGRATION_SHA` | for migrations | full 40-char SHA being deployed |
| `BACKUP_VERIFIED_SHA` | for cutover/migrations | full 40-char SHA being deployed |

The workflow validates the format of every approval value before it builds
anything. `APPROVED_*` and `BACKUP_VERIFIED_SHA` must be empty or exactly 40
lowercase hex characters.

`SERVER_ENV_FILE`, `STOREFRONT_ENV_FILE`, `SERVER_STATIC_DIR`, `SERVER_PORT`,
`STOREFRONT_PORT` and `WORKER_HEALTH_PORT` are **not** read from GitHub. The
deploy script fixes them to the defaults documented above. Changing the runtime
paths therefore requires editing `deploy/vps-deploy.sh` and
`deploy/compose.production.yml`, not adding a repository variable.

### 7.4 SSH and host-key details

- The workflow uses `BatchMode=yes` (never prompts for a password),
  `IdentitiesOnly=yes`, `StrictHostKeyChecking=yes` and a temporary
  `UserKnownHostsFile` built from `VPS_KNOWN_HOSTS`.
- Generate that secret from the real host keys, then verify the fingerprint out
  of band:

  ```bash
  ssh-keyscan -p <port> <host> > known_hosts
  ssh-keygen -lf known_hosts
  ```

- A changed host key aborts the job before any command runs.

### 7.5 Public health checks are optional

The deployment does not depend on public HTTP checks. Container health is
enforced inside `vps-deploy.sh`: `server`, `worker` and `storefront` must each
report `healthy`, exactly one container per service must be running, and the
deployment fails (with rollback when no migration ran) otherwise.

Public checks can be enabled later without touching the workflow:

1. Add a repository variable `PRODUCTION_PUBLIC_URLS`.
2. Set it to space-separated absolute `http://` or `https://` URLs, for example
   `https://shop.example.com/ https://shop.example.com/shop-api`.
3. Re-run the deploy workflow (or push the next commit). The post-deploy step
   requests every URL with `curl --fail` and fails the run if any does not
   answer successfully.

Notes:

- The variable is validated before images are built: a malformed entry fails the
  run early instead of after deployment.
- Do not put `localhost`, `127.0.0.1`, or container-internal addresses here. The
  checks run from the GitHub Actions runner, so only publicly reachable URLs are
  meaningful.
- A failing public check marks the run as failed but does not roll back: it runs
  after the release is already active.
- Container health remains mandatory and independent of this variable.

---

## 8. Verification checklist before the first deploy

- [ ] `getent passwd user-east-bengal` shows `/bin/bash` and a home directory.
- [ ] `sudo -l -U user-east-bengal` lists only the eight pinned rules.
- [ ] `sudo -u user-east-bengal docker info` succeeds after reconnecting.
- [ ] `stat -c '%U:%G %a' /var/www/east-bengal-coffee` → `user-east-bengal:user-east-bengal 750`.
- [ ] `/etc/eastbengal-server.env` is readable by the deploy user and its owner/group/mode are unchanged.
- [ ] `/etc/eastbengal-storefront.env` exists, matches the legacy file (`cmp -s`), and is readable by the deploy user.
- [ ] The static directory is visible, and UID `991` can write `assets/` and `email/test-emails/`.
- [ ] `static/email/templates` exists on the host (the bind mount hides the image copy).
- [ ] `sha256sum` of both env files recorded, to compare after the first deploy.
- [ ] GHCR pull works as the deploy user and the revision label matches the SHA.
- [ ] `/var/www/east-bengal/last_attempt` still has its original mtimes and the legacy units are still running.
- [ ] The legacy systemd units are still `active`, and their unit files were not edited.
- [ ] Both GitHub environments exist and `production-approval` has required reviewers.
- [ ] Every required secret and variable from §7 is set.

---

## 9. Reverting this setup

```bash
gpasswd -d user-east-bengal docker
rm /etc/sudoers.d/east-bengal-deploy
setfacl -x u:user-east-bengal /etc/eastbengal-server.env
setfacl -x u:user-east-bengal /var/www/east-bengal/last_attempt
setfacl -x u:user-east-bengal /var/www/east-bengal/last_attempt/server
rm -f /etc/eastbengal-storefront.env        # only after the Docker deployment is retired
userdel -r user-east-bengal                 # only after the pipeline is retired
```

`/var/www/east-bengal-coffee` can be removed separately; it contains only
deployment metadata and the uploaded compose/AppArmor/script files. Do not
remove it while the containers are still the active release.
