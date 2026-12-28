# AgentMesh — Project Architecture & Implementation Guide

**Status:** Initial engineering specification  
**Architecture:** Hybrid, local-first, optionally distributed  
**Runtime:** Node.js 22+  
**Language:** TypeScript  
**Package manager:** Yarn 4  
**Interfaces:** CLI, TypeScript SDK, MCP  
**Local storage:** SQLite  
**Shared storage:** PostgreSQL  
**Git isolation:** Native Git worktrees

---

## 1. Product definition

AgentMesh is agent-agnostic coordination infrastructure for parallel AI-assisted software development.

It coordinates coding agents working on the same repository through isolated Git workspaces, task dependencies, agent assignments, file ownership, change tracking, conflict detection, and safe integration.

AgentMesh does **not** replace coding agents or require a particular model provider. Agents remain responsible for implementing code; AgentMesh coordinates their work.

### Product principles

- Local-first: the core developer workflow works without a network connection.
- Hybrid: optional shared coordination for teams.
- Agent-agnostic: no mandatory AI provider or paid model API.
- Git-native: use normal Git repositories, branches, and worktrees.
- Deterministic: task readiness, claims, and conflict reports follow explicit rules.
- Recoverable: persist operations and reconcile interrupted work.
- Safe by default: preserve uncommitted work and require approval for destructive operations.
- Composable: expose capabilities through CLI, TypeScript SDK, and MCP.

## 2. Product boundaries

### In scope

- Project initialization and configuration.
- Local persistence and migrations.
- Agent registration and sessions.
- Task lifecycle and dependency graph.
- Atomic task claims and assignment leases in shared mode.
- Git worktree lifecycle.
- File ownership declarations.
- Changed-file tracking and conflict analysis.
- Integration plans and isolated validation.
- Append-only event history and transactional outbox.
- CLI, TypeScript SDK, and MCP interfaces.
- Optional shared server, remote persistence, and synchronization.
- Agent adapters and integration guidance.

### Explicit non-goals for the initial release

- Replacing Claude Code, OpenCode, Codex, or other coding agents.
- Hosting or training models.
- Unrestricted autonomous command execution.
- Automatically merging every branch.
- Guaranteeing semantic compatibility between code changes.
- A full project-management dashboard.
- Mandatory cloud hosting or AI API credentials.

Do not add these features unless the project owner explicitly changes scope.

## 3. Operating modes

### Local mode

A local coordinator and SQLite database manage one repository. All local operations work offline.

### Shared mode

A remote server and PostgreSQL database coordinate shared tasks, assignments, and events across multiple developer machines. Worktrees and source files remain local to each machine.

### Hybrid mode (default architecture)

Each client has local state and can continue supported local work offline. Shared operations are authoritative on the server. Pending local operations are synchronized through an outbox when connectivity returns.

Do not implement unrestricted multi-master synchronization.

### Authority rules

| Data | Authority |
|---|---|
| Local worktree and filesystem state | Local machine |
| Local Git changes | Local machine |
| Shared task claims and leases | Remote server |
| Shared project membership and permissions | Remote server |
| Local-only project tasks | Local coordinator |
| Event synchronization cursor | Remote server |
| Integration execution and validation | Machine running the integration |

An offline client must never claim that a shared task is globally reserved when the server has not confirmed the claim. Show pending or unavailable status honestly.

## 4. Architecture

Use strict layers:

1. **Interfaces:** CLI, SDK, MCP, and server HTTP API.
2. **Application services:** task, agent, workspace, ownership, conflict, integration, and sync workflows.
3. **Domain core:** entities, value objects, state transitions, policies, and repository interfaces.
4. **Infrastructure:** SQLite, PostgreSQL, Git process execution, filesystem, networking, and logging.
5. **Distributed coordination:** authentication, server-authoritative claims, event synchronization, and presence.

The domain core must not import SQLite, Drizzle, Commander, Fastify, MCP SDKs, or concrete Git infrastructure.

## 5. Technology choices

| Area | Choice |
|---|---|
| Runtime | Node.js 22+ |
| Language | TypeScript |
| Package manager | Yarn 4 |
| Monorepo | Yarn workspaces |
| Build | tsup |
| CLI | Commander |
| Validation | Zod |
| Local database | SQLite |
| SQLite driver | better-sqlite3 |
| ORM/migrations | Drizzle ORM |
| Remote database | PostgreSQL |
| Server | Fastify |
| MCP | Official MCP TypeScript SDK |
| Logging | Pino |
| Testing | Vitest |
| Git integration | Native Git CLI via safe process wrapper |

Verify current package versions and compatibility before installing. Use Yarn commands in this repository; do not switch to npm.

## 6. Suggested monorepo

```text
agentmesh/
├── apps/
│   └── server/
├── packages/
│   ├── core/
│   ├── storage/
│   ├── git/
│   ├── protocol/
│   ├── sdk/
│   ├── cli/
│   ├── mcp/
│   ├── config/
│   └── adapters/
│       ├── opencode/
│       ├── claude-code/
│       └── codex/
├── docs/
│   ├── architecture/
│   ├── decisions/
│   ├── guides/
│   └── api/
├── examples/
├── tests/
│   ├── integration/
│   ├── e2e/
│   └── fixtures/
├── scripts/
├── package.json
├── yarn.lock
├── tsconfig.base.json
└── README.md
```

Keep package boundaries real. Do not create empty packages solely to make the tree look complete. Establish dependency direction and build only what the current milestone needs.

### Dependency direction

- `protocol` contains shared schemas and event contracts.
- `core` depends on domain contracts and injected interfaces.
- `storage` implements repository interfaces defined by core or a small contracts module.
- `git` implements Git/worktree ports used by application services.
- `cli`, `sdk`, `mcp`, and `server` are adapters around application services.
- Agent adapters integrate external agent configuration and lifecycle conventions.
- Avoid circular dependencies.

## 7. Domain model

Use UUIDs for identifiers and ISO 8601 UTC timestamps for persisted dates.

### Project

```ts
interface Project {
  id: string;
  name: string;
  rootPath: string;
  repositoryRoot: string;
  defaultBranch: string;
  mode: "local" | "shared";
  remoteProjectId?: string;
  createdAt: string;
  updatedAt: string;
}
```

### Agent

```ts
interface Agent {
  id: string;
  projectId: string;
  name: string;
  provider: string;
  adapter?: string;
  status: "idle" | "working" | "waiting" | "offline";
  capabilities: string[];
  workspaceId?: string;
  lastSeenAt?: string;
  createdAt: string;
}
```

Distinguish a durable agent identity from an individual running session when implementing session lifecycle.

### Task

```ts
type TaskStatus =
  | "backlog" | "ready" | "claimed" | "in_progress"
  | "review" | "completed" | "blocked" | "cancelled";

interface Task {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: number;
  assignedAgentId?: string;
  workspaceId?: string;
  baseCommit?: string;
  createdAt: string;
  updatedAt: string;
}
```

Enforce state transitions in domain services. Do not allow arbitrary status mutation.

Suggested transitions:

```text
BACKLOG -> READY -> CLAIMED -> IN_PROGRESS -> REVIEW -> COMPLETED
                         \          \
                          -> BLOCKED <- 
BLOCKED -> READY
Any eligible non-terminal state -> CANCELLED
```

### Task dependencies

```ts
interface TaskDependency {
  id: string;
  taskId: string;
  dependsOnTaskId: string;
  type: "blocks";
}
```

Reject self-dependencies and cycles. A task is ready only when all blocking dependencies are completed and no other blocking condition exists.

### Workspace

```ts
interface Workspace {
  id: string;
  projectId: string;
  taskId?: string;
  agentId?: string;
  name: string;
  path: string;
  branchName: string;
  baseCommit: string;
  status:
    | "creating" | "active" | "dirty" | "ready_for_integration"
    | "integrated" | "failed" | "archived";
  createdAt: string;
  updatedAt: string;
}
```

### File ownership

```ts
interface FileOwnership {
  id: string;
  projectId: string;
  taskId: string;
  agentId?: string;
  pathPattern: string;
  ownershipType: "exclusive" | "shared" | "advisory";
  createdAt: string;
  expiresAt?: string;
}
```

Ownership is advisory in the initial implementation. It does not lock files or prevent Git changes.

### Conflict

```ts
interface Conflict {
  id: string;
  projectId: string;
  type:
    | "file_overlap" | "merge_conflict" | "ownership_overlap"
    | "dependency_conflict" | "stale_base";
  severity: "low" | "medium" | "high";
  affectedTasks: string[];
  affectedFiles: string[];
  description: string;
  status: "open" | "resolved" | "ignored";
  createdAt: string;
  resolvedAt?: string;
}
```

### Integration

```ts
interface Integration {
  id: string;
  projectId: string;
  sourceWorkspaceIds: string[];
  targetBranch: string;
  baseCommit: string;
  status:
    | "planned" | "validating" | "ready" | "conflicted"
    | "approved" | "completed" | "failed";
  report?: string;
  createdAt: string;
  updatedAt: string;
}
```

## 8. Task coordination

Implement:

- Task CRUD and validated state transitions.
- Dependency graph and cycle detection.
- Topological ordering.
- Readiness calculation.
- Assignment and claim/release workflows.
- Assignment leases and heartbeats for shared mode.
- Recovery of stale claims.

Shared task claiming must be atomic on the server, using a transaction and conditional update. Exactly one concurrent claimant may succeed.

Do not build an autonomous scheduler initially. Provide deterministic readiness and explicit claiming.

## 9. Workspace management

Use native Git worktrees. Track worktree path, branch, base commit, task, agent, status, and timestamps.

Required operations:

```ts
interface WorkspaceManager {
  create(input: CreateWorkspaceInput): Promise<Workspace>;
  get(id: string): Promise<Workspace | null>;
  list(): Promise<Workspace[]>;
  inspect(id: string): Promise<WorkspaceInspection>;
  refresh(id: string): Promise<Workspace>;
  archive(id: string): Promise<void>;
  remove(id: string, options?: RemoveWorkspaceOptions): Promise<void>;
}
```

Safety rules:

- Never discard uncommitted or untracked changes without explicit approval.
- Never remove the primary worktree.
- Resolve and validate paths; prevent traversal and symlink escapes.
- Verify Git metadata before deleting a worktree.
- Track intermediate states because filesystem and Git operations are not atomic.
- Reconcile database records with actual worktree state after crashes.
- Test Windows, macOS, and Linux behavior.
- Invoke Git using `spawn` with argument arrays, not interpolated shell strings.

## 10. Ownership and conflict detection

Track changed paths using Git status and diffs, not file timestamps.

Useful Git operations include:

- `git status --porcelain=v2`
- `git diff --name-status`
- `git diff --numstat`
- `git merge-tree`

Normalize repository-relative paths consistently across platforms.

Distinguish these cases:

1. **File overlap:** two workspaces changed the same file.
2. **Ownership overlap:** active tasks declared incompatible ownership patterns.
3. **Merge conflict:** Git reports an actual merge conflict.
4. **Stale base:** workspace base is behind the integration target.
5. **Dependency conflict:** an upstream interface or artifact changed.

A same-file change is not necessarily a merge conflict. Same-file overlap can merge cleanly. Do not claim semantic incompatibility based only on paths or line overlap.

Generate reports with evidence, affected workspaces, changed paths, base commits, and suggested next actions.

## 11. Integration engine

Default behavior is non-destructive planning.

Workflow:

1. Select candidate workspaces.
2. Verify task and dependency state.
3. Inspect workspace cleanliness and commits.
4. Determine common base and target branch.
5. Detect overlaps and merge conflicts.
6. Create an isolated integration worktree.
7. Apply proposed changes in that worktree.
8. Run configured validation commands under an explicit policy.
9. Generate a report.
10. Require explicit approval before applying to the target branch.

Commands:

- `plan`: read-only plan.
- `validate`: test in an isolated integration worktree.
- `apply`: apply an approved integration.
- `rollback`: recover where a safe rollback is possible.

Never silently rewrite agent history or merge into the default branch without approval. Preserve source workspaces until the user explicitly chooses cleanup.

## 12. Event and persistence model

Use an append-only event log plus transactional state updates and a transactional outbox. Do not make all reads depend on event replay.

```ts
interface AgentMeshEvent<T = unknown> {
  id: string;
  projectId: string;
  type: string;
  version: number;
  actorId?: string;
  correlationId?: string;
  payload: T;
  occurredAt: string;
  recordedAt: string;
  origin: "local" | "remote";
}
```

Events are immutable, versioned, validated, and idempotently consumed. Delivery is at least once. Never put secrets or raw environment values in events.

Initial event types include:

```text
project.initialized
agent.registered
agent.heartbeat
task.created
task.assigned
task.claimed
task.started
task.completed
task.blocked
workspace.created
workspace.changed
workspace.archived
ownership.registered
conflict.detected
conflict.resolved
integration.planned
integration.validated
integration.approved
integration.completed
sync.started
sync.completed
```

Local database contents include projects, agents, tasks, dependencies, assignments, workspaces, ownership, conflicts, integrations, events, outbox operations, and sync cursors.

Use migrations from the first version. Keep secrets out of project configuration.

## 13. Hybrid synchronization

Each client maintains local state, an outbox, a remote cursor, a sync worker, and conflict handling.

Flow:

1. Validate operation locally.
2. Commit local state and outbox record transactionally.
3. Send the operation with an idempotency key.
4. Server validates permissions, authority, and version.
5. Server applies the operation transactionally.
6. Server acknowledges it.
7. Client advances its cursor and marks the outbox item acknowledged.

Rules:

- Use idempotency keys.
- Use server-issued cursors; do not rely on timestamps alone.
- Handle duplicate delivery.
- Retry with exponential backoff and jitter.
- Preserve local work on network failure.
- Distinguish pending, acknowledged, and rejected operations.
- Never silently overwrite local state.
- Shared claims require server confirmation.

## 14. Shared server

Use Fastify and PostgreSQL. The server is optional.

Initial API groups:

```text
/api/v1/auth
/api/v1/organizations
/api/v1/projects
/api/v1/members
/api/v1/agents
/api/v1/tasks
/api/v1/assignments
/api/v1/events
/api/v1/sync
/api/v1/presence
/api/v1/health
```

Representative endpoints:

```http
POST /api/v1/projects
GET  /api/v1/projects/:id
POST /api/v1/projects/:id/tasks
GET  /api/v1/projects/:id/tasks
POST /api/v1/tasks/:id/claim
POST /api/v1/tasks/:id/release
POST /api/v1/tasks/:id/heartbeat
POST /api/v1/sync/push
GET  /api/v1/sync/pull?cursor=...
GET  /api/v1/health
```

Implement authentication, project authorization, organization membership, validation, rate limiting, idempotency, audit events, transactions, health checks, and graceful shutdown.

Workspaces remain local. The server does not access client filesystems.

## 15. Public interfaces

### CLI

Executable: `agentmesh`

Command groups:

```text
init, config, project,
task create|list|show|update|assign|claim|release|depends|delete,
agent register|list|show|heartbeat,
workspace create|list|inspect|refresh|archive|remove,
ownership add|list|remove,
conflicts detect|list|resolve,
integrate plan|validate|apply|rollback,
sync status|push|pull,
mcp start, status, doctor
```

Support human-readable output and `--json`, stable exit codes, `--no-color`, `--verbose`, and `--cwd`. Avoid unnecessary prompts.

### TypeScript SDK

```ts
interface AgentMeshClient {
  projects: ProjectService;
  tasks: TaskService;
  agents: AgentService;
  workspaces: WorkspaceService;
  ownership: OwnershipService;
  conflicts: ConflictService;
  integrations: IntegrationService;
  events: EventService;
  sync: SyncService;
  close(): Promise<void>;
}
```

Provide typed inputs and outputs, stable errors, validation at boundaries, pagination, and AbortSignal support for long-running operations.

### MCP

Expose narrowly scoped tools for project info, task listing/creation/claiming/updating/completion, workspace creation/inspection, ownership listing/registration, conflict detection, and integration planning/status.

MCP must not expose arbitrary filesystem access or arbitrary shell execution. Require approval for destructive actions. Scope operations to the configured project and validate every argument.

### Agent adapters

Define a generic adapter contract for detection, capabilities, configuration, and generation of task-specific instructions. Provide integration paths for OpenCode, Claude Code, and Codex, but do not assume identical lifecycle hooks. AgentMesh must remain useful with manual status reporting if automatic hooks are unavailable.

## 16. Configuration

Project configuration lives at `.agentmesh/config.json`. Example:

```json
{
  "version": 1,
  "project": {
    "name": "example-project",
    "defaultBranch": "main"
  },
  "workspace": {
    "directory": ".agentmesh/workspaces",
    "branchPrefix": "agentmesh/",
    "cleanupAfterIntegration": false
  },
  "coordination": {
    "mode": "hybrid",
    "requireTaskClaim": true,
    "ownershipEnforcement": "advisory"
  },
  "integration": {
    "requireApproval": true,
    "targetBranch": "main",
    "checks": ["yarn typecheck", "yarn test"]
  },
  "sync": {
    "enabled": false,
    "intervalSeconds": 30
  }
}
```

Validate and version configuration. Secrets must use secure local storage or environment-based configuration, never this file.

## 17. Security requirements

- Resolve and validate all filesystem paths.
- Restrict operations to configured repository/workspace roots.
- Detect symlink escapes and path traversal.
- Use safe process spawning with argument arrays.
- Apply process timeouts and output limits.
- Never execute untrusted task content as shell commands.
- Require approval for destructive operations.
- Authenticate and authorize every remote request.
- Use TLS for remote connections.
- Rate-limit and audit sensitive mutations.
- Redact secrets from logs and events.
- Give agents least-privilege capabilities.

Suggested capabilities:

```ts
type AgentCapability =
  | "task:read" | "task:update" | "task:claim"
  | "workspace:read" | "workspace:create"
  | "ownership:read" | "ownership:write"
  | "conflict:read" | "integration:plan";
```

Do not grant integration approval or destructive workspace operations to every agent by default.

## 18. Recovery and reconciliation

Handle process crashes during worktree creation, abandoned agents, manually deleted branches/worktrees, interrupted sync, server restart during claims, failed validation, and duplicate requests.

Persist operation intent before external side effects. Track operation states. Use idempotency and transactions. Reconcile actual Git state against database records. Preserve user changes. Provide `agentmesh doctor`.

A database record does not prove that the corresponding filesystem operation succeeded.

## 19. Testing strategy

### Unit tests

- Task transitions and readiness.
- Dependency cycles and topological ordering.
- Ownership matching and path normalization.
- Conflict classification.
- Event validation.
- Sync state transitions.

### Integration tests

- SQLite repositories and migrations.
- PostgreSQL repositories.
- Real Git worktree lifecycle.
- Branch comparison and merge simulation.
- Integration validation.
- Outbox and synchronization.
- Concurrent remote claims.

### End-to-end scenarios

1. Two independent tasks use separate worktrees and integrate.
2. Two workspaces change one file and file overlap is reported.
3. A dependent task cannot be claimed before its prerequisite completes.
4. Two remote clients claim one task concurrently; exactly one succeeds.
5. Offline local work synchronizes after reconnection without duplicate application.
6. Interrupted worktree creation is detected and reconciled.

Test real Git repositories, not only mocks. Test Windows, macOS, and Linux.

## 20. Non-functional targets

Initial targets, to be benchmarked rather than advertised as guarantees:

- Local startup under 2 seconds for ordinary repositories.
- Typical local task listing under 200 ms.
- Transactional local persistence.
- Offline local operation.
- Idempotent event processing.
- Atomic shared task claims.
- Safe worktree isolation.
- Secret redaction.
- Graceful shutdown and crash recovery.

## 21. Implementation milestones

### M0 — Foundation
Yarn monorepo, TypeScript configs, package boundaries, build, tests, lint, CI, coding standards.

### M1 — Domain and local storage
Domain entities, schemas, repository contracts, SQLite, migrations, event log, transactional outbox.

### M2 — Git workspace engine
Safe Git client, worktree lifecycle, branch inspection, diffs, cleanup, reconciliation.

### M3 — Task coordination
Task lifecycle, dependency graph, readiness, assignment, claims, leases.

### M4 — Ownership and conflicts
Path matching, ownership, changed-file tracking, base commit checks, merge simulation, reports.

### M5 — Integration engine
Planning, isolated integration worktree, validation runner, approval, reports, recovery.

### M6 — Public interfaces
CLI, TypeScript SDK, MCP, JSON output, stable errors, API docs.

### M7 — Agent adapters
Generic adapter contract and OpenCode, Claude Code, and Codex integration paths.

### M8 — Shared server
Fastify, PostgreSQL, authentication, membership, shared tasks, atomic claims, event sync.

### M9 — Hybrid synchronization
Outbox processing, pull/push, idempotency, cursors, retries, offline recovery.

### M10 — Release hardening
Cross-platform E2E, security audit, benchmarks, documentation, migrations, publishing automation.

## 22. Release milestones

- `0.1`: local coordination foundation.
- `0.2`: ownership, conflict detection, integration planning.
- `0.3`: SDK and MCP.
- `0.4`: agent integration paths.
- `0.5`: shared server and remote persistence.
- `0.6`: hybrid synchronization.
- `1.0`: production hardening and stable documented APIs.

The architecture may cover the full platform, but implement and validate it milestone by milestone.

## 23. Definition of done for v1.0

A developer can initialize AgentMesh in an existing Git repository; coordinate multiple isolated agent workspaces; create, assign, claim, and complete dependency-aware tasks; register ownership; detect file overlap and actual Git conflicts; plan and validate integration in isolation; use CLI, SDK, and MCP; connect to a shared server; recover from offline periods and interrupted operations; and use the documented workflow on Windows, macOS, and Linux.

**Product positioning:** AgentMesh is coordination infrastructure for parallel AI software development—the layer connecting developers, coding agents, Git workspaces, and shared project execution.
