import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import BetterSqlite3 from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { StorageError } from "./errors.js";
import type { SqliteDatabase } from "./database.js";

// The same relative location works from src/ and from the bundled dist/.
const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * Applies pending migrations and enables foreign keys, which must be off while tables are rebuilt.
 *
 * Drizzle's own migrator reads the applied version before it takes a lock, so two processes could
 * both run one migration. This takes the write lock first. SQLite's `user_version` holds the
 * number of applied migrations, so released migrations must never be reordered or removed.
 */
export function migrate(database: SqliteDatabase): void {
  const migrations = readMigrationFiles({ migrationsFolder });
  database.pragma("foreign_keys = OFF");
  database
    .transaction(() => {
      const applied = Number(database.pragma("user_version", { simple: true }));
      if (applied > migrations.length) {
        throw new StorageError(
          "STORAGE_SCHEMA_TOO_NEW",
          "This database was created by a newer version of AgentMesh. Upgrade AgentMesh to use it.",
        );
      }
      if (applied === migrations.length) return;
      if (applied > 0) backUp(database, applied);

      for (const migration of migrations.slice(applied)) {
        for (const statement of migration.sql) database.exec(statement);
      }
      const violations = database.pragma("foreign_key_check") as unknown[];
      if (violations.length > 0) {
        throw new Error("A migration left broken references between tables");
      }
      database.pragma(`user_version = ${String(migrations.length)}`);
    })
    .immediate();
  database.pragma("foreign_keys = ON");
}

/**
 * Saves the database as it was before an upgrade, next to it. The caller holds the write lock, so
 * a second connection sees exactly what is about to be upgraded.
 */
function backUp({ name }: SqliteDatabase, version: number): void {
  const target = `${name}.version-${String(version)}.backup`;
  // Left by an upgrade that did not finish, or before an older database was put back.
  rmSync(target, { force: true });
  const reader = new BetterSqlite3(name, { readonly: true });
  try {
    reader.prepare("VACUUM INTO ?").run(target);
  } finally {
    reader.close();
  }
}
