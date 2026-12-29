import { describe, expect, it } from "vitest";
import { AgentMeshError } from "@agentmesh-dev/core";

class ExampleError extends AgentMeshError<"EXAMPLE"> {}

describe("AgentMeshError", () => {
  it("keeps the code, cause and subclass name", () => {
    const cause = new Error("root cause");
    const error = new ExampleError("EXAMPLE", "Something failed", { cause });

    expect(error).toBeInstanceOf(AgentMeshError);
    expect(error).toMatchObject({
      name: "ExampleError",
      code: "EXAMPLE",
      message: "Something failed",
      cause,
    });
  });
});
