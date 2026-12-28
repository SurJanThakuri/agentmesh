import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cli, withCode } from "../support.js";
import { setup } from "../workspace-support.js";

describe("reconciling", () => {
  it("marks a manually deleted worktree as failed", async () => {
    const { projectId, workspaces } = await setup();
    const { id, path } = await workspaces.create({ projectId, name: "one" });
    await workspaces.create({ projectId, name: "untouched" });
    rmSync(path, { recursive: true });

    const report = await workspaces.reconcile(projectId);
    expect(report.failures).toEqual([]);
    expect(report.updated).toMatchObject([{ id, status: "failed" }]);
    expect((await workspaces.inspect(id)).worktree).toBeUndefined();
    await workspaces.remove(id);
  });

  it.each([
    ["before Git ran", "failed"],
    ["while Git was running", "failed"],
    ["after Git finished", "active"],
  ] as const)("recovers from a crash %s", async (moment, status) => {
    // A creation that never returns stands in for a process that died.
    let crashed: () => void = () => undefined;
    const crash = new Promise<void>((resolve) => (crashed = resolve));
    const context = await setup({
      addWorktree: async (root, worktree) => {
        if (moment !== "before Git ran") await cli.addWorktree(root, worktree);
        if (moment === "while Git was running") {
          writeFileSync(join(root, ".git", "worktrees", "one", "locked"), "initializing");
        }
        crashed();
        await new Promise(() => undefined);
      },
    });
    const { projectId, workspaces } = context;
    void workspaces.create({ projectId, name: "one" });
    await crash;

    expect(await workspaces.reconcile(projectId)).toEqual({ updated: [], failures: [] });
    const [creating] = await workspaces.list(projectId);
    expect(creating?.status).toBe("creating");
    await expect(workspaces.remove(creating?.id ?? "")).rejects.toThrow(
      withCode("INVALID_TRANSITION"),
    );

    context.advanceClock(16 * 60_000);
    const { updated } = await workspaces.reconcile(projectId);
    expect(updated).toMatchObject([{ status }]);
    await workspaces.remove(creating?.id ?? "", { discard: "everything" });
    expect(await workspaces.list(projectId)).toEqual([]);
  });
});
