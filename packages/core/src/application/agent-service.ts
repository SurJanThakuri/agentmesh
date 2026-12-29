import {
  registerAgentInputSchema,
  updateAgentInputSchema,
  type Agent,
  type RegisterAgentInput,
  type UpdateAgentInput,
  type Uuid,
} from "@agentmesh-dev/protocol";
import {
  found,
  parse,
  record,
  requireLocalAuthority,
  revise,
  type OperationContext,
  type ServiceDependencies,
  type UpdateContext,
} from "./support.js";

/** Manages durable agent identities. Running sessions, and so status changes, come later. */
export class AgentService {
  readonly #dependencies: ServiceDependencies;

  constructor(dependencies: ServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async register(input: RegisterAgentInput, context?: OperationContext): Promise<Agent> {
    const { unitOfWork, clock, ids } = this.#dependencies;
    const fields = parse(registerAgentInputSchema, input);
    const agent: Agent = {
      id: ids.next(),
      ...fields,
      status: "offline",
      revision: 1,
      createdAt: clock.now(),
    };

    await unitOfWork.write(async (repositories) => {
      const project = found(
        await repositories.projects.get(agent.projectId),
        "Project",
        agent.projectId,
      );
      requireLocalAuthority(project);
      await repositories.agents.insert(agent);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "agent.registered", payload: { agent } },
        context,
      );
    });
    return agent;
  }

  get(id: Uuid): Promise<Agent> {
    return this.#dependencies.unitOfWork.read(async ({ agents }) =>
      found(await agents.get(id), "Agent", id),
    );
  }

  list(projectId: Uuid): Promise<Agent[]> {
    return this.#dependencies.unitOfWork.read(({ agents }) => agents.list(projectId));
  }

  async update(id: Uuid, input: UpdateAgentInput, context?: UpdateContext): Promise<Agent> {
    const changes = parse(updateAgentInputSchema, input);

    return this.#dependencies.unitOfWork.write(async (repositories) => {
      const current = found(await repositories.agents.get(id), "Agent", id);
      const project = found(
        await repositories.projects.get(current.projectId),
        "Project",
        current.projectId,
      );
      requireLocalAuthority(project);
      const agent = revise(current, changes, context?.expectedRevision);
      await repositories.agents.update(agent);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "agent.updated", payload: { agentId: id, revision: agent.revision, changes } },
        context,
      );
      return agent;
    });
  }
}
