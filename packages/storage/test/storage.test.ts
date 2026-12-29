import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import { openStorage } from "@agentmesh/storage";
import { localProject, missingId, setup, temporaryDatabase, withCode } from "./support.js";

function inspect(path: string) {
  const database = new BetterSqlite3(path);
  onTestFinished(() => {
    database.close();
  });
  return database;
}

describe("openStorage", () => {
  it("creates strict tables and enforces the append-only log", async () => {
    const { path, projects } = setup();
    await projects.create(localProject);

    const database = inspect(path);
    const tables = database.pragma("table_list") as { name: string; strict: number }[];
    const strict = tables.filter((table) => table.strict === 1).map((table) => table.name);
    expect(strict.sort()).toEqual([
      "agents",
      "assignments",
      "conflicts",
      "events",
      "file_ownerships",
      "integrations",
      "outbox",
      "projects",
      "sync_positions",
      "task_dependencies",
      "tasks",
      "workspaces",
    ]);
    expect(database.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(() => database.exec("UPDATE events SET type = 'x'")).toThrow("append-only");
    expect(() => database.exec("DELETE FROM events")).toThrow("append-only");
  });

  it("keeps existing data when reopened", async () => {
    const path = temporaryDatabase();
    const first = setup(path);
    const project = await first.projects.create(localProject);
    await first.storage.close();

    expect(await setup(path).projects.get(project.id)).toEqual(project);
  });

  it("upgrades a database from the first version and keeps its data", async () => {
    const path = temporaryDatabase();
    const database = new BetterSqlite3(path);
    const initial = new URL("../migrations/0000_initial.sql", import.meta.url);
    database.exec(readFileSync(initial, "utf8"));
    database.exec(`INSERT INTO projects VALUES
      ('${missingId}', 'demo', '/r', '/r', 'main', 'local', NULL, 1, 'then', 'then')`);
    database.pragma("user_version = 1");
    database.close();

    const { projects, storage } = setup(path);
    expect(await projects.get(missingId)).toMatchObject({ name: "demo" });
    expect(await storage.unitOfWork.read((r) => r.workspaces.list(missingId))).toEqual([]);
  });

  it("refuses a database from a newer version without changing it", async () => {
    const path = temporaryDatabase();
    await openStorage(path).close();
    const database = inspect(path);
    database.pragma("user_version = 999");

    expect(() => openStorage(path)).toThrow(withCode("STORAGE_SCHEMA_TOO_NEW"));
    expect(database.pragma("user_version", { simple: true })).toBe(999);
  });

  it("leaves nothing behind when a migration fails", () => {
    const path = temporaryDatabase();
    const database = inspect(path);
    database.exec("CREATE TABLE tasks (unrelated TEXT)");

    expect(() => openStorage(path)).toThrow(withCode("STORAGE_MIGRATION_FAILED"));
    expect(database.prepare("SELECT name FROM sqlite_schema").pluck().all()).toEqual(["tasks"]);
  });

  it("reports a missing parent directory", () => {
    const path = join(dirname(temporaryDatabase()), "missing", "state.db");
    expect(() => openStorage(path)).toThrow(withCode("STORAGE_OPEN_FAILED"));
  });

  it("refuses a file that is not a database and leaves it intact", () => {
    const path = temporaryDatabase();
    const content = "not a database, ".repeat(100);
    writeFileSync(path, content);

    expect(() => openStorage(path)).toThrow(withCode("STORAGE_OPEN_FAILED"));
    expect(readFileSync(path, "utf8")).toBe(content);
  });
});

describe("unit of work", () => {
  it("runs overlapping work in turn", async () => {
    const { storage } = setup();
    const steps: string[] = [];
    const work = (name: string) => async () => {
      steps.push(`${name} starts`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      steps.push(`${name} ends`);
    };
    await Promise.all([storage.unitOfWork.write(work("a")), storage.unitOfWork.read(work("b"))]);
    expect(steps).toEqual(["a starts", "a ends", "b starts", "b ends"]);
  });

  it("rejects nested work instead of hanging, and stays usable", async () => {
    const { storage, projects } = setup();
    await expect(storage.unitOfWork.write(() => projects.list())).rejects.toThrow("cannot start");
    expect(await projects.list()).toEqual([]);
  });

  it("rejects repositories used after the work has ended", async () => {
    const { storage } = setup();
    const { projects } = await storage.unitOfWork.write((repositories) =>
      Promise.resolve(repositories),
    );
    await expect(projects.list()).rejects.toThrow("after their unit of work");
  });

  it("finishes queued work before closing, then refuses more", async () => {
    const { storage, projects } = setup();
    const created = projects.create(localProject);
    await storage.close();
    await expect(created).resolves.toMatchObject({ name: "demo" });
    await expect(projects.list()).rejects.toThrow(withCode("STORAGE_CLOSED"));
  });
});
