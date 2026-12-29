# Architecture overview

This page describes what is in the repository now. The [specification](../AGENTMESH_SPEC.md) describes the full target.

## Dependency graph

```text
adapters <── cli ──> mcp ──> sdk ──┬──> storage ──┐
                                   │              ├──> core ──> protocol ──> zod
                                   └──> git ──────┤
                                      server ─────┘
```

An arrow means "imports". Any package may also import those further right that ESLint allows, such as `protocol`. `storage` uses `better-sqlite3` and `drizzle-orm`. `git` runs the installed Git program. `server` is in `apps/`, and uses `fastify`, `pg` and `drizzle-orm`. `storage` and `git` do not know about each other: services in `core` combine them. `sdk` reaches `server` only over HTTP; both use the schemas in `protocol`. The graph has no cycles, and ESLint rejects imports that would create one.

| Package    | Responsibility                                        | Must not import                            |
| ---------- | ----------------------------------------------------- | ------------------------------------------ |
| `protocol` | Schemas and contracts shared by clients and server    | Any other AgentMesh package                |
| `core`     | Domain rules, and the ports infrastructure implements | Databases, Git, filesystem, CLI, HTTP, MCP |
| `storage`  | SQLite implementation of the persistence ports        | Interfaces such as the CLI or server       |
| `git`      | Worktree operations and validation commands           | `storage`, or interfaces                   |
| `sdk`      | Reads the configuration and assembles a project       | `mcp`, `cli`                               |
| `mcp`      | Tools for one agent, limited by its capabilities      | Files, processes, or anything below `sdk`  |
| `adapters` | Describes how to start particular agents              | Any other AgentMesh package                |
| `cli`      | The `agentmesh` command                               | Anything below `sdk` except `protocol`     |
| `server`   | Shared tasks over HTTP, stored in PostgreSQL          | `storage`, `git`, `sdk` or any interface   |

## Main cycle risks

- **`core` and `storage`.** Repository interfaces live in `core`, not `storage`.
- **`core` and `protocol`.** Persisted and transmitted shapes live in `protocol`; behaviour lives in `core`.
- **Interfaces importing each other.** The command and MCP server share the SDK. The command only starts the MCP server.

## Tests

Most tests run from source, with real Git repositories, SQLite files and a private PostgreSQL server. `tests/packages` instead packs the built packages, installs them outside this repository, and runs the specification's end-to-end scenarios with them as separate programs.

## Package exports

Each package exposes a single `"."` entry. The custom `@agentmesh-dev/source` export condition points to TypeScript source and is used only by this repository's type checker and tests. Everything else resolves to `dist`.
