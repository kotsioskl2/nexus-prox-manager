#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

TMP_FILES=()
cleanup_tmp() {
  if [[ ${#TMP_FILES[@]} -gt 0 ]]; then
    rm -f "${TMP_FILES[@]}"
  fi
}
trap cleanup_tmp EXIT

for command in docker; do
  command -v "$command" >/dev/null 2>&1 || { echo "ERROR: $command is not installed or not in PATH."; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "ERROR: Docker Compose v2 plugin is required."; exit 1; }

if [[ ! -f .env ]]; then cp .env.example .env; echo "Created .env with safe demo-mode defaults. Run ./install.sh to configure live Proxmox access."; fi
chmod 600 .env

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

set_env() {
  local key="$1" value="$2" tmp
  [[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || { echo "Newlines are not allowed in .env values."; exit 1; }
  tmp="$(mktemp)"
  TMP_FILES+=("$tmp")
  if grep -Eq "^[[:space:]]*${key}=" .env; then
    KEY="$key" VALUE="$value" awk '
      {
        line = $0
        sub(/\r$/, "", line)
        trimmed = line
        sub(/^[ \t]+/, "", trimmed)
        if (index(trimmed, ENVIRON["KEY"] "=") == 1) {
          print ENVIRON["KEY"] "=" ENVIRON["VALUE"]
          next
        }
        print line
      }
    ' .env > "$tmp"
  else
    cat .env > "$tmp"
    printf '\n%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  cat "$tmp" > .env
  chmod 600 .env
  rm -f "$tmp"
}

warn_if_unreadable_by_node() {
  local target="$1" label="$2" hint="${3:-chmod 0644}"
  [[ -e "$target" ]] || return 0
  local uid gid mode mode_dec need=8#400
  if [[ -d "$target" ]]; then need=8#500; fi
  uid="$(stat -c '%u' "$target" 2>/dev/null || echo '')"
  gid="$(stat -c '%g' "$target" 2>/dev/null || echo '')"
  mode="$(stat -c '%a' "$target" 2>/dev/null || echo '')"
  [[ -n "$uid" && -n "$gid" && -n "$mode" ]] || return 0
  mode_dec=$((8#$mode))
  local need_g=$((need >> 3))
  local need_o=$((need >> 6))
  if ! { (( uid == 1000 && (mode_dec & need) == need )) || (( gid == 1000 && (mode_dec & need_g) == need_g )) || (( (mode_dec & need_o) == need_o )); }; then
    echo "[WARN] $label may not be readable by container user node (UID 1000): $target (mode $mode, uid=$uid, gid=$gid). Hint: $hint \"$target\"" >&2
  fi
}

use_ghcr() {
  local val="${NEXUS_USE_GHCR:-}"
  if [[ -z "$val" ]]; then
    val="$(get_env NEXUS_USE_GHCR)"
  fi
  [[ "$val" == "true" && -f docker-compose.ghcr.yml ]]
}

compose() {
  local args=(docker compose -f docker-compose.yml)
  local ca_path
  ca_path="$(get_env PVE_CA_HOST_PATH)"
  if [[ -n "$ca_path" ]]; then
    [[ -f "$ca_path" ]] || { echo "ERROR: PVE_CA_HOST_PATH is set but file is missing: $ca_path"; exit 1; }
    warn_if_unreadable_by_node "$ca_path" "Proxmox CA certificate" "chmod 0644"
    args+=(-f docker-compose.ca.yml)
  fi
  if [[ "$(get_env USE_DOCKER_SOCKET)" == "true" ]]; then
    local sock_path actual_gid env_gid
    sock_path="$(get_env DOCKER_SOCKET_PATH)"
    sock_path="${sock_path:-/var/run/docker.sock}"
    [[ -S "$sock_path" ]] || { echo "ERROR: Docker socket was enabled but $sock_path is missing."; exit 1; }
    actual_gid="$(stat -c '%g' "$sock_path" 2>/dev/null || echo '')"
    env_gid="$(get_env DOCKER_GID)"
    if [[ -n "$actual_gid" && "$env_gid" != "$actual_gid" ]]; then
      echo "[WARN] DOCKER_GID (${env_gid:-unset}) does not match $sock_path group ID ($actual_gid). Run ./run.sh docker to refresh." >&2
    fi
    args+=(-f docker-compose.docker.yml)
  fi
  if use_ghcr; then
    args+=(-f docker-compose.ghcr.yml)
  fi
  if [[ -f docker-compose.local.yml ]]; then
    args+=(-f docker-compose.local.yml)
  fi
  "${args[@]}" "$@"
}

deploy_up() {
  if use_ghcr; then
    echo "Pulling pre-built GHCR image and starting NEXUS..."
    compose pull nexus
    compose up -d --no-build
  else
    echo "Building and starting NEXUS..."
    compose up -d --build
  fi
}

APP_PORT="$(get_env PORT)"
APP_PORT="${APP_PORT:-8091}"

case "${1:-start}" in
  start)
    deploy_up
    compose ps
    if [[ "$(get_env APP_MODE)" == "live" ]]; then
      echo "Mode: live — open http://<YOUR-DOCKER-LXC-IP>:${APP_PORT}"
    else
      echo "Mode: demo — run ./install.sh to connect a real Proxmox server."
      echo "Open http://<YOUR-DOCKER-LXC-IP>:${APP_PORT}"
    fi
    ;;
  docker)
    [[ -S /var/run/docker.sock ]] || { echo "ERROR: /var/run/docker.sock not found. Run this inside the Docker LXC where Docker Engine is installed."; exit 1; }
    SOCKET_GID="$(stat -c '%g' /var/run/docker.sock)"
    set_env DOCKER_SOCKET_PATH /var/run/docker.sock
    set_env DOCKER_GID "$SOCKET_GID"
    set_env USE_DOCKER_SOCKET true
    PROJECTS_ROOT="$(get_env COMPOSE_PROJECTS_ROOT)"
    PROJECTS_ROOT="${PROJECTS_ROOT:-/opt/compose-projects}"
    if [[ "$PROJECTS_ROOT" == "/" || ! "$PROJECTS_ROOT" =~ ^/[A-Za-z0-9._/-]+$ || "$PROJECTS_ROOT" =~ (^|/)\.\.?(/|$) ]]; then
      echo "ERROR: COMPOSE_PROJECTS_ROOT must be a simple absolute path without . or .. segments (letters, numbers, dot, underscore, slash or hyphen)."
      exit 1
    fi
    (umask 022 && mkdir -m 0755 -p -- "$PROJECTS_ROOT")
    warn_if_unreadable_by_node "$PROJECTS_ROOT" "Compose projects root" "chmod 0755"
    set_env COMPOSE_PROJECTS_ROOT "$PROJECTS_ROOT"
    echo "Enabling optional Docker Engine and Compose control with socket group ID $SOCKET_GID."
    echo "Compose project folders: $PROJECTS_ROOT/<project-name>/compose.yaml"
    echo "WARNING: Docker socket access is effectively administrative access to this Docker LXC."
    compose up -d --build
    compose ps
    ;;
  disable-docker)
    set_env USE_DOCKER_SOCKET false
    set_env DOCKER_SOCKET_PATH ''
    set_env DOCKER_GID ''
    set_env COMPOSE_PROJECTS_ROOT ''
    compose up -d --build
    echo "Docker socket integration disabled. Existing Docker workloads were not changed."
    ;;
  logs) compose logs -f --tail=150 nexus ;;
  status) compose ps ;;
  restart) compose restart nexus ;;
  stop) compose stop nexus ;;
  update)
    if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
      git pull --ff-only
    else
      echo "NOTE: No .git checkout detected; skipping git pull."
      echo "To pull the latest release from GitHub without git, run:"
      echo "  curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash"
    fi
    deploy_up
    compose ps
    ;;
  doctor)
    echo "NEXUS deployment diagnostics"
    if docker info >/dev/null 2>&1; then
      echo "[OK] Docker daemon reachable"
    else
      echo "[WARN] Docker daemon is not reachable"
    fi
    if compose config --quiet; then
      echo "[OK] Compose configuration valid"
    else
      echo "[WARN] Compose configuration validation failed"
    fi
    if use_ghcr; then
      echo "[INFO] Pre-built GHCR image override active: docker-compose.ghcr.yml"
    fi
    if [[ -f docker-compose.local.yml ]]; then
      echo "[INFO] Local Compose override active: docker-compose.local.yml"
    fi
    [[ -f .env ]] && echo "[OK] .env exists" || { echo "[WARN] .env missing; run ./install.sh first"; }
    if [[ "$(get_env APP_MODE)" == "live" ]]; then
      [[ -n "$(get_env PVE_TOKEN_SECRET)" ]] && echo "[OK] Proxmox token secret configured" || echo "[WARN] Proxmox token secret missing"
      [[ -n "$(get_env APP_PASSWORD_HASH)" ]] && echo "[OK] NEXUS password hash configured" || echo "[WARN] NEXUS password hash missing"
      CA_PATH="$(get_env PVE_CA_HOST_PATH)"
      if [[ -n "$CA_PATH" ]]; then
        if [[ -f "$CA_PATH" ]]; then
          echo "[OK] Proxmox CA file exists: $CA_PATH"
          warn_if_unreadable_by_node "$CA_PATH" "Proxmox CA certificate" "chmod 0644"
        else
          echo "[WARN] Proxmox CA file missing: $CA_PATH"
        fi
      else
        echo "[INFO] Using system CA trust for Proxmox TLS"
      fi
    else
      echo "[INFO] Demo mode is active; run ./install.sh to configure live Proxmox mode"
    fi
    if [[ "$(get_env USE_DOCKER_SOCKET)" == "true" ]]; then
      SOCK_PATH="$(get_env DOCKER_SOCKET_PATH)"
      SOCK_PATH="${SOCK_PATH:-/var/run/docker.sock}"
      if [[ -S "$SOCK_PATH" ]]; then
        echo "[OK] Docker socket present: $SOCK_PATH"
        ACTUAL_GID="$(stat -c '%g' "$SOCK_PATH" 2>/dev/null || echo '')"
        ENV_GID="$(get_env DOCKER_GID)"
        if [[ -n "$ACTUAL_GID" && "$ENV_GID" == "$ACTUAL_GID" ]]; then
          echo "[OK] DOCKER_GID matches $SOCK_PATH ($ACTUAL_GID)"
        else
          echo "[WARN] DOCKER_GID (${ENV_GID:-unset}) does not match $SOCK_PATH group ID (${ACTUAL_GID:-unknown}); run ./run.sh docker"
        fi
      else
        echo "[WARN] Docker socket is enabled in .env but is missing: $SOCK_PATH"
      fi
      PROJECTS_ROOT="$(get_env COMPOSE_PROJECTS_ROOT)"
      if [[ -n "$PROJECTS_ROOT" && -d "$PROJECTS_ROOT" ]]; then
        warn_if_unreadable_by_node "$PROJECTS_ROOT" "Compose projects root" "chmod 0755"
      fi
      if compose ps --status running -q nexus 2>/dev/null | grep -q .; then
        if compose exec -T nexus node -e "const fs=require('node:fs'); const p=process.env.DOCKER_SOCKET_PATH||'/var/run/docker.sock'; fs.accessSync(p, fs.constants.R_OK|fs.constants.W_OK);" >/dev/null 2>&1; then
          echo "[OK] Docker socket is accessible inside container"
        else
          echo "[WARN] Docker socket is not accessible inside container (check DOCKER_GID and mount)"
        fi
      fi
    else
      echo "[INFO] Docker integration is disabled"
    fi
    if compose ps --status running -q nexus 2>/dev/null | grep -q .; then
      if compose exec -T nexus node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8091) + '/api/health', { signal: AbortSignal.timeout(4000) }).then(async r=>{const d=await r.json(); console.log('[INFO] NEXUS health:',JSON.stringify(d)); process.exit(r.ok?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})"; then
        :
      else
        echo "[WARN] NEXUS health check failed"
      fi
    else
      echo "[INFO] NEXUS container is not currently running"
    fi
    ;;
  *) echo "Usage: ./run.sh [start|docker|disable-docker|logs|status|restart|stop|update|doctor]"; exit 2 ;;
esac
