# Changelog

## 2.18.1 — NEXUS is free software — 2027-01-01

- NEXUS now has a license: the GNU Affero General Public License, version 3. Anyone may use, change and share it. Whoever shares a changed version, or lets other people use one over a network, has to offer its source code under the same license.
- The Settings page links to the source code, the license, and the licenses of the libraries and fonts that NEXUS is built with.

## 2.18.0 — Templates: containers without opening Proxmox — 2027-01-01

### New page: Templates
- **Systems** and **Apps** list everything Proxmox offers under plain names such as "Debian 13" and "WordPress". **On your server** lists the files that are already there. The search looks through all three.
- Upload a template from your phone or computer, or paste a link and let Proxmox download it. An upload goes straight on to Proxmox, so NEXUS needs no space for it. It survives slow Wi-Fi and a look at other pages, shows how long it still takes, and asks before it replaces a file.
- A new container needs only a name and a size. NEXUS downloads the template if it has to, creates and starts the container, finds its address and runs your commands or a whole script in it. The server does the work, so your phone may go to sleep.
- The output appears live. You can answer questions, move through menus with the arrow keys, stop, or correct the commands and run them again. Lines that failed and programs that are not installed are pointed out.
- TurnKey apps get a button for the questions they ask before they work.
- When Proxmox does not allow something yet, the page says what, and gives one line to paste into the Proxmox shell.
- Proxmox before 9.1 does not let NEXUS type into containers. There, the page gives one line that runs your commands from the Proxmox shell.

### Terminals and copying
- **Fixed: the Copy buttons did nothing** when NEXUS was opened on plain http, which is how most home servers are opened.
- Terminals on a phone have a row to type in and keys for Ctrl+C, Esc, Tab and the arrows. They no longer begin with a stray "OK".

### Create guest
- New containers allow nesting, which is Proxmox's own default and which current systems need to start properly.
- The suggested ID also skips guests that NEXUS is not allowed to see.

## 2.17.2 — Processor details and a sturdier scheduler — 2027-01-01

### Processor
- The Overview shows the processor's name, cores and threads, and every guest has a CPU bar next to its memory bar.
- Low CPU use has one decimal, so a quiet server reads 0.3% instead of 0%.

### Scheduled backups and alerts
- **Fixed: they could stop without a word.** When a connection to Proxmox broke off halfway through an answer, NEXUS waited for the rest forever, and scheduled backups, their results, alerts and metrics stayed off until it was restarted. A broken answer is now reported at once, and a check that hangs holds up the next ones for ten minutes at most.
- "Backup started" is only said when Proxmox really started one. For a guest that has moved to another node, Proxmox answers "OK" and backs up nothing.
- An alert that is still going on stays in the list, however many newer ones there are. A failed backup is reported once, even when the data folder cannot be written.
- The Schedules page shows the clock the server really runs on, also when TZ is misspelled.

### Power & Cost
- The monthly cost stays empty until the 30-day average is known. While that was loading, or could not be loaded, the cost came from the load of that second.
- Each guest's cost uses its own 30-day average, and all rows add up to the monthly cost.
- When Proxmox stops answering, the watts say when they are from instead of "right now".
- Newer rates are never replaced by older ones when NEXUS is offline, and the Overview says when the rates are from an earlier month.
- Averages count time instead of samples: after an upgrade to Proxmox 9, a few recent days outweighed the rest of the month. "24 hours" on Proxmox 8 was really 35.

### Status
- The bell says when alerts cannot be checked, instead of "All calm".
- A stopped NEXUS, or a sign-in page in front of it, is no longer blamed on Proxmox, and an error from Proxmox is no longer called "Can't reach Proxmox".
- A phone that wakes up refreshes at once, even if an old request never got its answer.
- Nodes that are offline are named on the Overview.
- Graphs use a true time scale, and never show the numbers of another period or node while loading.

### Guests, storage and restore
- An open guest panel follows the guest when it starts or stops, and Create guest starts on a node that is online.
- Storage for which Proxmox gives no size, such as iSCSI, is no longer shown as offline, and the cards keep their order.
- "Full in (estimate)" gives every day the same weight after an upgrade to Proxmox 9.
- Backup, schedule and restore forms offer only storage of the node they work on, and a restore names that node.
- The result of a space or compatibility check disappears once you change what was checked.
- The archive list no longer says "Loading" forever when there is no storage to read.

### Docker, Backup Server and settings
- A container that takes long to stop is "still stopping" instead of failed, and one that had already stopped is no longer an error.
- When Docker breaks off in the middle of an answer, the page says so instead of waiting forever. When NEXUS itself did not answer, the page no longer blames the Docker socket.
- Exported settings can be imported again; an export with a long history was too large.
- An unreachable Proxmox or Backup Server always gives a reason, and the log of every Backup Server task opens.

## 2.17.1 — Accurate numbers and honest status — 2026-12-31

### Power & Cost
- Monthly cost, the 2-month bill and CO₂ now use Proxmox's own **30-day CPU average**. Before, the load of that very second was multiplied into a monthly bill. Overview and Power & Cost share the same maths and always agree.
- The 24-hour graph and its min/avg/max cover the full 24 hours; before, they covered only the last 2.
- UPS runtime uses real battery energy (V × Ah) instead of the UPS watt rating, which overstated it about 8 times. Saved settings are converted.
- Guest power is split by CPU cores really used, and the idle server has its own row.
- EAC rates show their month and warn once they are from an earlier one. "Check now" says so when it could not go online, and typed rates are no longer overwritten by a slow check.

### Connection and alerts
- When Proxmox or NEXUS stops answering, the top bar, sidebar and Overview say **Not responding**, and every page shows a banner with the age of the numbers, the reason and a Retry button. Before, everything kept saying "Live & online".
- Alerts reload about once a minute, and a tab you come back to refreshes at once. "Live" is no longer shown while auto-refresh is paused.
- A missing reading is no longer stored as 0%, and can neither raise nor resolve an alert.

### Charts and history
- The 24h, 30d and 1y charts cover their whole period on Proxmox 9, which sends more points than the dashboard kept. Averages and peaks use every point.
- Memory history now works for the Proxmox host; it was always empty. Charts leave a gap where the server was off.

### Overview, guests, storage and health
- Host updates say **Can't check** when Proxmox refuses the list, instead of "Up to date". Package names, versions and enabled repositories are read correctly.
- Disk temperature is shown, and a failing disk is red.
- VM disks show their size instead of "0%", because Proxmox does not report how full they are. Unreachable storage reads **Offline**, and another pool that is nearly full is named on the Overview.
- Templates are marked, can be cloned but not started, and no longer count as guests.
- Failed tasks are red, and long task logs keep their end. "Runway" is now "Full in (estimate)" and says what it is based on.
- Server Health gives the reason when a list could not be read instead of "(0)" or "Disabled", and shows the real state of HA guests, SDN zones and the node firewall.
- **Fixed possible data loss:** saving the settings of a guest whose details had failed to load would have wiped its notes and tags.

### Backups, schedules and Backup Server
- A scheduled backup shows how it really ended. A failed one used to keep a green "accepted"; now it is red, and a backup that fails after it started is also reported to the webhook and in History.
- A schedule in the hour the clocks skip in spring (such as the "Weekly Sun 03:00" preset) is no longer lost, and the page names the timezone and clock the schedules use.
- Backups are read from a node that is online. With the first node switched off, the page claimed "No backup archives found".
- **Fixed a wrong-guest mix-up:** when the selected guest disappeared, the form showed another one but still sent the old one.
- A backup or restore check that could not run is red instead of looking passed, and only names what it really checked.
- Backup Server lists scheduled verification and clean-up tasks, shows failures in red, and says when a datastore cannot be read instead of "0%".

### Docker, apps and settings
- Containers that are unhealthy, crash-looping, paused or have crashed are shown as such, and a list that could not be loaded no longer reads as 0 or "none".
- "Update available" appears only when no recorded digest matches the registry.
- The limits form shows the container's real limits or nothing, and says when Docker kept the old ones. (Docker can change a limit, but not remove it.)
- Settings shows no default values while the status is unknown. "Refresh" on Operations reloads the open tab, and the Command Palette finds every container.
- Proxmox errors include the reason it gave, such as the missing permission. Dates from another year show the year.

## 2.17.0 — Calm UX Polish, Alert Bell, Health Strip & Smart App Launcher — 2026-12-31
- Added a **top-bar Alert Bell** (`AppShell.tsx`) showing unacknowledged alerts (with 1-click acknowledge) and new NEXUS version notifications.
- Updated **Overview** (`OverviewView.tsx`) with a compact **Power & Health strip** (estimated `W` + `€/mo`, real Proxmox load average, SMART disk health/temp, and pending APT updates), collapsed the setup checklist by default once Proxmox and guests are connected, and removed leftover blue/cyan hover accents so everything matches the active theme palette.
- Simplified **Operations** tabs (`OperationsView.tsx`) to plain-English labels (**Backups**, **Schedules**, **Server Health**, **History**) and hid **Backup Server (PBS)** when not configured.
- Added a **Cards / Table** toggle and quick **Snapshot** button to **VMs & Containers** (`ComputeView.tsx`) with full theme accent consistency.
- Upgraded **App Launcher** (`AppsView.tsx`) to suggest running Docker containers with published TCP ports as 1-click **"Add shortcut"** chips and match the active theme palette.

## 2.16.2 — Simplified Power & Cost view — 2026-12-31
- Redesigned **Power & Cost** (`web/src/views/PowerView.tsx`) into a calm, plain-English layout showing just **Per month**, **2-month ΑΗΚ bill**, **Power right now**, a simple *"Do you have a smart plug?"* switch, and the 24-hour graph.
- Moved all ΑΗΚ line items (`Energy`, `Network`, `Fuel adj.`, `PSO`, `RES levy`, `VAT`), hardware fine-tuning, guest CPU split, savings table, UPS calculator, and CO₂ notes inside a collapsible **Show ΑΗΚ bill details & extras** drawer.
- Fixed the misleading hardcoded `14.3 W` sanity-check text so the explanation always matches the active watts, and clarified why the graph stays flat in fixed smart-plug mode.

## 2.16.1 — Auto-synced Cyprus EAC Tariff 01 (Dec 2026 FAC 9.63 c/kWh) — 2026-12-31
- Updated default Cyprus EAC fuel adjustment from mid-year `€0.0600` to verified **December 2026 `€0.0963/kWh`** (`€0.3358/kWh` all-in at 5% VAT).
- Added `data/eac-tariff.json` (bundled in `Dockerfile`) and cached `GET /api/power/eac-rate` backend endpoint so Power & Cost auto-syncs updated Cyprus EAC rates without fragile scraping.
- Added **Auto-sync EAC tariff** toggle, **Sync now** button, official EAC page link, 2026 FAC quick-presets (`Dec 9.63c`, `Nov 9.73c`, `Avg 6.00c`, `Low 2.38c`), and automatic migration from `nexus_power_cfg_v1` preserving hardware calibration.

## 2.16.0 — Power & Cost tab (Cyprus EAC Tariff 01) — 2026-12-31
- Added the **Power & Cost** view (`web/src/views/PowerView.tsx`), wired into the sidebar, mobile More sheet, and Command Palette (`Ctrl+K`).
- Pre-configured with editable 2026 **Cyprus EAC (ΑΗΚ) Domestic Tariff 01** defaults (energy `€0.1789`, network `€0.0393`, adjustable monthly fuel adjustment, PSO `€0.0005`, VAT-exempt RES levy `€0.0050`, VAT presets `5%`/`9%`/`19%`, optional bi-monthly fixed charges `€8.94 + VAT`), plus a flat `€/kWh` mode.
- Includes live CPU-based wall-watt estimation (with hardware presets, PSU efficiency, extra HDD watts, or smart-plug measured override), 24h power curve from NEXUS metrics, bi-monthly EAC bill, Cyprus CO₂ footprint (`505 g/kWh` default), per-guest active CPU share split, what-if watt-savings table, UPS runtime estimator, and copyable summary.
- Added `web/src/test/PowerView.test.tsx`.

## 2.15.2 — Calm warm palette & quieter UX polish — 2026-12-31
- Replaced the cold blue/indigo default palette with a calm warm charcoal (`#121312`), carbon (`#050504`), and warm alabaster paper (`#f6f4ef`) surface system plus 6 muted low-strain accents (`Sage` default, `Sand`, `Stone`, `Moss`, `Clay`, `Mist`).
- Removed neon blur blobs, glossy button gradients, and hard accent glows; softened meters (`4px`), chart strokes/fills, brand mark, login backdrop, and Overview header for a calmer day-to-day experience.

## 2.15.1 — Fix black screen on boot (React hook order) & data: font CSP — 2026-12-31
- Fixed React error #310 (`Rendered more hooks than during the previous render`) caused by `refreshStatus` `useCallback` appearing after early `if (!booted)` / `if (authNeeded)` returns in `web/src/App.tsx`.
- Added `data:` to `font-src` CSP directive in `src/server.js` so Vite-inlined `.woff2` font subsets load with zero CSP warnings.
- Added `web/src/test/App.test.tsx` to cover the full boot-to-Overview transition in CI.

## 2.15.0 — Appearance Studio, live features, GHCR, and automated UI/mock tests — 2026-12-31
- **Appearance Studio & UI modernization:** Added 6 live-switchable accent palettes (`Indigo`, `Cyan`, `Emerald`, `Ocean`, `Amber`, `Rose`), 3 surface themes (`Slate Dark`, `Midnight OLED`, `Pearl Light`), and `Comfortable` / `Compact` density modes via the header popover and Settings. Upgraded `BrandMark`, hero Overview banner, frosted glass cards, dynamic Recharts series colors, and live CPU/RAM mini bars in the sidebar.
- **New features:**
  - **Guest settings editor & Compute polish:** Edit VM/LXC notes, tags, and `Start at boot` (`onboot`) via `PATCH /api/resources/:node/:type/:vmid/settings`, tag pills on guest cards, and guest sorting (`ID`, `Name`, `CPU %`, `RAM %`, `Running`).
  - **Live Docker log streaming:** Server-Sent Events toggle (`GET /api/docker/containers/:id/logs/stream`) with bounded 400-line buffer, auto-scroll, and clean teardown.
  - **State import & session management:** Added `POST /api/import-state` (deduplicated import of bookmarks, backup policies, and maintenance windows), `POST /api/auth/logout-all` (**Sign out others**), and `TZ` / alert thresholds / active session count / `TRUST_PROXY` in `/api/status` and Settings.
  - **Trusted reverse proxy:** Added optional `TRUST_PROXY` (`false` default) for login rate-limiting behind Caddy/Traefik.
  - **PBS envelope fix:** Preserved top-level PBS response envelope (`total`, `active`) in `pbsRequest()` so tail log fetching triggers against real PBS servers.
- **GHCR pre-built images & CI upgrades:** Added `.github/workflows/ghcr.yml`, `docker-compose.ghcr.yml`, `NEXUS_USE_GHCR=true` support in `run.sh`/`quick-install.sh`, `shellcheck` + `docker build` + Vitest checks in `ci.yml`, Vitest UI tests under `web/src/test/`, and mock-HTTPS integration tests in `tests/live-mocks.test.js`.

## 2.14.0 — React UI, persistent sessions, quick-install, and hardening — 2026-12-31

### UI & offline assets
- Added the React, Vite, and Tailwind CSS dashboard under `web/` with dark/light theme support, Command Palette (`Ctrl+K` / `Cmd+K`), and responsive mobile navigation while retaining `public/` as the legacy fallback UI.
- Self-hosted `@fontsource/inter`, `@fontsource/jetbrains-mono`, `@xterm/xterm`, `@xterm/addon-fit`, and `@novnc/novnc` `1.7.0` inside the React build so the primary UI requires zero external CDN requests.
- Added inline live `TaskMonitor` polling Proxmox UPID status and logs across Compute (clone, create, snapshot), Backups (snapshot, backup, restore), and PBS (restore).
- Integrated the standalone `login-overlay-fix.css` patch into `public/styles.css` so the legacy live-mode login screen renders as a full-screen overlay and respects `[hidden]`.
- Aligned cache-busting query strings (`?v=2.14.0`), UI, documentation, and package versions to `2.14.0`, and modernized `public/setup.html`.

### Features & persistence
- Added persistent SHA-256-hashed sessions (`/data/sessions.json`, mode `0600`) so active logins survive container restarts without storing raw session IDs on disk.
- Added custom App Launcher bookmarks persisted in `/data/bookmarks.json` (mode `0600`, HTTP/HTTPS validated, no embedded credentials, up to 50 entries).
- Added multi-format HTTPS webhook support (`NEXUS_WEBHOOK_FORMAT=auto|generic|discord|ntfy|telegram` and `NEXUS_TELEGRAM_CHAT_ID`).
- Added secret-free state export (`GET /api/export-state`) downloading policies, maintenance windows, bookmarks, alerts, and audit events as JSON.
- Added cached GitHub update checking (`GET /api/update-check`) with graceful offline fallback.

### Installer, Docker & CI/release hardening
- Added `install.sh` and updated `setup-live.sh` for one-command live setup (`APP_MODE=live`), scrypt password hash and `SESSION_SECRET` generation, optional read-only Proxmox CA mounting (`docker-compose.ca.yml`), `COOKIE_SECURE` preservation on re-runs, CA readability warnings, and live `testConnection()` verification.
- Added `quick-install.sh` for pull-and-install/update without `git clone`, with `NEXUS_VERSION` tag pinning, `curl --config -` token handling (avoiding `/proc/*/cmdline` exposure), `umask 022`, safe `.env`/CA/`docker-compose.local.yml` preservation, clean code-directory replacement, modified Compose backups, robust `.env` parsing, and a 30-second healthcheck retry loop.
- Updated `run.sh` to support `docker-compose.local.yml`, robust `.env` parsing, `0755` `COMPOSE_PROJECTS_ROOT` creation with `.` / `..` segment rejection and UID 1000 readability checks, CA readability checks, `DOCKER_GID` drift detection, complete `disable-docker` cleanup, resilient `doctor` diagnostics (dynamic `PORT`, socket access inside container), `mktemp` trap cleanup, and non-git `update` guidance.
- Hardened `Dockerfile` (`package-lock.json` copy, `CMD ["node", "src/server.js"]`, default `ENV TZ=UTC`), `.dockerignore` (recursive secret/cert/artifact exclusions), `docker-compose.yml` (`NEXUS_BIND_HOST`, dynamic `PORT` healthcheck with `AbortSignal.timeout(4000)` and `start_period: 15s`, `TZ`, `json-file` log rotation), `.env.example` (empty `COMPOSE_PROJECTS_ROOT`, documented `TZ=UTC`), and `.gitignore`.
- Standardized `deploy-to-lxc.sh` and `deploy-to-lxc.ps1` default target to `/opt/nexus`, excluded secrets/certs/`web/node_modules`/`web/dist` while preserving `.env.example`, made `quick-install.sh` executable, skipped re-prompting when remote `APP_MODE=live`, and added temp archive cleanup on errors.
- Upgraded CI and release workflows to Node 24-native action majors (`actions/checkout@v6`, `actions/setup-node@v6`, `softprops/action-gh-release@v3`), added permissions/concurrency/Compose validation in `ci.yml`, added tag-vs-package version checks, JS syntax checks, React UI build, consistent `nexus-server-manager/` archive root layout, and `SHA256SUMS` generation in `release.yml`.
- Expanded `scripts/release-check.sh` with `web/` audit, CycloneDX SBOM, typecheck/build, and shell syntax checks across all `.sh` scripts.
- Isolated `tests/audit.test.js` and `tests/api-smoke.test.js` temporary data directories with cleanup and child-process exit awaiting.
- Updated `docs-SECURITY.md`, `docs-ROADMAP.md`, and `README.md` to accurately document Compose update/locking, VNC ticket handling, CSRF/throttling, hashed sessions, bookmark validation, webhook `redirect: 'error'` and formats, CA mounts, `ALLOW_FORCE_STOP`, outbound `/api/update-check`, `/api/export-state`, legacy CSP allowance, and offline caveats.
- Updated `publish-github.sh` / `publish-github.ps1` defaults to `kotsioskl2/nexus-prox-manager` and added `.gitattributes` for LF shell scripts.

## 2.13.0 — Live-mode security hardening

- Require an exact same-origin `Origin` header for live-mode login, logout and state-changing API requests.
- Reject missing, malformed and cross-origin origin values.
- Keep demo-mode test workflows and read-only GET requests unchanged.
- Expire stale login-attempt entries and cap the tracker at 10,000 source-address entries.
- Add live-mode integration coverage for login, protected mutations and logout origin checks.

## 2.12.0 — Read-only deployment diagnostics — 2026-12-30

- Added a Settings-page diagnostics report for mode, Proxmox configuration, live authentication, HTTPS transport, PBS/Docker integration, Compose project path, persistent data access and webhook configuration.
- Added an authenticated diagnostics API that returns only status and explanatory text; it never returns secrets, token IDs or webhook URLs.
- Checks are read-only and do not probe, restart or modify external services.
- Added API and module regression coverage.

## 2.11.0 — Compose update history and rollback references

- Added persistent Compose update history (bounded to 100 entries) with success/failure outcome, timestamps, configuration SHA-256 fingerprint and before/after runtime references when available.
- Added a read-only history API and mobile UI history panel.
- Pre-update runtime references support manual rollback preparation; automatic rollback is deliberately not claimed or attempted.
- History does not copy Compose files or environment secrets and is stored under `NEXUS_DATA_DIR` with restrictive permissions.

## 2.10.0 — Docker resource and restart-policy management

- Added a controlled Docker container configuration editor for memory limits, CPU quotas and restart policies.
- Applies changes through the Docker Engine container-update API without recreating the container.
- Limits inputs to validated, bounded fields; arbitrary HostConfig updates and Docker exec remain unavailable.
- Requires the operator to type `UPDATE <container-name>` before applying changes.
- Added audit events, demo-mode simulation, API tests and Docker Engine mock coverage.
- Updated release documentation and aligned package/lockfile/UI versions.

## 2.9.0 — Safer Docker Compose stack updates

- Added a one-step Compose Update workflow: validate the effective Compose model, pull configured images, then recreate changed services in detached mode.
- Kept the workflow non-destructive to named volumes and bind-mounted data; it does not run `down`, remove orphan containers, prune images or delete volumes.
- Added per-project operation locking, bounded command output/timeouts and audit events through the existing Compose action route.
- Added regression coverage for update sequencing and UI confirmation.

## 2.8.0

- Added graphical QEMU VM console support through Proxmox VNC proxy and noVNC 1.6.0.
- Added authenticated, one-use NEXUS WebSocket sessions and a server-side TLS relay to Proxmox.
- Kept Proxmox API credentials server-side; only the short-lived VNC ticket needed for the RFB challenge is passed to the authenticated browser session.
- Restricted graphical console support to QEMU VMs; LXC guests retain the xterm.js terminal.
- Added validation, relay and UI regression tests.

## 2.7.0

- Added live PBS restore task monitoring directly in the restore workflow, including status polling, bounded recent task output, and clear success/failure states.
- Restore responses now include the destination node so the UI can query the exact Proxmox task.
- Added demo restore task status coverage.

## 2.6.0

- Added a guarded PBS snapshot restore workflow for VM and LXC backups through the matching Proxmox VE PBS storage integration.
- Revalidates the exact PBS snapshot and its current verification state before accepting a restore.
- Requires a new cluster-wide unused guest ID and a typed confirmation; existing guests cannot be overwritten.
- Blocks snapshots with failed verification and requires the stronger `RESTORE UNVERIFIED PBS <id>` phrase for unverified snapshots.
- Confirms the PBS datastore is configured as an active Proxmox VE PBS storage and validates optional destination storage type and availability.
- Added a mobile-friendly restore form, audit events, demo simulation and regression/API smoke tests.

## 2.5.0

- Replaced the guest command-only display with a full xterm.js terminal renderer, including ANSI colour/control sequences, cursor movement, scrollback and interactive terminal applications.
- Added fit-based terminal sizing and resize propagation to the Proxmox termproxy session.
- Kept a bounded plain-text command fallback if the pinned xterm.js assets cannot load.
- Pinned xterm.js 5.5.0 and addon-fit 0.10.0 via jsDelivr; no third-party code is executed inline.
- Kept the existing one-use server-side Proxmox terminal ticket and authenticated WebSocket bridge unchanged.
- Added UI contract tests for the terminal renderer, resize handling, fallback and pinned asset policy.

## 2.4.0

- Added authenticated LXC command terminals and QEMU serial terminals from guest details.
- Added one-use, eight-second terminal session handles; Proxmox tickets and API secrets remain backend-only.
- Added QEMU serial-port discovery/selection, stopped-guest gating and `VM.Console` permission guidance.
- Fixed serial-port selection being omitted from the Proxmox `termproxy` request.
- Added WebSocket stream backpressure so slow mobile clients do not grow unbounded relay buffers.
- Documented minimum Proxmox VE 9 package versions for API-token guest terminals.
- Added a server-side TLS WebSocket bridge with origin/session checks, bounded handshake parsing, malformed-upgrade rejection and ticket-echo filtering.
- Added the Proxmox xterm.js-mode Referer needed when creating termproxy sessions and documented PVE 9 API-token ticket compatibility.
- Added bridge and guest-console tests.

## 2.3.0

- Added a PVE-to-PBS guest coverage comparison using guest type and ID.
- Shows which Proxmox VMs/LXCs have no matching snapshot in visible PBS datastores.
- Clarifies that snapshot presence and freshness do not establish backup-policy compliance.

## 2.2.0

- Added a per-guest PBS backup freshness view, grouping the newest dated VM/LXC snapshot across visible datastores.
- Added freshness bands and summary counts for snapshots older than 24 and 72 hours.
- Clearly labels freshness as informational rather than proof of backup policy coverage.
- Added read-only task status and log inspection for backup, verification and maintenance tasks.
- Bounded task logs to 200 lines and 1,000 characters per line, with strict UPID validation and safe normalized output.
- Added inline task-log viewer to the PBS Operations panel, including clear error and failed-task states.
- Tightened PBS custom-CA configuration validation and documented the read-only container CA mount.
- Added normalizer, task-identifier and API smoke tests.

## 2.0.0 — Proxmox Backup Server visibility — 2026-12-30

- Added optional independent PBS HTTPS integration with its own API token and custom CA path.
- Added read-only datastore capacity and deduplication summaries, snapshot inventory and per-snapshot verification state.
- Added verify-job schedule visibility and recent backup, verify, restore, prune, GC and sync task outcomes.
- Added request concurrency and response-size bounds, datastore identifier validation and safe normalized output fields.
- Added clear unconfigured and per-scope permission-error states; no verify, prune, delete, restore or PBS configuration-change operations are exposed.
- Added PBS normalizer and API smoke tests.

## 1.9.0 — Maintenance window planner — 2026-12-30

- Added persistent one-off maintenance windows scoped to a Proxmox node, with validated start time, duration and notes.
- Added scheduled/completed/cancelled lifecycle controls and deletion.
- Added optional one-time 30-minute HTTPS webhook reminders; failed webhook attempts are retried and successful reminders are not repeated.
- No VM/LXC shutdown, node reboot, package installation, network change or other host action is triggered automatically.
- Added API smoke tests and persistence/reminder lifecycle coverage.

## 1.8.0 — Cluster quorum and HA visibility — 2026-12-30

- Added read-only cluster quorum, Corosync membership and node online/offline status.
- Added safe-field HA resource and manager-status inventory.
- Added a mobile-friendly cluster health panel and refresh control. No migration, fencing or HA state changes are exposed.
- Added cluster normalizer and API smoke tests.

## 1.7.0 — Proxmox SDN inventory — 2026-12-30

- Added read-only cluster SDN zones and VNET inventory with per-node zone status.
- Normalized VLAN/VXLAN tags, VLAN-aware and isolated-port flags while allowing for missing permissions.
- Added a mobile-friendly SDN panel and refresh control. No SDN create/edit/apply endpoints are exposed.
- Added SDN normalizer and API smoke tests.

## 1.6.0 — Storage alerts and first-run deployment repair — 2026-12-30

- Added threshold-crossing alerts for each Proxmox storage pool, independently keyed by node and pool, with automatic resolution and optional HTTPS webhook notification.
- Added `ALERT_STORAGE_THRESHOLD` (default 90%) and validation for the new threshold setting.
- Added a complete `.env.example` template; the existing start/setup/deploy scripts referenced it but it was missing from the repository, breaking clean first-run setup.
- Added integration coverage for storage alert firing, non-repetition, pool isolation and automatic resolution.

## 1.5.0 — Firewall visibility and guest performance history — 2026-12-30

- Added read-only cluster, node and per-guest firewall options, policies and rule inventory.
- Distinguished an inaccessible firewall API scope from a firewall explicitly reported as disabled.
- Added per-VM and per-LXC CPU/memory RRD history with 1h, 24h, 7d, 30d and 1y views and average/peak summaries.
- Added validated guest RRD endpoints and demo API coverage; live queries are GET-only and require VM.Audit permission.
- Fixed firewall enabled-rule normalization so an already-normalized disabled rule remains disabled.
- Added guest RRD and firewall API regression tests.

## 1.4.0 — Resource planning and host maintenance visibility — 2026-12-30

- Added a live VM/LXC pre-creation capacity preview for host RAM currently free, configured guest RAM commitments, configured vCPU commitments and selected storage headroom.
- Added server-side disk-space preflight against the latest Proxmox storage inventory before submitting a guest-creation task.
- Added a read-only Proxmox host maintenance centre for pending package updates, APT repositories and recent package transaction history.
- Package index refresh, package installation and repository modification are not exposed; API permission errors are reported explicitly.
- Corrected network inventory so missing interface active state is rendered as unknown, not as down.
- Added capacity, APT normalization, disk preflight and API smoke tests.

## 1.3.0 — Network visibility and Docker update checks — 2026-12-30

- Added on-demand comparison of local Docker image repository digests against remote registry digests, with safe states for updates, multi-platform review, current images, unavailable tags and authentication requirements.
- Added registry comparison UI with bounded concurrency and no automatic image pulls, recreation, restart or deletion.
- Expanded read-only host network inventory to show bridge ports, VLAN-aware state and VLAN ID ranges, bond mode/slaves, address/gateway, MTU and autostart.
- Expanded guest detail inspection to include configured virtual NICs and selected bridge, VLAN, firewall, MAC and IP configuration fields.
- Kept host networking read-only; there are no bridge, VLAN, bond or firewall editing operations.
- Added Docker registry and network-inventory test coverage.

## 1.2.0 — Docker registry update visibility — 2026-12-30

- Added on-demand comparison of local Docker image repository digests against the remote registry using the Docker Engine distribution-inspect API.
- Added clear states for up-to-date images, changed digests, multi-platform manual-review cases, private-registry authentication requirements, missing tags and unavailable registries.
- Limited checks to 40 tags per request and four concurrent registry lookups; registry checks have bounded timeouts.
- Added a mobile-friendly update review panel with summary counts and manual check action.
- No automatic image pulls, container recreation, restart, image deletion or credential storage is exposed.
- Added mock Engine API coverage for matching digests, changed digests, multi-platform digests and 401 authentication responses.

## 1.1.0 — Storage capacity intelligence — 2026-12-30

- Added authenticated per-node/per-storage Proxmox RRD history API with hour, day, week, month and year ranges.
- Added storage usage history chart plus used, free and total capacity summaries.
- Added a linear storage growth-rate and estimated runway indicator, clearly labelled as a trend estimate rather than a guarantee.
- Added storage RRD normalization tests and demo API coverage.
- Kept the entire feature read-only; no pool creation, resizing, formatting or cleanup actions were introduced.

## 1.0.0 — Docker maintenance centre — 2026-12-30

- Added a read-only Docker maintenance report using the Docker Engine image, container and system disk-usage APIs.
- Identifies unused and dangling images, stopped containers and containers whose reported status is unhealthy.
- Shows an advisory estimate of unused image-cache bytes and includes Docker Engine disk-usage details when supported.
- Added maintenance recommendations to the Docker page with responsive summary cards and severity labels.
- Explicitly exposes no prune, delete, volume removal or automatic cleanup action; all recommendations require manual review.
- Added Docker adapter and demo API smoke coverage for maintenance reporting.

## 0.9.0 — Backup lifecycle and restore preflight — 2026-12-30

- Added backup archive catalogue metadata: guest/type, file name, creation time, age, size and explicit `not-verified` integrity state.
- Added configurable, per-guest retention review with newest-N protection and age-window protection; older archives are flagged for manual review only.
- Added restore preflight that checks the selected archive still exists on source storage, validates archive type, checks cluster-wide VM/CT ID availability and validates target storage content compatibility (`images` or `rootdir`).
- Repeats restore preflight server-side immediately before accepting a restore task to reduce stale-selection and duplicate-ID errors.
- Added Operations UI for retention review and a restore compatibility report; no automated deletion or destructive retention API was added.
- Added backup lifecycle unit tests and demo API smoke coverage.

## 0.8.0 — Cluster monitoring and RRD history — 2026-12-30

- Added authenticated per-node Proxmox RRD history API with hour, day, week, month and year ranges.
- Added responsive CPU and memory history charts with per-node selection and average/peak summaries.
- Added a cluster node health panel showing online state, CPU, memory and uptime for every discovered node.
- Added warning/critical alert severity and automatic resolution timestamps when metrics return below threshold.
- Expanded API, RRD normalization and alert lifecycle tests.

## 0.7.0 — Operational preflight and alert centre — 2026-12-30

- Added persistent threshold-alert history and per-alert acknowledgement in Operations.
- Added audit entries for alert acknowledgements.
- Added read-only backup destination capacity preflight with previous-archive or configured-disk reference sizing.
- Marked all backup estimates as advisory; NEXUS never reserves capacity or blocks an operator based on estimates.
- Added read-only Compose runtime inspection for per-container state, health, exit code and published ports.
- Expanded adapter and API tests for alert lifecycle, backup preflight and Compose runtime inspection.

## 0.6.0 — 2026-12-30

- Added validated QEMU VM creation from discovered ISO files.
- Added validated, unprivileged LXC creation from discovered templates.
- Added Docker image inventory and controlled Compose project discovery/actions.
- Added strict project-root containment, fixed command arguments, no-shell process execution, and typed confirmation for Compose down.
- Added provisioning and Compose API smoke tests plus adapter tests.
- Updated optional Docker integration to install Docker CLI and Compose plugin.

## 0.5.0 — Scheduled operations and alerting

- Added persistent recurring backup policies with weekday/time selection, pause/resume and delete controls.
- Added a server-side scheduler that submits due Proxmox vzdump tasks once per scheduled minute and records last-run state.
- Added persisted CPU/RAM samples and configurable threshold-crossing webhook alerts.
- Added an HTTPS-only webhook test endpoint and server-side notification delivery for scheduled backup outcomes.
- Added automation UI to the Operations page.
- Fixed `setup-live.sh` by restoring its missing safe `.env` setter function.
- Added automation validation, scheduler, webhook and threshold tests.

## 0.4.0 — Backup recovery and guided live setup

- Added backup archive discovery by Proxmox storage.
- Added guarded restore of VM and LXC backups into a new guest ID; overwrite/identity replacement is deliberately unsupported in this workflow.
- Added typed restore confirmation and audit events.
- Added restore form to Operations with archive type matching and destination storage selection.
- Added interactive `setup-live.sh` to configure the dedicated Proxmox API token and NEXUS login without sending secrets to the browser or chat.
- Existing rollback and Docker socket controls remain feature-gated / opt-in.

## 0.3.0

- Added an optional Docker Engine control centre with container inventory, Compose project grouping, start/stop/restart, inspect and recent logs.
- Added a separate Docker Compose override and `./run.sh docker` workflow. The Docker socket remains unmounted by default and must be enabled deliberately.
- Added Docker Engine and per-container runtime statistics when the daemon exposes them.
- Added guest detail inspection, full guest cloning with new-ID/name validation, snapshot inventory and feature-gated snapshot rollback with typed `ROLLBACK <VMID>` confirmation.
- Added per-disk Proxmox SMART inventory where the API token has permission and the host supports it.
- Added updated mobile navigation, responsive Docker cards, container inspector and guest detail modal.
- Expanded smoke and unit tests for Docker inventory, identifier validation, API routes, clone validation and audit events.

## 0.2.0

- Initial authenticated Proxmox control-centre foundation with guest power operations, storage/network/service inventory, snapshots, backups and audit history.
