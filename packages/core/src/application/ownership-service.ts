import {
  registerOwnershipInputSchema,
  type FileOwnership,
  type RegisterOwnershipInput,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { matchesPath } from "../domain/path-pattern.js";
import { DomainError } from "../errors.js";
import {
  found,
  loadAgent,
  loadTask,
  parse,
  record,
  type OperationContext,
  type ServiceDependencies,
} from "./support.js";

const MAX_PER_TASK = 50;

/** Records which files each task expects to change. This never locks files or blocks changes. */
export class OwnershipService {
  readonly #dependencies: ServiceDependencies;

  constructor(dependencies: ServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async register(
    input: RegisterOwnershipInput,
    context?: OperationContext,
  ): Promise<FileOwnership> {
    const { unitOfWork, clock, ids } = this.#dependencies;
    const fields = parse(registerOwnershipInputSchema, input);
    const now = clock.now();
    if (fields.expiresAt !== undefined && fields.expiresAt <= now) {
      throw new DomainError("VALIDATION_FAILED", "expiresAt: Must be in the future");
    }

    return unitOfWork.write(async (repositories) => {
      const { task, project } = await loadTask(repositories, fields.taskId);
      if (task.status === "completed" || task.status === "cancelled") {
        throw new DomainError("INVALID_TRANSITION", `A ${task.status} task cannot own files`);
      }
      const declared = await repositories.ownerships.list(project.id);
      if (declared.filter(({ taskId }) => taskId === task.id).length >= MAX_PER_TASK) {
        throw new DomainError(
          "VALIDATION_FAILED",
          `A task can have at most ${String(MAX_PER_TASK)} declarations. Use wider patterns`,
        );
      }
      if (fields.agentId !== undefined) await loadAgent(repositories, project, fields.agentId);
      const ownership: FileOwnership = {
        id: ids.next(),
        projectId: project.id,
        ...fields,
        createdAt: now,
      };
      await repositories.ownerships.insert(ownership);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "ownership.registered", payload: { ownership } },
        context,
      );
      return ownership;
    });
  }

  list(projectId: Uuid): Promise<FileOwnership[]> {
    return this.#dependencies.unitOfWork.read(({ ownerships }) => ownerships.list(projectId));
  }

  /** Unexpired declarations that cover a repository-relative path. */
  async listForPath(projectId: Uuid, path: string): Promise<FileOwnership[]> {
    const now = this.#dependencies.clock.now();
    return (await this.list(projectId)).filter(
      ({ pathPattern, expiresAt }) =>
        (expiresAt === undefined || expiresAt > now) && matchesPath(pathPattern, path),
    );
  }

  async remove(id: Uuid, context?: OperationContext): Promise<void> {
    await this.#dependencies.unitOfWork.write(async (repositories) => {
      const { projectId } = found(await repositories.ownerships.get(id), "Ownership", id);
      const project = found(await repositories.projects.get(projectId), "Project", projectId);
      await repositories.ownerships.delete(id);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "ownership.removed", payload: { ownershipId: id } },
        context,
      );
    });
  }
}
