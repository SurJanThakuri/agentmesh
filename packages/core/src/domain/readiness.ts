import type { Task, TaskDependency, Uuid } from "@agentmesh-dev/protocol";

type Edge = Pick<TaskDependency, "taskId" | "dependsOnTaskId">;

export interface PlannedTask {
  task: Task;
  /** Prerequisites that are not completed. A cancelled one blocks until it is removed. */
  waitingFor: Task[];
}

/** A task waits for every prerequisite that is not completed. */
export function unmetPrerequisites(prerequisites: readonly Task[]): Task[] {
  return prerequisites.filter(({ status }) => status !== "completed");
}

/**
 * Orders tasks so that each comes after its prerequisites, and otherwise keeps the given order.
 * The same input always gives the same result. Dependencies must not contain a cycle.
 */
export function planTasks(tasks: readonly Task[], dependencies: readonly Edge[]): PlannedTask[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const position = new Map(tasks.map((task, index) => [task.id, index]));
  const prerequisitesOf = new Map<Uuid, Task[]>();
  for (const { taskId, dependsOnTaskId } of dependencies) {
    const prerequisite = byId.get(dependsOnTaskId);
    if (!prerequisite) continue;
    const known = prerequisitesOf.get(taskId);
    if (known) known.push(prerequisite);
    else prerequisitesOf.set(taskId, [prerequisite]);
  }
  for (const prerequisites of prerequisitesOf.values()) {
    prerequisites.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
  }

  const planned: PlannedTask[] = [];
  const visited = new Set<Uuid>();
  for (const root of tasks) {
    // Depth-first with an explicit stack, because chains can be too long for recursion.
    const stack = visited.has(root.id) ? [] : [{ task: root, next: 0 }];
    visited.add(root.id);
    for (let top = stack.at(-1); top; top = stack.at(-1)) {
      const prerequisites = prerequisitesOf.get(top.task.id) ?? [];
      const prerequisite = prerequisites[top.next++];
      if (!prerequisite) {
        planned.push({ task: top.task, waitingFor: unmetPrerequisites(prerequisites) });
        stack.pop();
      } else if (!visited.has(prerequisite.id)) {
        visited.add(prerequisite.id);
        stack.push({ task: prerequisite, next: 0 });
      }
    }
  }
  return planned;
}
