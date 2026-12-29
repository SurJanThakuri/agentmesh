import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, git, write } from "../support.js";
import { createProject } from "./support.js";

/** The end-to-end scenarios of the specification that need no server. */
describe("the installed packages", () => {
  it("integrate two independent tasks from separate worktrees", async () => {
    const project = await createProject({ checks: ["git cat-file -e HEAD:one.txt"] });
    const { root } = project;
    const one = await project.finishTask("one", "ada", "one.txt", "one\n");
    const two = await project.finishTask("two", "bob", "two.txt", "two\n");
    expect(existsSync(join(one.workspace.path, "two.txt"))).toBe(false);
    expect(await project.json("conflicts", "detect")).toMatchObject({ conflicts: [] });

    const before = git(root, "rev-parse", "main");
    const { id } = await project.json("integrate", "plan", "one", "two");
    expect(await project.json("integrate", "validate", id, "--yes")).toMatchObject({
      status: "ready",
      checks: [{ status: "passed" }],
    });
    // The command lets only a person at a terminal approve.
    expect(await project.failure("integrate", "approve", id)).toBe("CONFIRMATION_REQUIRED");
    expect(await project.failure("integrate", "apply", id)).toBe("INVALID_TRANSITION");
    expect(git(root, "rev-parse", "main")).toBe(before);
    await project.script(`await mesh.integrations.approve(args[0], "Reviewer");`, id);
    await project.json("integrate", "apply", id);

    expect(readFileSync(join(root, "one.txt"), "utf8")).toBe("one\n");
    expect(readFileSync(join(root, "two.txt"), "utf8")).toBe("two\n");
    expect(git(root, "status", "--porcelain")).toBe("");
    for (const { task } of [one, two]) await project.json("task", "complete", task.id);
    expect(await project.json("status")).toMatchObject({ tasks: { completed: 2 } });
    expect(await project.json("doctor")).toMatchObject({ healthy: true });
  });

  it("report that two workspaces change one file", async () => {
    const project = await createProject();
    const text = readFileSync(join(project.root, "readme.txt"), "utf8");
    await project.finishTask("top", "ada", "readme.txt", `start\n${text}`);
    await project.finishTask("bottom", "bob", "readme.txt", `${text}end\n`);
    expect(await project.json("conflicts", "detect")).toMatchObject({
      conflicts: [{ conflict: { type: "file_overlap" } }],
    });
    await project.json("task", "create", "Third", "--ready");
    await project.json("workspace", "create", "third");
    const third = join(project.root, ".agentmesh", "workspaces", "third");
    write(third, "readme.txt", `different\n${text}`);
    commitAll(third, "Change the same line");
    const { conflicts } = await project.json<{
      conflicts: { conflict: { type: string } }[];
    }>("conflicts", "detect");
    expect(conflicts.map(({ conflict }) => conflict.type)).toContain("merge_conflict");
  });

  it("do not let a dependent task be claimed early", async () => {
    const project = await createProject();
    const first = await project.json("task", "create", "First", "--ready");
    const second = await project.json("task", "create", "Second");
    await project.json("task", "depends", second.id, first.id);
    expect(await project.failure("task", "ready", second.id)).toBe("NOT_READY");
    const claim = ["task", "claim", second.id, "--agent", "bob"];
    expect(await project.failure(...claim)).toBeDefined();
    for (const step of ["claim", "start", "submit"]) {
      await project.json("task", step, first.id, "--agent", "ada");
    }
    expect(await project.failure("task", "ready", second.id)).toBe("NOT_READY");
    await project.json("task", "complete", first.id);
    await project.json("task", "ready", second.id);
    await project.json(...claim);
  });
});
