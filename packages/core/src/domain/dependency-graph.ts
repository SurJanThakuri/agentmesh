import type { TaskDependency, Uuid } from "@agentmesh-dev/protocol";

type Edge = Pick<TaskDependency, "taskId" | "dependsOnTaskId">;

/**
 * Finds the cycle that adding `candidate` to an acyclic graph would create.
 * Returns the task IDs along it, starting and ending with the same task.
 */
export function findDependencyCycle(
  existing: readonly Edge[],
  candidate: Edge,
): Uuid[] | undefined {
  const dependenciesOf = new Map<Uuid, Uuid[]>();
  for (const { taskId, dependsOnTaskId } of existing) {
    const dependencies = dependenciesOf.get(taskId);
    if (dependencies) dependencies.push(dependsOnTaskId);
    else dependenciesOf.set(taskId, [dependsOnTaskId]);
  }

  // Search from the new prerequisite for a path back to the dependent task.
  const reachedFrom = new Map<Uuid, Uuid>([[candidate.dependsOnTaskId, candidate.taskId]]);
  const pending = [candidate.dependsOnTaskId];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (current === candidate.taskId) return tracePath(reachedFrom, candidate.taskId);
    for (const next of dependenciesOf.get(current) ?? []) {
      if (reachedFrom.has(next)) continue;
      reachedFrom.set(next, current);
      pending.push(next);
    }
  }
  return undefined;
}

/** Whether any task waits for itself, directly or through others. */
export function hasDependencyCycle(edges: readonly Edge[]): boolean {
  const dependents = new Map<Uuid, Uuid[]>();
  const waitingFor = new Map<Uuid, number>();
  for (const { taskId, dependsOnTaskId } of edges) {
    waitingFor.set(taskId, (waitingFor.get(taskId) ?? 0) + 1);
    const others = dependents.get(dependsOnTaskId);
    if (others) others.push(taskId);
    else dependents.set(dependsOnTaskId, [taskId]);
  }
  // Finish tasks that wait for nothing until none is left. A cycle never finishes.
  let unfinished = waitingFor.size;
  const finished = [...dependents.keys()].filter((id) => !waitingFor.has(id));
  for (let id = finished.pop(); id !== undefined; id = finished.pop()) {
    for (const dependent of dependents.get(id) ?? []) {
      const left = (waitingFor.get(dependent) ?? 0) - 1;
      waitingFor.set(dependent, left);
      if (left > 0) continue;
      unfinished -= 1;
      finished.push(dependent);
    }
  }
  return unfinished > 0;
}

function tracePath(reachedFrom: ReadonlyMap<Uuid, Uuid>, start: Uuid): Uuid[] {
  const path = [start];
  let current = reachedFrom.get(start);
  while (current !== undefined && current !== start) {
    path.unshift(current);
    current = reachedFrom.get(current);
  }
  path.unshift(start);
  return path;
}
