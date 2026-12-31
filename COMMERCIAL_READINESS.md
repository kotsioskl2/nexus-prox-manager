# NEXUS commercial-readiness checklist

This document records release and ownership work required before NEXUS is sold or distributed commercially. It is not legal advice.

## Current repository position

- NEXUS is distributed as a standalone application archive, not as an npm library.
- `package.json` intentionally remains `private: true` to prevent accidental publication to the npm registry.
- No project-wide `LICENSE` file is included in this release. Do not assume that the project is MIT, Apache-2.0, or otherwise open source.
- The project owner must choose and approve the distribution terms before a public commercial launch. Do not add a license without that decision.

## Required before taking payment

- [ ] Confirm who owns the NEXUS source code and that all contributors have assigned or retained rights clearly.
- [ ] Inventory third-party source, fonts, icons, images, UI assets, and copied code; retain required notices and attribution.
- [ ] Review every runtime and build dependency's license and any transitive obligations.
- [ ] Choose distribution terms: proprietary commercial EULA, open-source license with paid services, or another reviewed model.
- [ ] Add the approved `LICENSE` or EULA and required third-party notices.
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
