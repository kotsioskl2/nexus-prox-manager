#!/usr/bin/env bash
# One-command pull-and-install (or auto-update) from GitHub without git clone.
# Usage:
#   Public repo:  curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash
#   Pinned tag:   curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | NEXUS_VERSION=v2.15.0 bash
#   Pre-built:    curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | NEXUS_USE_GHCR=true bash
#   Private repo: export GITHUB_TOKEN=YOUR_TOKEN
#                 curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash
set -Eeuo pipefail
umask 022

OWNER="${GITHUB_OWNER:-kotsioskl2}"
REPO="${GITHUB_REPO:-nexus-prox-manager}"
BRANCH="${GITHUB_BRANCH:-main}"
VERSION="${NEXUS_VERSION:-}"
USE_GHCR="${NEXUS_USE_GHCR:-}"
INSTALL_DIR="${NEXUS_INSTALL_DIR:-/opt/nexus}"

if [[ ! "$OWNER" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,38}$ ]]; then
  echo "ERROR: Invalid GITHUB_OWNER."
  exit 2
fi
if [[ ! "$REPO" =~ ^[A-Za-z0-9._-]{1,100}$ || "$REPO" == "." || "$REPO" == ".." ]]; then
  echo "ERROR: Invalid GITHUB_REPO."
  exit 2
fi
if [[ -n "$VERSION" ]]; then
  if [[ ! "$VERSION" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9.]+)?$ ]]; then
    echo "ERROR: Invalid NEXUS_VERSION (expected format like 2.14.0 or v2.14.0)."
    exit 2
  fi
  TAG="v${VERSION#v}"
  REF_LABEL="tag ${TAG}"
else
  if [[ -z "$BRANCH" || "$BRANCH" == /* || "$BRANCH" == */ || ! "$BRANCH" =~ ^[A-Za-z0-9._/-]{1,128}$ || "$BRANCH" =~ (^|/)\.\.?(/|$) ]]; then
    echo "ERROR: Invalid GITHUB_BRANCH."
    exit 2
  fi
  REF_LABEL="branch ${BRANCH}"
fi
if [[ -n "$USE_GHCR" && "$USE_GHCR" != "true" && "$USE_GHCR" != "false" ]]; then
  echo "ERROR: Invalid NEXUS_USE_GHCR (expected true or false)."
  exit 2
fi
if [[ -z "$INSTALL_DIR" || "$INSTALL_DIR" == "/" || "$INSTALL_DIR" != /* || "$INSTALL_DIR" == *$'\n'* || "$INSTALL_DIR" == *$'\r'* || "$INSTALL_DIR" =~ (^|/)\.\.?(/|$) ]]; then
  echo "ERROR: NEXUS_INSTALL_DIR must be a safe absolute path (not / and no . or .. path segments)."
  exit 2
fi
if [[ -n "${GITHUB_TOKEN:-}" && ( "$GITHUB_TOKEN" == *$'\n'* || "$GITHUB_TOKEN" == *$'\r'* ) ]]; then
  echo "ERROR: GITHUB_TOKEN must not contain newlines."
  exit 2
fi

for cmd in curl tar docker; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "ERROR: Missing required command: $cmd"; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "ERROR: Docker Compose v2 plugin is required."; exit 1; }

get_env() {
  local key="$1" val=""
  [[ -f .env ]] || return 0
  val="$(KEY="$key" awk '
    {
      line = $0
      sub(/\r$/, "", line)
      trimmed = line
      sub(/^[ \t]+/, "", trimmed)
      prefix = ENVIRON["KEY"] "="
      if (index(trimmed, prefix) == 1) {
        v = substr(trimmed, length(prefix) + 1)
        found = 1
      }
    }
    END { if (found) print v }
  ' .env)"
  val="${val#"${val%%[![:space:]]*}"}"
  val="${val%"${val##*[![:space:]]}"}"
  if [[ ${#val} -ge 2 ]]; then
    if [[ "${val:0:1}" == '"' && "${val: -1}" == '"' ]]; then
      val="${val:1:${#val}-2}"
    elif [[ "${val:0:1}" == "'" && "${val: -1}" == "'" ]]; then
      val="${val:1:${#val}-2}"
    fi
  fi
  printf '%s' "$val"
}

TMP_DIR="$(mktemp -d)"
STAGING_DIR=""
trap 'rm -rf "$TMP_DIR" ${STAGING_DIR:+"$STAGING_DIR"}' EXIT

if [[ -n "$VERSION" ]]; then
  if [[ -n "${GITHUB_TOKEN:-}" ]]; then
    ARCHIVE_URL="https://api.github.com/repos/${OWNER}/${REPO}/tarball/refs/tags/${TAG}"
  else
    ARCHIVE_URL="https://github.com/${OWNER}/${REPO}/archive/refs/tags/${TAG}.tar.gz"
  fi
else
  if [[ -n "${GITHUB_TOKEN:-}" ]]; then
    ARCHIVE_URL="https://api.github.com/repos/${OWNER}/${REPO}/tarball/${BRANCH}"
  else
    ARCHIVE_URL="https://github.com/${OWNER}/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
  fi
fi

echo "==> Downloading ${OWNER}/${REPO} (${REF_LABEL}) from GitHub..."
if [[ -n "${GITHUB_TOKEN:-}" ]]; then
  ESCAPED_TOKEN="${GITHUB_TOKEN//\\/\\\\}"
  ESCAPED_TOKEN="${ESCAPED_TOKEN//\"/\\\"}"
  if ! printf 'header = "Authorization: Bearer %s"\nheader = "Accept: application/vnd.github+json"\n' "$ESCAPED_TOKEN" \
    | curl -fsSL --config - -o "${TMP_DIR}/nexus.tar.gz" "$ARCHIVE_URL"; then
    echo "ERROR: Download failed from ${ARCHIVE_URL}"
    echo "If the repository is private, pass a read-only GitHub token via GITHUB_TOKEN=... (or make the repository public)."
    exit 1
  fi
else
  if ! curl -fsSL -o "${TMP_DIR}/nexus.tar.gz" "$ARCHIVE_URL"; then
    echo "ERROR: Download failed from ${ARCHIVE_URL}"
    echo "If the repository is private, pass a read-only GitHub token via GITHUB_TOKEN=... (or make the repository public)."
    exit 1
  fi
fi

echo "==> Extracting files..."
tar -xzf "${TMP_DIR}/nexus.tar.gz" -C "$TMP_DIR"
shopt -s nullglob
dirs=("$TMP_DIR"/*/)
shopt -u nullglob
SRC_DIR="${dirs[0]:-}"
SRC_DIR="${SRC_DIR%/}"
if [[ -z "$SRC_DIR" || ! -f "${SRC_DIR}/package.json" ]]; then
  echo "ERROR: Downloaded archive does not look like NEXUS."
  exit 1
fi

mkdir -p "$INSTALL_DIR"
echo "==> Updating ${INSTALL_DIR} (existing .env, CA certs, docker-compose.local.yml, and Docker volumes are preserved)..."

shopt -s dotglob nullglob
for item in "${SRC_DIR}"/*; do
  base="$(basename -- "$item")"
  [[ "$base" == "." || "$base" == ".." ]] && continue
  # Always preserve local secrets, certificates, and local Compose overrides.
  if [[ "$base" == ".env" || ( "$base" == .env.* && "$base" != ".env.example" ) ]]; then
    continue
  fi
  if [[ "$base" == *.pem || "$base" == *.crt || "$base" == *.key || "$base" == "docker-compose.local.yml" ]]; then
    continue
  fi
  if [[ -d "$item" ]]; then
    case "$base" in
      src|public|web|scripts)
        STAGING_DIR="${INSTALL_DIR}/.${base}.staging.$$"
        rm -rf "$STAGING_DIR"
        cp -R "$item" "$STAGING_DIR"
        chmod -R a+rX "$STAGING_DIR"
        rm -rf "${INSTALL_DIR:?}/${base:?}"
        mv "$STAGING_DIR" "${INSTALL_DIR}/${base}"
        STAGING_DIR=""
        ;;
      *)
        mkdir -p "${INSTALL_DIR}/${base}"
        cp -R "${item}/." "${INSTALL_DIR}/${base}/"
        chmod -R a+rX "${INSTALL_DIR}/${base}"
        ;;
    esac
  else
    if [[ "$base" == docker-compose*.yml && -f "${INSTALL_DIR}/${base}" ]] && ! cmp -s "$item" "${INSTALL_DIR}/${base}"; then
      BACKUP_FILE="${INSTALL_DIR}/${base}.bak.$(date +%Y%m%d%H%M%S)"
      cp -p "${INSTALL_DIR}/${base}" "$BACKUP_FILE"
      echo "==> Backed up modified ${base} to ${BACKUP_FILE}"
    fi
    cp -f "$item" "${INSTALL_DIR}/${base}"
    chmod a+r "${INSTALL_DIR}/${base}"
  fi
done
shopt -u dotglob nullglob

cd "$INSTALL_DIR"
chmod +x install.sh setup-live.sh run.sh deploy-to-lxc.sh publish-github.sh quick-install.sh scripts/release-check.sh

if [[ -f .env && "$(get_env APP_MODE)" == "live" ]]; then
  EFFECTIVE_GHCR="${USE_GHCR:-$(get_env NEXUS_USE_GHCR)}"
  if [[ "$EFFECTIVE_GHCR" == "true" && -f docker-compose.ghcr.yml ]]; then
    echo "==> Existing live configuration detected. Pulling GHCR image and restarting automatically..."
  else
    echo "==> Existing live configuration detected. Rebuilding and restarting automatically..."
  fi
  if [[ -n "$USE_GHCR" ]]; then
    NEXUS_USE_GHCR="$USE_GHCR" ./run.sh start
  else
    ./run.sh start
  fi
  APP_PORT="$(get_env PORT)"
  APP_PORT="${APP_PORT:-8091}"
  echo "==> Waiting for health check on http://127.0.0.1:${APP_PORT}/api/health (up to 30s)..."
  HEALTH_OK=false
  for _ in $(seq 1 15); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${APP_PORT}/api/health"; then
      echo
      HEALTH_OK=true
      break
    fi
    sleep 2
  done
  if [[ "$HEALTH_OK" != true ]]; then
    echo "ERROR: NEXUS failed health check on http://127.0.0.1:${APP_PORT}/api/health after 30s."
    echo "Inspect logs with: cd ${INSTALL_DIR} && ./run.sh logs"
    exit 1
  fi
  echo "==> NEXUS updated! Open http://<YOUR-LXC-IP>:${APP_PORT}/ and press Ctrl+Shift+R."
else
  echo "==> First-time setup: launching interactive live installer..."
  if [[ -n "$USE_GHCR" ]]; then
    echo "NOTE: NEXUS_USE_GHCR=${USE_GHCR} requested; after ./install.sh finishes, add NEXUS_USE_GHCR=${USE_GHCR} to ${INSTALL_DIR}/.env to use pre-built GHCR images on ./run.sh start/update."
  fi
  if [[ -t 0 ]]; then
    ./install.sh
  elif (: </dev/tty) 2>/dev/null; then
    ./install.sh </dev/tty
  else
    echo "NOTE: No interactive terminal detected. Run: cd ${INSTALL_DIR} && ./install.sh"
    exit 0
  fi
fi
