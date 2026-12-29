# 0004: Local persistence

**Status:** accepted, 2026-12-28

## Decisions

- **Repository interfaces return promises**, although `better-sqlite3` is synchronous, so that application services can also run on PostgreSQL.
- **All access goes through a unit of work.** `read` sees one consistent snapshot. `write` takes SQLite's write lock at the start and commits everything or nothing. Units of work in one process run in turn on a single connection.
- **Drizzle defines tables, builds queries and generates migration SQL, but does not apply it.** Its migrator reads the applied version before taking a lock, so two processes starting together could run one migration twice. A small runner takes the write lock first and stores the number of applied migrations in SQLite's `user_version`.
- **Migrations are edited by hand to add `STRICT` and triggers**, which Drizzle cannot express. Released migrations are never changed, reordered or removed.
- **Entities carry a `revision`.** An update succeeds only if the stored revision is the one before it.
- **`events` rejects updates and deletes through triggers**, and is ordered by a local `sequence`, not by time.

## Consequences

- Work inside a transaction must not do Git, network or filesystem operations, because everything else waits for it.
- SQLite waits for another process's lock synchronously, blocking the event loop for up to five seconds before failing with `STORAGE_BUSY`. This is fine for a CLI. Revisit it if a long-lived process shares a busy database.
- Open each database once per process.
- WAL does not work on network drives, so the database must be on a local disk.
