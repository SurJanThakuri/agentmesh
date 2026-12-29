import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, Integration, Task, Workspace } from "@agentmesh-dev/sdk";
import { describe, expect, it } from "vitest";
import { commitAll, createRepository, git, write } from "../support.js";
import { runProcess, setupCli } from "./support.js";

type Cli = Awaited<ReturnType<typeof setupCli>>;

/** A task with a workspace that contains one new committed file. */
async function finishTask({ json }: Cli, name: string, agent: string) {
  const task = await json<Task>("task", "create", `Add ${name}`, "--ready");
  await json("task", "claim", task.id, "--agent", agent);
  const workspace = await json<Workspace>("workspace", "create", name, "--task", task.id);
  await json("task", "start", task.id, "--agent", agent);
  write(workspace.path, `${name}.txt`, name);
  commitAll(workspace.path, `Add ${name}`);
  await json("task", "submit", task.id, "--agent", agent);
  return { task, workspace };
}

describe("the agentmesh command", () => {
  it("takes two independent tasks from creation to the default branch and back", async () => {
    const cli = await setupCli({ checks: ["node --version"] });
    const { root, json, text, failure } = cli;
    const main = git(root, "rev-parse", "main");
    for (const name of ["ada", "bob"]) {
      await json("agent", "register", name, "--provider", "test");
    }
    const one = await finishTask(cli, "one", "ada");
    await finishTask(cli, "two", "bob");
    expect((await text("conflicts", "detect")).stdout).toBe("No conflicts found\n");

    const { id } = await json<Integration>("integrate", "plan", "one", "two");
    expect(await failure("integrate", "validate", id)).toEqual([4, "CONFIRMATION_REQUIRED"]);
    expect((await json<Integration>("integrate", "validate", id, "--yes")).status).toBe("ready");
    expect(await failure("integrate", "apply", id)).toEqual([4, "INVALID_TRANSITION"]);
    expect(await failure("integrate", "approve", id)).toEqual([4, "CONFIRMATION_REQUIRED"]);
    expect(await failure("integrate", "approve", id, "--yes")).toEqual([2, "USAGE"]);
    cli.answerWith(false);
    expect((await text("integrate", "approve", id)).code).toBe(4);
    expect(await failure("integrate", "apply", id)).toEqual([4, "INVALID_TRANSITION"]);
    cli.answerWith(true);
    expect((await text("integrate", "approve", id, "--by", "Reviewer")).code).toBe(0);
    expect(cli.questions).toEqual(["Approve this for main?", "Approve this for main?"]);
    await json("integrate", "apply", id.slice(0, 8));
    expect(existsSync(join(root, "one.txt")) && existsSync(join(root, "two.txt"))).toBe(true);
    expect((await text("integrate", "show", id)).stdout).toContain("Approved by: Reviewer");

    await json("task", "complete", one.task.id);
    expect((await text("status")).stdout).toMatch(/1 review, 1 completed|1 completed, 1 review/);
    await json("integrate", "rollback", id, "--yes");
    expect(git(root, "rev-parse", "main")).toBe(main);
    expect(git(root, "status", "--porcelain")).toBe("?? .agentmesh/");
  });

  it("shows the changes and asks before running agents' code", async () => {
    const cli = await setupCli({ checks: [`node -e "process.exit(1)"`], answer: false });
    await cli.json("agent", "register", "ada", "--provider", "test");
    await finishTask(cli, "one", "ada");
    const { id } = await cli.json<Integration>("integrate", "plan", "one");
    const { code, stderr } = await cli.text("integrate", "validate", id);
    expect(code).toBe(4);
    expect(cli.questions).toEqual(["Run the checks?"]);
    expect(stderr).toMatch(/added {4}one\.txt \(\+1 -0\)/);
    expect(stderr).toContain("process.exit(1)");
    expect((await cli.json<Integration>("integrate", "show", id)).status).toBe("planned");

    const failed = await cli.text("integrate", "validate", id, "--yes");
    expect(failed.code).toBe(4);
    expect(failed.stdout).toContain("Status: failed");
  });

  it("does not let a dependent task be claimed early", async () => {
    const { json, failure, text } = await setupCli();
    await json("agent", "register", "ada", "--provider", "test");
    const base = await json<Task>("task", "create", "Base");
    const next = await json<Task>("task", "create", "Next", "--depends-on", base.id.slice(0, 8));
    expect(await failure("task", "ready", next.id)).toEqual([4, "NOT_READY"]);
    expect(await failure("task", "depends", base.id, next.id)).toEqual([2, "DEPENDENCY_CYCLE"]);
    const lines = (await text("task", "list")).stdout.trim().split("\n");
    expect(lines.map((line) => line.trim().split(/\s+/).at(-1))).toEqual(["TITLE", "Base", "Next"]);
  });

  it("has stable exit codes and error codes", async () => {
    const { json, failure, text, configPath, execute } = await setupCli();
    expect(await failure("task", "show", "missing")).toEqual([3, "NOT_FOUND"]);
    expect(await failure("task", "create", " ")).toEqual([2, "VALIDATION_FAILED"]);
    expect(await failure("task", "unknown")).toEqual([2, "USAGE"]);
    expect(await failure("task", "claim", "x")).toEqual([2, "USAGE"]);
    expect(await failure("init")).toEqual([4, "ALREADY_INITIALIZED"]);
    expect((await text("--version")).code).toBe(0);
    expect((await text("task", "--help")).stdout).toContain("Usage: agentmesh task");

    await json("agent", "register", "same", "--provider", "test");
    await json("agent", "register", "other", "--provider", "test");
    expect(await failure("agent", "show", "")).toEqual([3, "NOT_FOUND"]);

    const elsewhere = createRepository();
    expect((await execute(elsewhere, ["status", "--json"])).code).toBe(5);
    write(join(configPath, ".."), "config.json", "{");
    expect(await failure("status")).toEqual([5, "CONFIG_INVALID"]);
  });

  it("removes control characters that agents could write to the terminal", async () => {
    const { json, text } = await setupCli();
    const title = "\u001b[2Jfake\u202e title\nsecond";
    const { id } = await json<Task>("task", "create", title);
    const { stdout } = await text("task", "list");
    expect(stdout).toContain("[2Jfake title second");
    expect(stdout).not.toMatch(/[\u001b\u202e]/); // eslint-disable-line no-control-regex
    expect((await json<Task>("task", "show", id)).title).toBe(title);
  });

  it("asks before discarding files, and keeps them otherwise", async () => {
    const { json, failure, questions, text } = await setupCli({ answer: false });
    const { path } = await json<Workspace>("workspace", "create", "one");
    write(path, "draft.txt", "unsaved");
    expect(await failure("workspace", "remove", "one")).toEqual([4, "UNSAVED_CHANGES"]);
    const { code, stderr } = await text("workspace", "remove", "one", "--discard", "everything");
    expect([code, questions]).toEqual([4, ["Permanently delete 1 files or folders?"]]);
    expect(stderr).toContain("draft.txt");
    expect(existsSync(join(path, "draft.txt"))).toBe(true);
    await json("workspace", "remove", "one", "--discard", "everything", "--yes");
    expect(existsSync(path)).toBe(false);
  });

  it("gives an agent only the capabilities that were asked for", async () => {
    const { json, failure } = await setupCli();
    const args = ["agent", "register", "ada", "--provider", "test", "--capabilities"];
    expect(await failure(...args, "integration:approve")).toEqual([2, "VALIDATION_FAILED"]);
    const { capabilities } = await json<Agent>(...args, "task:read, task:claim");
    expect(capabilities).toEqual(["task:read", "task:claim"]);
  });

  it("finds and repairs a deleted workspace directory", async () => {
    const { root, json, text } = await setupCli();
    const { path } = await json<Workspace>("workspace", "create", "one");
    expect((await text("doctor")).code).toBe(0);
    git(root, "worktree", "remove", path);
    const found = await text("doctor");
    expect([found.code, found.stdout]).toEqual([
      4,
      expect.stringContaining("[repairable] Workspace one: Its directory is missing"),
    ]);
    expect((await text("doctor", "--fix")).stdout).toContain(
      "[repaired] Workspace one is now failed",
    );
  });

  it("mentions an unexpected default branch without treating it as a problem", async () => {
    const { root, configPath, json, text } = await setupCli();
    expect((await text("doctor")).stdout).not.toContain("[notice]");
    git(root, "branch", "develop");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as { project: object };
    config.project = { ...config.project, defaultBranch: "develop" };
    write(root, ".agentmesh/config.json", JSON.stringify(config));

    const { code, stdout } = await text("doctor");
    expect(code).toBe(0);
    expect(stdout).toContain(
      "[notice] Default branch: The settings use develop, but the repository's main branch is main",
    );
    expect(stdout).toContain("No problems found");
    expect(stdout).not.toContain("--fix");
    expect(await json("doctor")).toMatchObject({ healthy: true });
  });

  it("works as a program, from several processes at once", async () => {
    const { root } = await setupCli();
    const created = await Promise.all(
      ["one", "two", "three"].map((title) => runProcess(root, "task", "create", title, "--json")),
    );
    expect(created.map(({ stderr }) => stderr)).toEqual(["", "", ""]);
    const failed = runProcess(root, "task", "delete", "none");
    await expect(failed).rejects.toMatchObject({
      code: 3,
      stderr: "Error: Task none was not found\n",
    });
  });
});
