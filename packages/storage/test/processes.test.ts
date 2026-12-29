import { execFile } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import { openStorage } from "@agentmesh-dev/storage";
import { localProject, setup, temporaryDatabase, withCode } from "./support.js";

const fixtures = join(import.meta.dirname, "fixtures");
const PROCESSES = 4;

/** Runs copies of a fixture that all begin work at the same moment. Fails if any of them fails. */
async function runTogether(fixture: string, path: string, count: number): Promise<string[]> {
  const startAt = String(Date.now() + 1_500);
  const results = await Promise.all(
    Array.from({ length: PROCESSES }, () =>
      promisify(execFile)(process.execPath, [
        "--conditions=@agentmesh-dev/source",
        `--import=${pathToFileURL(join(fixtures, "run-from-source.js")).href}`,
        join(fixtures, fixture),
        path,
        startAt,
        String(count),
      ]),
    ),
  );
  return results.map(({ stdout }) => stdout);
}

it("separate processes can create one database at once", { timeout: 30_000 }, async () => {
  // Collisions depend on timing, so race repeatedly.
  await runTogether("opener.ts", temporaryDatabase(), 40);
});

it("separate processes can write to one database at once", { timeout: 30_000 }, async () => {
  const path = temporaryDatabase();
  const tasksEach = 15;
  const output = await runTogether("writer.ts", path, tasksEach);
  const created = output.map((line) => (JSON.parse(line) as { created: boolean }).created);
  expect(created.filter(Boolean)).toHaveLength(1);

  const { storage, projects, tasks } = setup(path);
  const writes = PROCESSES * tasksEach;
  const [project] = await projects.list();
  if (!project) throw new Error("The project is missing");
  // No lost updates: every write raised the revision exactly once.
  expect(project.revision).toBe(writes + 1);
  expect(await tasks.list(project.id)).toHaveLength(writes);
  const events = await storage.unitOfWork.read((repositories) =>
    repositories.events.readAfter(project.id, 0, 1_000),
  );
  expect(events).toHaveLength(2 * writes + 1);
});

it("separate processes never claim the same task twice", { timeout: 60_000 }, async () => {
  const path = temporaryDatabase();
  const { storage, projects, agents, tasks, workflow } = setup(path);
  const { id: projectId } = await projects.create(localProject);
  for (let i = 0; i < PROCESSES; i++) {
    await agents.register({ projectId, name: `agent ${String(i)}`, provider: "p" });
  }
  const count = 25;
  for (let i = 0; i < count; i++) {
    const task = await tasks.create({ projectId, title: `task ${String(i)}` });
    await workflow.markReady(task.id);
  }

  const output = await runTogether("claimer.ts", path, 0);
  const claimed = output.flatMap((line) => JSON.parse(line) as string[]);
  expect(claimed).toHaveLength(count);
  expect(new Set(claimed).size).toBe(count);
  const active = await storage.unitOfWork.read((r) => r.assignments.listActive(projectId));
  expect(active).toHaveLength(count);
});

it("waits for a migration in progress before reading the schema version", async () => {
  const path = temporaryDatabase();
  const worker = new Worker(new URL("fixtures/slow-migrator.js", import.meta.url), {
    workerData: path,
  });
  const exited = once(worker, "exit");
  await once(worker, "message");

  // Reading the version too early would see 0 and try to migrate again.
  expect(() => openStorage(path)).toThrow(withCode("STORAGE_SCHEMA_TOO_NEW"));
  await exited;
});
