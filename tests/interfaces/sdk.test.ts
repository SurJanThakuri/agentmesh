import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  diagnoseProject,
  initProject,
  openProject,
  type AgentMeshClient,
  type InitProjectOptions,
} from "@agentmesh-dev/sdk";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createRepository,
  git,
  linkDirectory,
  temporaryDirectory,
  withCode,
  write,
  copyDirectory,
} from "../support.js";

function closeLater(client: AgentMeshClient): AgentMeshClient {
  onTestFinished(() => client.close());
  return client;
}
const init = async (options: InitProjectOptions) => closeLater(await initProject(options));
const open = async (directory: string) => closeLater(await openProject({ directory }));

describe("opening a project", () => {
  it("shares only the configuration through Git", async () => {
    const root = createRepository();
    const { project, config } = await init({ directory: root });
    expect(project).toMatchObject({ name: "repo", defaultBranch: "main", repositoryRoot: root });
    expect(config.integration.checks).toEqual([]);
    git(root, "add", "--all");
    expect(git(root, "diff", "--cached", "--name-only").split("\n")).toEqual([
      ".agentmesh/.gitignore",
      ".agentmesh/config.json",
    ]);
  });

  it("starts from the main branch, even while another one is checked out", async () => {
    const root = createRepository();
    git(root, "switch", "--quiet", "--create", "side");
    expect((await init({ directory: root })).project.defaultBranch).toBe("main");

    const cloned = createRepository();
    git(cloned, "branch", "trunk");
    git(cloned, "update-ref", "refs/remotes/origin/trunk", "trunk");
    git(cloned, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    expect((await init({ directory: cloned })).project.defaultBranch).toBe("trunk");

    const other = createRepository();
    git(other, "branch", "--move", "main", "develop");
    expect((await init({ directory: other })).project.defaultBranch).toBe("develop");
  });

  it("finds the same project from a subdirectory and from a workspace", async () => {
    const root = createRepository();
    const client = await init({ directory: root });
    const { path } = await client.workspaces.create({ projectId: client.project.id, name: "one" });
    write(root, "sub/file.txt", "");
    expect((await open(join(root, "sub"))).project.id).toBe(client.project.id);
    expect((await open(path)).project.id).toBe(client.project.id);
  });

  it("creates local state after a clone, and follows changes to the configuration", async () => {
    const root = createRepository();
    write(
      root,
      ".agentmesh/config.json",
      '{"version":1,"project":{"name":"a","defaultBranch":"main"}}',
    );
    const first = await openProject({ directory: root });
    await first.close();
    write(
      root,
      ".agentmesh/config.json",
      '{"version":1,"project":{"name":"b","defaultBranch":"main"}}',
    );
    const second = await open(root);
    expect(second.project).toMatchObject({ id: first.project.id, name: "b" });
  });

  it("explains what is wrong with a configuration", async () => {
    const root = createRepository();
    await expect(open(root)).rejects.toThrow(withCode("NOT_INITIALIZED"));
    const project = { name: "a", defaultBranch: "main" };
    write(root, ".agentmesh/config.json", JSON.stringify({ version: 2, project }));
    await expect(open(root)).rejects.toThrow(withCode("CONFIG_INVALID"));
    const misspelled = { version: 1, project, integration: { check: ["yarn test"] } };
    write(root, ".agentmesh/config.json", JSON.stringify(misspelled));
    await expect(open(root)).rejects.toThrow(/check/);
    expect(existsSync(join(root, ".agentmesh", "state.db"))).toBe(false);
  });

  it("refuses places where it cannot work safely", async () => {
    await expect(open(temporaryDirectory())).rejects.toThrow(withCode("NOT_A_REPOSITORY"));
    const linked = createRepository();
    linkDirectory(temporaryDirectory(), join(linked, ".agentmesh"));
    await expect(init({ directory: linked })).rejects.toThrow(withCode("UNSAFE_LOCATION"));

    const root = createRepository();
    await (await initProject({ directory: root })).close();
    const copy = join(temporaryDirectory(), "copy");
    copyDirectory(root, copy);
    await expect(open(copy)).rejects.toThrow(withCode("PROJECT_MOVED"));
  });

  it("needs a default branch that exists", async () => {
    const root = createRepository();
    const missing = init({ directory: root, defaultBranch: "missing" });
    await expect(missing).rejects.toThrow(withCode("NOT_FOUND"));
    git(root, "branch", "--move", "main", "develop");
    git(root, "switch", "--quiet", "--detach");
    await expect(init({ directory: root })).rejects.toThrow(withCode("VALIDATION_FAILED"));
    expect(existsSync(join(root, ".agentmesh"))).toBe(false);
  });
});

describe("the client", () => {
  it("extends all claims of an agent, and pages through events", async () => {
    const { project, agents, tasks, workflow, events } = await init({
      directory: createRepository(),
    });
    const projectId = project.id;
    const agent = await agents.register({ projectId, name: "ada", provider: "test" });
    for (const title of ["one", "two"]) {
      const { id } = await tasks.create({ projectId, title });
      await workflow.markReady(id);
      await workflow.claim(id, agent.id);
    }
    const before = await workflow.listClaims(projectId);
    const renewed = await workflow.heartbeatAgent(agent.id);
    expect(renewed).toHaveLength(2);
    expect(Date.parse(renewed[0]?.expiresAt ?? "")).toBeGreaterThanOrEqual(
      Date.parse(before[0]?.expiresAt ?? ""),
    );
    expect((await agents.get(agent.id)).lastSeenAt).toBeDefined();

    const all = await events.list(projectId);
    const firstPage = await events.list(projectId, { limit: 3 });
    const rest = await events.list(projectId, { after: firstPage.at(-1)?.sequence ?? 0 });
    expect([...firstPage, ...rest]).toEqual(all);
    await expect(events.list(projectId, { limit: 0 })).rejects.toThrow(
      withCode("VALIDATION_FAILED"),
    );
  });

  it("notices a default branch that is not the main branch", async () => {
    const notices = async (client: AgentMeshClient) =>
      (await diagnoseProject(client)).filter(({ level }) => level === "notice");
    const root = createRepository();
    git(root, "branch", "develop");
    const client = await init({ directory: root, defaultBranch: "develop" });
    expect(await notices(client)).toEqual([
      {
        level: "notice",
        subject: "Default branch",
        message: "The settings use develop, but the repository's main branch is main",
      },
    ]);

    git(root, "branch", "--move", "main", "other");
    expect(await notices(client)).toEqual([]);
    expect(await notices(await init({ directory: createRepository() }))).toEqual([]);
  });

  it("refuses work after it was closed", async () => {
    const root = createRepository();
    const client = await init({ directory: root });
    await client.close();
    await expect(client.tasks.list(client.project.id)).rejects.toThrow(withCode("STORAGE_CLOSED"));
    rmSync(join(root, ".agentmesh", "state.db"));
  });
});
