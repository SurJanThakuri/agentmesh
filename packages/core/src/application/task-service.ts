import {
  createTaskInputSchema,
  updateTaskInputSchema,
  type CreateTaskInput,
  type Project,
  type Task,
  type TaskDependency,
  type TaskStatus,
  type UpdateTaskInput,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { findDependencyCycle } from "../domain/dependency-graph.js";
import { transitionTask } from "../domain/task.js";
import { DomainError } from "../errors.js";
import type { Repositories } from "../repositories.js";
import {
  found,
  loadTask,
  parse,
  record,
  requireLocalAuthority,
  revise,
  type OperationContext,
  type ServiceDependencies,
  type UpdateContext,
} from "./support.js";

/** Manages tasks and their dependencies. `TaskWorkflowService` changes their status. */
export class TaskService {
  readonly #dependencies: ServiceDependencies;

  constructor(dependencies: ServiceDependencies) {
    this.#dependencies = dependencies;
  }

  /** @param id only for a task that already has one on another machine */
  async create(input: CreateTaskInput, context?: OperationContext, id?: Uuid): Promise<Task> {
    const { unitOfWork, clock, ids } = this.#dependencies;
    const fields = parse(createTaskInputSchema, input);
    const now = clock.now();
    const task: Task = {
      id: id ?? ids.next(),
      ...fields,
      status: "backlog",
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };

    await unitOfWork.write(async (repositories) => {
      const project = found(
        await repositories.projects.get(task.projectId),
        "Project",
        task.projectId,
      );
      await repositories.tasks.insert(task);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "task.created", payload: { task } },
        context,
      );
    });
    return task;
  }

  get(id: Uuid): Promise<Task> {
    return this.#dependencies.unitOfWork.read(async ({ tasks }) =>
      found(await tasks.get(id), "Task", id),
    );
  }

  list(projectId: Uuid, filter?: { status?: TaskStatus }): Promise<Task[]> {
    return this.#dependencies.unitOfWork.read(({ tasks }) => tasks.list(projectId, filter));
  }

  async update(id: Uuid, input: UpdateTaskInput, context?: UpdateContext): Promise<Task> {
    const { unitOfWork, clock } = this.#dependencies;
    const changes = parse(updateTaskInputSchema, input);

    return unitOfWork.write(async (repositories) => {
      const { task: current, project } = await loadTask(repositories, id);
      const task = revise(
        current,
        { ...changes, updatedAt: clock.now() },
        context?.expectedRevision,
      );
      await repositories.tasks.update(task);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "task.updated", payload: { taskId: id, revision: task.revision, changes } },
        context,
      );
      return task;
    });
  }

  /**
   * Deletes a task that nothing refers to. Only backlog and cancelled tasks can be deleted, and
   * their events are kept. To stop other work, cancel the task.
   */
  async delete(id: Uuid, context?: OperationContext): Promise<void> {
    await this.#dependencies.unitOfWork.write(async (repositories) => {
      const { task, project } = await loadTask(repositories, id);
      requireLocalAuthority(project);
      if (task.status !== "backlog" && task.status !== "cancelled") {
        throw new DomainError("INVALID_TRANSITION", `A ${task.status} task cannot be deleted`);
      }
      const dependencies = await repositories.dependencies.list(project.id);
      const workspaces = await repositories.workspaces.list(project.id);
      if (dependencies.some(({ dependsOnTaskId }) => dependsOnTaskId === id)) {
        throw new DomainError("IN_USE", `Other tasks depend on task ${id}`);
      }
      if (workspaces.some(({ taskId }) => taskId === id)) {
        throw new DomainError("IN_USE", `Task ${id} still has a workspace`);
      }
      await repositories.tasks.delete(id);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "task.deleted", payload: { taskId: id } },
        context,
      );
    });
  }

  /**
   * Makes `taskId` wait for `dependsOnTaskId`. If that is not completed yet, a `ready` task
   * returns to the backlog, and a task already claimed or finished is refused.
   */
  async addDependency(
    taskId: Uuid,
    dependsOnTaskId: Uuid,
    context?: OperationContext,
  ): Promise<TaskDependency> {
    const { unitOfWork, ids } = this.#dependencies;

    return unitOfWork.write(async (repositories) => {
      const { task, project } = await loadTask(repositories, taskId);
      const prerequisite = found(
        await repositories.tasks.get(dependsOnTaskId),
        "Task",
        dependsOnTaskId,
      );
      if (task.projectId !== prerequisite.projectId) {
        throw new DomainError("VALIDATION_FAILED", "Both tasks must belong to the same project");
      }

      const dependency: TaskDependency = {
        id: ids.next(),
        taskId,
        dependsOnTaskId,
        type: "blocks",
      };
      const cycle = findDependencyCycle(
        await repositories.dependencies.list(project.id),
        dependency,
      );
      if (cycle) {
        throw new DomainError(
          "DEPENDENCY_CYCLE",
          `This dependency would create a cycle: ${cycle.join(" -> ")}`,
        );
      }

      await repositories.dependencies.insert(dependency);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "task.dependency_added", payload: { dependency } },
        context,
      );
      if (prerequisite.status !== "completed") {
        await this.#makeWait(repositories, project, task, context);
      }
      return dependency;
    });
  }

  listDependencies(projectId: Uuid): Promise<TaskDependency[]> {
    return this.#dependencies.unitOfWork.read(({ dependencies }) => dependencies.list(projectId));
  }

  async removeDependency(
    taskId: Uuid,
    dependsOnTaskId: Uuid,
    context?: OperationContext,
  ): Promise<void> {
    await this.#dependencies.unitOfWork.write(async (repositories) => {
      const { project } = await loadTask(repositories, taskId);
      const dependency = (await repositories.dependencies.list(project.id)).find(
        (candidate) => candidate.taskId === taskId && candidate.dependsOnTaskId === dependsOnTaskId,
      );
      if (!dependency) {
        throw new DomainError(
          "NOT_FOUND",
          `Task ${taskId} does not depend on task ${dependsOnTaskId}`,
        );
      }
      await repositories.dependencies.delete(dependency.id);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "task.dependency_removed", payload: { dependency } },
        context,
      );
    });
  }

  async #makeWait(
    repositories: Repositories,
    project: Project,
    task: Task,
    context: OperationContext | undefined,
  ): Promise<void> {
    if (task.status === "backlog" || task.status === "blocked") return;
    if (task.status !== "ready") {
      throw new DomainError(
        "INVALID_TRANSITION",
        `A ${task.status} task cannot gain an unfinished prerequisite`,
      );
    }
    const waiting = transitionTask(task, { to: "backlog" }, this.#dependencies.clock.now());
    await repositories.tasks.update(waiting);
    await record(
      repositories,
      this.#dependencies,
      project,
      {
        type: "task.status_changed",
        payload: {
          taskId: task.id,
          revision: waiting.revision,
          from: task.status,
          to: waiting.status,
          reason: "A prerequisite was added",
        },
      },
      context,
    );
  }
}
