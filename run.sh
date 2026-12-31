#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

for command in docker; do
  command -v "$command" >/dev/null 2>&1 || { echo "ERROR: $command is not installed or not in PATH."; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "ERROR: Docker Compose v2 plugin is required."; exit 1; }

if [[ ! -f .env ]]; then cp .env.example .env; echo "Created .env with safe demo-mode defaults. Run ./install.sh to configure live Proxmox access."; fi
chmod 600 .env

set_env() {
  local key="$1" value="$2" tmp
  [[ "$value" != *$'\n'* ]] || { echo "Newlines are not allowed in .env values."; exit 1; }
  tmp="$(mktemp)"
  if grep -q "^${key}=" .env; then
    KEY="$key" VALUE="$value" awk 'index($0, ENVIRON["KEY"] "=") == 1 { print ENVIRON["KEY"] "=" ENVIRON["VALUE"]; next } { print }' .env > "$tmp"
  else
    cat .env > "$tmp"
    printf '\n%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  cat "$tmp" > .env
  chmod 600 .env
  rm -f "$tmp"
}

compose() {
  local args=(docker compose -f docker-compose.yml)
  if grep -q '^PVE_CA_HOST_PATH=.' .env 2>/dev/null; then
    local ca_path
    ca_path="$(grep -E '^PVE_CA_HOST_PATH=' .env | tail -n 1 | cut -d= -f2- || true)"
    [[ -f "$ca_path" ]] || { echo "ERROR: PVE_CA_HOST_PATH is set but file is missing: $ca_path"; exit 1; }
    args+=(-f docker-compose.ca.yml)
  fi
  if grep -q '^USE_DOCKER_SOCKET=true$' .env 2>/dev/null; then
    [[ -S /var/run/docker.sock ]] || { echo "ERROR: Docker socket was enabled but /var/run/docker.sock is missing."; exit 1; }
    args+=(-f docker-compose.docker.yml)
  fi
  "${args[@]}" "$@"
}

case "${1:-start}" in
  start)
    echo "Building and starting NEXUS..."
    compose up -d --build
    compose ps
    if grep -q '^APP_MODE=live$' .env 2>/dev/null; then
      echo "Mode: live — open http://<YOUR-DOCKER-LXC-IP>:8091"
    else
      echo "Mode: demo — run ./install.sh to connect a real Proxmox server."
      echo "Open http://<YOUR-DOCKER-LXC-IP>:8091"
    fi
    ;;
  docker)
    [[ -S /var/run/docker.sock ]] || { echo "ERROR: /var/run/docker.sock not found. Run this inside the Docker LXC where Docker Engine is installed."; exit 1; }
    SOCKET_GID="$(stat -c '%g' /var/run/docker.sock)"
    set_env DOCKER_SOCKET_PATH /var/run/docker.sock
    set_env DOCKER_GID "$SOCKET_GID"
    set_env USE_DOCKER_SOCKET true
    PROJECTS_ROOT="$(grep -E '^COMPOSE_PROJECTS_ROOT=' .env | tail -n 1 | cut -d= -f2- || true)"
    PROJECTS_ROOT="${PROJECTS_ROOT:-/opt/compose-projects}"
    [[ "$PROJECTS_ROOT" =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "ERROR: COMPOSE_PROJECTS_ROOT must be a simple absolute path (letters, numbers, dot, underscore, slash or hyphen)."; exit 1; }
    mkdir -p -- "$PROJECTS_ROOT"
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
    compose up -d --build
    echo "Docker socket integration disabled. Existing Docker workloads were not changed."
    ;;
  logs) compose logs -f --tail=150 nexus ;;
  status) compose ps ;;
  restart) compose restart nexus ;;
  stop) compose stop nexus ;;
  update)
    if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then git pull --ff-only; fi
    compose up -d --build
    compose ps
    ;;
  doctor)
    echo "NEXUS deployment diagnostics"
    docker info >/dev/null
    echo "[OK] Docker daemon reachable"
    compose config --quiet
    echo "[OK] Compose configuration valid"
    [[ -f .env ]] && echo "[OK] .env exists" || { echo "[WARN] .env missing; run ./install.sh first"; }
    if grep -q '^APP_MODE=live$' .env 2>/dev/null; then
      grep -q '^PVE_TOKEN_SECRET=.' .env && echo "[OK] Proxmox token secret configured" || echo "[WARN] Proxmox token secret missing"
      grep -q '^APP_PASSWORD_HASH=.' .env && echo "[OK] NEXUS password hash configured" || echo "[WARN] NEXUS password hash missing"
      if grep -q '^PVE_CA_HOST_PATH=.' .env 2>/dev/null; then
        CA_PATH="$(grep -E '^PVE_CA_HOST_PATH=' .env | tail -n 1 | cut -d= -f2- || true)"
        [[ -f "$CA_PATH" ]] && echo "[OK] Proxmox CA file exists: $CA_PATH" || echo "[WARN] Proxmox CA file missing: $CA_PATH"
      else
        echo "[INFO] Using system CA trust for Proxmox TLS"
      fi
    else
      echo "[INFO] Demo mode is active; run ./install.sh to configure live Proxmox mode"
    fi
    if grep -q '^USE_DOCKER_SOCKET=true$' .env 2>/dev/null; then
      [[ -S /var/run/docker.sock ]] && echo "[OK] Docker socket mounted" || echo "[WARN] Docker socket is enabled in .env but is not mounted here"
    else
      echo "[INFO] Docker integration is disabled"
    fi
    if compose ps --status running -q nexus | grep -q .; then
      compose exec -T nexus node -e "fetch('http://127.0.0.1:8091/api/health').then(async r=>{const d=await r.json(); console.log('[INFO] NEXUS health:',JSON.stringify(d)); process.exit(r.ok?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})"
    else
      echo "[INFO] NEXUS container is not currently running"
    fi
    ;;
  *) echo "Usage: ./run.sh [start|docker|disable-docker|logs|status|restart|stop|update|doctor]"; exit 2 ;;
esac
