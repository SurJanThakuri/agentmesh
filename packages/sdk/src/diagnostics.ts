import { ContainerSandbox, GitCli } from "@agentmesh-dev/git";
import type { AgentMeshClient } from "./client.js";

/** The oldest Git with the merge simulation that AgentMesh uses. */
const MINIMUM_GIT = [2, 38] as const;

export interface Diagnosis {
  /**
   * `problem` needs attention. `repairable` can be fixed with `repairProject`. `notice` may be
   * intended, and does not make a project unhealthy.
   */
  level: "ok" | "notice" | "repairable" | "problem";
  subject: string;
  message: string;
}

/** Looks for interrupted or abandoned work and unusual settings without changing anything. */
export async function diagnoseProject(client: AgentMeshClient): Promise<Diagnosis[]> {
  const { project, workflow, workspaces, integrations } = client;
  const found: Diagnosis[] = [await diagnoseGit()];
  const { defaultBranch } = client.config.project;
  const mainBranch = await new GitCli().mainBranch(project.repositoryRoot);
  if (mainBranch !== undefined && mainBranch !== defaultBranch) {
    found.push({
      level: "notice",
      subject: "Default branch",
      message: `The settings use ${defaultBranch}, but the repository's main branch is ${mainBranch}`,
    });
  }
  const { sandbox } = client.config.integration;
  if (sandbox) {
    const subject = "Sandbox for checks";
    try {
      await new ContainerSandbox(sandbox).assertAvailable();
      found.push({ level: "ok", subject, message: `Docker, with the image ${sandbox.image}` });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      found.push({ level: "problem", subject, message });
    }
  }

  const now = new Date().toISOString();
  const tasks = new Map((await workflow.plan(project.id)).map(({ task }) => [task.id, task]));
  for (const { taskId, expiresAt } of await workflow.listClaims(project.id)) {
    const task = tasks.get(taskId);
    if (expiresAt > now || task?.status === "review") continue;
    found.push({
      level: "repairable",
      subject: `Task ${task?.title ?? taskId}`,
      message: `Its claim expired at ${expiresAt}`,
    });
  }

  for (const { id, name, status } of await workspaces.list(project.id)) {
    const subject = `Workspace ${name}`;
    if (status === "creating") {
      const message = "It is still being created, or creating it was interrupted";
      found.push({ level: "repairable", subject, message });
    } else if (status === "failed") {
      const message = "It is not usable. Inspect it, then remove it";
      found.push({ level: "problem", subject, message });
    } else {
      try {
        if ((await workspaces.inspect(id)).worktree) continue;
        if (status === "archived") continue;
        found.push({ level: "repairable", subject, message: "Its directory is missing" });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        found.push({ level: "problem", subject, message: `It could not be checked: ${message}` });
      }
    }
  }

  for (const { id, status, worktreePath } of await integrations.list(project.id)) {
    if (status !== "validating" && worktreePath === undefined) continue;
    const message =
      status === "validating"
        ? "It is being validated, or validating it was interrupted"
        : "Its validation checkout was not removed";
    found.push({ level: "repairable", subject: `Integration ${id}`, message });
  }
  const { position, pending, lastError, rejected } = await client.sync.status();
  if (position && pending > 0 && lastError !== undefined) {
    const message = `${String(pending)} changes are waiting to be sent: ${lastError}`;
    found.push({ level: "problem", subject: position.serverUrl, message });
  }
  if (position && rejected.length > 0) {
    const message = `It rejected ${String(rejected.length)} changes. See \`agentmesh sync status\``;
    found.push({ level: "problem", subject: position.serverUrl, message });
  }
  return found;
}

/**
 * Repairs interrupted and abandoned work. Work that may still be running is left alone. Only
 * leftover validation checkouts are deleted, never a workspace. Returns what was changed.
 */
export async function repairProject(client: AgentMeshClient): Promise<string[]> {
  const { project, workflow, workspaces, integrations } = client;
  const tasks = await workflow.recoverExpiredClaims(project.id);
  const { updated, failures } = await workspaces.reconcile(project.id);
  const recovered = await integrations.recover(project.id);
  return [
    ...tasks.map(({ title, status }) => `Task ${title} is now ${status}`),
    ...updated.map(({ name, status }) => `Workspace ${name} is now ${status}`),
    ...failures.map(({ workspaceId, error }) => {
      const message = error instanceof Error ? error.message : String(error);
      return `Workspace ${workspaceId} could not be repaired: ${message}`;
    }),
    ...recovered.map(({ id, status }) => `Integration ${id} was cleaned up and is ${status}`),
  ];
}

async function diagnoseGit(): Promise<Diagnosis> {
  const version = await new GitCli().version();
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const recent = major > MINIMUM_GIT[0] || (major === MINIMUM_GIT[0] && minor >= MINIMUM_GIT[1]);
  return recent
    ? { level: "ok", subject: "Git", message: version }
    : {
        level: "problem",
        subject: "Git",
        message: `Version ${version} is too old. Install ${MINIMUM_GIT.join(".")} or newer`,
      };
}
