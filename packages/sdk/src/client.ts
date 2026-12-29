import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  AgentService,
  ConflictService,
  DomainError,
  EventService,
  IntegrationService,
  type LocalUnitOfWork,
  OwnershipService,
  ProjectService,
  randomIdGenerator,
  SyncService,
  systemClock,
  TaskService,
  TaskWorkflowService,
  WorkspaceService,
} from "@agentmesh-dev/core";
import { ContainerSandbox, GitCli, ShellCheckRunner } from "@agentmesh-dev/git";
import type { Project } from "@agentmesh-dev/protocol";
import { openStorage } from "@agentmesh-dev/storage";
import { configSchema, createConfig, readConfig, type Config } from "./config.js";
import { connectTo } from "./credentials.js";
import { ClientError } from "./errors.js";
import {
  createRemoteProject,
  ServerActions,
  SharedAgentService,
  SharedTaskService,
  SharedTaskWorkflowService,
} from "./shared.js";

const DIRECTORY = ".agentmesh";
const CONFIG_FILE = "config.json";
const DATABASE_FILE = "state.db";
/** The configuration is shared through Git; everything else belongs to this machine. */
const IGNORE_FILE = `*\n!.gitignore\n!${CONFIG_FILE}\n`;

/** Everything AgentMesh can do in one project. Always close it when finished. */
export interface AgentMeshClient {
  /** Its name and default branch come from the configuration file. */
  readonly project: Project;
  readonly config: Config;
  readonly configPath: string;
  readonly tasks: TaskService;
  /** Moves tasks through their lifecycle: ready, claim, start, submit, complete. */
  readonly workflow: TaskWorkflowService;
  readonly agents: AgentService;
  readonly workspaces: WorkspaceService;
  readonly ownership: OwnershipService;
  readonly conflicts: ConflictService;
  readonly integrations: IntegrationService;
  readonly events: EventService;
  /** Sends and receives changes, if the project is connected to a server. */
  readonly sync: SyncService;
  /** Waits for database work already started, then closes the database. Safe to call twice. */
  close(): Promise<void>;
}

export interface OpenProjectOptions {
  /** Any directory in the repository, including in one of its worktrees. */
  directory: string;
}

export interface InitProjectOptions extends OpenProjectOptions {
  /** Defaults to the name of the repository's directory. */
  name?: string;
  /** Defaults to the remote's default branch, `main` or `master`, or else the current branch. */
  defaultBranch?: string;
}

/** Creates the configuration and local database, and opens the project. */
export async function initProject(options: InitProjectOptions): Promise<AgentMeshClient> {
  const git = new GitCli();
  const root = await findRoot(git, options.directory);
  const defaultBranch =
    options.defaultBranch ?? (await git.mainBranch(root)) ?? (await git.currentBranch(root));
  if (defaultBranch === undefined) {
    throw new DomainError("VALIDATION_FAILED", "No branch is checked out. Name the default branch");
  }
  if (!(await git.branchExists(root, defaultBranch))) {
    throw new DomainError(
      "NOT_FOUND",
      `Branch ${defaultBranch} was not found. It needs at least one commit`,
    );
  }
  const config = configSchema.safeParse({
    version: 1,
    project: { name: options.name ?? basename(root), defaultBranch },
  });
  if (!config.success) {
    throw new DomainError("VALIDATION_FAILED", "The project name is not valid", {
      cause: config.error,
    });
  }

  const directory = join(root, DIRECTORY);
  await mkdir(directory, { recursive: true });
  await assertRealDirectory(directory);
  await createConfig(join(directory, CONFIG_FILE), config.data);
  await writeFile(join(directory, ".gitignore"), IGNORE_FILE, { flag: "wx" }).catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    },
  );
  return openProject({ directory: root });
}

/**
 * Opens the project that contains a directory. The local database is created if this machine does
 * not have one yet, for example after cloning a repository that already has a configuration.
 */
export async function openProject({ directory }: OpenProjectOptions): Promise<AgentMeshClient> {
  const { client } = await openAny(directory);
  const { project, config } = client;
  if (project.mode === "local" && config.sync) {
    await client.close();
    // Work done now would later collide with everyone else's.
    throw new ClientError(
      "NOT_CONNECTED",
      `This project is shared on ${config.sync.server}. Run \`agentmesh sync connect\`, or ` +
        "remove `sync` from the configuration to work alone",
    );
  }
  return client;
}

/** Also opens a project that should be connected to a server, but is not yet. */
export async function openAny(
  directory: string,
): Promise<{ client: AgentMeshClient; unitOfWork: LocalUnitOfWork }> {
  const git = new GitCli();
  const root = await findRoot(git, directory);
  const configPath = join(root, DIRECTORY, CONFIG_FILE);
  const config = await readConfig(configPath);
  await assertRealDirectory(join(root, DIRECTORY));

  const storage = openStorage(join(root, DIRECTORY, DATABASE_FILE));
  try {
    const dependencies = {
      unitOfWork: storage.unitOfWork,
      clock: systemClock,
      ids: randomIdGenerator,
      git,
    };
    const { workspace, coordination, integration } = config;
    const project = await syncProject(new ProjectService(dependencies), root, config);
    const workflow = {
      ...dependencies,
      leaseDurationMs: coordination.leaseMinutes * 60_000,
    };
    const position = await storage.unitOfWork.read(({ sync }) => sync.getPosition(project.id));
    const ids = { local: project.id, remote: project.remoteProjectId ?? "" };
    const connection = position && connectTo(position.serverUrl);
    const sync = new SyncService({
      ...dependencies,
      projectId: project.id,
      remote: connection && createRemoteProject(connection, ids),
    });
    const server = connection && new ServerActions(connection, sync, ids);
    const client: AgentMeshClient = {
      project,
      config,
      configPath,
      tasks: server ? new SharedTaskService(dependencies, server) : new TaskService(dependencies),
      workflow: server
        ? new SharedTaskWorkflowService(workflow, server)
        : new TaskWorkflowService(workflow),
      agents: server
        ? new SharedAgentService(dependencies, server)
        : new AgentService(dependencies),
      workspaces: new WorkspaceService({ ...dependencies, settings: workspace }),
      ownership: new OwnershipService(dependencies),
      conflicts: new ConflictService(dependencies),
      integrations: new IntegrationService({
        ...dependencies,
        checkRunner: new ShellCheckRunner(),
        ...(integration.sandbox && { sandbox: new ContainerSandbox(integration.sandbox) }),
        settings: {
          checks: integration.checks,
          checkTimeoutMs: integration.checkTimeoutMinutes * 60_000,
          allowedSecrets: integration.allowedSecrets,
        },
      }),
      events: new EventService(dependencies),
      sync,
      close: () => storage.close(),
    };
    return { client, unitOfWork: storage.unitOfWork };
  } catch (error) {
    await storage.close();
    throw error;
  }
}

/**
 * An agent can replace the `.git` file of its workspace, and so make Git report a repository of its
 * own, whose settings run commands. A workspace must therefore belong to the project it is in.
 */
async function findRoot(git: GitCli, directory: string): Promise<string> {
  const root = await git.findRepositoryRoot(directory);
  const start = resolve(await realpath(directory));
  for (let parent = dirname(start); parent !== dirname(parent); parent = dirname(parent)) {
    const configPath = join(parent, DIRECTORY, CONFIG_FILE);
    if (relative(parent, root) === "" || !(await lstat(configPath).catch(() => undefined)))
      continue;
    const { workspace } = await readConfig(configPath);
    const inside = [join(parent, DIRECTORY), resolve(parent, workspace.directory)].some(
      (owned) => !/^\.\.(?:[\\/]|$)/.test(relative(owned, start)),
    );
    if (inside) {
      throw new ClientError(
        "UNSAFE_LOCATION",
        `${start} is a workspace of ${parent}, but its .git file names another repository`,
      );
    }
  }
  return root;
}

/** Creates the project's record if needed, and updates it from the configuration. */
async function syncProject(
  projects: ProjectService,
  root: string,
  { project: { name, defaultBranch } }: Config,
): Promise<Project> {
  let [project] = await projects.list();
  if (!project) {
    try {
      return await projects.create({ name, defaultBranch, rootPath: root, repositoryRoot: root });
    } catch (error) {
      // Another process may have created it at the same moment.
      [project] = await projects.list();
      if (!project) throw error;
    }
  }
  if (relative(project.repositoryRoot, root) !== "") {
    throw new ClientError(
      "PROJECT_MOVED",
      `This project was set up in ${project.repositoryRoot}, and its workspaces belong to that ` +
        "path. Move the repository back to use them",
    );
  }
  if (project.name === name && project.defaultBranch === defaultBranch) return project;
  return projects.update(project.id, { name, defaultBranch });
}

/** A repository could contain a link here that leads the database somewhere else. */
async function assertRealDirectory(path: string): Promise<void> {
  const entry = await lstat(path);
  const database = await lstat(join(path, DATABASE_FILE)).catch(() => undefined);
  const moved = relative(await realpath(path), path) !== "";
  if (!entry.isDirectory() || moved || database?.isSymbolicLink()) {
    throw new ClientError("UNSAFE_LOCATION", `${path} must be a real directory, not a link`);
  }
}
