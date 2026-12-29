import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentService,
  OwnershipService,
  ProjectService,
  randomIdGenerator,
  systemClock,
  TaskService,
  TaskWorkflowService,
  type Clock,
  type UnitOfWork,
} from "@agentmesh-dev/core";
import { openStorage } from "@agentmesh-dev/storage";
import { expect, onTestFinished } from "vitest";

export const missingId = "3f0c8a52-7b1e-4c8e-9d55-0a6c1f1b2e34";

export const LEASE_MS = 60_000;

export const localProject = {
  name: "demo",
  rootPath: "/work/demo",
  repositoryRoot: "/work/demo",
  defaultBranch: "main",
};
export const sharedProject = {
  ...localProject,
  mode: "shared",
  remoteProjectId: "9b2f6a1e-52c4-4f0f-8a57-6f2b7a3c1d90",
} as const;

/** A path for a new database, deleted after the test. Windows refuses if a handle leaked. */
export function temporaryDatabase(): string {
  const directory = mkdtempSync(join(tmpdir(), "agentmesh storage "));
  onTestFinished(() => {
    rmSync(directory, { recursive: true });
  });
  return join(directory, "state.db");
}

export function createServices(unitOfWork: UnitOfWork, clock: Clock = systemClock) {
  const dependencies = { unitOfWork, clock, ids: randomIdGenerator };
  return {
    projects: new ProjectService(dependencies),
    agents: new AgentService(dependencies),
    tasks: new TaskService(dependencies),
    ownership: new OwnershipService(dependencies),
    workflow: new TaskWorkflowService({ ...dependencies, leaseDurationMs: LEASE_MS }),
  };
}

export function setup(path = temporaryDatabase()) {
  const storage = openStorage(path);
  onTestFinished(() => storage.close());
  return { path, storage, ...createServices(storage.unitOfWork) };
}

export const withCode = (code: string): unknown => expect.objectContaining({ code });
