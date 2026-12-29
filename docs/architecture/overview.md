# Architecture overview

This page describes what is in the repository now. The [specification](../AGENTMESH_SPEC.md) describes the full target.

## Dependency graph

```text
cli ──> mcp ──> sdk ──┬──> storage ──┐
                      │              ├──> core ──> protocol ──> zod
                      └──> git ──────┘
```

An arrow means "imports". Any package may also import those further right that ESLint allows, such as `protocol`. `storage` uses `better-sqlite3` and `drizzle-orm`. `git` runs the installed Git program. `storage` and `git` do not know about each other: services in `core` combine them. The graph has no cycles, and ESLint rejects imports that would create one.

| Package    | Responsibility                                        | Must not import                            |
| ---------- | ----------------------------------------------------- | ------------------------------------------ |
| `protocol` | Schemas and contracts shared by clients and server    | Any other AgentMesh package                |
| `core`     | Domain rules, and the ports infrastructure implements | Databases, Git, filesystem, CLI, HTTP, MCP |
| `storage`  | SQLite implementation of the persistence ports        | Interfaces such as the CLI or server       |
| `git`      | Worktree operations and validation commands           | `storage`, or interfaces                   |
| `sdk`      | Reads the configuration and assembles a project       | `mcp`, `cli`                               |
| `mcp`      | Tools for one agent, limited by its capabilities      | Files, processes, or anything below `sdk`  |
| `cli`      | The `agentmesh` command                               | Anything below `sdk` except `protocol`     |

## Planned packages

Each is created in the milestone that first needs it: adapters (M7) and `apps/server` (M8). They depend inward on `core` and `protocol`; `core` never depends on them.

## Main cycle risks

- **`core` and `storage`.** Repository interfaces live in `core`, not `storage`.
- **`core` and `protocol`.** Persisted and transmitted shapes live in `protocol`; behaviour lives in `core`.
- **Interfaces importing each other.** The command and MCP server share the SDK. The command only starts the MCP server.

## Package exports

Each package exposes a single `"."` entry. The custom `@agentmesh/source` export condition points to TypeScript source and is used only by this repository's type checker and tests. Everything else resolves to `dist`.
