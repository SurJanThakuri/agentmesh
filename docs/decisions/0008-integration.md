# 0008: Integration engine

**Status:** accepted, 2026-12-29

## Decisions

- **Integration has separate steps:** plan, validate, approve, apply. Only applying and rolling back change a branch.
- **The merged commit is built once, while planning,** with `git merge-tree` and `git commit-tree`. What was validated and approved is exactly what is applied. A plan is outdated as soon as its target branch moves, and must be made again.
- **Every workspace gets a merge commit**, in dependency order. Agents' commits are never rewritten.
- **Applying only moves the target branch forward.** It is refused if an uncommitted, untracked or ignored file would be overwritten. Unrelated local edits are kept.
- **Rolling back moves the branch back,** and is refused once a newer commit or another branch, remote branch or tag contains the result. After that, `git revert` is the safe tool.
- **Nothing is deleted.** Source workspaces and branches stay, and task statuses do not change. Each validated result is kept under `refs/agentmesh/integrations/<id>`, even after a rollback.
- **Interruptions are repaired** by `recover`, or by applying or rolling back again.

## Validation commands

- They run in a temporary worktree of the merged commit, in order, stopping at the first failure. The checkout has no installed dependencies, so the first command usually installs them.
- They run in the system shell, because tools such as `yarn` are scripts on Windows. They must come from the user's configuration, never from task content.
- They do not receive environment variables whose names look like secrets, such as `NPM_TOKEN`, unless `allowedSecrets` in the settings names them.
- They have a time limit. Only the end of their output is kept, and the values of those variables are hidden in it. Events never contain output.
- With no commands configured, an integration can still become ready. Its report says that only the merge was tested.

## Differences from the specification

- The specification merges inside an integration worktree. Here the merge needs no worktree, and one is created only to run checks.
- `rolled_back` is an additional status.
- A conflicting plan must be made again after the conflict is fixed in a workspace. Conflicts cannot be resolved inside an integration.

## Limits

- **Validation runs agents' code before anyone approves it.** It is a sandbox only with the container that [decision 0015](0015-sandboxed-checks.md) added. Without it, approval protects the target branch, not the computer. Checks then have the user's file and network access, so they can read credentials stored in files. Review the planned merge before validating it, especially install scripts, tests and build configuration.
- Secrets are recognized by variable name only, so one with an ordinary name, such as `DATABASE_URL`, is passed on. Hiding them in output works on exact values only. An encoded or shortened secret is not recognized.
- Merge commits skip the repository's commit hooks and are not signed.
- `approve` records a name but cannot verify who calls it. Interfaces must keep it away from agents.
- On Windows, a background process that outlives its command is not stopped. It can delay removal of the checkout until `recover` runs.
