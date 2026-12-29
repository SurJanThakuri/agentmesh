import {
  reasonSchema,
  type Assignment,
  type AssignmentStatus,
  type Project,
  type Task,
  type UtcTimestamp,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { planTasks, unmetPrerequisites, type PlannedTask } from "../domain/readiness.js";
import { transitionTask, type TaskTransition } from "../domain/task.js";
import { DomainError } from "../errors.js";
import type { Repositories } from "../repositories.js";
import {
  found,
  loadAgent,
  loadTask,
  parse,
  record,
  requireLocalAuthority,
  revise,
  type EventBody,
  type OperationContext,
  type ServiceDependencies,
} from "./support.js";

export interface TaskWorkflowDependencies extends ServiceDependencies {
  /** How long a claim lasts without a heartbeat. Defaults to 30 minutes. */
  leaseDurationMs?: number;
}

export interface Claim {
  task: Task;
  assignment: Assignment;
}

interface Operation {
  repositories: Repositories;
  project: Project;
  task: Task;
  now: UtcTimestamp;
  save: (task: Task, event: EventBody) => Promise<Task>;
}

/**
 * Moves tasks through their lifecycle. Nothing here happens automatically: tasks become ready, and
 * abandoned claims are recovered, only when asked.
 *
 * In a shared project this covers only what an agent can do offline with a task it has claimed, and
 * preparing tasks. Only the server can grant or end a claim, assign tasks and accept work.
 */
export class TaskWorkflowService {
  readonly #dependencies: ServiceDependencies;
  readonly #leaseDurationMs: number;

  constructor({ leaseDurationMs = 30 * 60_000, ...dependencies }: TaskWorkflowDependencies) {
    this.#dependencies = dependencies;
    this.#leaseDurationMs = leaseDurationMs;
  }

  /** Every task after its prerequisites, most urgent first, with what each is waiting for. */
  plan(projectId: Uuid): Promise<PlannedTask[]> {
    return this.#dependencies.unitOfWork.read(async ({ projects, tasks, dependencies }) => {
      found(await projects.get(projectId), "Project", projectId);
      return planTasks(await tasks.list(projectId), await dependencies.list(projectId));
    });
  }

  /** Makes a backlog or blocked task claimable. Fails with `NOT_READY` if it must still wait. */
  markReady(taskId: Uuid, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, async (operation) => {
      // Otherwise anyone could take a claimed task away from its agent.
      if (operation.task.status === "claimed") {
        throw new DomainError(
          "INVALID_TRANSITION",
          "A claimed task cannot become ready. Release it",
        );
      }
      const ready = this.#transition(operation, { to: "ready" });
      await assertPrerequisitesMet(operation);
      return operation.save(ready, statusChanged(operation.task, ready));
    });
  }

  /** Withdraws a ready task that should not be claimed yet. */
  returnToBacklog(taskId: Uuid, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, (operation) => {
      const backlog = this.#transition(operation, { to: "backlog" });
      return operation.save(backlog, statusChanged(operation.task, backlog));
    });
  }

  /** Reserves an unclaimed task for one agent, or for none. The agent must still claim it. */
  assign(taskId: Uuid, agentId: Uuid | null, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, async ({ repositories, project, task, now, save }) => {
      requireLocalAuthority(project);
      if (task.status !== "backlog" && task.status !== "ready") {
        throw new DomainError("INVALID_TRANSITION", `A ${task.status} task cannot be reassigned`);
      }
      if (agentId !== null) await loadAgent(repositories, project, agentId);
      const assigned = revise(task, { assignedAgentId: agentId, updatedAt: now }, undefined);
      return save(assigned, {
        type: "task.assigned",
        payload: { taskId, revision: assigned.revision, agentId },
      });
    });
  }

  /** Gives a ready task to an agent. If several try at once, exactly one succeeds. */
  claim(taskId: Uuid, agentId: Uuid, context?: OperationContext): Promise<Claim> {
    const { ids } = this.#dependencies;
    return this.#operate(taskId, context, async (operation) => {
      const { repositories, project, task, now, save } = operation;
      requireLocalAuthority(project);
      await loadAgent(repositories, project, agentId);
      if (await repositories.assignments.getActive(taskId)) {
        throw new DomainError("ALREADY_CLAIMED", `Task ${taskId} is already claimed`);
      }
      if (task.assignedAgentId !== undefined && task.assignedAgentId !== agentId) {
        throw new DomainError("NOT_ASSIGNED", `Task ${taskId} is reserved for another agent`);
      }
      const claimed = this.#transition(operation, { to: "claimed", agentId });
      await assertPrerequisitesMet(operation);

      const assignment: Assignment = {
        id: ids.next(),
        projectId: project.id,
        taskId,
        agentId,
        status: "active",
        claimedAt: now,
        expiresAt: this.#leaseEnd(now),
        revision: 1,
      };
      await repositories.assignments.insert(assignment);
      await save(claimed, {
        type: "task.claimed",
        payload: { taskId, revision: claimed.revision, assignment },
      });
      return { task: claimed, assignment };
    });
  }

  /**
   * Extends the agent's claim. This also works after the lease has expired, as long as nobody has
   * recovered the claim. Heartbeats are not recorded as events.
   */
  heartbeat(taskId: Uuid, agentId: Uuid): Promise<Assignment> {
    return this.#operate(taskId, undefined, async (operation) => {
      requireLocalAuthority(operation.project);
      return this.#renew(operation, await heldClaim(operation, agentId));
    });
  }

  /**
   * Records that an agent is alive, and extends all its claims except those in review, which
   * cannot expire. Returns the extended claims.
   */
  heartbeatAgent(agentId: Uuid): Promise<Assignment[]> {
    const { unitOfWork, clock } = this.#dependencies;
    return unitOfWork.write(async (repositories) => {
      const agent = found(await repositories.agents.get(agentId), "Agent", agentId);
      requireLocalAuthority(
        found(await repositories.projects.get(agent.projectId), "Project", agent.projectId),
      );
      const now = clock.now();
      await repositories.agents.update(revise(agent, { lastSeenAt: now }, undefined));
      const renewed: Assignment[] = [];
      for (const assignment of await repositories.assignments.listActive(agent.projectId)) {
        if (assignment.agentId !== agentId) continue;
        const { task, project } = await loadTask(repositories, assignment.taskId);
        if (task.status === "review") continue;
        const operation = this.#operation(repositories, project, task, now, undefined);
        renewed.push(await this.#renew(operation, assignment));
      }
      return renewed;
    });
  }

  /** Claims that have not ended, including expired ones that nobody has recovered. */
  listClaims(projectId: Uuid): Promise<Assignment[]> {
    return this.#dependencies.unitOfWork.read(({ assignments }) =>
      assignments.listActive(projectId),
    );
  }

  /** The claiming agent begins work. */
  start(taskId: Uuid, agentId: Uuid, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, async (operation) => {
      if (operation.task.status !== "claimed") {
        throw new DomainError(
          "INVALID_TRANSITION",
          `A ${operation.task.status} task cannot be started`,
        );
      }
      await this.#renew(operation, await heldClaim(operation, agentId));
      const started = this.#transition(operation, { to: "in_progress" });
      return operation.save(started, {
        type: "task.started",
        payload: { taskId, revision: started.revision, agentId },
      });
    });
  }

  /** The agent finishes work. It keeps the claim, which cannot expire during review. */
  submit(taskId: Uuid, agentId: Uuid, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, async (operation) => {
      await heldClaim(operation, agentId);
      const submitted = this.#transition(operation, { to: "review" });
      return operation.save(submitted, statusChanged(operation.task, submitted, { agentId }));
    });
  }

  /** Returns reviewed work to the same agent, with a new lease. */
  async requestChanges(taskId: Uuid, reason: string, context?: OperationContext): Promise<Task> {
    const explanation = parse(reasonSchema, reason);
    return this.#operate(taskId, context, async (operation) => {
      requireLocalAuthority(operation.project);
      if (operation.task.status !== "review") {
        throw new DomainError(
          "INVALID_TRANSITION",
          `A ${operation.task.status} task is not in review`,
        );
      }
      const returned = this.#transition(operation, { to: "in_progress" });
      const assignment = await operation.repositories.assignments.getActive(taskId);
      if (assignment) await this.#renew(operation, assignment);
      return operation.save(
        returned,
        statusChanged(operation.task, returned, { reason: explanation }),
      );
    });
  }

  /** Accepts reviewed work. Tasks that waited for this one can then be marked ready. */
  complete(taskId: Uuid, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, async (operation) => {
      requireLocalAuthority(operation.project);
      const completed = this.#transition(operation, { to: "completed" });
      await endClaim(operation, "completed");
      return operation.save(completed, {
        type: "task.completed",
        payload: { taskId, revision: completed.revision },
      });
    });
  }

  /** The agent gives up a claim before starting. After starting, use `block`. */
  release(taskId: Uuid, agentId: Uuid, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, async (operation) => {
      requireLocalAuthority(operation.project);
      await heldClaim(operation, agentId);
      const released = this.#transition(operation, { to: "ready" });
      await endClaim(operation, "released");
      return operation.save(released, statusChanged(operation.task, released));
    });
  }

  /** Stops claimed work that cannot continue, and ends the claim. */
  async block(taskId: Uuid, reason: string, context?: OperationContext): Promise<Task> {
    const explanation = parse(reasonSchema, reason);
    return this.#operate(taskId, context, (operation) =>
      this.#block(operation, "released", explanation),
    );
  }

  cancel(taskId: Uuid, context?: OperationContext): Promise<Task> {
    return this.#operate(taskId, context, async (operation) => {
      requireLocalAuthority(operation.project);
      const cancelled = this.#transition(operation, { to: "cancelled" });
      await endClaim(operation, "released");
      return operation.save(cancelled, statusChanged(operation.task, cancelled));
    });
  }

  /**
   * Ends claims whose lease has expired. A task that was never started becomes `ready`. A started
   * one becomes `blocked`, because its workspace may hold unfinished work that someone must check.
   */
  async recoverExpiredClaims(projectId: Uuid, context?: OperationContext): Promise<Task[]> {
    const { unitOfWork, clock } = this.#dependencies;
    return unitOfWork.write(async (repositories) => {
      const project = found(await repositories.projects.get(projectId), "Project", projectId);
      requireLocalAuthority(project);
      const now = clock.now();
      const recovered: Task[] = [];
      for (const { taskId, agentId, expiresAt } of await repositories.assignments.listActive(
        projectId,
      )) {
        const task = found(await repositories.tasks.get(taskId), "Task", taskId);
        if (expiresAt > now || task.status === "review") continue;
        const operation = this.#operation(repositories, project, task, now, context);
        const reason = `The claim of agent ${agentId} expired`;
        if (task.status === "in_progress") {
          recovered.push(await this.#block(operation, "expired", reason));
        } else if (task.status !== "claimed") {
          // An earlier version could leave a claim on a task that nobody holds any more.
          await endClaim(operation, "expired");
        } else {
          const ready = this.#transition(operation, { to: "ready" });
          await endClaim(operation, "expired");
          recovered.push(await operation.save(ready, statusChanged(task, ready, { reason })));
        }
      }
      return recovered;
    });
  }

  #operate<T>(
    taskId: Uuid,
    context: OperationContext | undefined,
    run: (operation: Operation) => Promise<T>,
  ): Promise<T> {
    const { unitOfWork, clock } = this.#dependencies;
    return unitOfWork.write(async (repositories) => {
      const { task, project } = await loadTask(repositories, taskId);
      return run(this.#operation(repositories, project, task, clock.now(), context));
    });
  }

  #operation(
    repositories: Repositories,
    project: Project,
    task: Task,
    now: UtcTimestamp,
    context: OperationContext | undefined,
  ): Operation {
    const save = async (changed: Task, event: EventBody) => {
      await repositories.tasks.update(changed);
      await record(repositories, this.#dependencies, project, event, context);
      return changed;
    };
    return { repositories, project, task, now, save };
  }

  #transition({ task, now }: Operation, transition: TaskTransition): Task {
    return transitionTask(task, transition, now);
  }

  async #block(operation: Operation, claim: AssignmentStatus, reason: string): Promise<Task> {
    const blocked = this.#transition(operation, { to: "blocked" });
    const agentId = (await operation.repositories.assignments.getActive(blocked.id))?.agentId;
    await endClaim(operation, claim);
    return operation.save(blocked, {
      type: "task.blocked",
      payload: {
        taskId: blocked.id,
        revision: blocked.revision,
        reason,
        ...(agentId !== undefined && { agentId }),
      },
    });
  }

  async #renew({ repositories, now }: Operation, assignment: Assignment): Promise<Assignment> {
    const renewed = revise(assignment, { expiresAt: this.#leaseEnd(now) }, undefined);
    await repositories.assignments.update(renewed);
    return renewed;
  }

  #leaseEnd(now: UtcTimestamp): UtcTimestamp {
    return new Date(Date.parse(now) + this.#leaseDurationMs).toISOString();
  }
}

function statusChanged(
  before: Task,
  after: Task,
  details: { reason?: string; agentId?: Uuid } = {},
): EventBody {
  return {
    type: "task.status_changed",
    payload: {
      taskId: after.id,
      revision: after.revision,
      from: before.status,
      to: after.status,
      ...details,
    },
  };
}

async function assertPrerequisitesMet({ repositories, task }: Operation): Promise<void> {
  const waitingFor = unmetPrerequisites(await repositories.tasks.listPrerequisites(task.id));
  if (waitingFor.length === 0) return;
  const names = waitingFor.map(({ title, status }) => `"${title}" (${status})`).join(", ");
  throw new DomainError("NOT_READY", `Task ${task.id} is waiting for ${names}`);
}

async function heldClaim({ repositories, task }: Operation, agentId: Uuid): Promise<Assignment> {
  const assignment = await repositories.assignments.getActive(task.id);
  if (assignment?.agentId !== agentId) {
    throw new DomainError("CLAIM_NOT_HELD", `Agent ${agentId} does not hold task ${task.id}`);
  }
  return assignment;
}

/** Does nothing if the task is not claimed. */
async function endClaim(
  { repositories, task, now }: Operation,
  status: AssignmentStatus,
): Promise<void> {
  const assignment = await repositories.assignments.getActive(task.id);
  if (!assignment) return;
  await repositories.assignments.update(revise(assignment, { status, endedAt: now }, undefined));
}
