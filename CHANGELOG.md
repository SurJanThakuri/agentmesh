# Changelog

Each release gets a section named after its version. Until 1.0, any release can change commands, settings and APIs; such changes are listed here.

## Unreleased

- `agentmesh doctor` mentions it if `project.defaultBranch` is not the repository's main branch. This is only a notice, because it can be intended.
- Checks can run in a Docker container, without access to your files, secrets or network. See `integration.sandbox`.
- `agentmesh init` now uses the repository's main branch as the default, not the branch that happens to be checked out. If you set up a project while on another branch, check `project.defaultBranch` in `.agentmesh/config.json`.
- Agents keep their AgentMesh tools when their client falls back to an older protocol version, as Claude Code does when AgentMesh starts slowly. Every tool failed with `STORAGE_CLOSED` before.

## 0.6.0

The first published version. It contains:

- Tasks with dependencies, claims that expire, and file ownership.
- An isolated Git worktree and branch for each piece of work.
- Detection of overlapping files, failed merges and outdated workspaces.
- Integration in steps: plan, validate, approve, apply, and roll back.
- The `agentmesh` command, a TypeScript SDK, and an MCP server.
- Setup for Claude Code, Codex and OpenCode.
- An optional server with PostgreSQL, and synchronization that continues after being offline.
- A backup of the local database before each upgrade.
