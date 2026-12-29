# Running the server

The server lets several people share tasks. It is optional: a local project never needs it.

To connect a project to it, see the [sharing guide](sharing.md). Organizations, invitations and access are managed through its [HTTP API](../api/server.md).

It needs PostgreSQL. It has been tested with version 18. Build it from the repository with `yarn install` and `yarn build`.

## Start

```sh
export AGENTMESH_DATABASE_URL="postgres://user:password@localhost/agentmesh"
node apps/server/dist/main.js migrate
node apps/server/dist/main.js create-user "Ann"
node apps/server/dist/main.js serve
```

- `migrate` creates or updates the tables. Run it again after each update. `serve` refuses to start with tables of another version. There is no way back to an older version, so [back up the database](upgrading.md#the-server) first.
- `create-user` prints an access token once. Use it for the first person. That person creates an organization through the API, and invites the others.
- `serve` runs until it receives `SIGTERM` or `SIGINT`, and finishes the requests that have started.

## Settings

| Variable                                            | Default             | Meaning                                                |
| --------------------------------------------------- | ------------------- | ------------------------------------------------------ |
| `AGENTMESH_DATABASE_URL`                            | required            | PostgreSQL address. It contains a password: protect it |
| `AGENTMESH_HOST`, `AGENTMESH_PORT`                  | `127.0.0.1`, `4310` | Where to listen                                        |
| `AGENTMESH_TLS_CERT_FILE`, `AGENTMESH_TLS_KEY_FILE` | none                | PEM files. Set both to use HTTPS                       |
| `AGENTMESH_BEHIND_PROXY`                            | `false`             | `true` if a reverse proxy adds TLS                     |
| `AGENTMESH_LOG_LEVEL`                               | `info`              | `debug`, `info`, `warn`, `error` or `silent`           |
| `AGENTMESH_REQUESTS_PER_MINUTE`                     | `600`               | Limit for each client address                          |

The server refuses to listen beyond this machine without TLS or a proxy, because access tokens would be readable on the network.

With `AGENTMESH_BEHIND_PROXY=true`, the server believes the client address that the proxy reports. Make sure that clients cannot reach the server directly, and that the proxy replaces any `X-Forwarded-For` header that a client sends.

Request limits are counted in memory, so each running server counts separately. Requests that use an access token or invitation code to create or accept secrets are limited to 20 per minute.

If PostgreSQL runs on another machine, encrypt that connection too: add `?sslmode=verify-full` to its address.

## What the server knows

It stores names, tasks, agents, claims and history. It never receives source code, workspaces or their paths. Titles and descriptions are stored as they are written, so keep secrets out of them.
