import type { RemoveWorkspaceOptions } from "@agentmesh-dev/sdk";
import { Option } from "commander";
import { pickAgent, pickTask, pickWorkspace, type App } from "../app.js";
import { fields, list, oneLine, short } from "../output.js";

export function addWorkspaceCommands(app: App): void {
  const workspace = app.program
    .command("workspace")
    .description("manage separate working directories");

  workspace
    .command("create <name>")
    .description("create a branch and a directory to work in")
    .option("--task <task>")
    .option("--agent <agent>")
    .option("--base <ref>", "commit, branch or tag to start from (default: the default branch)")
    .action(
      app.project(
        async (client, name: string, options: { task?: string; agent?: string; base?: string }) => {
          const { task, agent, base } = options;
          const created = await client.workspaces.create({
            projectId: client.project.id,
            name,
            ...(task !== undefined && { taskId: (await pickTask(client, task)).id }),
            ...(agent !== undefined && { agentId: (await pickAgent(client, agent)).id }),
            ...(base !== undefined && { baseRef: base }),
          });
          return {
            data: created,
            text: `Created workspace ${created.name}\nBranch: ${created.branchName}\nDirectory: ${created.path}`,
          };
        },
      ),
    );

  workspace
    .command("list")
    .description("list workspaces")
    .action(
      app.project(async ({ project, workspaces }) =>
        list(
          await workspaces.list(project.id),
          "No workspaces",
          ["ID", "NAME", "STATUS", "BRANCH", "TASK"],
          ({ id, name, status, branchName, taskId }) => [
            short(id),
            name,
            status,
            branchName,
            short(taskId),
          ],
        ),
      ),
    );

  workspace
    .command("inspect <workspace>")
    .description("show what has changed in a workspace")
    .action(
      app.project(async (client, reference: string) => {
        const { id } = await pickWorkspace(client, reference);
        const inspection = await client.workspaces.inspect(id);
        const { workspace: shown, worktree } = inspection;
        const summary = fields([
          ["Name", shown.name],
          ["ID", shown.id],
          ["Status", shown.status],
          ["Directory", shown.path],
          ["Branch", shown.branchName],
          ["Commits", worktree?.commitsSinceBase],
        ]);
        if (!worktree) return { data: inspection, text: `${summary}\nThe directory is missing` };
        const uncommitted = new Set(worktree.uncommitted);
        const files = worktree.changedFiles.map(
          ({ path, change }) =>
            `  ${change.padEnd(8)} ${oneLine(path)}${uncommitted.has(path) ? " (uncommitted)" : ""}`,
        );
        return {
          data: inspection,
          text: [
            summary,
            files.length === 0 ? "No changed files" : "Changed files:",
            ...files,
          ].join("\n"),
        };
      }),
    );

  workspace
    .command("refresh <workspace>")
    .description("update the recorded status from the disk")
    .action(
      app.project(async (client, reference: string) => {
        const { id } = await pickWorkspace(client, reference);
        const refreshed = await client.workspaces.refresh(id);
        return { data: refreshed, text: `Workspace ${refreshed.name} is ${refreshed.status}` };
      }),
    );

  workspace
    .command("archive <workspace>")
    .description("mark a workspace as no longer in use, and keep its files")
    .action(
      app.project(async (client, reference: string) => {
        const { id } = await pickWorkspace(client, reference);
        const archived = await client.workspaces.archive(id);
        return { data: archived, text: `Archived workspace ${archived.name}` };
      }),
    );

  workspace
    .command("remove <workspace>")
    .description("delete a workspace's directory. Fails if anything would be lost")
    .addOption(
      new Option(
        "--discard <what>",
        "also delete ignored files, or everything uncommitted",
      ).choices(["ignored", "everything"]),
    )
    .option("--delete-branch", "also delete the branch, if it is merged")
    .option("--yes", "do not ask before discarding files")
    .action(
      app.project(
        async (
          client,
          reference: string,
          options: { discard?: "ignored" | "everything"; deleteBranch?: true; yes?: true },
        ) => {
          const { discard, deleteBranch, yes } = options;
          const { id, name, path } = await pickWorkspace(client, reference);
          if (discard !== undefined) {
            const { worktree } = await client.workspaces.inspect(id);
            const lost = [
              ...(discard === "everything" ? (worktree?.uncommitted ?? []) : []),
              ...(worktree?.ignored ?? []),
            ];
            if (lost.length > 0) {
              app.notice(`These will be deleted from ${path}:\n${lost.map(oneLine).join("\n")}`);
              await app.confirm(`Permanently delete ${String(lost.length)} files or folders?`, yes);
            }
            if (discard === "everything" && worktree?.headUnreachable) {
              app.notice(`Commit ${worktree.head} is on no branch or tag, so it would be lost`);
              await app.confirm("Permanently delete the commits that are on no branch?", yes);
            }
          }
          const removal: RemoveWorkspaceOptions = {
            ...(discard !== undefined && { discard }),
            ...(deleteBranch && { deleteBranch }),
          };
          await client.workspaces.remove(id, removal);
          return { data: { id, removed: true }, text: `Removed workspace ${name}` };
        },
      ),
    );
}
