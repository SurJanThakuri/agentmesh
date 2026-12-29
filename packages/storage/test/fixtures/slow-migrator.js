// Stands in for another process that is partway through a migration: it holds the write lock for
// a moment, then commits a newer schema version.
import { setTimeout } from "node:timers";
import { parentPort, workerData } from "node:worker_threads";
import BetterSqlite3 from "better-sqlite3";

const database = new BetterSqlite3(workerData);
database.pragma("journal_mode = WAL");
database.exec("BEGIN IMMEDIATE; PRAGMA user_version = 999");
parentPort?.postMessage("locked");
setTimeout(() => {
  database.exec("COMMIT");
  database.close();
}, 300);
