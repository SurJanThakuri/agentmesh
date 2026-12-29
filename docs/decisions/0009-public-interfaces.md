# 0009: Command, SDK and MCP server

**Status:** accepted, 2026-12-29

## Decisions

- **The SDK assembles a project; the command and MCP server only use the SDK.** ESLint enforces this, and also keeps files and processes out of the MCP package.
- **`.agentmesh/config.json` is the authority for a project's name and default branch.** The database follows it. The database is created when missing, so a clone works at once.
- **A workspace opens the project of its main repository**, so agents can run the command from their own directory. The configuration in the main working tree applies, not the one in an agent's branch. Changing it on an agent's branch has no effect until that branch is integrated. This does not stop an agent that writes outside its workspace.
- **One MCP server serves one agent**, chosen when it starts. Tool arguments cannot name another agent.
- **Decisions stay with people.** MCP has no tools to complete tasks, validate, approve, apply, roll back or delete.
- **Running checks asks first**, after showing the changed files and commands. Without a terminal, `--yes` is needed. Approving has no `--yes`; see [0010](0010-agent-adapters.md).
- **Text for people is stripped of control characters**, because agents write titles and file names. JSON output is unchanged.
- **The MCP SDK is version 2** (`@modelcontextprotocol/server`), the current stable line, which has far fewer dependencies than version 1.

## Differences from the specification

- There is no `config` package. Only the SDK reads the configuration.
- Settings and commands without an effect yet are missing, not accepted and ignored: `sync`, `coordination.mode`, `requireTaskClaim`, `ownershipEnforcement`, `requireApproval`, `cleanupAfterIntegration` and `integration.targetBranch`. Approval is always required, and `integrate plan --target` chooses another branch.
- The SDK has `project` instead of a `projects` service, because one database holds one project. It adds `workflow`, and has no `sync`.
- Only events are paged in the SDK. Other lists are complete, since they are small and local. MCP lists are paged.
- An agent finishes a task with `submit_task`. The specification lists task completion as an MCP tool, but completing accepts the work and unlocks dependent tasks, so a person does it.
- `integrate approve` and several `task` commands were added. `agent heartbeat` extends all claims of an agent.

## Limits

- Capabilities limit MCP only. An agent with a shell can run the command, or Git, itself.
- A repository's configuration can contain check commands, as `package.json` can contain scripts. Read it before validating in a repository you do not trust.
- A project cannot be moved to another directory while it has local state.
- Nothing is published, and there is no installer.
