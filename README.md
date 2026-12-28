# AgentMesh

Agent-agnostic coordination infrastructure for parallel AI-assisted software development. AgentMesh is designed to let several coding agents work on one repository through isolated Git worktrees, dependency-aware tasks, file ownership, conflict detection and safe integration.

> **Status: pre-alpha, Milestone 3 (task coordination).** Internal TypeScript services can store projects, agents and tasks locally, coordinate claims on dependent tasks, and manage isolated Git worktrees. There is no CLI, SDK or MCP server yet, and nothing is published.

## Packages

| Package                                    | What exists today                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| [`@agentmesh/protocol`](packages/protocol) | Zod schemas and types for entities, inputs and events                                                 |
| [`@agentmesh/core`](packages/core)         | Task and workspace rules, dependency planning, claims, application services and repository interfaces |
| [`@agentmesh/storage`](packages/storage)   | SQLite tables, migrations, repositories, event log and outbox                                         |
| [`@agentmesh/git`](packages/git)           | Creates, inspects and safely removes Git worktrees                                                    |

## Getting started

You need Git 2.36+ and Node.js 22.18+ or 24.11+, with [Corepack](https://github.com/nodejs/corepack) enabled so that the pinned Yarn 4 version is used.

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
