import { AgentMeshError, DomainError } from "@agentmesh-dev/core";

export type StorageErrorCode =
  | "STORAGE_OPEN_FAILED"
  | "STORAGE_CLOSED"
  | "STORAGE_BUSY"
  | "STORAGE_CONSTRAINT_FAILED"
  | "STORAGE_MIGRATION_FAILED"
  | "STORAGE_SCHEMA_TOO_NEW";

export class StorageError extends AgentMeshError<StorageErrorCode> {}

/** Finds the SQLite result code, looking through any wrapping errors. */
export function sqliteCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (
      "code" in current &&
      typeof current.code === "string" &&
      current.code.startsWith("SQLITE_")
    ) {
      return current.code;
    }
  }
  return undefined;
}

export function isBusy(error: unknown): boolean {
  return /^SQLITE_(?:BUSY|LOCKED)/.test(sqliteCode(error) ?? "");
}

/** Converts SQLite failures that callers can act on. Anything else is returned unchanged. */
export function translateError(error: unknown): Error {
  if (error instanceof AgentMeshError) return error;
  if (isBusy(error)) {
    return new StorageError("STORAGE_BUSY", "The database is in use by another process", {
      cause: error,
    });
  }
  const code = sqliteCode(error);
  if (code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY") {
    return new DomainError("ALREADY_EXISTS", "An equivalent record already exists", {
      cause: error,
    });
  }
  if (code?.startsWith("SQLITE_CONSTRAINT")) {
    return new StorageError(
      "STORAGE_CONSTRAINT_FAILED",
      "The database rejected an invalid record",
      {
        cause: error,
      },
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}
