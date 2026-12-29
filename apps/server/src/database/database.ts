import { DomainError } from "@agentmesh-dev/core";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { ServerError } from "../errors.js";

export type Transaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

export class Database {
  readonly pool: pg.Pool;
  readonly #db: NodePgDatabase;

  /** @param onError receives failures of idle connections, which `pg` would otherwise throw */
  constructor(connectionString: string, onError: (error: Error) => void) {
    this.pool = new pg.Pool({
      connectionString,
      connectionTimeoutMillis: 5_000,
      // A stuck request must not hold a project's lock for long.
      statement_timeout: 15_000,
      lock_timeout: 10_000,
      idle_in_transaction_session_timeout: 30_000,
    });
    this.pool.on("error", onError);
    this.#db = drizzle(this.pool);
  }

  /** Sees one consistent snapshot. */
  read<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.#run(work, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /**
   * Commits everything or nothing. Each statement sees what others have committed, so take a lock
   * before reading something that decides what to write.
   */
  write<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.#run(work, { isolationLevel: "read committed" });
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  async #run<T>(
    work: (tx: Transaction) => Promise<T>,
    config: Parameters<NodePgDatabase["transaction"]>[1],
  ): Promise<T> {
    try {
      return await this.#db.transaction(work, config);
    } catch (error) {
      throw translateError(error);
    }
  }
}

/** Failures that mean the database cannot be used right now. */
const UNAVAILABLE = /^(?:08|53|57P|55P03|57014|25P03|40P01|ECONN|ETIMEDOUT|ENOTFOUND)/;

function translateError(error: unknown): unknown {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (!("code" in current) || typeof current.code !== "string") continue;
    if (current.code === "23505") {
      return new DomainError("ALREADY_EXISTS", "An equivalent record already exists", {
        cause: error,
      });
    }
    if (current.code === "22021" || current.code === "22P05") {
      return new DomainError("VALIDATION_FAILED", "Text cannot contain null characters", {
        cause: error,
      });
    }
    // Half of a character in JSON, or a number that is too large for its column.
    if (current.code === "22P02" || current.code === "22003") {
      return new DomainError(
        "VALIDATION_FAILED",
        "The input has text or numbers that are not valid",
        {
          cause: error,
        },
      );
    }
    if (UNAVAILABLE.test(current.code)) return unavailable(error);
  }
  // `pg` reports some connection problems only as text.
  for (let current = error; current instanceof Error; current = current.cause) {
    if (/timeout exceeded when trying to connect|Connection terminated/.test(current.message)) {
      return unavailable(error);
    }
  }
  return error;
}

const unavailable = (cause: unknown) =>
  new ServerError("UNAVAILABLE", "The database is not available. Try again later", { cause });
