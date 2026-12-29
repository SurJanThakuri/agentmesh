# AgentMesh

Agent-agnostic coordination infrastructure for parallel AI-assisted software development. AgentMesh is designed to let several coding agents work on one repository through isolated Git worktrees, dependency-aware tasks, file ownership, conflict detection and safe integration.

> **Status: early release (0.6).** Commands, settings and APIs can change until 1.0. AgentMesh has had no independent security review and little real use yet, so do not rely on it for important work. It is not related to other projects called AgentMesh, or to the `@agentmesh` packages on npm.

The `agentmesh` command, a TypeScript SDK and an MCP server coordinate tasks, manage isolated Git worktrees, detect conflicts, and combine finished work into a branch after validation and explicit approval. Claude Code, Codex and OpenCode can be connected to it. Several people can share tasks through an optional server, and keep working while it cannot be reached.

## Install

You need Git 2.38+ and Node.js 22.18+ or 24.11+.

```sh
npm install --global @agentmesh-dev/cli
cd your-repository
agentmesh init
```

Then follow the [command guide](docs/guides/cli.md#a-complete-example), or [connect an agent](docs/guides/agents.md).

> **Agents run with your permissions.** So do checks, unless you [run them in a container](docs/guides/cli.md#run-checks-in-a-container). Read [what AgentMesh protects](SECURITY.md) first.

## Packages

| Package                                        | What exists today                                                                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`@agentmesh-dev/protocol`](packages/protocol) | Zod schemas and types for entities, inputs and events                                                |
| [`@agentmesh-dev/core`](packages/core)         | Task and workspace rules, claims, conflict detection, application services and repository interfaces |
| [`@agentmesh-dev/storage`](packages/storage)   | SQLite tables, migrations, repositories, event log and outbox                                        |
| [`@agentmesh-dev/git`](packages/git)           | Creates, inspects and safely removes Git worktrees; simulates merges                                 |
| [`@agentmesh-dev/sdk`](packages/sdk)           | Opens a project and gives access to everything above                                                 |
| [`@agentmesh-dev/mcp`](packages/mcp)           | MCP server for one agent                                                                             |
| [`@agentmesh-dev/adapters`](packages/adapters) | How to start Claude Code, Codex and OpenCode with AgentMesh                                          |
| [`@agentmesh-dev/cli`](packages/cli)           | The `agentmesh` command                                                                              |
| [`@agentmesh-dev/server`](apps/server)         | HTTP server for shared tasks, with PostgreSQL                                                        |

## Building from source

You need the versions above, with [Corepack](https://github.com/nodejs/corepack) enabled so that the pinned Yarn 4 version is used. The server's tests also need PostgreSQL, and are skipped without it.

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

## License

[Apache-2.0](LICENSE)
