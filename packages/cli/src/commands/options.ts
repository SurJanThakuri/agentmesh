import { InvalidArgumentError, Option } from "commander";

export function integer(value: string): number {
  if (!/^\d+$/.test(value)) throw new InvalidArgumentError("It must be a whole number.");
  return Number(value);
}

/** Commands that act for an agent can take it from the environment that the agent runs in. */
export const agentOption = (required = true) =>
  new Option("--agent <agent>", "agent name or ID")
    .env("AGENTMESH_AGENT")
    .makeOptionMandatory(required);
