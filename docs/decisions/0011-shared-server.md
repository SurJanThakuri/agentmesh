# 0011: Shared server

**Status:** accepted, 2026-12-29

## Decisions

- **The server runs the same rules as a local project.** It uses the services from `core` with PostgreSQL repositories. Those repositories are limited to one project, so an ID from elsewhere behaves as if it did not exist.
- **One request is one transaction, and changes to one project run one after another.** Each change first locks the project's row. Claims are therefore atomic, permissions cannot change halfway, and events get their numbers in commit order, so a reader's cursor never skips one. A unique index still allows only one active claim per task. The price is that a very busy project is limited by one lock.
- **Access uses random tokens, not passwords.** Only their SHA-256 hash is stored, which is enough for 256 random bits. Tokens expire and can be revoked. People join through invitations that work once.
- **Agents belong to users.** The server cannot tell an agent from the person whose token it uses, so it checks the user and does not claim to check the agent.
- **Missing and forbidden look the same.** Someone without access to a project gets the same "not found" answer either way.
- **Successful changes can be repeated safely** with an `Idempotency-Key`. The answer is saved in the same transaction as the change, and permissions are checked again before it is repeated.
- **Access changes go to a separate audit log**, because they are not project events that clients should receive. The database rejects changes to either history.
- **The server refuses unsafe networking.** It listens only on the local machine unless TLS or a proxy is configured.
- **Tests use a real, private PostgreSQL server** that is created for the run and deleted afterwards. Without PostgreSQL they are skipped locally, and fail in CI.

## Differences from the specification

- **There is no `/sync/push` yet.** Accepting a client's queued changes needs rules for what happens when they no longer fit, which Milestone 9 defines together with the client. Clients can use the normal endpoints with idempotency keys.
- **No live updates.** Clients ask for new events.
- **Workspaces, file ownership, conflicts and integrations are not shared.** They describe files on one machine.
- **There is no sign-in page or external identity provider.** The first user is created by the operator.

## Limits

- No client uses the server yet.
- Tested only with PostgreSQL 18 on Windows. It has not been tested under heavy load, or by a security review.
- Users, organizations and projects cannot be deleted. Projects cannot move to another organization.
- History grows without limit.
- When someone is removed, claims of their agents end only when the lease expires and somebody recovers them.
