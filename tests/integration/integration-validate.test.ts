import { existsSync } from "node:fs";
import { join } from "node:path";
import { describeIntegration, type CheckSandbox } from "@agentmesh-dev/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { cli, git, withCode } from "../support.js";
import { setupPair } from "../workspace-support.js";

async function planOne(...options: Parameters<typeof setupPair>) {
  const context = await setupPair(...options);
  const { projectId, integrations, one, commit } = context;
  commit(one.path, "feature.txt", "feature");
  const plan = await integrations.plan({ projectId, workspaceIds: [one.id] });
  const worktrees = () => git(context.root, "worktree", "list").split("\n").length;
  return { ...context, plan, worktrees };
}

describe("validating an integration", () => {
  it("runs checks on the merged files, then removes the checkout", async () => {
    const { root, integrations, plan, worktrees, eventTypes } = await planOne(
      {},
      { checks: [`node -e "require('fs').accessSync('feature.txt')"`] },
    );
    const before = worktrees();
    const main = git(root, "rev-parse", "main");
    const ready = await integrations.validate(plan.id);
    expect(ready).toMatchObject({ status: "ready", checks: [{ status: "passed" }] });
    expect(ready.worktreePath).toBeUndefined();
    expect(worktrees()).toBe(before);
    expect(existsSync(join(root, ".agentmesh", "integrations", plan.id))).toBe(false);
    expect(git(root, "rev-parse", "main")).toBe(main);
    expect(git(root, "rev-parse", `refs/agentmesh/integrations/${plan.id}`)).toBe(
      plan.resultCommit,
    );
    expect(await eventTypes()).toEqual(
      expect.arrayContaining(["integration.validation_started", "integration.validated"]),
    );
  });

  it("skips the remaining checks after a failure, and can be repeated", async () => {
    const { integrations, plan } = await planOne(
      {},
      { checks: ["node --version", `node -e "process.exit(1)"`, "node --version"] },
    );
    const failed = await integrations.validate(plan.id);
    expect(failed.status).toBe("failed");
    expect(failed.checks.map(({ status }) => status)).toEqual(["passed", "failed", "skipped"]);
    await expect(integrations.approve(plan.id, "Ada")).rejects.toThrow(
      withCode("INVALID_TRANSITION"),
    );
    expect((await integrations.validate(plan.id)).status).toBe("failed");
    expect(describeIntegration(failed)).toContain(`- failed: node -e "process.exit(1)"`);
  });

  it("gives checks only the secrets that the settings allow", async () => {
    vi.stubEnv("DEMO_API_KEY", "abc123-very-secret");
    onTestFinished(() => void vi.unstubAllEnvs());
    const checks = [`node -e "process.exit(process.env.DEMO_API_KEY ? 0 : 1)"`];
    const withheld = await planOne({}, { checks });
    expect((await withheld.integrations.validate(withheld.plan.id)).status).toBe("failed");
    const allowed = await planOne({}, { checks, allowedSecrets: ["DEMO_API_KEY"] });
    expect((await allowed.integrations.validate(allowed.plan.id)).status).toBe("ready");
  });

  it("can be interrupted, and tried again", async () => {
    const { integrations, plan, worktrees } = await planOne(
      {},
      { checks: [`node -e "setInterval(() => {}, 1000)"`] },
    );
    const before = worktrees();
    const signal = AbortSignal.timeout(3_000);
    await expect(integrations.validate(plan.id, { signal })).rejects.toThrow(
      expect.objectContaining({ name: "TimeoutError" }),
    );
    expect(await integrations.get(plan.id)).toMatchObject({
      status: "failed",
      issues: [{ type: "interrupted" }],
    });
    expect(worktrees()).toBe(before);
  });

  it("runs checks only in the sandbox if there is one, and always closes it", async () => {
    const calls: string[] = [];
    const sandbox: CheckSandbox = {
      open: ({ commit }) => {
        calls.push(`open ${commit}`);
        return Promise.resolve({
          run: (command) => {
            calls.push(command);
            if (command === "crash") return Promise.reject(new Error("crashed"));
            return Promise.resolve({ command, status: "passed", durationMs: 1, output: "" });
          },
          close: () => {
            calls.push("close");
            return Promise.resolve();
          },
        });
      },
    };
    const works = await planOne({}, { checks: ["a", "b"] }, sandbox);
    expect((await works.integrations.validate(works.plan.id)).status).toBe("ready");
    expect(calls.splice(0)).toEqual([`open ${works.plan.resultCommit ?? ""}`, "a", "b", "close"]);
    const crashes = await planOne({}, { checks: ["crash"] }, sandbox);
    await expect(crashes.integrations.validate(crashes.plan.id)).rejects.toThrow("crashed");
    expect(calls.at(-1)).toBe("close");
    const unavailable = { open: () => Promise.reject(new Error("no sandbox")) };
    const refused = await planOne({}, { checks: ["node --version"] }, unavailable);
    await expect(refused.integrations.validate(refused.plan.id)).rejects.toThrow("no sandbox");
    expect(await refused.integrations.get(refused.plan.id)).toMatchObject({
      status: "failed",
      checks: [],
    });
  });

  it("says when no checks are configured", async () => {
    const { integrations, plan } = await planOne();
    const ready = await integrations.validate(plan.id);
    expect(ready.status).toBe("ready");
    expect(describeIntegration(ready)).toContain("No checks are configured");
  });

  it("refuses a plan whose branches have moved", async () => {
    const source = await planOne();
    source.commit(source.one.path, "later.txt", "later");
    await expect(source.integrations.validate(source.plan.id)).rejects.toThrow(
      withCode("PLAN_OUTDATED"),
    );
    const target = await planOne();
    target.commit(target.root, "later.txt", "later");
    await expect(target.integrations.validate(target.plan.id)).rejects.toThrow(
      withCode("PLAN_OUTDATED"),
    );
  });

  it("records why the checkout failed", async () => {
    const { integrations, plan } = await planOne({
      addDetachedWorktree: () => Promise.reject(new Error("disk full")),
    });
    await expect(integrations.validate(plan.id)).rejects.toThrow("disk full");
    expect(await integrations.get(plan.id)).toMatchObject({
      status: "failed",
      issues: [{ type: "interrupted", message: "disk full" }],
    });
  });

  it("recovers from a crash during validation", async () => {
    let crashed: () => void = () => undefined;
    const crash = new Promise<void>((resolve) => (crashed = resolve));
    let crashing = true;
    const { projectId, integrations, plan, worktrees, advanceClock } = await planOne({
      addDetachedWorktree: async (root, worktree) => {
        await cli.addDetachedWorktree(root, worktree);
        if (!crashing) return;
        crashed();
        await new Promise(() => undefined);
      },
    });
    const before = worktrees();
    void integrations.validate(plan.id);
    await crash;
    expect(worktrees()).toBe(before + 1);
    expect(await integrations.recover(projectId)).toEqual([]);

    advanceClock(31 * 60_000);
    expect(await integrations.recover(projectId)).toMatchObject([{ status: "failed" }]);
    expect(worktrees()).toBe(before);
    crashing = false;
    expect((await integrations.validate(plan.id)).status).toBe("ready");
  });

  it("cleans up later when the checkout could not be removed", async () => {
    let inUse = true;
    const { projectId, integrations, plan, worktrees } = await planOne({
      removeWorktree: (...args) =>
        inUse ? Promise.reject(new Error("in use")) : cli.removeWorktree(...args),
    });
    const before = worktrees();
    const ready = await integrations.validate(plan.id);
    expect(ready.status).toBe("ready");
    expect(ready.worktreePath).toBeDefined();
    inUse = false;
    const [cleaned] = await integrations.recover(projectId);
    expect(cleaned?.status).toBe("ready");
    expect(cleaned?.worktreePath).toBeUndefined();
    expect(worktrees()).toBe(before);
  });
});
