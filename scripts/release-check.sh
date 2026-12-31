#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OUT_DIR="${1:-$ROOT/release-evidence}"
mkdir -p "$OUT_DIR"

printf '\n== NEXUS release checks ==\n'
printf 'Version: '
node -p "require('./package.json').version" 2>/dev/null || node --input-type=module -e "import p from './package.json' with { type: 'json' }; console.log(p.version)"

printf '\n== Automated tests ==\n'
npm test

printf '\n== JavaScript syntax ==\n'
while IFS= read -r -d '' file; do
  node --check "$file"
  printf 'OK %s\n' "$file"
done < <(find src public tests -type f -name '*.js' -print0 | sort -z)

printf '\n== Shell syntax ==\n'
while IFS= read -r -d '' file; do
  bash -n "$file"
  printf 'OK %s\n' "$file"
done < <(find . -type f -name '*.sh' -not -path './node_modules/*' -not -path './web/node_modules/*' -print0 | sort -z)

printf '\n== Web UI typecheck and build ==\n'
if [[ ! -d web/node_modules ]]; then
  npm --prefix web ci --no-audit --no-fund
fi
npm --prefix web run typecheck
npm --prefix web run build

printf '\n== Production dependency audit (root) ==\n'
npm audit --omit=dev --audit-level=low

printf '\n== Production dependency audit (web) ==\n'
npm --prefix web audit --omit=dev --audit-level=low

printf '\n== CycloneDX SBOM (root) ==\n'
npm sbom --sbom-format=cyclonedx > "$OUT_DIR/nexus-sbom.cdx.json"
node --input-type=module - "$OUT_DIR/nexus-sbom.cdx.json" <<'NODE'
import fs from 'node:fs';
const p = process.argv[2];
const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
if (doc.bomFormat !== 'CycloneDX') throw new Error('Unexpected SBOM format');
console.log(`Valid CycloneDX SBOM (root): ${doc.components?.length ?? 0} components`);
NODE

printf '\n== CycloneDX SBOM (web) ==\n'
npm --prefix web sbom --sbom-format=cyclonedx > "$OUT_DIR/nexus-web-sbom.cdx.json"
node --input-type=module - "$OUT_DIR/nexus-web-sbom.cdx.json" <<'NODE'
import fs from 'node:fs';
const p = process.argv[2];
const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
if (doc.bomFormat !== 'CycloneDX') throw new Error('Unexpected SBOM format');
console.log(`Valid CycloneDX SBOM (web): ${doc.components?.length ?? 0} components`);
NODE

printf '\nAll local release checks passed. Evidence: %s\n' "$OUT_DIR"
