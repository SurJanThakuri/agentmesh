# HTTP API

All paths start with `/api/v1`. Bodies and answers are JSON. Input is described by the schemas in [`@agentmesh-dev/protocol`](../../packages/protocol). To run a server, see the [server guide](../guides/server.md).

## Requests

- **Access.** Send `Authorization: Bearer <token>`. Only `/health` and accepting an invitation as a new user work without it.
- **Errors** look like `{ "error": { "code": "ALREADY_CLAIMED", "message": "…" } }`. Check the code, not the message.
- **Repeating safely.** Send an `Idempotency-Key` (8 to 200 letters, digits, `-` or `_`) with a change. If the same request arrives again within 30 days, it has no further effect and gets the first answer, with the header `idempotency-replayed: true`. Failed requests are not remembered. Requests whose answer contains a secret do not accept a key.
- **Editing.** Updates accept `expectedRevision`, and fail with `REVISION_CONFLICT` if someone else was faster.

| Status | Meaning                                                                            |
| ------ | ---------------------------------------------------------------------------------- |
| 400    | Invalid input                                                                      |
| 401    | No valid token                                                                     |
| 403    | Your role, or another user's agent, does not allow it                              |
| 404    | It does not exist, or you have no access to it. The answer does not say which      |
| 409    | It does not fit the current state, for example because the task is already claimed |
| 422    | The `Idempotency-Key` was used for a different request                             |
| 429    | Too many requests                                                                  |
| 503    | The database is not available. Try again                                           |

## Roles

An organization has owners and members. Owners manage members, and can do everything in every project. Members can create projects, and see only the projects they were added to.

| Project role  | Can                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `viewer`      | Read everything in the project                                                                                |
| `contributor` | Also create and edit tasks, mark them ready, assign them, recover expired claims, and register and use agents |
| `maintainer`  | Also complete, return, cancel, block and delete tasks, edit any agent, and manage the project and its members |

An agent belongs to the user who registered it. Only that user can claim, start, submit, release or send heartbeats with it. Agent capabilities are stored, but the server does not check them: to the server, an agent is its user.

## Endpoints

### Users and tokens

| Request                         | Body                     | Purpose                                                                   |
| ------------------------------- | ------------------------ | ------------------------------------------------------------------------- |
| `GET /health`                   |                          | Whether the server and its database work                                  |
| `GET /auth/me`                  |                          | The user of this token                                                    |
| `GET /auth/tokens`              |                          | Your tokens, without their secrets                                        |
| `POST /auth/tokens`             | `name`, `expiresInDays?` | A new token, shown once. Lasts 90 days by default, 366 at most            |
| `DELETE /auth/tokens/:id`       |                          | Revokes a token immediately                                               |
| `POST /auth/invitations/accept` | `code`, `name?`          | Joins an organization. Without a token, `name` creates a user and a token |

### Organizations

| Request                                               | Body                       | Purpose                                                  |
| ----------------------------------------------------- | -------------------------- | -------------------------------------------------------- |
| `POST /organizations`                                 | `name`                     | Creates one, with you as owner                           |
| `GET /organizations`                                  |                            | Those you belong to                                      |
| `GET /organizations/:id/members`                      |                            | Members and roles                                        |
| `PUT /organizations/:id/members/:userId`              | `role`                     | Changes a role (owners)                                  |
| `DELETE /organizations/:id/members/:userId`           |                            | Removes someone from it and its projects, or yourself    |
| `POST /organizations/:id/invitations`                 | `role?`, `expiresInHours?` | A code that works once, for 72 hours by default (owners) |
| `GET /organizations/:id/invitations`                  |                            | Unused invitations, without their codes (owners)         |
| `DELETE /organizations/:id/invitations/:invitationId` |                            | Revokes an unused invitation (owners)                    |
| `GET /organizations/:id/audit`                        | query: `before?`, `limit?` | Changes to access, newest first (owners)                 |

Removing an owner, or making them a member, also revokes the unused invitations they created.

### Projects and agents

| Request                                | Body                                      | Purpose                                                       |
| -------------------------------------- | ----------------------------------------- | ------------------------------------------------------------- |
| `POST /projects`                       | `organizationId`, `name`, `defaultBranch` | Creates a project, with you as maintainer                     |
| `GET /projects`, `GET /projects/:id`   |                                           | Projects and your role in them                                |
| `PATCH /projects/:id`                  | `name?`, `defaultBranch?`                 | Edits a project                                               |
| `GET /projects/:id/members`            |                                           | People added to it. Owners of the organization may be missing |
| `PUT /projects/:id/members/:userId`    | `role`                                    | Adds someone from the organization, or changes a role         |
| `DELETE /projects/:id/members/:userId` |                                           | Removes someone                                               |
| `GET /projects/:id/agents`, `POST …`   | `name`, `provider`, …                     | Lists or registers agents                                     |
| `GET /agents/:id`, `PATCH …`           | fields to change                          | One agent                                                     |
| `POST /agents/:id/heartbeat`           |                                           | Shows that it is alive, and extends its claims                |
| `GET /projects/:id/presence`           |                                           | Agents with a heartbeat in the last five minutes              |

### Tasks

| Request                                                                | Body                                               | Purpose                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------ |
| `GET /projects/:id/tasks`                                              | query: `status?`, `limit?`, `offset?`              | Tasks in working order, with what each waits for |
| `POST /projects/:id/tasks`                                             | `title`, `description?`, `priority?`, `dependsOn?` | Creates a task                                   |
| `GET`, `PATCH`, `DELETE /tasks/:id`                                    | fields to change                                   | One task                                         |
| `PUT`, `DELETE /tasks/:id/dependencies/:otherId`                       |                                                    | Makes a task wait for another, or stops that     |
| `POST /tasks/:id/ready`, `/backlog`                                    |                                                    | Allows or withdraws claiming                     |
| `POST /tasks/:id/assign`                                               | `agentId` or `null`                                | Reserves a task for one agent                    |
| `POST /tasks/:id/claim`, `/start`, `/submit`, `/release`, `/heartbeat` | `agentId`                                          | What the claiming agent does                     |
| `POST /tasks/:id/complete`, `/cancel`                                  |                                                    | Ends a task (maintainers)                        |
| `POST /tasks/:id/request-changes`                                      | `reason`                                           | Returns reviewed work (maintainers)              |
| `POST /tasks/:id/block`                                                | `reason`                                           | Stops work (its agent's user, or maintainers)    |
| `GET /projects/:id/assignments`                                        |                                                    | Current claims                                   |
| `POST /projects/:id/recover-claims`                                    |                                                    | Ends expired claims                              |

If several agents claim a task at the same time, exactly one gets it and the others get `409`. A claimed task cannot be made ready again; release it instead.

### Events

`GET /sync/pull?projectId=…&cursor=0&limit=100` returns `{ events, cursor, hasMore, state }`. Pass the returned `cursor` to the next request. Events come in the order they were committed, and none appears later before a cursor that you already have. `GET /projects/:id/events` returns the same without `state`.

The last page has `state`: the current tasks that the events concern, or all with `complete=true`, their dependencies, and all agents and active claims. Tasks in `taskIds` that are missing from `tasks` were deleted.

### Sending changes

`POST /sync/push` with `{ projectId, operations: [{ key, event }] }` repeats up to 100 changes that a client made to its own copy, in order, each in its own transaction. It returns `{ results: [{ key, status, code?, message? }] }`, where `status` is `acknowledged` or `rejected`. Repeating a `key` has no further effect. Only changes that are [possible offline](../guides/sharing.md#what-works-offline) are accepted.

`POST /projects/:id/import` with `{ agents, tasks, dependencies }` fills an empty project (maintainers).
