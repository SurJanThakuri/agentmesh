# AgentMesh

Agent-agnostic coordination infrastructure for parallel AI-assisted software development. AgentMesh is designed to let several coding agents work on one repository through isolated Git worktrees, dependency-aware tasks, file ownership, conflict detection and safe integration.

> **Status: pre-release, Milestone 10 (release hardening).** The `agentmesh` command, a TypeScript SDK and an MCP server can coordinate tasks, manage isolated Git worktrees, detect conflicts, and combine finished work into a branch after validation and explicit approval. Claude Code, Codex and OpenCode can be connected to it. Several people can share tasks through an optional server, and keep working while it cannot be reached. It must be built from source, and nothing is published. It has had no independent security review and no use in real projects yet, so do not call it production-ready.

## Packages

| Package                                    | What exists today                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| [`@agentmesh/protocol`](packages/protocol) | Zod schemas and types for entities, inputs and events                                                |
| [`@agentmesh/core`](packages/core)         | Task and workspace rules, claims, conflict detection, application services and repository interfaces |
| [`@agentmesh/storage`](packages/storage)   | SQLite tables, migrations, repositories, event log and outbox                                        |
| [`@agentmesh/git`](packages/git)           | Creates, inspects and safely removes Git worktrees; simulates merges                                 |
| [`@agentmesh/sdk`](packages/sdk)           | Opens a project and gives access to everything above                                                 |
| [`@agentmesh/mcp`](packages/mcp)           | MCP server for one agent                                                                             |
| [`@agentmesh/adapters`](packages/adapters) | How to start Claude Code, Codex and OpenCode with AgentMesh                                          |
| [`@agentmesh/cli`](packages/cli)           | The `agentmesh` command                                                                              |
| [`@agentmesh/server`](apps/server)         | HTTP server for shared tasks, with PostgreSQL                                                        |

## Getting started

You need Git 2.38+ and Node.js 22.18+ or 24.11+, with [Corepack](https://github.com/nodejs/corepack) enabled so that the pinned Yarn 4 version is used. The server's tests also need PostgreSQL, and are skipped without it.

```sh
corepack enable
yarn install
yarn check
```

`yarn check` runs formatting, lint, type checking, tests, the build, and tests of the installed packages. See [CONTRIBUTING.md](CONTRIBUTING.md) for the individual commands and coding standards.

## Documentation

- [Specification](docs/AGENTMESH_SPEC.md): product scope, architecture and milestones
- [Agent guide](docs/guides/agents.md): connecting Claude Code, Codex, OpenCode and others
- [Command guide](docs/guides/cli.md), [MCP guide](docs/guides/mcp.md) and [SDK reference](docs/api/sdk.md)
- [Sharing guide](docs/guides/sharing.md): working on the same tasks from several machines
- [Server guide](docs/guides/server.md) and [HTTP API](docs/api/server.md)
- [Upgrading and troubleshooting](docs/guides/upgrading.md), [measurements](docs/benchmarks.md) and [changelog](CHANGELOG.md)
- [Security](SECURITY.md): what AgentMesh protects, and what it does not
- [Releasing](docs/guides/releasing.md), for maintainers
- [Architecture overview](docs/architecture/overview.md): packages and dependency direction
- [Milestone 1 plan](docs/architecture/milestone-1-plan.md): scope and what changed while building it
- [Decision records](docs/decisions)
