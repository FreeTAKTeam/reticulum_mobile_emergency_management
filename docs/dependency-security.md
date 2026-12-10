# Development dependency security

rimraf 6.1.4 declares `glob ^14.0.3` itself, so the former root override of
rimraf's glob dependency is gone: npm resolves a patched glob 14 / minimatch 11
pair on its own. Do not pin minimatch 11 under glob 13: their internal matcher
representations differ.

`tar` (through `@capacitor/cli`, which declares `tar ^7.5.3` in every release
up to 9.1.1) has no patched 7.x release: the fixes start at tar 8.0.2, which
needs Node >= 22 while CI runs Node 20. `npm audit` reports it until Capacitor
CLI moves to tar 8 or the project moves CI to Node 22 and overrides tar.

Capacitor CLI is a workspace-root development tool. The mobile workspace's `npx cap` commands still
resolve the root-installed CLI.

Run `npm ci`, `npm ls @capacitor/cli rimraf glob minimatch`,
`npm audit --audit-level=moderate`, and `npm run test:unit`. The dependency
compatibility tests exercise sync/async literal and glob deletion, ignored
paths, missing matches, string-path results and pre-aborted traversal. They
are bounded fixtures, not comprehensive upstream security proofs. Also check
mobile/web builds and `npx cap sync android` from `apps/mobile` when changing
this toolchain. Do not blindly use `npm audit fix --force`: the audit may
propose a breaking Capacitor CLI downgrade.

Primary references:
- https://github.com/advisories/GHSA-3g3m-2fjr-6pw4
- https://github.com/advisories/GHSA-g3hv-75wg-m249
- https://github.com/isaacs/node-glob/blob/main/changelog.md
- https://github.com/advisories/GHSA-qxr8-q827-836c
