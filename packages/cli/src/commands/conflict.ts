import type { Conflict, ConflictStatus, OwnershipType } from "@agentmesh-dev/sdk";
import { Option } from "commander";
import { pick, pickAgent, pickTask, type App } from "../app.js";
import { list, short } from "../output.js";

export function addOwnershipCommands(app: App): void {
  const ownership = app.program
    .command("ownership")
    .description("declare which files a task expects to change");

  ownership
    .command("add <task> <pattern>")
    .description("declare files, such as src/auth/**. This informs, and locks nothing")
    .addOption(
      new Option("--type <type>")
        .choices(["exclusive", "shared", "advisory"] satisfies OwnershipType[])
        .default("exclusive"),
    )
    .option("--agent <agent>")
    .action(
      app.project(
        async (
          client,
          reference: string,
          pathPattern: string,
          { type, agent }: { type: OwnershipType; agent?: string },
        ) => {
          const added = await client.ownership.register({
            taskId: (await pickTask(client, reference)).id,
            ...(agent !== undefined && { agentId: (await pickAgent(client, agent)).id }),
            pathPattern,
            ownershipType: type,
          });
          return { data: added, text: `Declared ${added.pathPattern} (${short(added.id)})` };
        },
      ),
    );

  ownership
    .command("list")
    .description("list declarations")
    .option("--path <path>", "only those that cover this file")
    .action(
      app.project(async ({ project, ownership: service }, { path }: { path?: string }) =>
        list(
          path === undefined
            ? await service.list(project.id)
            : await service.listForPath(project.id, path),
          "No declarations",
          ["ID", "TYPE", "TASK", "PATTERN"],
          ({ id, ownershipType, taskId, pathPattern }) => [
            short(id),
            ownershipType,
            short(taskId),
            pathPattern,
          ],
        ),
      ),
    );

  ownership
    .command("remove <declaration>")
    .description("remove a declaration")
    .action(
      app.project(async ({ project, ownership: service }, reference: string) => {
        const { id } = pick("Declaration", await service.list(project.id), reference);
        await service.remove(id);
        return { data: { id, removed: true }, text: `Removed declaration ${short(id)}` };
      }),
    );
}

export function addConflictCommands(app: App): void {
  const conflicts = app.program
    .command("conflicts")
    .description("find work that overlaps or cannot be merged");

  conflicts
    .command("detect")
    .description("compare all workspaces and the default branch")
    .action(
      app.project(async ({ project, conflicts: service }) => {
        const report = await service.detect(project.id);
        const lines = report.conflicts.map(
          ({ conflict, suggestion }) => `${describe(conflict)}\n  ${suggestion}`,
        );
        if (lines.length === 0) lines.push("No conflicts found");
        for (const { workspace, reason } of report.skipped) {
          lines.push(`Not checked: ${workspace.name}. ${reason}`);
        }
        return { data: report, text: lines.join("\n") };
      }),
    );

  conflicts
    .command("list")
    .description("list conflicts from earlier detections")
    .addOption(
      new Option("--status <status>").choices([
        "open",
        "resolved",
        "ignored",
      ] satisfies ConflictStatus[]),
    )
    .action(
      app.project(
        async ({ project, conflicts: service }, { status }: { status?: ConflictStatus }) =>
          list(
            await service.list(project.id, status && { status }),
            "No conflicts",
            ["ID", "STATUS", "SEVERITY", "TYPE", "DESCRIPTION"],
            (conflict) => [
              short(conflict.id),
              conflict.status,
              conflict.severity,
              conflict.type,
              conflict.description,
            ],
          ),
      ),
    );

  conflicts
    .command("resolve <conflict>")
    .description("mark a conflict as resolved. It reopens if it is still there")
    .option("--ignore", "accept the conflict instead")
    .action(
      app.project(
        async (
          { project, conflicts: service },
          reference: string,
          { ignore }: { ignore?: true },
        ) => {
          const { id } = pick("Conflict", await service.list(project.id), reference);
          const changed = ignore ? await service.ignore(id) : await service.resolve(id);
          return { data: changed, text: `Conflict ${short(id)} is ${changed.status}` };
        },
      ),
    );
}

function describe({ id, severity, type, description }: Conflict): string {
  return `${short(id)} [${severity}] ${type.replaceAll("_", " ")}: ${description}`;
}
