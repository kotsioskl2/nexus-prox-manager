#!/usr/bin/env bash
set -Eeuo pipefail

TARGET="${1:-}"
REMOTE_DIR="${2:-nexus-server-manager}"
if [[ -z "$TARGET" || "$TARGET" == -* || "$TARGET" != *@* ]]; then
  echo "Usage: ./deploy-to-lxc.sh user@DOCKER-LXC-IP [remote-directory]"; exit 2
fi
for cmd in ssh tar; do command -v "$cmd" >/dev/null 2>&1 || { echo "Missing required local command: $cmd"; exit 1; }; done
if [[ ! "$REMOTE_DIR" =~ ^[A-Za-z0-9._/-]+$ || "$REMOTE_DIR" == /* || "$REMOTE_DIR" == *".."* ]]; then
  echo "Remote directory must be a simple relative path under the SSH user's home directory."; exit 2
fi
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
echo "Deploying NEXUS to $TARGET:~/$REMOTE_DIR"
echo "The existing Game Manager is not referenced or modified."
tar --exclude='./.git' --exclude='./.env' --exclude='./.env.local' --exclude='./node_modules' --exclude='./coverage' --exclude='./release-evidence' --exclude='./dist' -czf - . \
  | ssh "$TARGET" "mkdir -p \"\$HOME/$REMOTE_DIR\" && tar -xzf - -C \"\$HOME/$REMOTE_DIR\""
ssh "$TARGET" "bash -lc 'cd \"\$HOME/$REMOTE_DIR\" && command -v docker >/dev/null && docker compose version >/dev/null && chmod +x install.sh setup-live.sh run.sh publish-github.sh deploy-to-lxc.sh scripts/release-check.sh'"
echo "Files transferred. Starting the interactive live installer on the Docker LXC..."
ssh -t "$TARGET" "cd \"\$HOME/$REMOTE_DIR\" && ./install.sh"
echo
echo "Deployment and live Proxmox API verification completed."
echo "Open http://<DOCKER-LXC-IP>:8091"
