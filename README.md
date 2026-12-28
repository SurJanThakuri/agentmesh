# AgentMesh

Agent-agnostic coordination infrastructure for parallel AI-assisted software development. AgentMesh is designed to let several coding agents work on one repository through isolated Git worktrees, dependency-aware tasks, file ownership, conflict detection and safe integration.

> **Status: pre-alpha, Milestone 0 (foundation).** There is no CLI, SDK or MCP server yet, and nothing is published. The repository currently contains the toolchain, package boundaries and a few shared building blocks.

## Packages

| Package                                    | What exists today                                                  |
| ------------------------------------------ | ------------------------------------------------------------------ |
| [`@agentmesh/protocol`](packages/protocol) | Zod schemas for identifiers and UTC timestamps                     |
| [`@agentmesh/core`](packages/core)         | Base error type; clock and ID generator ports                      |
| [`@agentmesh/storage`](packages/storage)   | Opens a SQLite database with the required settings (no tables yet) |

## Getting started

You need Node.js 22.18+ or 24.11+, with [Corepack](https://github.com/nodejs/corepack) enabled so that the pinned Yarn 4 version is used.

```sh
corepack enable
yarn install
yarn check
```

`yarn check` runs formatting, lint, type checking, tests and the build. See [CONTRIBUTING.md](CONTRIBUTING.md) for the individual commands and coding standards.

## Documentation

- [Specification](docs/AGENTMESH_SPEC.md): product scope, architecture and milestones
- [Architecture overview](docs/architecture/overview.md): packages and dependency direction
- [Milestone 1 plan](docs/architecture/milestone-1-plan.md): what is next
- [Decision records](docs/decisions)
