import { join } from "node:path";
import {
  AgentService,
  ProjectService,
  randomIdGenerator,
  systemClock,
  TaskService,
  WorkspaceService,
  type GitWorktrees,
} from "@agentmesh/core";
import { openStorage } from "@agentmesh/storage";
import { onTestFinished } from "vitest";
import { cli, createRepository, temporaryDirectory } from "./support.js";

/** Real storage, Git and services for one project. Overrides replace single Git operations. */
export async function setup(gitOverrides: Partial<GitWorktrees> = {}) {
  const root = createRepository();
  const storage = openStorage(join(temporaryDirectory(), "state.db"));
  onTestFinished(() => storage.close());

  let offsetMs = 0;
  const dependencies = {
    unitOfWork: storage.unitOfWork,
    ids: randomIdGenerator,
    clock: { now: () => new Date(Date.parse(systemClock.now()) + offsetMs).toISOString() },
    git: new Proxy<GitWorktrees>(cli, {
      get: (target, name: keyof GitWorktrees) =>
        gitOverrides[name] ?? (target[name] as () => unknown).bind(target),
    }),
  };
  const projects = new ProjectService(dependencies);
  const project = await projects.create({
    name: "demo",
    rootPath: root,
    repositoryRoot: root,
    defaultBranch: "main",
  });
  return {
    root,
    storage,
    projects,
    projectId: project.id,
    tasks: new TaskService(dependencies),
    agents: new AgentService(dependencies),
    workspaces: new WorkspaceService(dependencies),
    advanceClock: (ms: number) => {
      offsetMs += ms;
    },
    eventTypes: async () => {
      const recorded = await storage.unitOfWork.read(({ events }) =>
        events.readAfter(project.id, 0, 100),
      );
      return recorded.map(({ event }) => event.type);
    },
  };
}
