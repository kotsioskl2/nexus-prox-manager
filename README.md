# NEXUS — Proxmox Server Manager

NEXUS is a standalone, phone-first control centre for a Proxmox homelab. It runs beside Proxmox in its own Docker container on port `8091`; Proxmox remains the hypervisor and source of truth.

## Deployment assumptions

- HP ProDesk SFF Proxmox host with 16 GB RAM (discovered dynamically in live mode).
- The prepared Seagate IronWolf Pro 4 TB disk is **not** assumed to be installed or mounted; it appears when Proxmox reports it.
- NEXUS uses port `8091`; any separate Game Manager (e.g. port `8090`) is untouched.
- `GAME_MANAGER_URL` is only an optional external launcher shortcut. No Game Manager source, scripts, databases, volumes or containers are included or changed.

## What NEXUS includes

### Proxmox
- Node health, CPU, memory, uptime, VM/LXC inventory, storage pools and recent task history.
- Read-only cluster quorum, Corosync membership, online/offline node state and HA-managed guests (no migration or fencing controls).
- Read-only Proxmox SDN zones and VNets, including VLAN/VXLAN tags, VLAN awareness, port isolation and per-node zone status.
- Read-only cluster, node and per-guest firewall state, policies and rules (distinguishing missing API permissions from a disabled firewall).
- Historical CPU/memory RRD charts per node and per guest, plus per-storage-pool usage history with a cautious linear time-to-full estimate (`1h`, `24h`, `7d`, `30d`, `1y`).
- Start, gracefully shut down and reboot QEMU VMs and LXC containers.
- Guest configuration, status, snapshots and virtual NIC details (bridge, VLAN tag/trunks, firewall flag, MAC and IP settings), plus guarded guest notes/description, tags and `onboot` editing (`PATCH /api/resources/:node/:type/:vmid/settings`).
- Guest-scoped LXC shell and QEMU serial terminal via self-hosted `@xterm/xterm` in the React UI (legacy fallback uses xterm.js `5.5.0` + addon-fit `0.10.0` via jsDelivr; a basic command fallback remains available if those assets cannot load). Proxmox API tokens and short-lived terminal tickets stay backend-only.
- Graphical QEMU VM display through a short-lived Proxmox VNC proxy and self-hosted `@novnc/novnc` (`1.7.0`) in the React UI — zero external CDN requests required on air-gapped LANs. LXC guests use the separate terminal console.
- Inline live task monitor (`TaskMonitor`) polling Proxmox UPID status and streaming task logs directly inside Compute (clone, create, snapshot), Backups (snapshot, backup, restore), and PBS (restore) views.
- Named guest snapshots (live rollback is feature-gated behind `ALLOW_SNAPSHOT_ROLLBACK=true` and typed `ROLLBACK <VMID>` confirmation).
- Manual guest backups, task status/log inspection, read-only backup capacity preflight, non-destructive retention review (never deletes archives automatically), restore preflight and restore to a **new guest ID** only.
- Full clone of an existing guest to a new validated ID and name.
- Guided QEMU VM creation from detected ISOs and unprivileged LXC creation from detected templates, with storage/bridge filtering, ID collision checks, RAM/vCPU/disk headroom preview, server-side disk-space preflight and stopped-by-default creation.
- **Templates** page for containers without opening Proxmox: search Proxmox's own list of systems and TurnKey apps, download a template, upload one from a phone or computer, or let Proxmox fetch it from a link. One form then downloads (if needed), creates and starts the container, finds its address and runs your commands or script in it, with live output that you can answer, stop, correct and run again. When the NEXUS token lacks a right, the page names it and gives the line for the Proxmox shell.
- Read-only storage, bridge/interface/bond/VLAN networking, host services, physical disks/SMART, package updates and APT repositories (where host and API permissions allow).
- Optional separate Proxmox Backup Server (PBS) integration using its own HTTPS endpoint and API token: datastore capacity, snapshot inventory, verification state, verify-job schedules, freshness/coverage summaries, bounded task logs and guarded PBS snapshot restore through a matching PBS storage configured in Proxmox VE.

### Docker and Compose (optional, disabled by default)
- Container discovery grouped by Compose project, runtime stats, inspection, bounded logs plus live Server-Sent Events (SSE) log streaming (`GET /api/docker/containers/:id/logs/stream`), start/stop/restart.
- Bounded container memory-limit, CPU-quota and restart-policy updates without recreating the container (`UPDATE <container-name>` confirmation, audited).
- Image inventory, on-demand registry digest comparison (read-only; never pulls or restarts automatically) and read-only maintenance reports (never prunes or deletes).
- Compose project discovery in a read-only configured folder, runtime inspection, constrained `pull`, `up -d`, typed-confirmation `down`, and safe `update` (`config --quiet`, `pull`, `up --detach`) with persistent update history (up to 100 entries, SHA-256 fingerprint and pre/post runtime references for manual rollback preparation).
- Docker socket access is disabled by default and enabled only via `./run.sh docker`.

### Automation and monitoring
- Persistent recurring backup policies (guest, storage, weekdays, local time, backup mode) with pause/resume/delete controls.
- CPU, RAM and per-storage-pool threshold alerts with warning/critical severity, automatic resolution and persistent acknowledgement history.
- One-off per-node maintenance window planner with optional one-time 30-minute reminders (no automatic guest shutdown, reboot or package installation).
- Optional HTTPS webhook notifications (`NEXUS_WEBHOOK_URL`) with auto-detected or explicit formatting (`NEXUS_WEBHOOK_FORMAT=auto|generic|discord|ntfy|telegram`, optional `NEXUS_TELEGRAM_CHAT_ID`) and a webhook test action on Operations.
- Custom App Launcher bookmarks persisted under `${NEXUS_DATA_DIR}/bookmarks.json` (HTTP/HTTPS validated, up to 50 entries) and searchable from the Command Palette (`Ctrl+K` / `Cmd+K`).

### Power & Cost
- Watts are **estimated** from Proxmox's CPU load and a hardware preset. Enter a smart-plug reading for an exact number.
- Monthly cost, the 2-month bill and CO₂ use Proxmox's own 30-day CPU average (or the last day on a new server), never the load of the current moment.
- Cyprus EAC Tariff 01 rates come from [`data/eac-tariff.json`](data/eac-tariff.json) in this repository. NEXUS checks GitHub for a newer copy and uses the bundled one when offline. EAC changes the fuel charge every month and the file is updated by hand, so the page shows which month the rates belong to and warns when they are from an earlier one.
- Also shows the last 24 hours as a graph, the CPU-driven power of each guest, and a rough UPS runtime.

### Security, diagnostics and UI
- Live-mode administrator login with full-screen overlay, scrypt password hashing, persistent SHA-256-hashed sessions (`/data/sessions.json`, mode `0600`, surviving container restarts without storing raw session IDs), revoke-all-sessions control (`POST /api/auth/logout-all`), session cookies (`SameSite=Strict`, optional `Secure`), bounded login throttling (with opt-in `TRUST_PROXY` support) and exact same-origin `Origin` checks on login, logout and live-mode writes.
- Backend-only Proxmox and PBS API tokens; allow-listed, validated mutations; persistent audit log under `NEXUS_DATA_DIR` (`/data`).
- Read-only deployment diagnostics on Settings (mode, credentials completeness, auth, HTTPS, optional PBS/Docker, Compose path, `/data` access and webhook) without exposing secret values, secret-free JSON state export (`GET /api/export-state`) and deduplicated import (`POST /api/import-state` for bookmarks, backup policies and maintenance windows), and optional cached GitHub update check (`GET /api/update-check`).
- Offline-ready React UI (`web/`) with self-hosted `@fontsource/inter`, `@fontsource/jetbrains-mono`, `@xterm/xterm`, and `@novnc/novnc` (`1.7.0`), offering a **Power & Cost** tab (see above), 6 calm accent palettes, Warm Dark/Carbon/Warm Paper surface themes, compact density mode, and tuned contrast variables for badges and Recharts graphs. *(Caveat: the legacy fallback UI in `public/` still references pinned CDN assets for xterm.js/noVNC and Google Fonts, and the optional `GET /api/update-check` endpoint makes a cached outbound request to GitHub when invoked.)*
- Non-root container user (`node`), read-only root filesystem, dropped Linux capabilities, `json-file` log rotation and `no-new-privileges`.

NEXUS deliberately does **not** expose a Proxmox host shell (commands from the Templates page run only inside the containers it made), arbitrary Docker `exec`, disk formatting, storage-pool creation/deletion, firewall/SDN/network editing, guest deletion, backup overwrite/auto-deletion, Docker container/volume deletion or automatic Compose rollback. See [docs-ROADMAP.md](docs-ROADMAP.md) and [docs-SECURITY.md](docs-SECURITY.md).

## One-command installation and auto-update

Requires Docker Engine and the Docker Compose v2 plugin on the Docker LXC.

### Fastest — pull straight from GitHub (no `git clone`)

Downloads the latest `main` release directly into `/opt/nexus` (or pin a specific release tag with `NEXUS_VERSION=v2.15.0` passed to `bash`), preserves any existing `.env`, `.env.*`, CA certs (`*.pem`/`*.crt`/`*.key`), `docker-compose.local.yml`, and `nexus_data` volume, backs up modified Compose files, and either rebuilds or pulls the GHCR image automatically (if already in live mode, waiting up to 30s for `/api/health`) or launches `./install.sh` (on first install):

```bash
curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash
```

To pin a tagged release (note that `NEXUS_VERSION` must be passed to `bash`, not `curl`):

```bash
curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | NEXUS_VERSION=v2.15.0 bash
```

To pull the pre-built GitHub Container Registry (GHCR) image instead of building locally during updates:

```bash
curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | NEXUS_USE_GHCR=true bash
```

*(If the repository is private, run `export GITHUB_TOKEN=YOUR_READ_ONLY_TOKEN` first; `quick-install.sh` passes the token to `curl` via stdin config rather than CLI arguments.)*

### Option A — Deploy from your local PC

From Linux, macOS, WSL or Git Bash:

```bash
chmod +x deploy-to-lxc.sh
./deploy-to-lxc.sh USER@DOCKER-LXC-IP
```

From Windows PowerShell (requires OpenSSH and `tar` in `PATH`):

```powershell
.\deploy-to-lxc.ps1 USER@DOCKER-LXC-IP
```

Both scripts copy the project to `/opt/nexus` on the Docker LXC by default (pass an optional second argument such as `nexus-server-manager` to target a different path under `$HOME`), exclude local secrets/certs/`web/node_modules`/`web/dist` while preserving `.env.example`, verify Docker Compose v2 is installed, and either rebuild automatically (`./run.sh start` if remote `APP_MODE=live`) or launch the interactive `./install.sh` live installer. Neither script references or modifies Game Manager.

### Option B — Run directly on the Docker LXC

```bash
chmod +x install.sh setup-live.sh run.sh
./install.sh
```

`install.sh` runs `setup-live.sh`, which:
1. Prompts for NEXUS username, Proxmox HTTPS URL, dedicated API token ID and secret, optional Proxmox CA certificate path (for self-signed or private CAs), and NEXUS web password (12+ characters).
2. Generates an scrypt password hash and random `SESSION_SECRET`, writing `.env` with mode `0600`.
3. Builds and starts NEXUS in `APP_MODE=live`, automatically mounting a supplied CA certificate read-only via `docker-compose.ca.yml` (and keeping `docker-compose.docker.yml` active if Docker integration was previously enabled).
4. Verifies live Proxmox connectivity by calling `testConnection()` (`/version` and `/nodes`) inside the running container and exits non-zero if verification fails.

Open `http://YOUR-DOCKER-LXC-IP:8091` on your LAN or private VPN. Keep port `8091` private; use HTTPS and set `COOKIE_SECURE=true` for remote access.

To run the simulated demo instead on a fresh checkout (without contacting Proxmox), use `./run.sh`.

### Operations commands

```bash
./run.sh status
./run.sh logs
./run.sh restart
./run.sh stop
./run.sh doctor
./run.sh update
```

`./run.sh update` runs `git pull --ff-only` when inside a Git checkout (or prints the `quick-install.sh` command when `.git` is absent), then rebuilds the container (or pulls from GHCR with `--no-build` when `NEXUS_USE_GHCR=true`) with the active Compose overrides (`docker-compose.ca.yml`, `docker-compose.docker.yml`, optional `docker-compose.ghcr.yml`, and optional `docker-compose.local.yml`).

### Pre-built GHCR Docker image (optional)

GitHub Actions publishes pre-built images to `ghcr.io/kotsioskl2/nexus-prox-manager` (`edge` on `main`, `latest` and semver tags on `v*` releases). To skip building on a low-RAM Docker LXC, set `NEXUS_USE_GHCR=true` (and optionally `NEXUS_IMAGE_TAG=latest`, `edge`, or a version tag such as `2.15.0`) in `.env` or pass `NEXUS_USE_GHCR=true` to `./run.sh start` / `./run.sh update`. When enabled and `docker-compose.ghcr.yml` is present, `./run.sh` appends `-f docker-compose.ghcr.yml` and runs `compose pull nexus` followed by `compose up -d --no-build`.

## Self-signed or private Proxmox / PBS certificates

NEXUS always validates TLS certificates (`rejectUnauthorized: true`).

- **Proxmox VE:** Pass the CA certificate file path when prompted by `./install.sh`. It stores `PVE_CA_HOST_PATH` and `PVE_CA_FILE=/run/secrets/pve-ca.pem` in `.env`, and both `./install.sh` and `./run.sh` automatically include `docker-compose.ca.yml` to mount the certificate read-only. Public CA certificate files must be readable by container user `node` (UID 1000, typically `chmod 0644`).
- **Proxmox Backup Server:** Place the public PBS CA certificate at `/opt/nexus/pbs-ca.pem` with permissions `0644`, create an untracked `docker-compose.local.yml` (preserved automatically by `quick-install.sh` and loaded automatically by `./run.sh` and `./setup-live.sh`):

  ```yaml
  services:
    nexus:
      volumes:
        - type: bind
          source: /opt/nexus/pbs-ca.pem
          target: /run/secrets/pbs-ca.pem
          read_only: true
  ```

  Set `PBS_CA_FILE=/run/secrets/pbs-ca.pem` in `.env`, then run `./run.sh start` (or `./run.sh restart`).

## Enable optional Docker control

Run this only inside the Docker LXC that owns `/var/run/docker.sock`, after reviewing [docs-SECURITY.md](docs-SECURITY.md):

```bash
./run.sh docker
```

This detects the socket group ID, saves `DOCKER_SOCKET_PATH`, `DOCKER_GID`, `USE_DOCKER_SOCKET=true` and `COMPOSE_PROJECTS_ROOT` (default `/opt/compose-projects`) in `.env`, mounts the socket and Compose root (read-only) via `docker-compose.docker.yml`, and rebuilds NEXUS. Docker socket access is effectively root-equivalent on that Docker LXC.

To disable it later without affecting existing Docker workloads:

```bash
./run.sh disable-docker
```

## Proxmox API token and permissions

1. Create a dedicated Proxmox API user and token (do **not** use `root@pam`).
2. Start read-only and add only the privileges you need, scoped to specific guests/storage/nodes wherever possible:
   - Inventory and monitoring: read-only node, VM/CT and datastore permissions.
   - Start, shutdown, reboot: `VM.PowerMgmt`.
   - Guest terminals and graphical VM consoles: `VM.Console` (API-token WebSocket verification requires Proxmox VE 9 with at least `qemu-server` 9.1.7 and `pve-container` 6.1.3 or newer).
   - Snapshots: relevant snapshot privileges (rollback stays disabled until `ALLOW_SNAPSHOT_ROLLBACK=true`).
   - Backups: guest backup permissions plus space allocation on the target datastore.
   - Full cloning: `VM.Clone` on source, `VM.Allocate` on destination ID/pool, `Datastore.AllocateSpace` on target datastore and `SDN.Use` if applicable.
   - Templates page: `Datastore.AllocateTemplate` and `Datastore.Audit` for the files, `Sys.AccessNetwork` on the node for downloads from a link; for new containers also `Datastore.AllocateSpace`, `SDN.Use`, `VM.Allocate`, `VM.Audit`, `VM.PowerMgmt`, `VM.Config.CPU`, `VM.Config.Disk`, `VM.Config.Memory`, `VM.Config.Network` and `VM.Config.Options`; and `VM.Console` to run commands in them. The page shows one line that grants whatever is missing; see [docs-SECURITY.md](docs-SECURITY.md) for what that means. Deleting template files needs `Datastore.Allocate`, which that line leaves out.
   - Package updates / SMART: corresponding host read privileges (`Sys.Modify` may be needed for pending package lists).

## Configuration reference

| Variable | Purpose |
|---|---|
| `APP_MODE` | `demo` (`.env.example` default) or `live` (set by `./install.sh`) |
| `HOST` / `PORT` / `NEXUS_BIND_HOST` | Bind address/port inside container (`0.0.0.0:8091`) and host interface mapping (`NEXUS_BIND_HOST`, default `0.0.0.0`) |
| `TZ` | Container IANA timezone (default `UTC`, e.g. `Europe/Nicosia`) used for scheduled backups and timestamps |
| `APP_USER` | NEXUS login username in live mode |
| `APP_PASSWORD_HASH` | scrypt salt/hash created by `setup-live.sh` or `node src/password.js` |
| `SESSION_SECRET` | Random session signing secret (32+ characters) |
| `COOKIE_SECURE` | Set `true` behind HTTPS |
| `TRUST_PROXY` | Default `false`. Set `true` (or a comma-separated list of trusted proxy IPs) **only** behind a trusted reverse proxy; otherwise clients can spoof `X-Forwarded-For` and bypass login throttling |
| `NEXUS_USE_GHCR` | Optional: set `true` to pull the pre-built GHCR image via `docker-compose.ghcr.yml` instead of building locally |
| `NEXUS_IMAGE_TAG` | Optional GHCR image tag when `NEXUS_USE_GHCR=true` (default `latest`; `edge` follows `main`) |
| `PVE_URL` | Proxmox HTTPS origin (e.g. `https://192.168.1.10:8006`) |
| `PVE_TOKEN_ID` / `PVE_TOKEN_SECRET` | Backend-only Proxmox API token identity/secret |
| `PVE_CA_HOST_PATH` | Optional host path to a Proxmox CA file (mounted by `docker-compose.ca.yml`) |
| `PVE_CA_FILE` | In-container path to the Proxmox CA file (`/run/secrets/pve-ca.pem` via `./install.sh`) |
| `PVE_TIMEOUT_MS` | Proxmox request timeout in ms (default `8000`) |
| `PBS_URL` / `PBS_TOKEN_ID` / `PBS_TOKEN_SECRET` | Optional independent PBS HTTPS endpoint and read/audit token |
| `PBS_CA_FILE` | Optional in-container PBS CA certificate path |
| `NEXUS_DATA_DIR` | Persistent state directory (default `/data`, mounted to `nexus_data`) |
| `GAME_MANAGER_URL` | Optional external launcher link only |
| `DOCKER_SOCKET_PATH` / `DOCKER_GID` / `USE_DOCKER_SOCKET` | Optional Docker Engine socket integration (`./run.sh docker`) |
| `COMPOSE_PROJECTS_ROOT` | Host folder holding one subfolder per trusted Compose project (default `/opt/compose-projects`) |
| `DOCKER_CLI_PATH` | Docker CLI executable path inside container (default `/usr/bin/docker`) |
| `NEXUS_WEBHOOK_URL` | Optional HTTPS webhook for threshold alerts, backups and maintenance reminders |
| `NEXUS_WEBHOOK_FORMAT` | Optional webhook payload formatter: `auto` (default), `generic`, `discord`, `ntfy`, or `telegram` |
| `NEXUS_TELEGRAM_CHAT_ID` | Required when `NEXUS_WEBHOOK_FORMAT=telegram` (or auto-detected Telegram Bot API URL) |
| `ALERT_CPU_THRESHOLD` / `ALERT_MEMORY_THRESHOLD` / `ALERT_STORAGE_THRESHOLD` | Alert thresholds in percent (default `90`) |
| `ALLOW_SNAPSHOT_ROLLBACK` | Set `true` only after reviewing rollback risk and ACLs |
| `ALLOW_FORCE_STOP` | Set `true` only if immediate hard stop should be allowed |

### Persisted files under `/data` (`nexus_data` volume)

| File | Contents |
|---|---|
| `audit.jsonl` | Bounded structured audit trail of management actions |
| `sessions.json` | Active session expiry map keyed by SHA-256 session-ID hashes only (mode `0600`) |
| `backup-policies.json` | Recurring scheduled backup policies |
| `metrics.jsonl` | Persisted CPU/RAM/storage metric samples |
| `alert-state.json` / `alerts.json` | Active threshold-alert state and acknowledgement/resolution history |
| `maintenance-windows.json` | Planned per-node maintenance windows and reminder state |
| `bookmarks.json` | Custom HTTP/HTTPS App Launcher bookmarks (up to 50 entries, mode `0600`) |
| `compose-update-history.json` | Bounded Compose update outcomes, config SHA-256 fingerprints and runtime references |

## Publish to GitHub

The included publisher targets `kotsioskl2/nexus-prox-manager` by default:

```bash
gh auth login
./publish-github.sh
```

Or in PowerShell:

```powershell
.\publish-github.ps1
```

Override with `GITHUB_OWNER` / `GITHUB_REPO` when needed.

## Project layout

```text
nexus-prox-manager/
├── .github/workflows/          # CI (tests, shellcheck, Docker build, React UI build), GHCR image & release packaging
├── web/                        # React + Vite + Tailwind + Lucide + Recharts + offline fonts/xterm/noVNC UI
├── public/                     # Legacy fallback UI and /setup.html guide
├── scripts/                    # Release verification helpers
├── src/                        # Node backend and Proxmox/PBS/Docker adapters
├── tests/                      # API smoke, adapter and validation tests
├── docker-compose.yml          # Base deployment (no Docker socket)
├── docker-compose.ca.yml       # Optional read-only Proxmox CA mount
├── docker-compose.docker.yml   # Optional Docker socket integration
├── docker-compose.ghcr.yml     # Optional pre-built GHCR image override
├── install.sh                  # One-command live installer entry point
├── setup-live.sh               # Interactive live configuration + API verification
├── deploy-to-lxc.sh            # Remote SSH deploy + live install (Linux/macOS/WSL)
├── deploy-to-lxc.ps1           # Remote SSH deploy + live install (Windows PowerShell)
├── run.sh                      # Start, Docker toggle, logs, restart, update, doctor
├── publish-github.sh / .ps1    # GitHub repository publisher
├── .env.example
└── package.json
```

## Validation notes

The automated backend test suite (`npm test`) runs on Linux (`ubuntu-latest` CI) against demo-mode HTTP requests, local mock-HTTPS fixtures, a local mock Docker Engine Unix socket, and a local Compose CLI stub. Five POSIX-only fixture tests (`tests/compose.test.js` and `tests/docker.test.js`) require Unix sockets, executable shell stubs and symlink permissions and do not pass natively on Windows. CI also runs React UI unit tests (`npm test` via Vitest inside `web/`), `shellcheck -S warning` on all repository shell scripts, `docker compose config --quiet`, and a `docker build -t nexus-ci:test .` smoke test. Automated tests do not verify compatibility with your live Proxmox VE host, PBS server, Docker daemon, storage layout or API token permissions; complete live verification on your Docker LXC using `./install.sh` and the checklist in [docs-ROADMAP.md](docs-ROADMAP.md).

## License

Copyright (C) 2026-2027 kotsioskl2

NEXUS is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. The full text is in [LICENSE](LICENSE).

In short: use, change and share NEXUS as you like. If you share a changed version, or let other people use one over a network, you have to offer them its source code under the same license.

The bundled libraries and fonts keep their own licenses. Every build lists them in `web/dist/third-party-licenses.txt`, and the Settings page links to that list.

## Commercial distribution readiness

See [COMMERCIAL_READINESS.md](COMMERCIAL_READINESS.md) for what is left to do before NEXUS is sold. Run `./scripts/release-check.sh` on Linux/macOS to generate test, JavaScript/shell syntax, `web/` typecheck/build, dependency audit and CycloneDX SBOM evidence (root and `web/`). Tagged GitHub releases also publish `SHA256SUMS` alongside the `.zip` and `.tar.gz` archives.
