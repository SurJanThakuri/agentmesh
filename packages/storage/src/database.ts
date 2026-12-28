import BetterSqlite3 from "better-sqlite3";
import { StorageError } from "./errors.js";

export type SqliteDatabase = BetterSqlite3.Database;

const BUSY_TIMEOUT_MS = 5_000;

/**
 * Opens (creating if needed) a SQLite database with the settings AgentMesh relies on:
 * enforced foreign keys, WAL so readers do not block the writer, and a bounded lock wait.
 * The parent directory must already exist. The caller owns the connection and must close it.
 */
export function openDatabase(path: string): SqliteDatabase {
  let database: SqliteDatabase | undefined;
  try {
    database = new BetterSqlite3(path, { timeout: BUSY_TIMEOUT_MS });
    database.pragma("journal_mode = WAL");
    database.pragma("foreign_keys = ON");
    return database;
  } catch (cause) {
    database?.close();
    throw new StorageError("STORAGE_OPEN_FAILED", `Could not open SQLite database at ${path}`, {
      cause,
    });
  }
}
