# Milestone 1 plan: domain and local storage

**Status:** implemented, 2026-12-28, with the recommended defaults. See "Changes during implementation".

**Goal:** projects, agents, tasks and dependencies can be saved locally, and every change commits atomically with its event and, for shared projects, its outbox record.

**Out of scope:** claims, leases and readiness workflows (M3), Git (M2), sending the outbox (M9), and the CLI (M6).

## Decisions needed

The specification leaves these open. The first three affect the first migration or the interfaces, so settle them before coding.

| #   | Question                                                                                 | Recommended default                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Create tables for every entity now, or only those M1 uses?                               | Only `projects`, `agents`, `tasks`, `task_dependencies`, `events` and `outbox`. Later milestones add their own through migrations, once their behaviour is known.                                  |
| 2   | `better-sqlite3` is synchronous but PostgreSQL is not. Which shape do repositories take? | Promise-based interfaces, so services work with both.                                                                                                                                              |
| 3   | `Project.mode` is `local` or `shared`, but the example config says `hybrid`.             | Keep the entity as specified. Treat `hybrid` as how a client works with a `shared` project.                                                                                                        |
| 4   | The task diagram has no way to release a claim or return reviewed work.                  | Add `claimed → ready` and `review → in_progress`.                                                                                                                                                  |
| 5   | The event list has no entry for several changes.                                         | Add `project.updated`, `agent.updated`, `task.updated`, `task.status_changed`, `task.dependency_added` and `task.dependency_removed`. Keep the specific task events for the transitions they name. |
| 6   | Priority has no range or direction.                                                      | Integer from 0 to 100, default 0, higher is more urgent.                                                                                                                                           |
| 7   | Sync validates a version, but entities have none.                                        | Add an integer `revision` to mutable entities, checked on every update.                                                                                                                            |
| 8   | Is `Agent.capabilities` free text?                                                       | No. Use the specification's `AgentCapability` list and reject unknown values.                                                                                                                      |

## Domain entities and invariants (`core`)

- **Project:** a `shared` project has a `remoteProjectId`; a `local` one does not.
- **Agent:** a durable identity whose name is unique within its project. Running sessions are modelled separately in M3.
- **Task:** has a non-empty title and starts in `backlog`. Status changes only through a transition function, never a general update. `claimed` and `in_progress` require an assigned agent. `completed` and `cancelled` are terminal.
- **Task dependency:** joins two different tasks in one project. Duplicates and cycles are rejected.

Allowed transitions, assuming decision 4:

| From          | To                                             |
| ------------- | ---------------------------------------------- |
| `backlog`     | `ready`, `cancelled`                           |
| `ready`       | `claimed`, `cancelled`                         |
| `claimed`     | `in_progress`, `ready`, `blocked`, `cancelled` |
| `in_progress` | `review`, `blocked`, `cancelled`               |
| `review`      | `completed`, `in_progress`, `cancelled`        |
| `blocked`     | `ready`, `cancelled`                           |

These are pure functions with no storage access. M1 checks transitions; M3 adds the dependency readiness rule and the claim workflow on top.

## Zod schemas (`protocol`)

- One schema per entity, with its TypeScript type inferred from it.
- Separate create and update inputs. Update inputs exclude `status`, IDs and timestamps.
- An event envelope matching the specification, plus a payload schema for each `type` and `version` M1 emits. Unknown pairs are rejected on write.
- Event payloads must not contain secrets or machine-specific absolute paths such as `rootPath`.

## Repository interfaces (`core`)

- `ProjectRepository`, `AgentRepository`, `TaskRepository` and `TaskDependencyRepository`, with only the methods M1 services call.
- `EventLog`: append, and read after a sequence number.
- `Outbox`: enqueue, and list pending. Delivery methods wait for M9.
- `UnitOfWork.run(work)`: the only way to write. It passes `work` repositories bound to a single transaction.

## SQLite schema and migrations (`storage`)

- Drizzle table definitions, with generated SQL migrations committed and shipped in the package.
- `STRICT` tables, foreign keys, and `CHECK` constraints on status and mode. Drizzle may not generate `STRICT`, in which case the SQL is edited by hand.
- `events` has an auto-incrementing local `sequence` for ordering and a unique `id`. Triggers reject updates and deletes.
- `outbox` references an event and holds an idempotency key, a `pending`, `acknowledged` or `rejected` status, an attempt count and the last error.
- Indexes on `tasks(project_id, status)`, both dependency columns, and pending outbox rows.
- Migrations run when the database opens, under a write lock so two processes cannot both migrate. A database newer than the code is refused, not modified.

## Transaction boundaries

- One application operation is one transaction: load, check invariants, write state, append the event, and enqueue to the outbox if the project is shared.
- Use `BEGIN IMMEDIATE`, so a competing writer waits at the start instead of failing midway.
- `better-sqlite3`'s own transaction helper cannot span `await`. `UnitOfWork` therefore issues `BEGIN` and `COMMIT` itself and queues units of work within the process. Work inside it must not perform Git, network or filesystem operations.
- Cycle detection reads the dependency graph inside the same transaction as the insert.

## Error types

| Package   | Codes                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| `core`    | `VALIDATION_FAILED`, `NOT_FOUND`, `ALREADY_EXISTS`, `INVALID_TRANSITION`, `DEPENDENCY_CYCLE`, `REVISION_CONFLICT` |
| `storage` | `STORAGE_OPEN_FAILED` (exists), `STORAGE_BUSY`, `STORAGE_MIGRATION_FAILED`, `STORAGE_SCHEMA_TOO_NEW`              |

SQLite constraint errors are translated at the repository boundary and never reach callers directly.

## Tests

**Unit**

- Every pair of statuses, both allowed and rejected.
- Dependency graphs: self-reference, short and long cycles, and a valid diamond.
- Schemas: valid, invalid and unknown-version events.

**Integration, on real SQLite files**

- Migrating an empty database, migrating twice, and refusing a newer one.
- Round trips for each repository, including absent optional fields.
- A failure at each step of a unit of work leaves no state, event or outbox row.
- Shared projects write to the outbox and local projects do not.
- Events cannot be updated or deleted.
- A stale revision is rejected.
- Two separate processes writing and migrating at once.

## Package dependencies

The direction stays `storage → core → protocol`. `storage` gains `drizzle-orm`, plus `drizzle-kit` for development. No new packages are needed.

## Order of work

1. Prove the risky part first: Drizzle with `better-sqlite3` 13, a shipped migration, and an async unit of work across two processes.
2. Entity and event schemas in `protocol`.
3. Domain rules, errors and interfaces in `core`.
4. Tables, migrations, repositories and `UnitOfWork` in `storage`, hiding the raw connection.
5. Application services for creating and updating projects, agents, tasks and dependencies.
6. Rollback and multi-process tests, then documentation.

**Done when** `yarn check` passes in CI on all three operating systems and every invariant above has a test.

## Changes during implementation

- **Status events moved to M3.** No M1 service changes a task's status, so `task.status_changed` and the specific status events will be added with the workflow that emits them. The transition rules themselves are in place.
- **A small migration runner replaces Drizzle's**, which is unsafe when two processes start together. See [decision 0004](../decisions/0004-local-persistence.md).
- **Two extra error codes:** `STORAGE_CLOSED` and `STORAGE_CONSTRAINT_FAILED`.
- **New agents start `offline`**, because registering an agent does not mean it is running.
- **Adding a dependency does not check the task's status.** M3 must decide what happens when a task that is already `ready` or further along gains a prerequisite.
