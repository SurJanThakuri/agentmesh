import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type pg from "pg";
import { ServerError } from "../errors.js";

// The first location works from src/database/, the second from the bundled dist/.
const migrationsFolder = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../../migrations" : "../migrations", import.meta.url),
);

/** Any constant works, as long as nothing else uses it in the same database. */
const LOCK = 4_310_001;

/**
 * Applies pending migrations in one transaction. Several servers can call this at once. Released
 * migrations must never be reordered or removed, because only their number is stored.
 */
export async function migrate(pool: pg.Pool): Promise<number> {
  const migrations = readMigrationFiles({ migrationsFolder });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_version (id boolean PRIMARY KEY DEFAULT true CHECK (id), applied integer NOT NULL)",
    );
    await client.query("INSERT INTO schema_version (applied) VALUES (0) ON CONFLICT DO NOTHING");
    const applied = await readVersion(client);
    if (applied > migrations.length) throw tooNew();
    for (const migration of migrations.slice(applied)) {
      for (const statement of migration.sql) await client.query(statement);
    }
    await client.query("UPDATE schema_version SET applied = $1", [migrations.length]);
    await client.query("COMMIT");
    return migrations.length - applied;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Fails unless the database has exactly the schema that this version expects. */
export async function assertMigrated(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ found: boolean }>(
    "SELECT to_regclass('schema_version') IS NOT NULL AS found",
  );
  const applied = rows[0]?.found ? await readVersion(pool) : 0;
  const expected = readMigrationFiles({ migrationsFolder }).length;
  if (applied > expected) throw tooNew();
  if (applied < expected) {
    throw new ServerError("SCHEMA_OUTDATED", "Run `agentmesh-server migrate` first");
  }
}

async function readVersion(client: pg.Pool | pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ applied: number }>("SELECT applied FROM schema_version");
  return rows[0]?.applied ?? 0;
}

const tooNew = () =>
  new ServerError("SCHEMA_TOO_NEW", "The database belongs to a newer version of the server");
