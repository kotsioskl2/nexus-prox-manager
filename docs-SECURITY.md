# NEXUS security model and deployment checklist

## Before live mode

- Create a dedicated Proxmox API user and token for NEXUS; do not use `root@pam`.
- Grant read-only access first. Add only the VM power, snapshot, backup and clone permissions needed for the specific operations you intend to use. For full cloning, Proxmox documents `VM.Clone` on the source, `VM.Allocate` on the destination VM ID or pool, and `Datastore.AllocateSpace` on used storage; `SDN.Use` may also be needed for SDN bridges/VNets.
- Keep the token secret in the backend `.env` file. Never put it in browser code or a URL. Guest terminals also require `VM.Console` on the selected guest path (`/vms/<VMID>`), or an inherited ACL on `/vms`. Grant it only to the guests that should be accessible from NEXUS.
- Use HTTPS for the Proxmox endpoint and validate its certificate. Do not disable TLS verification.
- Use a long unique NEXUS password hash and a random `SESSION_SECRET` of at least 32 characters.
- Set `COOKIE_SECURE=true` when NEXUS is served behind HTTPS.
- Keep access on a private LAN or VPN such as Tailscale/WireGuard. Do not expose port 8091 or Proxmox port 8006 directly to the public internet.
- Back up the `nexus_data` Docker volume if you want to preserve the audit history.

## Docker socket warning

- Docker integration is disabled by default. Enable it only with `./run.sh docker` after reviewing this warning.
- A Docker daemon socket is effectively a root-equivalent control interface for the Docker host. A process that can use it can typically start privileged containers or mount host filesystems even if the NEXUS process itself is non-root and has Linux capabilities dropped.
- Therefore, when enabled, NEXUS should be treated as a highly trusted administrator application. Use a private LAN/VPN, strong NEXUS authentication, HTTPS when remote, and a dedicated Docker LXC rather than the Proxmox host.
- The Docker socket is mounted only into NEXUS when the separate `docker-compose.docker.yml` override is active. The app exposes a narrow API allowlist (inventory, inspect, logs, image inventory, start, graceful stop, restart, bounded container memory/CPU/restart-policy updates and controlled Compose project operations); it does not expose arbitrary exec, image pruning, volume deletion or host shell routes. Container configuration updates accept only `Memory`, `NanoCpus` and `RestartPolicy`, are bounded and validated, require typing `UPDATE <container-name>`, and are audited. They use Docker Engine dynamic update and do not recreate the container.
- Compose project folders are mounted read-only and are limited to one named child directory per project. NEXUS invokes a fixed Docker CLI executable using a fixed argument list, with no shell interpolation. It allows only `pull`, `up -d` and `down`; `down` requires typing the project name.
- **Only put trusted Compose projects in `COMPOSE_PROJECTS_ROOT`.** Compose files can request privileged containers, host bind mounts, builds, secrets and network access. Read-only mounting prevents NEXUS from editing the project files, but it does not make the requested Docker workload safe. A Compose project operation still has the authority of the Docker daemon. Review each YAML file and any referenced Dockerfiles/env files before using the buttons.
- `./run.sh disable-docker` removes the socket mount from the NEXUS deployment; it does not stop or change existing Docker workloads.

## Operational boundaries

- NEXUS does not offer a Proxmox host shell, arbitrary Docker exec, disk formatting, storage destruction or firewall edits. Graphical QEMU consoles are guest-scoped through a short-lived VNC proxy; they do not expose the Proxmox host shell. Guest terminal access is limited to one selected QEMU/LXC guest and is separately authorized by `VM.Console`.
- Snapshot creation, rollback, backup, full clone, new guest creation and backup restore actions are explicit POST operations. VM/LXC creation only offers storage, install media and bridges returned by Proxmox and creates new guests stopped by default. Backup restore only creates a new guest ID; overwriting an existing guest is not exposed. The UI requires typed `RESTORE <new-id>` confirmation and validates the archive type and volume ID. Rollback requires a typed confirmation and a server-side feature flag. Full cloning allocates a complete copy of guest storage. The Proxmox API may return a UPID; inspect task status/logs before treating the work as complete.
- Guest terminal sessions are created on demand, held in memory for at most 8 seconds before use, and consumed once. The browser receives a random NEXUS session handle, not the Proxmox ticket or API token. The WebSocket bridge validates the Proxmox TLS certificate, applies stream backpressure, and is pinned to the guest named in that one-time session. The initial Proxmox authentication response is filtered so the short-lived ticket cannot be echoed back to the browser. A maximum of eight terminal sessions can be pending or active, with one active session per guest. No terminal session or command history is persisted.
- API-token WebSocket verification for guest terminals requires Proxmox VE 9 with at least qemu-server 9.1.7 and pve-container 6.1.3 (or newer). NEXUS does not yet auto-detect these package versions. Older PVE versions may reject token-owned VNC tickets; NEXUS does not bypass this with certificate-validation disabling or a stored Proxmox password. `VM.Console` is a powerful guest-access privilege: it permits interactive console access, and an LXC terminal can provide root-equivalent access inside that container. Scope the ACL to individual guest paths wherever possible.
- Snapshot rollback is disabled in live mode by default. Enable `ALLOW_SNAPSHOT_ROLLBACK=true` only after granting the correct Proxmox permission and understanding that the current state of the guest will be replaced by the selected snapshot. The user must type `ROLLBACK <VMID>` in the UI.
- Backup capacity preflight is advisory: it compares current free space with a prior archive size or configured virtual-disk capacity. It does not reserve space, know the future changed-block/compression ratio, or guarantee a successful backup.
- A backup is not a restore test. Verify backup files and practice recovery independently.
- A snapshot is not a substitute for an off-host backup.
- Demo mode is simulated. Never interpret its sample disk, network, Docker or service inventory as live measurements.
- Proxmox Backup Server is an optional, separate HTTPS integration. Its API token ID and secret are backend-only environment variables; use a dedicated least-privilege token with read/audit ACLs scoped to the datastores being monitored.
- PBS inventory and task-detail collection are GET-only. The separate PBS restore workflow is submitted through the matching PBS storage already configured in Proxmox VE; it revalidates the snapshot, blocks failed verification, requires a new guest ID and typed confirmation, and monitors the resulting Proxmox task. NEXUS does not start PBS verification jobs, prune, delete backups or change PBS configuration. A PBS-reported verification result is not a restore drill.
- If a PBS API scope returns 403, NEXUS reports the missing scope rather than prompting for an administrator token or widening permissions.

- Optional PBS inventory uses a separate HTTPS endpoint and backend-only API token. Datastore and task-log responses are bounded and normalized before returning to the browser; restore is a separately guarded Proxmox task, not a direct PBS mutation.
