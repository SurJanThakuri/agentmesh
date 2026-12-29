import type { Integration, IntegrationStatus } from "@agentmesh-dev/protocol";
import { DomainError } from "../errors.js";

const transitions: Record<IntegrationStatus, readonly IntegrationStatus[]> = {
  planned: ["validating"],
  validating: ["ready", "failed"],
  ready: ["approved", "validating"],
  approved: ["completed"],
  completed: ["rolled_back"],
  failed: ["validating"],
  conflicted: [],
  rolled_back: [],
};

export function assertIntegrationTransition(
  { status, issues, resultCommit }: Integration,
  to: IntegrationStatus,
): void {
  if (!transitions[status].includes(to)) {
    throw new DomainError("INVALID_TRANSITION", `A ${status} integration cannot become ${to}`);
  }
  if (to === "validating" && resultCommit === undefined) {
    const reasons = issues.map(({ message }) => message).join("; ");
    throw new DomainError("INVALID_TRANSITION", `The plan cannot be used: ${reasons}`);
  }
}

/** A readable summary of an integration, in Markdown. */
export function describeIntegration(integration: Integration): string {
  const { targetBranch, baseCommit, sources, status, issues, resultCommit, checks } = integration;
  const lines = [
    `# Integration into ${targetBranch}`,
    "",
    `- Status: ${status.replaceAll("_", " ")}`,
    `- Target commit: ${baseCommit}`,
    ...(resultCommit === undefined ? [] : [`- Merged commit: ${resultCommit}`]),
    ...(integration.approvedBy === undefined ? [] : [`- Approved by: ${integration.approvedBy}`]),
    "",
    "## Workspaces, in merge order",
    "",
    ...sources.map(({ branchName, commit }) => `- ${branchName} at ${commit}`),
  ];
  if (issues.length > 0) {
    lines.push("", "## Issues", "");
    for (const { message, files } of issues) {
      lines.push(`- ${oneLine(message)}`, ...files.map((file) => `  - ${oneLine(file)}`));
    }
  }
  lines.push("", "## Checks", "");
  if (checks.length === 0) {
    lines.push(
      status === "ready" || status === "approved" || status === "completed"
        ? "No checks are configured, so only the merge itself was tested."
        : "Not run.",
    );
  }
  for (const { command, status: result, durationMs } of checks) {
    lines.push(`- ${result.replaceAll("_", " ")}: ${oneLine(command)} (${String(durationMs)} ms)`);
  }
  return `${lines.join("\n")}\n`;
}

/** File names can contain line breaks, which could imitate other parts of the report. */
const oneLine = (text: string): string => text.replaceAll(/\s+/g, " ");
