#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd "$(dirname -- "$0")"

for cmd in docker openssl python3; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Missing required command: $cmd"; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "Docker Compose v2 plugin is required."; exit 1; }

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
  if [[ "$PVE_CA_HOST_PATH" == "~/"* ]]; then PVE_CA_HOST_PATH="${HOME}/${PVE_CA_HOST_PATH#~/}"; fi
  [[ -f "$PVE_CA_HOST_PATH" ]] || { echo "CA certificate file not found: $PVE_CA_HOST_PATH"; exit 1; }
  PVE_CA_HOST_PATH="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$PVE_CA_HOST_PATH")"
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
set_env COOKIE_SECURE false
unset PVE_TOKEN_SECRET APP_PASSWORD_HASH SESSION_SECRET

compose() {
  local args=(docker compose -f docker-compose.yml)
  if [[ -n "$PVE_CA_HOST_PATH" ]]; then
    args+=(-f docker-compose.ca.yml)
  fi
  if grep -q '^USE_DOCKER_SOCKET=true$' .env 2>/dev/null; then
    [[ -S /var/run/docker.sock ]] || { echo "ERROR: Docker socket was enabled in .env but /var/run/docker.sock is missing."; exit 1; }
    args+=(-f docker-compose.docker.yml)
  fi
  "${args[@]}" "$@"
}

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
echo "NEXUS is installed in LIVE mode and connected to Proxmox at http://<YOUR-DOCKER-LXC-IP>:8091"
echo "For remote access, use a private VPN or HTTPS reverse proxy (and set COOKIE_SECURE=true behind HTTPS)."
