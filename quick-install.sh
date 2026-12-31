#!/usr/bin/env bash
# One-command pull-and-install (or auto-update) from GitHub without git clone.
# Usage:
#   Public repo:  curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash
#   Private repo: export GITHUB_TOKEN=YOUR_TOKEN
#                 curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash
set -Eeuo pipefail

OWNER="${GITHUB_OWNER:-kotsioskl2}"
REPO="${GITHUB_REPO:-nexus-prox-manager}"
BRANCH="${GITHUB_BRANCH:-main}"
INSTALL_DIR="${NEXUS_INSTALL_DIR:-/opt/nexus}"

if [[ -z "$INSTALL_DIR" || "$INSTALL_DIR" == "/" || "$INSTALL_DIR" != /* || "$INSTALL_DIR" == *".."* ]]; then
  echo "ERROR: NEXUS_INSTALL_DIR must be a safe absolute path (not / and no ..)."
  exit 2
fi

for cmd in curl tar docker; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "ERROR: Missing required command: $cmd"; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "ERROR: Docker Compose v2 plugin is required."; exit 1; }

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

ARCHIVE_URL="https://api.github.com/repos/${OWNER}/${REPO}/tarball/${BRANCH}"
if [[ -z "${GITHUB_TOKEN:-}" ]]; then
  ARCHIVE_URL="https://github.com/${OWNER}/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
fi

echo "==> Downloading ${OWNER}/${REPO} (${BRANCH}) from GitHub..."
CURL_ARGS=(-fsSL -o "${TMP_DIR}/nexus.tar.gz")
if [[ -n "${GITHUB_TOKEN:-}" ]]; then
  CURL_ARGS+=(-H "Authorization: Bearer ${GITHUB_TOKEN}" -H "Accept: application/vnd.github+json")
fi
if ! curl "${CURL_ARGS[@]}" "$ARCHIVE_URL"; then
  echo "ERROR: Download failed from ${ARCHIVE_URL}"
  echo "If the repository is private, pass a read-only GitHub token via GITHUB_TOKEN=... (or make the repository public)."
  exit 1
fi

echo "==> Extracting files..."
tar -xzf "${TMP_DIR}/nexus.tar.gz" -C "$TMP_DIR"
SRC_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [[ -z "$SRC_DIR" || ! -f "${SRC_DIR}/package.json" ]]; then
  echo "ERROR: Downloaded archive does not look like NEXUS."
  exit 1
fi

mkdir -p "$INSTALL_DIR"
# Preserve existing local secrets/certs (.env, .env.backup.*, pve-ca.pem, etc.) — they are not in the GitHub archive.
echo "==> Updating ${INSTALL_DIR} (existing .env, CA certs, and Docker volumes are preserved)..."
cp -a "${SRC_DIR}/." "${INSTALL_DIR}/"
cd "$INSTALL_DIR"
chmod +x install.sh setup-live.sh run.sh deploy-to-lxc.sh publish-github.sh quick-install.sh scripts/release-check.sh

if [[ -f .env ]] && grep -q '^APP_MODE=live$' .env; then
  echo "==> Existing live configuration detected. Rebuilding and restarting automatically..."
  ./run.sh start
  sleep 3
  if command -v curl >/dev/null 2>&1; then
    echo "==> Health check:"
    curl -fsS http://127.0.0.1:8091/api/health || true
    echo
  fi
  echo "==> NEXUS updated! Open http://<YOUR-LXC-IP>:8091/ and press Ctrl+Shift+R."
else
  echo "==> First-time setup: launching interactive live installer..."
  if [[ -t 0 ]]; then
    ./install.sh
  elif [[ -r /dev/tty ]]; then
    ./install.sh </dev/tty
  else
    echo "NOTE: No interactive terminal detected. Run: cd ${INSTALL_DIR} && ./install.sh"
    exit 0
  fi
fi
