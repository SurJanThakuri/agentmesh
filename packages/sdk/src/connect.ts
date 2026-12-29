import {
  DomainError,
  type LocalUnitOfWork,
  type ReadRepositories,
  type SyncReport,
} from "@agentmesh-dev/core";
import {
  organizationRoleSchema,
  sharedProjectSchema,
  type ImportInput,
  type Project,
  type SharedProject,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { openAny, openProject, type AgentMeshClient } from "./client.js";
import { saveSyncSettings } from "./config.js";
import { normalizeServerUrl, type ServerConnection } from "./connection.js";
import { connectTo } from "./credentials.js";
import { ClientError, RemoteError } from "./errors.js";

export interface ConnectProjectOptions {
  /** Any directory in the repository. */
  directory: string;
  /** Defaults to the server in the configuration file, as does the project. */
  server?: string;
  /** An existing project, or an organization in which to create one. */
  project?: Uuid;
  createIn?: { organizationId?: Uuid };
  /**
   * Called before existing tasks and agents are uploaded to a server project that is still empty.
   * Nothing is sent or changed if it rejects.
   */
  beforeUpload?: (work: {
    tasks: number;
    agents: number;
    /** Can come from the configuration file, which belongs to the repository. */
    server: string;
    /** The existing project. Missing if one will be created. */
    projectId?: Uuid;
  }) => Promise<void>;
}

/**
 * Makes a local project follow a project on a server. Existing local work is uploaded if the
 * server's project is empty. Two projects that both have work are never mixed.
 */
export async function connectProject(
  options: ConnectProjectOptions,
): Promise<{ client: AgentMeshClient; shared: SharedProject; report: SyncReport }> {
  const { client, unitOfWork } = await openAny(options.directory);
  let shared: SharedProject;
  try {
    const { project, config, configPath } = client;
    if (project.mode === "shared") {
      throw new ClientError("ALREADY_CONNECTED", "This project is already connected to a server");
    }
    const address = options.server ?? config.sync?.server;
    if (address === undefined) {
      throw new DomainError("VALIDATION_FAILED", "Name the server to connect to");
    }
    const server = normalizeServerUrl(address);
    const connection = connectTo(server);
    const configured = options.server === undefined ? config.sync?.projectId : undefined;
    const projectId = options.project ?? configured;

    const work = await unitOfWork.read((repositories) => readWork(repositories, project.id));
    const { input } = work;
    const hasWork = input.tasks.length + input.agents.length > 0;
    if (hasWork) {
      await options.beforeUpload?.({
        tasks: input.tasks.length,
        agents: input.agents.length,
        server,
        ...(!options.createIn && projectId !== undefined && { projectId }),
      });
    }
    if (options.createIn) {
      shared = await createSharedProject(connection, project, options.createIn.organizationId);
    } else if (projectId !== undefined) {
      shared = await connection.request("GET", `/projects/${projectId}`, sharedProjectSchema);
    } else {
      throw new DomainError("VALIDATION_FAILED", "Name the project to connect to, or create one");
    }
    if (hasWork) {
      await connection.request("POST", `/projects/${shared.id}/import`, z.unknown(), {
        body: input,
        timeoutMs: 5 * 60_000,
      });
    }

    await switchToShared(unitOfWork, project.id, { server, remoteId: shared.id, work });
    await saveSyncSettings(configPath, { server, projectId: shared.id });
  } finally {
    await client.close();
  }

  const connected = await openProject({ directory: options.directory });
  try {
    return { client: connected, shared, report: await connected.sync.run() };
  } catch (error) {
    await connected.close();
    throw error;
  }
}

interface LocalWork {
  input: ImportInput;
  /** Changes when the work does. */
  version: string;
}

/** Everything that others will see. Fails if an agent is still working. */
async function readWork(repositories: ReadRepositories, projectId: Uuid): Promise<LocalWork> {
  const tasks: ImportInput["tasks"] = [];
  for (const task of await repositories.tasks.list(projectId)) {
    const { projectId: owner, workspaceId, status, ...fields } = task;
    if (status === "claimed" || status === "in_progress" || status === "review") {
      throw new DomainError(
        "IN_USE",
        `Task "${task.title}" is ${status.replace("_", " ")}. Complete, release or cancel it first`,
      );
    }
    tasks.push({ ...fields, status });
  }
  const agents = (await repositories.agents.list(projectId)).map(
    ({ projectId: owner, workspaceId, ...agent }) => agent,
  );
  const dependencies = await repositories.dependencies.list(projectId);
  const input = { agents, tasks, dependencies };
  return { input, version: JSON.stringify(input) };
}

async function createSharedProject(
  connection: ServerConnection,
  { name, defaultBranch }: Project,
  chosen: Uuid | undefined,
): Promise<SharedProject> {
  let organizationId = chosen;
  if (organizationId === undefined) {
    const { organizations } = await connection.request(
      "GET",
      "/organizations",
      z.object({
        organizations: z.array(
          z.object({ id: z.string(), name: z.string(), role: organizationRoleSchema }),
        ),
      }),
    );
    const [only, another] = organizations;
    if (!only || another) {
      throw new DomainError(
        "VALIDATION_FAILED",
        only
          ? `Choose an organization: ${organizations.map((o) => `${o.name} (${o.id})`).join(", ")}`
          : "You do not belong to an organization on this server yet",
      );
    }
    organizationId = only.id;
  }
  try {
    return await connection.request("POST", "/projects", sharedProjectSchema, {
      body: { organizationId, name, defaultBranch },
    });
  } catch (error) {
    if (!(error instanceof RemoteError) || error.code !== "ALREADY_EXISTS") throw error;
    const { projects } = await connection.request(
      "GET",
      "/projects",
      z.object({ projects: z.array(sharedProjectSchema) }),
    );
    const existing = projects.find(
      (candidate) => candidate.organizationId === organizationId && candidate.name === name,
    );
    if (!existing) throw error;
    throw new RemoteError(
      error.code,
      `The organization already has a project ${name}. To connect to it, name project ${existing.id}`,
      { cause: error },
    );
  }
}

async function switchToShared(
  unitOfWork: LocalUnitOfWork,
  projectId: Uuid,
  { server, remoteId, work }: { server: string; remoteId: Uuid; work: LocalWork },
): Promise<void> {
  await unitOfWork.write(async (repositories) => {
    const project = await repositories.projects.get(projectId);
    const { version } = await readWork(repositories, projectId);
    // Following the server now would undo what was changed since it was uploaded.
    if (project?.mode !== "local" || version !== work.version) {
      throw new ClientError(
        "PROJECT_CHANGED",
        "The project changed while it was being connected, so it was not connected. " +
          "Stop its agents. If its work was already uploaded, connect to a new, empty project",
      );
    }
    const now = new Date().toISOString();
    await repositories.projects.update({
      ...project,
      mode: "shared",
      remoteProjectId: remoteId,
      revision: project.revision + 1,
      updatedAt: now,
    });
    await repositories.sync.savePosition({
      projectId,
      serverUrl: server,
      cursor: 0,
      needsCompleteState: true,
    });
    await repositories.events.append({
      id: randomUUID(),
      projectId,
      type: "sync.connected",
      version: 1,
      payload: { remoteProjectId: remoteId },
      occurredAt: now,
      recordedAt: now,
      origin: "local",
    });
  });
}
