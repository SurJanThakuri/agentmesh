import type { TaskDependency, Uuid } from "@agentmesh/protocol";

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
