import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { installed } from "./support.js";

const PROGRAM = `import { DomainError, openProject, type AgentMeshClient } from "@agentmesh-dev/sdk";
const mesh: AgentMeshClient = await openProject({ directory: "." });
const task = await mesh.tasks.create({ projectId: mesh.project.id, title: "Typed" });
export const status: "backlog" | "completed" = task.status;
export const code = (error: unknown) => (error instanceof DomainError ? error.code : undefined);
`;

it("the SDK's published types work without its source", () => {
  const file = join(installed, "program.mts");
  writeFileSync(file, PROGRAM);
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    typeRoots: [resolve("node_modules/@types")],
    types: ["node"],
  });
  const messages = ts
    .getPreEmitDiagnostics(program)
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));
  // Only the deliberate mistake: a status can also be one of several other values.
  expect(messages).toEqual([
    expect.stringMatching(
      /not assignable to type '("backlog" \| "completed"|"completed" \| "backlog")'/,
    ),
  ]);
});
