# 0010: Agent adapters

**Status:** accepted, 2026-12-29

## Decisions

- **An adapter is a pure description.** From a workspace it derives files, a command and its arguments. The command line writes the files and prints the command; the person starts the agent. This avoids passing long arguments through Windows shells, and keeps the agent's own prompts about trust and permissions.
- **Nothing outside AgentMesh's ignored directories is written.** Files in a workspace would show up as uncommitted work, and global settings would affect other projects. A file that AgentMesh did not generate is not replaced.
- **The prompt is one line, and the brief comes from `get_brief`.** It is always current, needs no file, and works the same for every agent.
- **Any use of a tool extends the agent's claims**, at most once a minute. This replaces lifecycle hooks, which differ between agents. An agent that stops calling tools still loses its claims.
- **OpenCode shares one configuration** for all workspaces, because it has none for a single session. The MCP server then finds the agent from the workspace it runs in.

- **Approving always asks in a terminal**, with no option to agree beforehand. Most agents run commands without a terminal, so they cannot approve by accident. Scripts cannot approve either.

## Differences from the specification

- One `adapters` package holds all three adapters, not one package each. Each is a few lines and has no dependencies.
- No lifecycle hooks are used.

## What was checked

| Agent       | Version | Checked                                                                             |
| ----------- | ------- | ----------------------------------------------------------------------------------- |
| Claude Code | 2.1.346 | Options from its help; the generated server starts and answers. No session was run  |
| OpenCode    | 2.6.7   | It loads the generated configuration and connects to the server. No model was asked |
| Codex       | none    | Documentation only                                                                  |

## Limits

- Capabilities limit MCP only. An agent with a shell can still use `git` directly, or approve by imitating a terminal or using the SDK.
- These programs change often. Their options are not versioned contracts.
- On Windows PowerShell 5.1, the Codex command fails if a path contains a single quote.
