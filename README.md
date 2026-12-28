# AgentMesh

Agent-agnostic coordination infrastructure for parallel AI-assisted software development. AgentMesh is designed to let several coding agents work on one repository through isolated Git worktrees, dependency-aware tasks, file ownership, conflict detection and safe integration.

> **Status: pre-alpha, Milestone 1 (domain and local storage).** Projects, agents, tasks and dependencies can be stored locally through internal TypeScript services. There is no CLI, SDK, MCP server or Git integration yet, and nothing is published.

## Packages

| Package                                    | What exists today                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| [`@agentmesh/protocol`](packages/protocol) | Zod schemas and types for entities, inputs and events                             |
| [`@agentmesh/core`](packages/core)         | Task transitions, cycle detection, application services and repository interfaces |
| [`@agentmesh/storage`](packages/storage)   | SQLite tables, migrations, repositories, event log and outbox                     |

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
- [Milestone 1 plan](docs/architecture/milestone-1-plan.md): scope and what changed while building it
- [Decision records](docs/decisions)
