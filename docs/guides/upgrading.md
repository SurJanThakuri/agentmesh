# Upgrading and troubleshooting

## Before you upgrade

Read the [changelog](../../CHANGELOG.md). Let agents finish, and stop running `agentmesh` programs: an older version cannot use a database after a newer one has upgraded it.

## The local database

The first command of a new version upgrades `.agentmesh/state.db`. Before that, it saves the old database next to it as `state.db.version-<number>.backup`. If the backup cannot be written, nothing is upgraded. Delete backups yourself when you no longer need them.

To go back to the older version:

1. Stop every `agentmesh` program, including MCP servers that agents have started.
2. Move `state.db`, and `state.db-wal` and `state.db-shm` if they exist, somewhere else.
3. Copy the backup to `state.db`.

Everything recorded since the upgrade is then missing from the database. Your branches and worktrees stay as they are, and `agentmesh doctor` reports what no longer matches. Do this only for a project that is not shared.

To make a backup at any other time, stop all `agentmesh` programs and copy the same files.

## The server

```sh
pg_dump --format=custom --file=agentmesh.dump "$AGENTMESH_DATABASE_URL"   # stop the server first
node apps/server/dist/main.js migrate
```

All tables are upgraded in one step, or not at all. To go back, restore the dump into an empty database with `pg_restore`, and start the older version. Machines that synchronized in between then know changes that the server does not, so avoid going back once people have continued working.

Upgrade the server before the machines that use it.

## When something does not work

Start with `agentmesh doctor`. It checks Git, the database and interrupted work, and changes nothing.

| Message or code                     | What to do                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| `STORAGE_SCHEMA_TOO_NEW`            | A newer version has used this project. Upgrade AgentMesh                                         |
| `UNSAFE_LOCATION`                   | The directory belongs to another repository than its workspace. Look at its `.git` file          |
| `NOT_READY`                         | The task waits for others. `agentmesh task list` shows them                                      |
| `CONFIRMATION_REQUIRED`             | The command asks something, and has no terminal. A person must run it                            |
| `WORKTREE_DIRTY`, `UNSAVED_CHANGES` | The workspace has work that would be lost. Commit it, or say explicitly that it can be discarded |
| `SERVER_UNREACHABLE`                | Keep working. Changes are sent later                                                             |
| `SCHEMA_OUTDATED` from the server   | Run `migrate`                                                                                    |
| A workspace stays `creating`        | Its creation was interrupted. `agentmesh doctor --fix` repairs it after 15 minutes               |
| Windows cannot delete a workspace   | A program still has files in it open, often an editor or a development server                    |
