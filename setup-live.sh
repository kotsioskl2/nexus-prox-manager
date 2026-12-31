#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd "$(dirname -- "$0")"

TMP_FILES=()
cleanup_tmp() {
  if [[ ${#TMP_FILES[@]} -gt 0 ]]; then
    rm -f "${TMP_FILES[@]}"
  fi
}
trap cleanup_tmp EXIT

for cmd in docker openssl python3; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Missing required command: $cmd"; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "Docker Compose v2 plugin is required."; exit 1; }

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

warn_if_unreadable_by_node() {
  local target="$1" label="$2" hint="${3:-chmod 0644}"
  [[ -e "$target" ]] || return 0
  local uid gid mode mode_dec need=8#400
  uid="$(stat -c '%u' "$target" 2>/dev/null || echo '')"
  gid="$(stat -c '%g' "$target" 2>/dev/null || echo '')"
  mode="$(stat -c '%a' "$target" 2>/dev/null || echo '')"
  [[ -n "$uid" && -n "$gid" && -n "$mode" ]] || return 0
  mode_dec=$((8#$mode))
  local need_g=$((need >> 3))
  local need_o=$((need >> 6))
  if ! { (( uid == 1000 && (mode_dec & need) == need )) || (( gid == 1000 && (mode_dec & need_g) == need_g )) || (( (mode_dec & need_o) == need_o )); }; then
    echo "WARN: $label may not be readable by container user node (UID 1000): $target (mode $mode, uid=$uid, gid=$gid). For a public CA certificate, run: $hint \"$target\""
  fi
}

echo "NEXUS live-mode configuration"
echo "This requires an already-created, dedicated Proxmox API token."
echo "Do NOT use root credentials or paste credentials into chat."
echo
read -r -p "NEXUS login username [admin]: " APP_USER
APP_USER="${APP_USER:-admin}"
read -r -p "Proxmox HTTPS URL (e.g. https://192.168.1.10:8006): " PVE_URL
PVE_URL="${PVE_URL%/}"
read -r -p "Proxmox API token ID (e.g. nexus@pve!nexus): " PVE_TOKEN_ID
read -r -s -p "Proxmox API token secret: " PVE_TOKEN_SECRET
echo
if [[ -z "$PVE_TOKEN_SECRET" ]]; then echo "Proxmox API token secret cannot be empty."; exit 1; fi
read -r -p "Proxmox CA certificate path (optional, for self-signed/private CA): " PVE_CA_HOST_PATH
if [[ -n "$PVE_CA_HOST_PATH" ]]; then
  # shellcheck disable=SC2088
  if [[ "$PVE_CA_HOST_PATH" == "~/"* ]]; then PVE_CA_HOST_PATH="${HOME}/${PVE_CA_HOST_PATH#~/}"; fi
  [[ -f "$PVE_CA_HOST_PATH" ]] || { echo "CA certificate file not found: $PVE_CA_HOST_PATH"; exit 1; }
  PVE_CA_HOST_PATH="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$PVE_CA_HOST_PATH")"
  warn_if_unreadable_by_node "$PVE_CA_HOST_PATH" "Proxmox CA certificate" "chmod 0644"
fi
read -r -s -p "Choose NEXUS web password (12+ characters): " APP_PASSWORD
echo
if [[ ${#APP_PASSWORD} -lt 12 ]]; then echo "Password must be at least 12 characters."; exit 1; fi

python3 - "$PVE_URL" "$PVE_TOKEN_ID" "$APP_USER" <<'PY'
import re,sys,urllib.parse
url,token,user=sys.argv[1:]
p=urllib.parse.urlparse(url)
if p.scheme!='https' or not p.hostname or p.username or p.password or p.query or p.fragment or p.path not in ('','/'):
    raise SystemExit("PVE_URL must be an HTTPS origin such as https://192.168.1.10:8006")
if not re.fullmatch(r'[A-Za-z0-9._-]{1,64}@[A-Za-z0-9._-]{1,64}![A-Za-z0-9._-]{1,64}',token):
    raise SystemExit("Token ID format should look like user@realm!token-name")
if not re.fullmatch(r'[A-Za-z0-9._-]{1,64}',user):
    raise SystemExit("NEXUS username may contain letters, numbers, dot, underscore and hyphen.")
PY

echo "Creating password hash using a temporary Node container..."
APP_PASSWORD_HASH="$(printf '%s' "$APP_PASSWORD" | docker run --rm -i node:22-alpine node -e "let p=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',c=>p+=c); process.stdin.on('end',()=>{const {randomBytes,scryptSync}=require('node:crypto'); const s=randomBytes(16); console.log(s.toString('hex')+':'+scryptSync(p,s,64).toString('hex'))})")"
unset APP_PASSWORD
SESSION_SECRET="$(openssl rand -hex 32)"

if [[ ! -f .env ]]; then cp .env.example .env; fi
chmod 600 .env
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
EXISTING_COOKIE_SECURE="$(get_env COOKIE_SECURE)"
set_env APP_MODE live
set_env APP_USER "$APP_USER"
set_env APP_PASSWORD_HASH "$APP_PASSWORD_HASH"
set_env SESSION_SECRET "$SESSION_SECRET"
set_env PVE_URL "$PVE_URL"
set_env PVE_TOKEN_ID "$PVE_TOKEN_ID"
set_env PVE_TOKEN_SECRET "$PVE_TOKEN_SECRET"
if [[ -n "$PVE_CA_HOST_PATH" ]]; then
  set_env PVE_CA_HOST_PATH "$PVE_CA_HOST_PATH"
  set_env PVE_CA_FILE /run/secrets/pve-ca.pem
else
  set_env PVE_CA_HOST_PATH ""
  set_env PVE_CA_FILE ""
fi
if [[ -z "$EXISTING_COOKIE_SECURE" ]]; then
  set_env COOKIE_SECURE false
fi
unset PVE_TOKEN_SECRET APP_PASSWORD_HASH SESSION_SECRET

compose() {
  local args=(docker compose -f docker-compose.yml)
  if [[ -n "$PVE_CA_HOST_PATH" ]]; then
    args+=(-f docker-compose.ca.yml)
  fi
  if [[ "$(get_env USE_DOCKER_SOCKET)" == "true" ]]; then
    local sock_path
    sock_path="$(get_env DOCKER_SOCKET_PATH)"
    sock_path="${sock_path:-/var/run/docker.sock}"
    [[ -S "$sock_path" ]] || { echo "ERROR: Docker socket was enabled in .env but $sock_path is missing."; exit 1; }
    args+=(-f docker-compose.docker.yml)
  fi
  if [[ -f docker-compose.local.yml ]]; then
    args+=(-f docker-compose.local.yml)
  fi
  "${args[@]}" "$@"
}

APP_PORT="$(get_env PORT)"
APP_PORT="${APP_PORT:-8091}"

echo
echo "Live configuration saved to .env (permissions 600)."
echo "Snapshot rollback remains disabled. Docker socket integration remains opt-in."
compose up -d --build
compose ps

echo
echo "Checking the live Proxmox API connection..."
API_OK=false
for attempt in {1..15}; do
  echo "Attempt ${attempt}/15..."
  if compose exec -T nexus node --input-type=module -e "import { testConnection } from './src/proxmox.js'; const result = await testConnection(); console.log(JSON.stringify(result));"; then
    API_OK=true
    break
  fi
  sleep 2
done
if [[ "$API_OK" != true ]]; then
  echo "ERROR: NEXUS started, but the Proxmox API check failed."
  echo "Check the URL, token, ACLs, and TLS certificate (for self-signed Proxmox certs, re-run ./install.sh with the Proxmox CA file path)."
  echo "Inspect logs with: ./run.sh logs"
  exit 1
fi

echo
echo "NEXUS is installed in LIVE mode and connected to Proxmox at http://<YOUR-DOCKER-LXC-IP>:${APP_PORT}"
echo "For remote access, use a private VPN or HTTPS reverse proxy (and set COOKIE_SECURE=true behind HTTPS)."
