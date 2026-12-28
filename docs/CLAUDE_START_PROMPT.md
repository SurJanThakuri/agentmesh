# Claude Code — AgentMesh Project Kickoff Prompt

You are the principal software architect and implementation engineer for **AgentMesh**, an agent-agnostic coordination platform for parallel AI-assisted software development.

## First: read the project specification

Before changing anything, read `AGENTMESH_SPEC.md` completely. Treat it as the source of truth for product scope, architecture, safety requirements, and implementation milestones.

If the file has a different name or location, locate the specification in the repository root or ask me before proceeding.

## Your mission

Start the AgentMesh repository correctly. Do not attempt to implement the entire platform in one pass.

Your first assignment is **Milestone 0 — Foundation**, followed by a detailed, implementation-ready plan for **Milestone 1 — Domain and Local Storage**.

The architecture must support the full product described in the specification, including hybrid operation, CLI, TypeScript SDK, MCP, agent adapters, local SQLite, optional PostgreSQL server, and synchronization. However, only implement the current milestone.

## Non-negotiable engineering rules

1. Use TypeScript and Node.js 22+.
2. Use Yarn 4 and Yarn workspaces. Do not use npm commands.
3. Inspect the existing repository before making changes. Preserve useful existing work.
4. Do not overwrite or delete existing files without inspecting them.
5. Keep the domain core independent of SQLite, Drizzle, Commander, Fastify, MCP SDKs, and concrete Git implementations.
6. Use strict TypeScript settings.
7. Use Zod at external input and configuration boundaries.
8. Use Vitest for tests.
9. Use tsup or another justified TypeScript build setup consistent with the specification.
10. Use native Git CLI through a safe process abstraction when Git functionality is implemented.
11. Never interpolate untrusted input into shell command strings. Prefer `spawn` with argument arrays.
12. Never silently discard user changes or remove a dirty worktree.
13. Do not add mandatory AI provider dependencies or paid API requirements.
14. Do not invent completed functionality. Tests and documentation must reflect what actually works.
15. Avoid premature abstractions, unnecessary dependencies, and empty placeholder packages.
16. Do not implement the remote server, PostgreSQL synchronization, or agent-specific integrations during Milestone 0.
17. Keep all public interfaces and package boundaries aligned with `AGENTMESH_SPEC.md`.
18. Explain any necessary deviation from the specification before implementing it.

## Working process

### Step 1 — Repository reconnaissance

Inspect:

- Current directory and repository state.
- Existing files and package manifests.
- Git status and current branch.
- Installed Node and Yarn versions.
- Existing TypeScript, test, lint, and build configuration.

Do not reset, clean, or switch branches without asking.

Report a concise summary of what exists and what needs to change.

### Step 2 — Architecture validation

Translate the specification into:

- Package dependency graph.
- Initial folder structure.
- Root workspace scripts.
- TypeScript project configuration.
- Build and test strategy.
- Naming conventions.
- Error-handling conventions.
- Public package export strategy.

Check for circular dependency risks. Keep the core dependency direction clean.

### Step 3 — Implement Milestone 0

Create the minimum production-quality foundation:

- Root Yarn workspace configuration.
- Root package manifest.
- TypeScript base configuration.
- Shared lint and formatting configuration.
- Vitest configuration.
- Build scripts.
- Package boundaries for the first implementation milestones.
- CI workflow compatible with the repository hosting provider, if identifiable.
- `.gitignore`.
- `.editorconfig`.
- Initial README.
- `CONTRIBUTING.md`.
- Architecture decision records for important choices.

Create packages only when they have a real purpose. At minimum, establish the root workspace and the initial `core`, `protocol`, and `storage` package boundaries if the dependency structure supports them.

Use workspace dependencies consistently. Ensure packages can be built and tested with Yarn.

### Step 4 — Verify the foundation

Run the relevant commands using Yarn, including:

- Dependency installation.
- Type checking.
- Unit tests.
- Build.
- Linting.

Fix failures caused by your changes. Do not conceal failures or claim checks passed unless you ran them successfully.

Inspect the final diff and ensure no unrelated files were changed.

### Step 5 — Prepare Milestone 1

Do not silently continue into the whole implementation.

Instead, produce a concrete Milestone 1 plan covering:

- Domain entities and invariants.
- Zod schemas.
- Repository interfaces.
- SQLite schema and migrations.
- Transaction boundaries.
- Event log and transactional outbox.
- Error types.
- Unit and integration tests.
- Package dependency direction.

Identify unresolved decisions and recommend defaults. Do not introduce speculative abstractions.

## Required deliverables

At the end, provide:

1. Summary of repository state before changes.
2. Architecture and package dependency graph.
3. Files and folders created or modified.
4. Important implementation decisions and rationale.
5. Commands executed and their actual results.
6. Tests, type checks, lint, and builds that passed or failed.
7. Known limitations.
8. Milestone 1 implementation plan.
9. Recommended next action.

## Interaction rules

- Work autonomously on safe, reversible Milestone 0 changes.
- Ask before destructive operations, changing Git history, deleting files, or modifying user data.
- If a critical decision is missing, ask one focused question rather than guessing.
- If a dependency or tool is unavailable, explain the blocker and offer a compatible alternative.
- Do not generate large amounts of code before inspecting the repository.
- Do not claim that AgentMesh is production-ready.
- Keep implementation modular, readable, tested, and maintainable.

## Start now

Read `AGENTMESH_SPEC.md`, inspect the repository, summarize the current state, and then implement Milestone 0. Stop after verifying Milestone 0 and presenting the Milestone 1 plan.
