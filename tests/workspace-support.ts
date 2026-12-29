import { join } from "node:path";
import {
  AgentService,
  ConflictService,
  IntegrationService,
  OwnershipService,
  TaskWorkflowService,
  ProjectService,
  randomIdGenerator,
  systemClock,
  TaskService,
  WorkspaceService,
  type CheckSandbox,
  type GitIntegration,
  type IntegrationSettings,
} from "@agentmesh-dev/core";
import type { ConflictReport } from "@agentmesh-dev/core";
import { ShellCheckRunner } from "@agentmesh-dev/git";
import { openStorage } from "@agentmesh-dev/storage";
import { onTestFinished } from "vitest";
import { cli, commitAll, createRepository, temporaryDirectory, write } from "./support.js";

/** Real storage, Git and services for one project. Overrides replace single Git operations. */
export async function setup(
  gitOverrides: Partial<GitIntegration> = {},
  settings: Partial<IntegrationSettings> = {},
  sandbox?: CheckSandbox,
) {
  const root = createRepository();
  const storage = openStorage(join(temporaryDirectory(), "state.db"));
  onTestFinished(() => storage.close());

  let offsetMs = 0;
  const dependencies = {
    unitOfWork: storage.unitOfWork,
    ids: randomIdGenerator,
    clock: { now: () => new Date(Date.parse(systemClock.now()) + offsetMs).toISOString() },
    git: new Proxy<GitIntegration>(cli, {
      get: (target, name: keyof GitIntegration) =>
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
    workflow: new TaskWorkflowService(dependencies),
    ownership: new OwnershipService(dependencies),
    conflicts: new ConflictService(dependencies),
    integrations: new IntegrationService({
      ...dependencies,
      checkRunner: new ShellCheckRunner(),
      settings,
      ...(sandbox && { sandbox }),
    }),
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

/** What a report found, in a form that is easy to compare. */
export const summary = ({ conflicts }: ConflictReport) =>
  conflicts.map(({ conflict }) => [conflict.type, conflict.severity, conflict.affectedFiles]);

/** The template's readme with its first and last lines replaced, so that edits can be apart. */
export const readme = (first: string, last: string) => `${first}\ntwo\nthree\nfour\n${last}\n`;

/** Two workspaces, and shortcuts to change them and detect conflicts. */
export async function setupPair(...options: Parameters<typeof setup>) {
  const context = await setup(...options);
  const { projectId, workspaces } = context;
  const one = await workspaces.create({ projectId, name: "one" });
  const two = await workspaces.create({ projectId, name: "two" });
  const commit = (path: string, file: string, content: string) => {
    write(path, file, content);
    return commitAll(path, `Change ${file}`);
  };
  return { ...context, one, two, commit, detect: () => context.conflicts.detect(projectId) };
}
