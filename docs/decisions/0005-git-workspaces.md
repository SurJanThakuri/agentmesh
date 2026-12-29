# 0005: Git workspaces

**Status:** accepted, 2026-12-28

## Decisions

- **`core` defines the Git operations it needs; `packages/git` implements them** with the installed Git (2.36 or newer; 2.38 since M4). `WorkspaceService` combines Git and storage, and knows neither directly.
- **Intent is saved before Git runs.** A workspace is stored as `creating`, then becomes `active` or `failed`. `reconcile` corrects any record that no longer matches the disk. It leaves `creating` records alone for 15 minutes, which is longer than Git may run, and never deletes anything.
- **Worktrees must be inside the repository**, by default in `.agentmesh/workspaces`. That directory gets its own `.gitignore`, so the main working tree never picks the worktrees up.
- **Archiving and removing are different.** Archiving only changes the record. Removing deletes the directory and the record, and keeps the branch unless asked. A branch with unmerged commits is never deleted.
- **Removal loses nothing by default.** It refuses if there are uncommitted, untracked or ignored files, or commits on no branch. Git itself deletes ignored files such as `.env` without asking. Callers can allow losing `ignored` files or `everything`.

## Safety findings

Both were reproduced on Windows, and each has a regression test.

- **Git for Windows 2.50 follows directory junctions when it removes a worktree**, deleting files outside it. Package managers create such links in `node_modules`. AgentMesh therefore renames the directory aside, clears Git's record, and deletes the directory itself without following links. The rename also fails cleanly if a program is still using the directory.
- **Node on Windows can run a `git.exe` found in the current directory** before the one on PATH. AgentMesh looks Git up on PATH itself.

## Consequences

- If AgentMesh stops midway through a removal, a directory named `<workspace>.removed-<id>` can remain. Its contents were already approved for deletion, so it is safe to delete by hand.
- Hooks in the user's repository, such as `post-checkout`, still run when a worktree is created, as they do with Git.
- The specification has no event for removal, so `workspace.removed` was added. Events never include the worktree's path.
- A workspace links to its task and agent. The reverse links on tasks and agents are not maintained; see [decision 0006](0006-task-coordination.md).
