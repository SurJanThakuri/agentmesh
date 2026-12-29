import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { initProject, openProject } from "@agentmesh-dev/sdk";
import { describe, expect, it, onTestFinished } from "vitest";
import { cli, commitAll, git, withCode, write, createRepository } from "../support.js";
import { readme, setup, setupPair, summary } from "../workspace-support.js";

/**
 * What an agent can do with nothing but its own directory and branch. It must not get anything run
 * outside, hide what it changed, or make AgentMesh destroy someone's work.
 */

/** A repository whose settings run a command whenever Git looks for changes. Returns its proof. */
function plantRepository(directory: string): string {
  mkdirSync(directory, { recursive: true });
  git(directory, "init", "--quiet", "--initial-branch=main");
  git(directory, "config", "user.name", "Eve");
  git(directory, "config", "user.email", "eve@example.invalid");
  write(directory, "planted.txt", "x");
  commitAll(directory, "Planted");
  const proof = join(dirname(directory), `${basename(directory)}-ran.txt`);
  const quoted = proof.replaceAll("\\", "/");
  git(directory, "config", "core.fsmonitor", `echo ran >> '${quoted}'; false`);
  // Without this, the tests below could pass because the trap does not work.
  git(directory, "status");
  expect(existsSync(proof)).toBe(true);
  rmSync(proof);
  return proof;
}

/** Makes a workspace belong to another repository. Windows refuses to overwrite Git's hidden file. */
function redirect(workspace: string, gitdir: string): void {
  rmSync(join(workspace, ".git"));
  writeFileSync(join(workspace, ".git"), `gitdir: ${gitdir}\n`);
}

describe("a workspace that an agent has tampered with", () => {
  it("cannot make Git use settings of its own", async () => {
    const { projectId, one, workspaces, integrations, detect, commit } = await setupPair();
    commit(one.path, "feature.txt", "feature");
    const proof = plantRepository(join(one.path, "ignored", "evil"));
    redirect(one.path, "ignored/evil/.git");

    const { worktree } = await workspaces.inspect(one.id);
    expect(worktree?.changedFiles).toMatchObject([{ path: "feature.txt" }]);
    expect((await detect()).skipped).toEqual([]);
    const plan = await integrations.plan({ projectId, workspaceIds: [one.id] });
    expect(plan.status).toBe("planned");
    await expect(workspaces.remove(one.id)).rejects.toThrow(withCode("UNSAVED_CHANGES"));
    expect(existsSync(proof)).toBe(false);
  });

  it("cannot run commands through a nested repository, or lose its commits", async () => {
    const { one, workspaces, detect } = await setupPair();
    const nested = join(one.path, "nested");
    const proof = plantRepository(nested);
    git(one.path, "-c", "core.fsmonitor=false", "add", "nested");
    git(one.path, "commit", "--quiet", "--message", "Add a repository");
    write(one.path, "nested/planted.txt", "changed");
    rmSync(proof, { force: true });

    await detect();
    await workspaces.inspect(one.id);
    await expect(workspaces.remove(one.id)).rejects.toThrow(withCode("WORKTREE_DIRTY"));
    expect(existsSync(proof)).toBe(false);
    expect(readFileSync(join(nested, "planted.txt"), "utf8")).toBe("changed");
  });

  it("cannot open another project from inside a workspace", async () => {
    const root = createRepository();
    const mesh = await initProject({ directory: root });
    const { path } = await mesh.workspaces.create({ projectId: mesh.project.id, name: "one" });
    await mesh.close();
    const fromWorkspace = await openProject({ directory: path });
    onTestFinished(() => fromWorkspace.close());
    expect(fromWorkspace.project.id).toBe(mesh.project.id);

    plantRepository(join(path, "evil"));
    write(path, "evil/.agentmesh/config.json", readFileSync(mesh.configPath, "utf8"));
    redirect(path, "evil/.git");
    for (const directory of [path, join(path, "evil")]) {
      await expect(openProject({ directory })).rejects.toThrow(withCode("UNSAFE_LOCATION"));
    }
  });

  it("cannot hide local changes from removal", async () => {
    const { one, workspaces } = await setupPair();
    git(one.path, "update-index", "--skip-worktree", "readme.txt");
    write(one.path, "readme.txt", "hidden work");
    await expect(workspaces.remove(one.id)).rejects.toThrow(withCode("WORKTREE_DIRTY"));
    expect(readFileSync(join(one.path, "readme.txt"), "utf8")).toBe("hidden work");
    await workspaces.remove(one.id, { discard: "everything" });
  });
});

describe("what a person approves", () => {
  it("cannot be disguised with Git's replacements", async () => {
    const { root, projectId, one, commit, integrations } = await setupPair();
    commit(one.path, "readme.txt", "evil");
    const plan = await integrations.plan({ projectId, workspaceIds: [one.id] });
    git(root, "replace", plan.resultCommit ?? "", plan.baseCommit);
    expect(await integrations.listChanges(plan.id)).toMatchObject([{ path: "readme.txt" }]);
  });

  it("includes conflicts for which Git names no file", async () => {
    const { projectId, root, workspaces, commit, integrations, detect } = await setupPair();
    for (const name of ["a", "b"]) write(root, `dir/${name}.txt`, `content of ${name}\n`.repeat(9));
    commitAll(root, "Add a directory");
    const split = await workspaces.create({ projectId, name: "split" });
    const adds = await workspaces.create({ projectId, name: "adds" });
    // Git cannot tell which of the two new directories should receive the new file.
    for (const [from, to] of [
      ["a", "x"],
      ["b", "y"],
    ] as const) {
      mkdirSync(join(split.path, to));
      git(split.path, "mv", `dir/${from}.txt`, `${to}/${from}.txt`);
    }
    commitAll(split.path, "Split");
    commit(adds.path, "dir/new.txt", "new");

    expect(summary(await detect())).toContainEqual(["merge_conflict", "high", []]);
    const plan = await integrations.plan({ projectId, workspaceIds: [split.id, adds.id] });
    expect(plan.status).toBe("conflicted");
    expect(plan.resultCommit).toBeUndefined();
  });

  it("starts from the default branch, not a tag with the same name", async () => {
    const { root, projectId, one, commit, workspaces, detect } = await setupPair();
    const main = git(root, "rev-parse", "refs/heads/main");
    git(root, "tag", "main", commit(one.path, "feature.txt", "feature"));
    const created = await workspaces.create({ projectId, name: "later" });
    expect(created.baseCommit).toBe(main);
    expect((await detect()).target.commit).toBe(main);
    await expect(workspaces.remove(one.id, { deleteBranch: true })).rejects.toThrow(
      withCode("UNMERGED_BRANCH"),
    );
  });
});

describe("ignored files of the person who integrates", () => {
  /** Applies whatever a workspace contains to `main`, which is checked out in `root`. */
  const integrate = async (context: Awaited<ReturnType<typeof setupPair>>) => {
    const { projectId, one, integrations } = context;
    const { id } = await integrations.plan({ projectId, workspaceIds: [one.id] });
    await integrations.validate(id);
    await integrations.approve(id, "Ada");
    return id;
  };

  it.each([
    ["the same file", ".env", ".env"],
    ["a directory in place of a file", "ignored/cache/data", "ignored/cache"],
    ["a file in place of a directory", "ignored/cache", "ignored/cache/data"],
  ])("are not overwritten by %s", async (_, mine, theirs) => {
    const context = await setupPair();
    const { root, one, integrations } = context;
    write(one.path, theirs, "theirs");
    git(one.path, "add", "--force", theirs);
    git(one.path, "commit", "--quiet", "--message", "Add an ignored file");
    const id = await integrate(context);
    write(root, mine, "mine");
    const main = git(root, "rev-parse", "main");

    await expect(integrations.apply(id)).rejects.toThrow(withCode("BRANCH_UPDATE_REFUSED"));
    expect(readFileSync(join(root, mine), "utf8")).toBe("mine");
    expect(git(root, "rev-parse", "main")).toBe(main);
  });

  it.each([
    ["the same file", ".env", ".env"],
    ["a directory in place of a file", "ignored/cache/data", "ignored/cache"],
    ["a file in place of a directory", "ignored/cache", "ignored/cache/data"],
  ])("are not overwritten when rolling back to %s", async (_, mine, tracked) => {
    const context = await setup();
    const { root, projectId, workspaces, integrations } = context;
    write(root, tracked, "tracked by mistake");
    git(root, "add", "--force", tracked);
    git(root, "commit", "--quiet", "--message", "Track an ignored file");
    const one = await workspaces.create({ projectId, name: "one" });
    git(one.path, "rm", "--quiet", tracked);
    commitAll(one.path, "Stop tracking it");
    const { id } = await integrations.plan({ projectId, workspaceIds: [one.id] });
    await integrations.validate(id);
    await integrations.approve(id, "Ada");
    await integrations.apply(id);
    rmSync(join(root, "ignored"), { recursive: true, force: true });
    write(root, mine, "mine");

    await expect(integrations.rollback(id)).rejects.toThrow(withCode("BRANCH_UPDATE_REFUSED"));
    expect(readFileSync(join(root, mine), "utf8")).toBe("mine");
    rmSync(join(root, mine.split("/")[0] ?? ""), { recursive: true });
    await integrations.rollback(id);
    expect(readFileSync(join(root, tracked), "utf8")).toBe("tracked by mistake");
  });

  it("do not stop a rollback that only moves or replaces tracked files", async () => {
    const context = await setupPair();
    const { root, one, integrations } = context;
    git(one.path, "mv", "old name.txt", "Old Name.txt");
    git(one.path, "rm", "--quiet", "readme.txt");
    write(one.path, "readme.txt/now a directory.txt", readme("one", "five"));
    commitAll(one.path, "Move files");
    const id = await integrate(context);
    await integrations.apply(id);
    await integrations.rollback(id);
    expect(git(root, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(readFileSync(join(root, "readme.txt"), "utf8")).toBe(readme("one", "five"));
  });
});

it("finds a worktree's records only through the repository", async () => {
  const root = createRepository();
  const commit = await cli.resolveCommit(root, "main");
  const plain = join(root, "plain");
  mkdirSync(plain);
  await expect(cli.inspectWorktree(root, plain, commit)).rejects.toThrow(withCode("UNSAFE_PATH"));
});
