import { DomainError } from "@agentmesh-dev/core";
import type { Task, Uuid } from "@agentmesh-dev/protocol";
import type { AgentMeshClient } from "./client.js";

export interface BriefOptions {
  taskId: Uuid;
  agentId: Uuid;
  /** Whether the agent reports through MCP tools or by running the `agentmesh` command. */
  through: "mcp" | "command";
}

/** Instructions, in Markdown, that tell one agent how to do one task. */
export async function createBrief(
  { project, tasks, agents, workspaces, ownership }: AgentMeshClient,
  { taskId, agentId, through }: BriefOptions,
): Promise<string> {
  const task = await tasks.get(taskId);
  const agent = await agents.get(agentId);
  if (task.assignedAgentId !== undefined && task.assignedAgentId !== agentId) {
    throw new DomainError("NOT_ASSIGNED", `Task ${taskId} belongs to another agent`);
  }
  const workspace = (await workspaces.list(project.id)).find(
    (candidate) =>
      candidate.taskId === taskId &&
      candidate.agentId === agentId &&
      candidate.status !== "archived" &&
      candidate.status !== "failed",
  );
  const now = new Date().toISOString();
  const finished = new Set(
    (await tasks.list(project.id))
      .filter(({ status }) => status === "completed" || status === "cancelled")
      .map(({ id }) => id),
  );
  const declared = (await ownership.list(project.id)).filter(
    (entry) =>
      !finished.has(entry.taskId) && (entry.expiresAt === undefined || entry.expiresAt > now),
  );
  const mine = declared.filter((entry) => entry.taskId === taskId);
  const others = declared.filter(
    (entry) => entry.taskId !== taskId && entry.ownershipType === "exclusive",
  );
  const patterns = (entries: typeof declared) =>
    entries.map(({ pathPattern }) => `- ${oneLine(pathPattern)}`);

  const act = (tool: string, command: string) =>
    through === "mcp"
      ? `call \`${tool}\` with task ${taskId}`
      : `run \`agentmesh task ${command} ${taskId} --agent ${agentId}\``;
  const heartbeat =
    through === "mcp"
      ? "Every AgentMesh tool call extends your claim. In long stretches without one, call `heartbeat`."
      : `During long work, run \`agentmesh agent heartbeat ${agentId}\` now and then, or your claim expires.`;
  const conflicts =
    through === "mcp" ? "call `detect_conflicts`" : "run `agentmesh conflicts detect`";

  const steps = [
    ...(task.status === "ready" ? [`Reserve the task: ${act("claim_task", "claim")}.`] : []),
    ...(workspace
      ? []
      : [
          through === "mcp"
            ? `Get a directory to work in: call \`create_workspace\` with this task's ID.`
            : `Get a directory to work in: run \`agentmesh workspace create <name> --task ${taskId} --agent ${agentId}\`.`,
        ]),
    ...(task.status === "ready" || task.status === "claimed"
      ? [`Begin: ${act("start_task", "start")}.`]
      : []),
    "Make the change, and commit it on the workspace's branch.",
    `Check for overlap with other work: ${conflicts}. Fix conflicts in your own workspace only.`,
    `Finish: ${act("submit_task", "submit")}. A person reviews and integrates the work.`,
  ];

  return `${[
    `# ${oneLine(task.title)}`,
    "",
    `You are the agent ${oneLine(agent.name)}, working on task ${taskId}, which is ${statusText(task)}.`,
    ...(workspace
      ? ["", `- Work only in: ${workspace.path}`, `- Branch: ${workspace.branchName}`]
      : []),
    "",
    "## Task",
    "",
    // Quoted, so that nothing in it can look like one of the sections below.
    task.description === undefined ? "There is no further description." : quote(task.description),
    ...(mine.length > 0 ? ["", "Files this task expects to change:", "", ...patterns(mine)] : []),
    ...(others.length > 0
      ? ["", "Files that other tasks expect to change. Avoid them:", "", ...patterns(others)]
      : []),
    "",
    "## Steps",
    "",
    ...steps.map((step, index) => `${String(index + 1)}. ${step}`),
    "",
    "## Rules",
    "",
    "- Change files only in your workspace. Other directories belong to other agents or people.",
    "- Stay on your branch. Do not merge into, push or rebase other branches.",
    "- Do not validate, approve or apply integrations. People decide that.",
    `- ${heartbeat}`,
    `- If you cannot continue, ${
      through === "mcp"
        ? "call `block_task` with the reason"
        : `run \`agentmesh task block ${taskId} "<reason>"\``
    }.`,
  ].join("\n")}\n`;
}

const oneLine = (text: string): string => text.replaceAll(/\s+/g, " ");
const quote = (text: string): string =>
  text
    .split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
const statusText = ({ status }: Task): string => status.replaceAll("_", " ");
