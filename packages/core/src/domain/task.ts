import type { Task, TaskStatus, UtcTimestamp, Uuid } from "@agentmesh/protocol";
import { DomainError } from "../errors.js";

const transitions: Record<TaskStatus, readonly TaskStatus[]> = {
  backlog: ["ready", "cancelled"],
  ready: ["claimed", "cancelled"],
  claimed: ["in_progress", "ready", "blocked", "cancelled"],
  in_progress: ["review", "blocked", "cancelled"],
  review: ["completed", "in_progress", "cancelled"],
  blocked: ["ready", "cancelled"],
  completed: [],
  cancelled: [],
};

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return transitions[from].includes(to);
}

export type TaskTransition =
  { to: "claimed"; agentId: Uuid } | { to: Exclude<TaskStatus, "claimed"> };

/**
 * Returns the task in its new status. This is the only way to change a task's status.
 * Returning to `ready` clears the assignment, so that any agent can claim the task.
 */
export function transitionTask(task: Task, transition: TaskTransition, now: UtcTimestamp): Task {
  const { to } = transition;
  if (!canTransitionTask(task.status, to)) {
    throw new DomainError("INVALID_TRANSITION", `A ${task.status} task cannot become ${to}`);
  }

  const { assignedAgentId, ...unassigned } = task;
  const agentId =
    to === "ready" ? undefined : transition.to === "claimed" ? transition.agentId : assignedAgentId;
  if (to === "in_progress" && agentId === undefined) {
    throw new DomainError("INVALID_TRANSITION", "A task needs an assigned agent to be in progress");
  }

  return {
    ...unassigned,
    ...(agentId !== undefined && { assignedAgentId: agentId }),
    status: to,
    revision: task.revision + 1,
    updatedAt: now,
  };
}
