# 0014: Publishing

**Status:** accepted, 2026-12-29

## Decisions

- **The packages are named `@agentmesh-dev/…`.** The `@agentmesh` scope on npm belongs to someone else. The product, the command and the `.agentmesh` directory keep their names.
- **The license is Apache-2.0**, which includes a patent grant.
- **The first version is 0.6.0**, the specification's number for synchronization. 1.0 promises stable commands and APIs, which needs experience from real use and an independent security review first.
- **The repository becomes public** with the first release, so that links from npm work and npm can show where the packages were built.

## Limits

- Other projects are called AgentMesh too, including packages from Microsoft. People can confuse them, and nobody has checked trademarks.
