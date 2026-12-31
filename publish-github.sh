#!/usr/bin/env bash
set -Eeuo pipefail

OWNER="${GITHUB_OWNER:-kotsioskl2}"
REPO="${GITHUB_REPO:-nexus-prox-manager}"
FULL="$OWNER/$REPO"

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) is required. Install it from https://cli.github.com/"; exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  echo "Git is required."; exit 1
fi
gh auth status >/dev/null 2>&1 || {
  echo "Sign in first with: gh auth login"; exit 1;
}

cd "$(dirname -- "$0")"
if [[ ! -d .git ]]; then
  git init -b main
fi

git add -A
if ! git diff --cached --quiet; then
  git -c user.name="${GIT_AUTHOR_NAME:-NEXUS Publisher}" \
      -c user.email="${GIT_AUTHOR_EMAIL:-nexus-publisher@users.noreply.github.com}" \
      commit -m "Initial NEXUS Server Manager release"
fi

if gh repo view "$FULL" >/dev/null 2>&1; then
  URL="https://github.com/$FULL.git"
  if git remote get-url origin >/dev/null 2>&1; then
    git remote set-url origin "$URL"
  else
    git remote add origin "$URL"
  fi
  git push -u origin main
else
  gh repo create "$FULL" --private --source=. --remote=origin --push
fi

echo
echo "Published: https://github.com/$FULL"
