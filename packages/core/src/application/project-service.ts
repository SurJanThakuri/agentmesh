import {
  createProjectInputSchema,
  updateProjectInputSchema,
  type CreateProjectInput,
  type Project,
  type UpdateProjectInput,
  type Uuid,
} from "@agentmesh-dev/protocol";
import {
  found,
  parse,
  record,
  revise,
  type OperationContext,
  type ServiceDependencies,
  type UpdateContext,
} from "./support.js";

export class ProjectService {
  readonly #dependencies: ServiceDependencies;

  constructor(dependencies: ServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async create(input: CreateProjectInput, context?: OperationContext): Promise<Project> {
    const { unitOfWork, clock, ids } = this.#dependencies;
    const fields = parse(createProjectInputSchema, input);
    const now = clock.now();
    const project: Project = {
      id: ids.next(),
      ...fields,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    const { name, defaultBranch, mode } = project;

    await unitOfWork.write(async (repositories) => {
      await repositories.projects.insert(project);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "project.initialized", payload: { name, defaultBranch, mode } },
        context,
      );
    });
    return project;
  }

  get(id: Uuid): Promise<Project> {
    return this.#dependencies.unitOfWork.read(async ({ projects }) =>
      found(await projects.get(id), "Project", id),
    );
  }

  list(): Promise<Project[]> {
    return this.#dependencies.unitOfWork.read(({ projects }) => projects.list());
  }

  async update(id: Uuid, input: UpdateProjectInput, context?: UpdateContext): Promise<Project> {
    const { unitOfWork, clock } = this.#dependencies;
    const changes = parse(updateProjectInputSchema, input);

    return unitOfWork.write(async (repositories) => {
      const current = found(await repositories.projects.get(id), "Project", id);
      const project = revise(
        current,
        { ...changes, updatedAt: clock.now() },
        context?.expectedRevision,
      );
      await repositories.projects.update(project);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "project.updated", payload: { revision: project.revision, changes } },
        context,
      );
      return project;
    });
  }
}
