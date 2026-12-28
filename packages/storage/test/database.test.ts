import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, StorageError } from "@agentmesh/storage";

describe("openDatabase", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agentmesh storage "));
  });

  afterEach(() => {
    // Fails on Windows if a connection was leaked, including on the error paths.
    rmSync(directory, { recursive: true });
  });

  it("applies the required connection settings", () => {
    const database = openDatabase(join(directory, "state.db"));
    try {
      expect(database.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(database.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(database.pragma("busy_timeout", { simple: true })).toBe(5_000);
    } finally {
      database.close();
    }
  });

  it("persists data across connections", () => {
    const path = join(directory, "state.db");
    const first = openDatabase(path);
    first.exec("CREATE TABLE sample (value TEXT) STRICT; INSERT INTO sample VALUES ('kept')");
    first.close();

    const second = openDatabase(path);
    try {
      expect(second.prepare("SELECT value FROM sample").all()).toEqual([{ value: "kept" }]);
    } finally {
      second.close();
    }
  });

  it("reports a missing parent directory as a StorageError", () => {
    expect(() => openDatabase(join(directory, "missing", "state.db"))).toThrow(StorageError);
  });

  it("reports a non-database file as a StorageError", () => {
    const path = join(directory, "notes.txt");
    writeFileSync(path, "not a database, ".repeat(100));

    expect(() => openDatabase(path)).toThrow(
      expect.objectContaining({ code: "STORAGE_OPEN_FAILED" }),
    );
  });
});
