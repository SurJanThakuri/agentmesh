import { describe, expect, it } from "vitest";
import {
  createProjectInputSchema,
  createTaskInputSchema,
  registerAgentInputSchema,
  updateTaskInputSchema,
} from "@agentmesh-dev/protocol";

const id = "3f0c8a52-7b1e-4c8e-9d55-0a6c1f1b2e34";

describe("createProjectInputSchema", () => {
  const project = { name: "demo", rootPath: "/r", repositoryRoot: "/r", defaultBranch: "main" };

  it("defaults to a local project", () => {
    expect(createProjectInputSchema.parse(project).mode).toBe("local");
  });

  it.each([
    ["shared without a remote ID", { ...project, mode: "shared" }],
    ["local with a remote ID", { ...project, mode: "local", remoteProjectId: id }],
    ["hybrid, which is not a project mode", { ...project, mode: "hybrid" }],
    ["a blank name", { ...project, name: "  " }],
    ["an unknown field", { ...project, apiKey: "x" }],
  ])("rejects a project that is %s", (_label, input) => {
    expect(createProjectInputSchema.safeParse(input).success).toBe(false);
  });
});

describe("registerAgentInputSchema", () => {
  const agent = { projectId: id, name: "a", provider: "p" };

  it.each([
    ["unknown", ["shell:run"]],
    ["duplicate", ["task:read", "task:read"]],
  ])("rejects %s capabilities", (_label, capabilities) => {
    expect(registerAgentInputSchema.safeParse({ ...agent, capabilities }).success).toBe(false);
  });
});

describe("task inputs", () => {
  it.each([-1, 101, 1.5])("rejects priority %d", (priority) => {
    const input = { projectId: id, title: "t", priority };
    expect(createTaskInputSchema.safeParse(input).success).toBe(false);
  });

  it.each([
    ["status", { status: "completed" }],
    ["nothing", {}],
    ["undefined", { title: undefined }],
  ])("rejects an update of %s", (_label, input) => {
    expect(updateTaskInputSchema.safeParse(input).success).toBe(false);
  });
});
