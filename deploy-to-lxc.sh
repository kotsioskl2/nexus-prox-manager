#!/usr/bin/env bash
set -Eeuo pipefail

TARGET="${1:-}"
REMOTE_DIR="${2:-/opt/nexus}"
if [[ -z "$TARGET" || "$TARGET" == -* || "$TARGET" != *@* ]]; then
  echo "Usage: ./deploy-to-lxc.sh user@DOCKER-LXC-IP [remote-directory]"; exit 2
fi
for cmd in ssh tar find; do command -v "$cmd" >/dev/null 2>&1 || { echo "Missing required local command: $cmd"; exit 1; }; done

if [[ "$REMOTE_DIR" == /* ]]; then
  if [[ "$REMOTE_DIR" == "/" || ! "$REMOTE_DIR" =~ ^/[A-Za-z0-9._/-]+$ || "$REMOTE_DIR" =~ (^|/)\.\.?(/|$) ]]; then
    echo "Remote directory must be a safe absolute path (not / and no . or .. segments) or a relative path under \$HOME."; exit 2
  fi
  REMOTE_DISPLAY="$REMOTE_DIR"
  REMOTE_PATH_EXPR="'${REMOTE_DIR}'"
else
  if [[ ! "$REMOTE_DIR" =~ ^[A-Za-z0-9._/-]+$ || "$REMOTE_DIR" =~ (^|/)\.\.?(/|$) ]]; then
    echo "Remote directory must be a safe absolute path or a simple relative path under the SSH user's home directory."; exit 2
  fi
  # shellcheck disable=SC2088
  REMOTE_DISPLAY="~/$REMOTE_DIR"
  REMOTE_PATH_EXPR="\"\$HOME/${REMOTE_DIR}\""
fi

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

EXCLUDES=(
  --exclude='./.git'
  --exclude='./.env'
  --exclude='./node_modules'
  --exclude='./web/node_modules'
  --exclude='./web/dist'
  --exclude='./coverage'
  --exclude='./release-evidence'
  --exclude='./dist'
  --exclude='*.pem'
  --exclude='*.crt'
  --exclude='*.key'
)
while IFS= read -r -d '' env_file; do
  if [[ "$env_file" != "./.env.example" ]]; then
    EXCLUDES+=(--exclude="$env_file")
  fi
done < <(find . -path './.git' -prune -o -path './node_modules' -prune -o -path './web/node_modules' -prune -o \( -name '.env' -o -name '.env.*' \) -print0)

echo "Deploying NEXUS to ${TARGET}:${REMOTE_DISPLAY}"
echo "The existing Game Manager is not referenced or modified."
tar "${EXCLUDES[@]}" -czf - . \
  | ssh "$TARGET" "mkdir -p ${REMOTE_PATH_EXPR} && tar -xzf - -C ${REMOTE_PATH_EXPR}"
ssh "$TARGET" "bash -lc 'cd ${REMOTE_PATH_EXPR} && command -v docker >/dev/null && docker compose version >/dev/null && chmod +x install.sh setup-live.sh run.sh quick-install.sh publish-github.sh deploy-to-lxc.sh scripts/release-check.sh'"

REMOTE_APP_MODE="$(ssh "$TARGET" "bash -lc 'cd ${REMOTE_PATH_EXPR} && if [ -f .env ]; then awk -F= '\''{ line=\$0; sub(/\r\$/, \"\", line); sub(/^[ \t]+/, \"\", line); if (index(line, \"APP_MODE=\") == 1) { v=substr(line, 10); found=1 } } END { if (found) print v }'\'' .env; fi'" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/")"

if [[ "$REMOTE_APP_MODE" == "live" ]]; then
  echo "Existing live configuration detected on remote host. Running ./run.sh start..."
  ssh "$TARGET" "bash -lc 'cd ${REMOTE_PATH_EXPR} && ./run.sh start'"
else
  echo "Files transferred. Starting the interactive live installer on the Docker LXC..."
  ssh -t "$TARGET" "cd ${REMOTE_PATH_EXPR} && ./install.sh"
fi

echo
echo "Deployment completed."
echo "Open http://<DOCKER-LXC-IP>:8091"
