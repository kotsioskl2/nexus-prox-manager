#!/usr/bin/env bash
# One-command first install: collect credentials, configure live mode, build, start and verify Proxmox API.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
if [[ ! -x ./setup-live.sh ]]; then chmod +x ./setup-live.sh; fi
exec ./setup-live.sh
