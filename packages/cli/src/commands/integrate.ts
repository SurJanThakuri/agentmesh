import { userInfo } from "node:os";
import { describeIntegration, type AgentMeshClient, type Integration } from "@agentmesh-dev/sdk";
import { pick, pickWorkspace, type App } from "../app.js";
import { EXIT } from "../errors.js";
import { list, oneLine, short, type Result } from "../output.js";

/** Complete commit IDs, because a branch could be named like the start of one. */
async function describeChanges(
  { integrations }: AgentMeshClient,
  { id, baseCommit, resultCommit }: { id: string; baseCommit: string; resultCommit: string },
): Promise<string[]> {
  const files = (await integrations.listChanges(id)).map(
    ({ path, previousPath, change, additions = 0, deletions = 0 }) => {
      const from = previousPath === undefined ? "" : `${oneLine(previousPath)} -> `;
      const counts = `(+${String(additions)} -${String(deletions)})`;
      return `  ${change.padEnd(8)} ${from}${oneLine(path)} ${counts}`;
    },
  );
  return [
    "Changed files:",
    ...files,
    `To read the changes: git --no-replace-objects diff ${baseCommit} ${resultCommit}`,
  ];
}

function describeSandbox({ config }: AgentMeshClient): string {
  const { sandbox } = config.integration;
  if (!sandbox) {
    return (
      "Checks run code from these changes with your permissions. They are not sandboxed. " +
      "Set integration.sandbox to run them in a container"
    );
  }
  const network = sandbox.network
    ? "with network access, also to services on this computer"
    : "without network access";
  return `Checks run in a new container of ${oneLine(sandbox.image)}, ${network}`;
}

export function addIntegrationCommands(app: App): void {
  const integrate = app.program
    .command("integrate")
    .description("combine finished workspaces: plan, validate, approve, apply");

  integrate
    .command("plan <workspace...>")
    .description("test whether workspaces can be merged. Changes no branch or file")
    .option("--target <branch>", "branch to integrate into (default: the default branch)")
    .action(
      app.project(async (client, references: string[], { target }: { target?: string }) => {
        const workspaceIds = [];
        for (const reference of references) {
          workspaceIds.push((await pickWorkspace(client, reference)).id);
        }
        return report(
          await client.integrations.plan({
            projectId: client.project.id,
            workspaceIds,
            ...(target !== undefined && { targetBranch: target }),
          }),
        );
      }),
    );

  integrate
    .command("list")
    .description("list integrations, newest first")
    .action(
      app.project(async ({ project, integrations }) =>
        list(
          await integrations.list(project.id),
          "No integrations",
          ["ID", "STATUS", "TARGET", "WORKSPACES", "CREATED"],
          ({ id, status, targetBranch, sources, createdAt }) => [
            short(id),
            status,
            targetBranch,
            String(sources.length),
            createdAt,
          ],
        ),
      ),
    );

  integrate
    .command("show <integration>")
    .description("show the report of an integration")
    .action(
      app.project(async (client, reference: string) => ({
        ...report(await pickIntegration(client, reference)),
        exitCode: EXIT.ok,
      })),
    );

  integrate
    .command("validate <integration>")
    .description("run your checks on the merged work. This runs the agents' code")
    .option("--yes", "run the checks without asking")
    .action(
      app.project(async (client, reference: string, { yes }: { yes?: true }) => {
        const { integrations } = client;
        const { id, status, baseCommit, resultCommit } = await pickIntegration(client, reference);
        // Without checks nothing is run, and an unusable plan is refused below anyway.
        if (
          integrations.checks.length > 0 &&
          resultCommit !== undefined &&
          status !== "validating"
        ) {
          app.notice(
            [
              ...(await describeChanges(client, { id, baseCommit, resultCommit })),
              "Checks to run:",
              ...integrations.checks.map((command) => `  ${oneLine(command)}`),
              describeSandbox(client),
            ].join("\n"),
          );
          await app.confirm("Run the checks?", yes);
        }

        const controller = new AbortController();
        const interrupt = () => {
          controller.abort(new DOMException("Validation was interrupted", "AbortError"));
        };
        process.once("SIGINT", interrupt).once("SIGTERM", interrupt);
        try {
          return report(await integrations.validate(id, { signal: controller.signal }));
        } finally {
          process.off("SIGINT", interrupt).off("SIGTERM", interrupt);
        }
      }),
    );

  integrate
    .command("approve <integration>")
    .description("accept a validated result, so that it can be applied. Always asks")
    .option("--by <name>", "who approves (default: your user name)")
    .action(
      app.project(async (client, reference: string, { by }: { by?: string }) => {
        const integration = await pickIntegration(client, reference);
        const { resultCommit } = integration;
        app.notice(
          [
            describeIntegration(integration),
            ...(resultCommit === undefined
              ? []
              : await describeChanges(client, { ...integration, resultCommit })),
          ].join("\n"),
        );
        await app.confirmInPerson(`Approve this for ${integration.targetBranch}?`);
        return report(await client.integrations.approve(integration.id, by ?? userInfo().username));
      }),
    );

  integrate
    .command("apply <integration>")
    .description("move the target branch to the approved result")
    .action(
      app.project(async (client, reference: string) => {
        const { id } = await pickIntegration(client, reference);
        const applied = await client.integrations.apply(id);
        const { integration, workspacesWithNewWork } = applied;
        const newer = workspacesWithNewWork.map(
          ({ name }) => `Workspace ${name} has newer work that was not included`,
        );
        return {
          data: applied,
          text: [
            `${integration.targetBranch} is now at ${integration.resultCommit ?? ""}`,
            ...newer,
          ].join("\n"),
        };
      }),
    );

  integrate
    .command("rollback <integration>")
    .description("move the target branch back, if nothing was built on the result")
    .option("--yes", "do not ask")
    .action(
      app.project(async (client, reference: string, { yes }: { yes?: true }) => {
        const { id, targetBranch, baseCommit } = await pickIntegration(client, reference);
        await app.confirm(`Move ${targetBranch} back to ${short(baseCommit)}?`, yes);
        const integration = await client.integrations.rollback(id);
        return { data: integration, text: `${targetBranch} is back at ${baseCommit}` };
      }),
    );
}

async function pickIntegration(
  { project, integrations }: AgentMeshClient,
  reference: string,
): Promise<Integration> {
  return pick("Integration", await integrations.list(project.id), reference);
}

function report(integration: Integration): Result {
  const { id, status, checks } = integration;
  const failed = checks.find((check) => check.status === "failed" || check.status === "timed_out");
  const output = failed ? `\nOutput of ${failed.command}:\n\n${failed.output}` : "";
  return {
    data: integration,
    text: `Integration ${id}\n\n${describeIntegration(integration)}${output}`,
    exitCode: status === "failed" || status === "conflicted" ? EXIT.refused : EXIT.ok,
  };
}
