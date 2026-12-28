# 0006: Task coordination

**Status:** accepted, 2026-12-28

## Decisions

- **Nothing happens automatically.** Completing a task does not make its dependents ready, and expired claims stay until someone calls `recoverExpiredClaims`. The specification rules out a scheduler at first, and explicit steps keep results predictable. `plan` shows what each task is waiting for.
- **A task becomes `ready` only when every prerequisite is `completed`.** This is checked again when it is claimed. A cancelled prerequisite keeps blocking until the dependency is removed, because its work was never done.
- **Gaining an unfinished prerequisite** sends a `ready` task back to the backlog, and is refused once the task is claimed. This needed one transition that the specification does not list: `ready → backlog`.
- **Assigning and claiming are different.** Assigning reserves a task for one agent. Claiming takes it, and creates an `Assignment` with a lease.
- **Claims are exclusive twice over:** by the write lock each operation takes, and by a unique index that allows one active assignment per task.
- **Leases last 30 minutes** unless renewed by a heartbeat. A late heartbeat is accepted if nobody has recovered the claim. Claims do not expire while a task is in review.
- **Recovery depends on progress.** A claimed task that was never started becomes `ready`. A started one becomes `blocked`, because its workspace may hold unfinished work.
- **Shared projects cannot grant claims locally.** `claim` fails with `SERVER_REQUIRED` until the server exists (M8), so an offline client never appears to hold a shared task.
- **Only backlog and cancelled tasks can be deleted**, and only if no task or workspace refers to them. Their events remain.

## Events

`task.status_changed` covers transitions without an event of their own, and `task.deleted` was added. Heartbeats are not recorded, because they would swamp the log.

## Not included

- **Agent sessions.** An agent's `status` and `lastSeenAt` are not updated by claims or heartbeats yet.
- **Links from tasks and agents to workspaces.** A workspace names its task and agent, and that is the only link maintained. `Task.workspaceId` and `Agent.workspaceId` stay empty rather than risk disagreeing with it.
