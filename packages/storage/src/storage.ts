import { AsyncLocalStorage } from "node:async_hooks";
import type { LocalUnitOfWork } from "@agentmesh-dev/core";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { openDatabase, type SqliteDatabase } from "./database.js";
import { StorageError, translateError } from "./errors.js";
import { createRepositories, type LocalRepositories } from "./repositories.js";

export interface Storage {
  unitOfWork: LocalUnitOfWork;
  /** Waits for work already queued, then releases the database file. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * Opens local storage, creating the database file or migrating it if needed. The parent directory
 * must exist. Open each database once per process: SQLite waits for locks synchronously, so a
 * second connection would block the event loop that the first one needs to finish.
 */
export function openStorage(path: string): Storage {
  const database = openDatabase(path);
  const unitOfWork = new SqliteUnitOfWork(database);
  return { unitOfWork, close: () => unitOfWork.close() };
}

class SqliteUnitOfWork implements LocalUnitOfWork {
  readonly #database: SqliteDatabase;
  readonly #insideTransaction = new AsyncLocalStorage<true>();
  /** Settles when all queued work has finished. Never rejects. */
  #queue: Promise<unknown> = Promise.resolve();
  #closing: Promise<void> | undefined;

  constructor(database: SqliteDatabase) {
    this.#database = database;
  }

  read<T>(work: (repositories: LocalRepositories) => Promise<T>): Promise<T> {
    return this.#enqueue("BEGIN DEFERRED", work);
  }

  write<T>(work: (repositories: LocalRepositories) => Promise<T>): Promise<T> {
    // Take the write lock at once, so a competing writer waits here and not midway through.
    return this.#enqueue("BEGIN IMMEDIATE", work);
  }

  close(): Promise<void> {
    this.#closing ??= this.#queue.then(() => {
      this.#database.close();
    });
    return this.#closing;
  }

  /** The connection holds one transaction at a time, so work runs strictly in turn. */
  #enqueue<T>(begin: string, work: (repositories: LocalRepositories) => Promise<T>): Promise<T> {
    if (this.#insideTransaction.getStore()) {
      // Waiting for the outer work, which is waiting for this, would never finish.
      return Promise.reject(new Error("A unit of work cannot start another unit of work"));
    }
    if (this.#closing) {
      return Promise.reject(new StorageError("STORAGE_CLOSED", "Storage has been closed"));
    }
    const result = this.#queue.then(() =>
      this.#insideTransaction.run(true, () => this.#transact(begin, work)),
    );
    this.#queue = result.catch(() => undefined);
    return result;
  }

  async #transact<T>(
    begin: string,
    work: (repositories: LocalRepositories) => Promise<T>,
  ): Promise<T> {
    const connection = drizzle(this.#database);
    let active = true;
    const repositories = createRepositories(() => {
      if (!active) throw new Error("Repositories cannot be used after their unit of work ends");
      return connection;
    });

    try {
      this.#database.exec(begin);
      const result = await work(repositories);
      active = false;
      this.#database.exec("COMMIT");
      return result;
    } catch (error) {
      active = false;
      // SQLite may already have rolled back, for example when the disk is full.
      if (this.#database.inTransaction) this.#database.exec("ROLLBACK");
      throw translateError(error);
    }
  }
}
