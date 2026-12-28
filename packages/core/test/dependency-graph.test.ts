import { describe, expect, it } from "vitest";
import { findDependencyCycle } from "@agentmesh/core";

/** "a>b" means that a depends on b. */
const edge = (text: string) => {
  const [taskId = "", dependsOnTaskId = ""] = text.split(">");
  return { taskId, dependsOnTaskId };
};

describe("findDependencyCycle", () => {
  it.each([
    ["a self-dependency", [], "a>a", ["a", "a"]],
    ["a two-task cycle", ["b>a"], "a>b", ["a", "b", "a"]],
    ["a long cycle", ["b>c", "c>d", "d>a", "b>x"], "a>b", ["a", "b", "c", "d", "a"]],
  ])("reports %s in dependency order", (_label, existing, candidate, cycle) => {
    expect(findDependencyCycle(existing.map(edge), edge(candidate))).toEqual(cycle);
  });

  it.each([
    ["an empty graph", [], "a>b"],
    ["a diamond", ["a>b", "a>c", "b>d"], "c>d"],
    ["a shortcut", ["a>b", "b>c"], "a>c"],
  ])("accepts %s", (_label, existing, candidate) => {
    expect(findDependencyCycle(existing.map(edge), edge(candidate))).toBeUndefined();
  });

  it("handles a chain too deep for recursion", () => {
    const chain = Array.from({ length: 50_000 }, (_, i) => edge(`${String(i)}>${String(i + 1)}`));
    expect(findDependencyCycle(chain, edge("50000>0"))).toHaveLength(50_002);
  });
});
