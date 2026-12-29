# 0012: Synchronization

**Status:** accepted, 2026-12-29

## Decisions

- **The server decides, and each machine has a copy.** Local changes apply to the copy at once and wait in the outbox. The server repeats each one under its own rules. Nothing merges two versions of a task.
- **Only changes that can be checked later work offline.** Claims, assignments, reviews and agents need the server, so a machine can never believe that it holds something it does not.
- **A copy receives state, not only events.** Along with new events, the server sends the current tasks that they concern, and all agents and active claims, from the same snapshot. The copy does not have to calculate state from events, so it cannot drift away through a difference in that logic.
- **State is applied only while nothing is waiting to be sent**, and only if no local change was made since the request. Otherwise it would undo the user's work. The request is then repeated.
- **A rejected change is undone in the copy but kept in the outbox**, with the reason, until someone dismisses it. After a rejection the copy asks for the complete state.
- **Edits of a task's text need the revision they were based on.** Starting, submitting and blocking do not: whether the agent still holds the claim is what matters, and a colleague's edit of the title should not stop it.
- **Everything can be repeated.** Each queued change has one key for all attempts, and the server saves the key with the change. Received events are recognized by their ID, and a machine's own changes by the ID of the local event, which the server refers to.
- **Retries wait longer each time, and randomly**, up to five minutes. One command tries three times. Losing access or the connection never discards a waiting change.
- **The database remembers the server, not the configuration file.** The file belongs to the repository, so whoever changes it could otherwise redirect a token. Tokens are stored for each server address, are not sent to another one, and do not follow redirects.
- **A repository that names a server must be connected before it is used**, so that nobody collects work that would later collide.

## Differences from the specification

- `sync.started` and `sync.completed` are not recorded as events. They would fill the history every 30 seconds. The position, the last success and the last problem are stored instead.
- The configuration has no `sync.enabled` or `coordination.mode`. Connecting sets both.
- Agents, ownership and conflicts cannot be changed or shared offline as described above.

## Limits

- A project cannot be disconnected from its server, or moved to another one.
- Inviting people and giving them access has no command yet, only the HTTP API.
- A deleted task that still has a workspace stays in that machine's copy as `cancelled`.
- If the server keeps failing on one change, the changes after it wait too.
- The outbox and history are never cleaned up.
- Tested with two machines simulated on one computer, with lost connections and lost answers, but not across real networks or under heavy load.
