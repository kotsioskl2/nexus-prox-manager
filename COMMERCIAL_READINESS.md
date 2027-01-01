# NEXUS commercial-readiness checklist

This document records release and ownership work required before NEXUS is sold or distributed commercially. It is not legal advice.

## Current repository position

- NEXUS is distributed as a standalone application archive, not as an npm library.
- `package.json` intentionally remains `private: true` to prevent accidental publication to the npm registry.
- Since version 2.18.1, NEXUS is free software under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`), as the project owner decided on 1 January 2027. See [LICENSE](LICENSE). A version that was published under this license stays available under it.
- The owner can still sell NEXUS under a separate commercial license, as long as all of its code is the owner's. Code from other contributors belongs to them: before merging it, agree in writing that it may be sold that way too.

## Required before taking payment

- [ ] Confirm who owns the NEXUS source code and that all contributors have assigned or retained rights clearly. For parts written with AI tools, check how the countries you sell in treat copyright in such code.
- [ ] Inventory third-party source, fonts, icons, images, UI assets, and copied code; retain required notices and attribution.
- [ ] Review every runtime and build dependency's license and any transitive obligations.
- [x] Choose distribution terms: `AGPL-3.0-only`. A separate commercial license still has to be written if NEXUS is to be sold under one.
- [x] Add the approved `LICENSE` and required third-party notices. Every build writes the notices of everything it bundles to `web/dist/third-party-licenses.txt`.
- [ ] Define update, support, refund, warranty, liability, privacy, and data-retention terms appropriate to the sales model.
- [ ] Review Proxmox, Debian, Docker, and PBS trademarks and avoid implying official endorsement or affiliation.
- [ ] Complete an independent security review and test on supported real installations.

## Repeatable release evidence

Run:

```bash
./scripts/release-check.sh
```

The script runs the automated test suite, checks JavaScript syntax, audits production dependencies, and writes a CycloneDX SBOM to `release-evidence/nexus-sbom.cdx.json`.

The SBOM is a software inventory, not proof that all licenses are compatible. License review remains a separate required step.

## Release gate

Do not label a build commercially certified until all ownership, license, third-party notice, security, and real-environment test items above have been reviewed and signed off.
