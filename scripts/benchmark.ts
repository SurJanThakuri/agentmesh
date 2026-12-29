import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { openProject } from "@agentmesh-dev/sdk";

// Measures the built packages against the targets of the specification: `yarn build`, then
// `yarn bench`. The results depend on the computer, so nothing fails when a target is missed.

const TASKS = 1_000;
const WORKSPACES = 5;
const command = resolve("packages/cli/dist/bin.js");
const root = mkdtempSync(join(tmpdir(), "agentmesh-benchmark-"));
const rows: { what: string; median: number; slowest: number; target?: number }[] = [];

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
const node = (...args: string[]) =>
  execFileSync(process.execPath, args, { cwd: root, stdio: "pipe" });

async function measure(
  what: string,
  runs: number,
  action: (run: number) => unknown,
  target?: number,
): Promise<void> {
  const times: number[] = [];
  // The first run fills caches and is not counted.
  for (let run = 0; run <= runs; run++) {
    const start = performance.now();
    await action(run);
    if (run > 0) times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  rows.push({
    what,
    median: times[Math.floor(times.length / 2)] ?? 0,
    slowest: times.at(-1) ?? 0,
    ...(target !== undefined && { target }),
  });
}

try {
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Benchmark");
  git("config", "user.email", "benchmark@example.invalid");
  writeFileSync(join(root, "readme.txt"), "text\n");
  git("add", ".");
  git("commit", "--quiet", "--message", "Start");
  node(command, "init");

  const mesh = await openProject({ directory: root });
  try {
    const projectId = mesh.project.id;
    const agent = await mesh.agents.register({ projectId, name: "ada", provider: "test" });
    const ids: string[] = [];
    for (let index = 0; index < TASKS; index++) {
      const { id } = await mesh.tasks.create({ projectId, title: `Task ${String(index)}` });
      ids.push(id);
    }

    await measure("Start Node.js alone", 10, () => node("--eval", "0"));
    await measure("agentmesh --version", 10, () => node(command, "--version"), 2_000);
    await measure("agentmesh status", 10, () => node(command, "status"), 2_000);
    await measure("agentmesh task list", 10, () => node(command, "task", "list"));
    await measure("List tasks", 50, () => mesh.tasks.list(projectId), 200);
    await measure("Create a task", 50, () => mesh.tasks.create({ projectId, title: "More" }));
    await measure("Claim a task", 50, async (run) => {
      const id = ids[run] ?? "";
      await mesh.workflow.markReady(id);
      await mesh.workflow.claim(id, agent.id);
    });
    await measure(`Create a workspace`, WORKSPACES - 1, async (run) => {
      const name = `w${String(run)}`;
      const { path } = await mesh.workspaces.create({ projectId, name });
      writeFileSync(join(path, `${name}.txt`), "text\n");
    });
    await measure(`Detect conflicts between ${String(WORKSPACES)} workspaces`, 5, () =>
      mesh.conflicts.detect(projectId),
    );
  } finally {
    await mesh.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

const ms = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)} ms`;
console.log(
  `${process.platform} ${process.arch}, Node.js ${process.versions.node}, ${cpus()[0]?.model.trim() ?? "unknown processor"}, ${String(TASKS)} tasks\n`,
);
console.log("| Operation | Median | Slowest | Target |\n| --- | ---: | ---: | ---: |");
for (const { what, median, slowest, target } of rows) {
  console.log(
    `| ${what} | ${ms(median)} | ${ms(slowest)} | ${target === undefined ? "" : `under ${ms(target)}`} |`,
  );
}
