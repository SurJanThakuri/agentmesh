import {
  type AgentMeshClient,
  type Task,
  type TaskStatus,
  type UpdateTaskInput,
} from "@agentmesh-dev/sdk";
import { Option, type Command } from "commander";
import { pickAgent, pickTask, type App } from "../app.js";
import { fields, list, oneLine, short, type Result } from "../output.js";
import { agentOption, integer } from "./options.js";

const STATUSES = [
  "backlog",
  "ready",
  "claimed",
  "in_progress",
  "review",
  "completed",
  "blocked",
  "cancelled",
] satisfies TaskStatus[];

export function addTaskCommands(app: App): Command {
  const task = app.program.command("task").description("plan and track tasks");

  task
    .command("create <title>")
    .description("add a task to the backlog")
    .option("--description <text>")
    .option("--priority <number>", "0 to 100, higher is more urgent", integer)
    .option("--depends-on <task...>", "tasks that must be completed first")
    .option("--ready", "make it claimable at once")
    .action(
      app.project(
        async (
          client,
          title: string,
          options: {
            description?: string;
            priority?: number;
            dependsOn?: string[];
            ready?: true;
          },
        ) => {
          const { project, tasks, workflow } = client;
          const { description, priority, dependsOn = [], ready } = options;
          const prerequisites = [];
          for (const reference of dependsOn) prerequisites.push(await pickTask(client, reference));
          let created = await tasks.create({
            projectId: project.id,
            title,
            ...(description !== undefined && { description }),
            ...(priority !== undefined && { priority }),
          });
          for (const { id } of prerequisites) await tasks.addDependency(created.id, id);
          if (ready) created = await workflow.markReady(created.id);
          return taskResult(await tasks.get(created.id), "Created");
        },
      ),
    );

  task
    .command("list")
    .description("list tasks, prerequisites first")
    .addOption(new Option("--status <status>").choices(STATUSES))
    .action(
      app.project(async ({ project, workflow, agents }, { status }: { status?: TaskStatus }) => {
        const names = new Map((await agents.list(project.id)).map(({ id, name }) => [id, name]));
        const planned = (await workflow.plan(project.id)).filter(
          ({ task }) => status === undefined || task.status === status,
        );
        const items = planned.map(({ task, waitingFor }) => ({
          ...task,
          waitingFor: waitingFor.map(({ id }) => id),
        }));
        return list(
          items,
          "No tasks",
          ["ID", "STATUS", "PRIORITY", "AGENT", "WAITING FOR", "TITLE"],
          ({ id, status, priority, assignedAgentId, waitingFor, title }) => [
            short(id),
            status,
            String(priority),
            names.get(assignedAgentId ?? "") ?? "",
            waitingFor.map(short).join(" "),
            title,
          ],
        );
      }),
    );

  task
    .command("show <task>")
    .description("show one task")
    .action(
      app.project(async (client, reference: string) => {
        const { project, tasks } = client;
        const shown = await pickTask(client, reference);
        const dependsOn = (await tasks.listDependencies(project.id))
          .filter(({ taskId }) => taskId === shown.id)
          .map(({ dependsOnTaskId }) => dependsOnTaskId);
        return {
          data: { ...shown, dependsOn },
          text: `${fields([
            ["Title", shown.title],
            ["ID", shown.id],
            ["Status", shown.status],
            ["Priority", shown.priority],
            ["Agent", shown.assignedAgentId],
            ["Depends on", dependsOn.join(", ")],
            ["Updated", shown.updatedAt],
          ])}${shown.description === undefined ? "" : `\n\n${shown.description}`}`,
        };
      }),
    );

  task
    .command("update <task>")
    .description("change a task's details")
    .option("--title <title>")
    .option("--description <text>", "an empty text removes it")
    .option("--priority <number>", "0 to 100", integer)
    .action(
      app.project(
        async (
          client,
          reference: string,
          {
            title,
            description,
            priority,
          }: { title?: string; description?: string; priority?: number },
        ) => {
          const { id } = await pickTask(client, reference);
          const changes: UpdateTaskInput = {
            ...(title !== undefined && { title }),
            ...(description !== undefined && { description: description || null }),
            ...(priority !== undefined && { priority }),
          };
          return taskResult(await client.tasks.update(id, changes), "Updated");
        },
      ),
    );

  task
    .command("depends <task> <prerequisite>")
    .description("make a task wait for another")
    .option("--remove", "remove the dependency instead")
    .action(
      app.project(
        async (client, reference: string, prerequisite: string, { remove }: { remove?: true }) => {
          const { id } = await pickTask(client, reference);
          const { id: dependsOnId } = await pickTask(client, prerequisite);
          if (remove) await client.tasks.removeDependency(id, dependsOnId);
          else await client.tasks.addDependency(id, dependsOnId);
          return {
            data: { taskId: id, dependsOnTaskId: dependsOnId, removed: remove === true },
            text: remove
              ? `Task ${short(id)} no longer depends on ${short(dependsOnId)}`
              : `Task ${short(id)} now depends on ${short(dependsOnId)}`,
          };
        },
      ),
    );

  task
    .command("assign <task> [agent]")
    .description("reserve a task for an agent, who must still claim it")
    .option("--nobody", "remove the reservation")
    .action(
      app.project(
        async (
          client,
          reference: string,
          agent: string | undefined,
          { nobody }: { nobody?: true },
          command: { error: (message: string) => never },
        ) => {
          if ((agent === undefined) !== (nobody === true)) {
            command.error("error: name an agent, or use --nobody");
          }
          const { id } = await pickTask(client, reference);
          const agentId = agent === undefined ? null : (await pickAgent(client, agent)).id;
          return taskResult(await client.workflow.assign(id, agentId), "Assigned");
        },
      ),
    );

  task
    .command("delete <task>")
    .description("delete a task")
    .option("--yes", "do not ask")
    .action(
      app.project(async (client, reference: string, { yes }: { yes?: true }) => {
        const { id, title } = await pickTask(client, reference);
        await app.confirm(`Delete task "${oneLine(title)}"?`, yes);
        await client.tasks.delete(id);
        return { data: { id, deleted: true }, text: `Deleted task ${short(id)}` };
      }),
    );

  /** Commands that only move a task to another status. */
  const move = (
    name: string,
    description: string,
    run: (client: AgentMeshClient, id: string) => Promise<Task>,
  ) =>
    task
      .command(`${name} <task>`)
      .description(description)
      .action(
        app.project(async (client, reference: string) =>
          taskResult(await run(client, (await pickTask(client, reference)).id)),
        ),
      );
  move("ready", "make a backlog or blocked task claimable", ({ workflow }, id) =>
    workflow.markReady(id),
  );
  move("backlog", "withdraw a ready task", ({ workflow }, id) => workflow.returnToBacklog(id));
  move("complete", "accept reviewed work", ({ workflow }, id) => workflow.complete(id));
  move("cancel", "stop a task for good", ({ workflow }, id) => workflow.cancel(id));

  /** Commands that also need a reason. */
  const moveWithReason = (
    name: string,
    description: string,
    run: (client: AgentMeshClient, id: string, reason: string) => Promise<Task>,
  ) =>
    task
      .command(`${name} <task> <reason>`)
      .description(description)
      .action(
        app.project(async (client, reference: string, reason: string) =>
          taskResult(await run(client, (await pickTask(client, reference)).id, reason)),
        ),
      );
  moveWithReason("block", "stop work that cannot continue", ({ workflow }, id, reason) =>
    workflow.block(id, reason),
  );
  moveWithReason("request-changes", "return reviewed work", ({ workflow }, id, reason) =>
    workflow.requestChanges(id, reason),
  );

  /** Commands that the claiming agent uses. */
  const act = (
    name: string,
    description: string,
    run: (client: AgentMeshClient, id: string, agentId: string) => Promise<Task>,
  ) =>
    task
      .command(`${name} <task>`)
      .description(description)
      .addOption(agentOption())
      .action(
        app.project(async (client, reference: string, { agent }: { agent: string }) => {
          const { id } = await pickTask(client, reference);
          return taskResult(await run(client, id, (await pickAgent(client, agent)).id));
        }),
      );
  act("claim", "take a ready task", async ({ workflow }, id, agentId) => {
    const claim = await workflow.claim(id, agentId, { actorId: agentId });
    return claim.task;
  });
  act("start", "begin work on a claimed task", ({ workflow }, id, agentId) =>
    workflow.start(id, agentId, { actorId: agentId }),
  );
  act("submit", "finish work and ask for review", ({ workflow }, id, agentId) =>
    workflow.submit(id, agentId, { actorId: agentId }),
  );
  act("release", "give up a claim before starting", ({ workflow }, id, agentId) =>
    workflow.release(id, agentId, { actorId: agentId }),
  );
  return task;
}

function taskResult(task: Task, verb = "Task"): Result {
  const { id, title, status } = task;
  const prefix = verb === "Task" ? "Task" : `${verb} task`;
  return {
    data: task,
    text: `${prefix} ${short(id)} (${status.replaceAll("_", " ")}): ${oneLine(title)}`,
  };
}
