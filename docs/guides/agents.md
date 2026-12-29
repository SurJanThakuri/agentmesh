# Working with Claude Code, Codex, OpenCode and other agents

`agentmesh agent prepare` connects an agent to its task. It writes what the agent needs and prints the command that starts it. It does not start the agent.

```sh
agentmesh agent detect                       # which agents are installed
agentmesh agent register ada --provider anthropic --adapter claude-code
agentmesh task create "Add login" --ready    # prints an ID, such as 3f2a...
agentmesh workspace create login --task 3f2a --agent ada
agentmesh agent prepare login                # prints the command to run
```

The agent starts in its workspace with one instruction: to call the `get_brief` tool. The brief names the directory, the steps, the rules, and the files that other tasks expect to change.

| Adapter       | How the agent finds AgentMesh                                 | Written by `prepare`                               |
| ------------- | ------------------------------------------------------------- | -------------------------------------------------- |
| `claude-code` | `--mcp-config` with a file for this workspace                 | `.agentmesh/sessions/<workspace>.claude-code.json` |
| `codex`       | `--config` options                                            | Nothing                                            |
| `opencode`    | A configuration in the directory that contains the workspaces | `.opencode/opencode.jsonc` beside the workspaces   |

Git ignores these files. Your repository's own files and your global agent settings are not changed.

## Approval depends on the agent's permissions

> `agentmesh integrate approve` always asks in a terminal, which stops an agent from approving by simply running it. An agent that can run commands can still use `git` to change your branches, or imitate a terminal. AgentMesh records the name given for an approval, but cannot check who typed it. Approval is an agreement, not a lock.

What actually limits an agent is its own permission settings. Have it ask before running `agentmesh integrate` or `git` commands that touch other branches, and do not run it in a mode that accepts everything. A protected branch on your Git host is a stronger barrier, because changes reach it only through a review.

## Any other agent

An agent that supports MCP can start `agentmesh mcp start` itself; see the [MCP guide](mcp.md). Without `--agent`, the server acts for the agent of the workspace it is started in.

An agent without MCP can follow a brief that uses commands:

```sh
agentmesh task brief 3f2a --agent ada
```

The commands in it are written as `agentmesh ...`, so that name must work in the agent's shell. AgentMesh is not published yet, so this needs an alias or a small script.

## Staying active

A claim expires after 30 minutes unless it is extended. Every AgentMesh tool call extends it. During long work without tool calls, the agent has to call `heartbeat`, as its brief says. No agent-specific hooks are installed.
