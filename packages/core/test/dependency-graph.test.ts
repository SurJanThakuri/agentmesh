import { describe, expect, it } from "vitest";
import { findDependencyCycle, hasDependencyCycle } from "@agentmesh-dev/core";

/** "a>b" means that a depends on b. */
const edge = (text: string) => {
  const [taskId = "", dependsOnTaskId = ""] = text.split(">");
  return { taskId, dependsOnTaskId };
};

describe("hasDependencyCycle", () => {
  it.each([
    ["nothing", [], false],
    ["a diamond", ["a>b", "a>c", "b>d", "c>d"], false],
    ["a self-dependency", ["a>a"], true],
    ["a cycle beside finished tasks", ["x>y", "a>b", "b>c", "c>a", "a>y"], true],
  ])("checks %s", (_label, edges, expected) => {
    expect(hasDependencyCycle(edges.map(edge))).toBe(expected);
  });

  it("needs time in proportion to the size of the graph", () => {
    const count = 100_000;
    const chain = Array.from({ length: count }, (_, i) => edge(`${String(i)}>${String(i + 1)}`));
    const started = performance.now();
    expect(hasDependencyCycle(chain)).toBe(false);
    expect(hasDependencyCycle([...chain, edge(`${String(count)}>0`)])).toBe(true);
    // A check of each edge against all others would take minutes.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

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
