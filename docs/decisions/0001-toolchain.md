# 0001: Toolchain

**Status:** accepted, 2026-12-28

## Decisions

- **Yarn 4 with the `node-modules` linker.** Native addons and editors work without Plug'n'Play SDK setup. The cost is that undeclared dependencies can resolve through hoisting, so review manifests carefully.
- **TypeScript 6.0, not 7.** TypeScript 7.1 is current, but `typescript-eslint` 8.77 supports only versions below 6.1. Upgrade once it supports 7 and the tsup declaration build is confirmed to work.
- **ESM only.** Every supported Node version can also `require()` ES modules, so a second CommonJS build adds little.
- **tsup builds each package; one root `tsc --noEmit` checks everything.** Project references are not worth their configuration at this size.
- **Type definitions for Node 22**, the oldest supported version, so newer APIs fail type checking.
- **Development needs Node 22.18+ or 24.11+**, which tsup 9 requires. Packages themselves declare Node 22+.

## To confirm

CI targets GitHub Actions because the specification asks for CI in M0, but no Git remote existed to confirm the host. The workflow only calls `yarn check`, so moving it is cheap.
