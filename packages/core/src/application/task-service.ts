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
} from "@agentmesh/protocol";
import { findDependencyCycle } from "../domain/dependency-graph.js";
import { DomainError } from "../errors.js";
import type { ReadRepositories } from "../repositories.js";
import {
  found,
  parse,
  record,
  revise,
  type OperationContext,
  type ServiceDependencies,
  type UpdateContext,
} from "./support.js";

/** Manages tasks and their dependencies. Status changes, readiness and claims come in M3. */
export class TaskService {
  readonly #dependencies: ServiceDependencies;

  constructor(dependencies: ServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async create(input: CreateTaskInput, context?: OperationContext): Promise<Task> {
    const { unitOfWork, clock, ids } = this.#dependencies;
    const fields = parse(createTaskInputSchema, input);
    const now = clock.now();
    const task: Task = {
      id: ids.next(),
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

  /** Makes `taskId` wait for `dependsOnTaskId`. */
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
}

async function loadTask(
  { tasks, projects }: ReadRepositories,
  id: Uuid,
): Promise<{ task: Task; project: Project }> {
  const task = found(await tasks.get(id), "Task", id);
  return { task, project: found(await projects.get(task.projectId), "Project", task.projectId) };
}
