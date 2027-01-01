# NEXUS release scope and 3.0 readiness

See [CHANGELOG.md](CHANGELOG.md) for the current release.

NEXUS is a phone-first Proxmox and optional Docker management dashboard. The source has a broad feature set; the remaining work before 3.0 is primarily operational validation, edge-case hardening and documentation accuracy. A green automated suite is necessary, but it does not replace testing against the target Proxmox VE, PBS, Docker Engine and mobile browser.

## Shipped capabilities

### Proxmox VE
- Cluster, node, VM and LXC inventory; node health, CPU, RAM, uptime, storage and recent task details.
- Read-only cluster quorum, Corosync membership, HA state, SDN inventory, firewall posture, network interfaces, bridge/VLAN/bond details, disks/SMART and host package/repository visibility.
- VM/LXC start, graceful shutdown and reboot; guest details, virtual NIC configuration, snapshots, feature-gated rollback, full clone and manual backup.
- Guided VM creation from detected ISO files and unprivileged LXC creation from detected templates, with input validation and capacity preflight. New guests are stopped by default.
- Templates page: Proxmox's template list with search, downloads, uploads and links, containers made in one step, and commands or scripts run inside them with live output.
- Guest-scoped LXC terminal and QEMU serial terminal using self-hosted `@xterm/xterm` in the React UI (legacy `public/` fallback loads pinned xterm.js from jsDelivr with a plain-text fallback), plus a separate guest-scoped graphical QEMU console through a short-lived Proxmox VNC proxy and self-hosted `@novnc/novnc` `1.7.0`.
- Per-node, per-guest and per-storage RRD history, threshold alerts and storage trend estimates.
- Backup archive inventory, capacity preflight, non-destructive retention review, restore preflight and restore into a new guest ID only.

### Proxmox Backup Server
- Separate HTTPS endpoint and backend-only PBS API token.
- Datastore inventory, snapshot inventory, verification status, verification schedule inventory, freshness and guest-coverage comparisons.
- Bounded task status and log inspection.
- Guarded PBS snapshot restore through a matching PBS storage already configured in Proxmox VE, with verification checks, a new guest ID, typed confirmation and task monitoring.

### Docker and Compose (optional)
- Container and image inventory, runtime stats, inspection, bounded logs, start/stop/restart and read-only maintenance reporting.
- Registry digest comparison with clear handling for private registries and multi-platform images.
- Compose project discovery and runtime inspection; constrained `pull`, `up -d`, typed-confirmation `down` (`DOWN <project-name>`), and safe update (`config --quiet`, `pull`, `up --detach`) with per-project locking. Persistent update history records configuration fingerprints and pre/post runtime references for manual rollback preparation.
- Controlled container memory-limit, CPU-quota and restart-policy updates through the Docker Engine update API. The only writable fields are `Memory`, `NanoCpus` and `RestartPolicy`; updates require typing `UPDATE <container-name>` and are audited.

### Automation, security, UI and operations
- Offline-ready React/Vite/Tailwind UI in `web/` with self-hosted fonts, xterm.js and noVNC (zero external CDN requests); legacy `public/` UI remains as fallback and still references pinned CDN assets.
- Persistent scheduled backup policies, CPU/RAM/storage threshold alerts, acknowledgement/resolution history and optional HTTPS multi-format webhook notifications (`auto`, `generic`, `discord`, `ntfy`, `telegram`).
- Custom App Launcher bookmarks persisted in `/data/bookmarks.json` with strict HTTP/HTTPS validation.
- One-off maintenance windows and reminders; no automatic host reboot, guest shutdown or package installation.
- Live-mode login with persistent SHA-256-hashed sessions (`/data/sessions.json`), same-origin checks for writes/WebSockets, login throttling, backend-only API credentials, audit records, bounded requests and short-lived guest console sessions.
- Secret-free state export (`GET /api/export-state`) and optional cached GitHub update check (`GET /api/update-check`).
- Non-root application container, read-only application filesystem, dropped Linux capabilities, log rotation and no-new-privileges in the supplied Compose deployment, with preserved `docker-compose.local.yml` override support.
- One-command GitHub installation/update via `quick-install.sh` (supporting pinned `NEXUS_VERSION` tags) and checksummed release archives (`SHA256SUMS`).

## Deliberate product boundaries

These are not missing release blockers; they are intentionally outside NEXUS's supported scope unless a future project explicitly adds a carefully reviewed feature:

- No Proxmox host shell and no commands on the Proxmox host. The Templates page runs commands only inside the containers it made.
- No arbitrary Docker `exec` terminal. A mounted Docker socket is effectively root-equivalent on its Docker host; an unrestricted shell would materially increase the blast radius.
- No guest deletion, Docker container/image/volume deletion, automated pruning or automated backup-retention deletion.
- No disk formatting, storage-pool creation/destruction, host network/firewall editing or SDN configuration changes.
- No migration, fencing or HA state changes.
- No PBS individual-file restore workflow. NEXUS currently restores complete VM/LXC backups through the PVE integration; file-level recovery remains a separate capability and must not be implied by full-guest restore.
- No claim that a backup is recoverable merely because it appears in inventory or PBS reports a successful verification. Restore drills remain necessary.

## 3.0 Final release acceptance checklist

3.0 should be called final only after every applicable item below has been checked on the actual deployment, not just in mock tests.

### Deployment and security
- [ ] Deploy the exact 3.0 build into the dedicated Docker LXC and confirm any separate services (such as Game Manager) remain unchanged.
- [ ] Confirm NEXUS is reachable only from the intended LAN/VPN; use HTTPS for remote access and `COOKIE_SECURE=true` behind HTTPS.
- [ ] Confirm a dedicated, least-privilege Proxmox API token is used; test expected permission-denied states.
- [ ] Keep Docker socket integration disabled unless Docker management is deliberately enabled and trusted.
- [ ] Confirm custom overrides in `docker-compose.local.yml` survive updates via `quick-install.sh`.
- [ ] Back up and restore the persistent `/data` volume, including audit, session, bookmark and automation state, and verify `GET /api/export-state` contains no secrets.
- [ ] Confirm secrets are absent from browser responses, logs, release archives and Git history.

### Proxmox and recovery
- [ ] Test guest start, graceful shutdown, reboot, snapshot, clone and creation against a disposable guest.
- [ ] Test LXC terminal and QEMU serial terminal on a compatible PVE host.
- [ ] On the Templates page, upload a template, create a container from it and run commands in it.
- [ ] Test noVNC graphical console against a real VM and the target browser.
- [ ] Complete a real manual backup and restore it into a new guest ID.
- [ ] Complete a real PBS restore into a new guest ID and inspect the resulting task.
- [ ] Confirm failed/unverified backup states and insufficient permissions are clearly reported.

### Docker and monitoring
- [ ] Test container start/stop/restart and resource/restart-policy changes on a disposable container.
- [ ] Test Compose validation, pull, update and typed-confirmation down on a non-critical project.
- [ ] Confirm Compose update does not remove volumes or orphan containers.
- [ ] Confirm alerts, webhook delivery, scheduled backup policies and maintenance reminders persist across a NEXUS restart.

### Quality
- [ ] All automated tests pass from a clean extracted release.
- [ ] JavaScript/shell syntax checks, React UI typecheck/build, archive integrity and `SHA256SUMS` verification pass.
- [ ] Build and start the actual Docker image on the target architecture; confirm healthcheck and restart behaviour.
- [ ] Exercise the interface on a real phone and desktop browser.
- [ ] Review audit records for each mutating action and verify no sensitive tokens or console tickets are recorded.
- [ ] No known critical/high-severity release blocker remains.

## Release policy

- **2.10.0:** Docker resource and restart-policy configuration.
- **2.11.0:** Persistent Compose update history and manual rollback references.
- **2.12.0:** Read-only deployment diagnostics.
- **2.13.0:** Live-mode same-origin CSRF protection and bounded login throttling.
- **2.14.0:** React/Vite/Tailwind offline-ready UI, self-hosted fonts/xterm/noVNC `1.7.0`, persistent hashed sessions, multi-format webhooks, bookmarks, state export, update check, `quick-install.sh`, `docker-compose.local.yml`, one-command live installer (`install.sh` / `setup-live.sh`), optional Proxmox CA mount, Windows deploy parity and CI/release hardening with `SHA256SUMS`.
- **2.14.x:** Close remaining operational gaps found during live PVE/PBS/Docker testing; no feature should be declared live-tested based on mocks.
- **3.0.0:** Freeze the supported scope above, complete the acceptance checklist and publish a signed/checksummed final archive.

If a real-host test cannot be run, record it as unverified. Do not mark the product “final” by changing the version number alone.
