import BetterSqlite3 from "better-sqlite3";
import { AgentMeshError } from "@agentmesh-dev/core";
import { isBusy, StorageError, translateError } from "./errors.js";
import { migrate } from "./migrations.js";

export type SqliteDatabase = BetterSqlite3.Database;

const BUSY_TIMEOUT_MS = 5_000;

/** Opens (creating if needed) a database, and brings its schema up to date. */
export function openDatabase(path: string): SqliteDatabase {
  let database: SqliteDatabase | undefined;
  try {
    database = new BetterSqlite3(path, { timeout: BUSY_TIMEOUT_MS });
    enableWal(database);
  } catch (error) {
    database?.close();
    if (isBusy(error)) throw translateError(error);
    throw new StorageError("STORAGE_OPEN_FAILED", `Could not open SQLite database at ${path}`, {
      cause: error,
    });
  }

  try {
    migrate(database);
    return database;
  } catch (error) {
    database.close();
    if (error instanceof AgentMeshError || isBusy(error)) throw translateError(error);
    throw new StorageError(
      "STORAGE_MIGRATION_FAILED",
      `Could not migrate the database at ${path}`,
      {
        cause: error,
      },
    );
  }
}

/** WAL lets other processes read while one writes. */
function enableWal(database: SqliteDatabase): void {
  // SQLite can report "busy" at once here, ignoring the timeout, when processes race to convert a
  // new database.
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      database.pragma("journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}
