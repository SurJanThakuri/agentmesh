// Tries to claim every task at the same time as its sibling processes.
import {
  randomIdGenerator,
  systemClock,
  TaskService,
  TaskWorkflowService,
} from "@agentmesh-dev/core";
import { openStorage } from "@agentmesh-dev/storage";

const [path = "", startAt = ""] = process.argv.slice(2);
const storage = openStorage(path);
const dependencies = { unitOfWork: storage.unitOfWork, clock: systemClock, ids: randomIdGenerator };
const tasks = new TaskService(dependencies);
const workflow = new TaskWorkflowService(dependencies);

const { projectId, agentIds } = await storage.unitOfWork.read(async ({ projects, agents }) => {
  const [project] = await projects.list();
  if (!project) throw new Error("The project is missing");
  return { projectId: project.id, agentIds: (await agents.list(project.id)).map(({ id }) => id) };
});
const ready = await tasks.list(projectId, { status: "ready" });
await new Promise((resolve) => setTimeout(resolve, Number(startAt) - Date.now()));

// Two processes may pick the same agent; only one of them may still win each claim.
const agentId = agentIds[process.pid % agentIds.length] ?? "";
const claimed: string[] = [];
for (const { id } of ready) {
  try {
    await workflow.claim(id, agentId);
    claimed.push(id);
  } catch (error) {
    if ((error as { code?: string }).code !== "ALREADY_CLAIMED") throw error;
  }
}
await storage.close();
console.log(JSON.stringify(claimed));
