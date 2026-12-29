// Opens the database at the same moment as its sibling processes, then adds tasks to one project.
import { ProjectService, randomIdGenerator, systemClock, TaskService } from "@agentmesh-dev/core";
import { openStorage } from "@agentmesh-dev/storage";

const [path = "", startAt = "", count = ""] = process.argv.slice(2);
await new Promise((resolve) => setTimeout(resolve, Number(startAt) - Date.now()));

const storage = openStorage(path);
const dependencies = {
  unitOfWork: storage.unitOfWork,
  clock: systemClock,
  ids: randomIdGenerator,
};
const projects = new ProjectService(dependencies);
const tasks = new TaskService(dependencies);

const project = { name: "p", rootPath: "/p", repositoryRoot: "/p", defaultBranch: "main" };
// Exactly one process creates the project; the others find it.
const created = await projects.create(project).then(
  () => true,
  (error: unknown) => {
    if ((error as { code?: string }).code !== "ALREADY_EXISTS") throw error;
    return false;
  },
);
const [shared] = await projects.list();
if (!shared) throw new Error("The project is missing");

for (let i = 0; i < Number(count); i++) {
  await tasks.create({ projectId: shared.id, title: `task ${String(i)}` });
  await projects.update(shared.id, { name: `p${String(i)}` });
}
await storage.close();
console.log(JSON.stringify({ created }));
