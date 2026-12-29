# Connecting an agent through MCP

`agentmesh mcp start --agent <name>` serves one registered agent over standard input and output. For Claude Code, Codex and OpenCode, [`agent prepare`](agents.md) sets this up. Start one server for each agent. Clients that use the common JSON format can be configured like this:

```json
{
  "mcpServers": {
    "agentmesh": {
      "command": "agentmesh",
      "args": ["--cwd", "<path to your project>", "mcp", "start", "--agent", "ada"]
    }
  }
}
```

On Windows, a client that cannot start `agentmesh` needs `cmd` as the command, and `/c` and `agentmesh` as the first two arguments.

The agent only sees tools for the capabilities it was registered with, and they are checked again on every call.

| Capability         | Tools                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| none needed        | `get_project`                                                                        |
| `task:read`        | `list_tasks`, `get_task`, `get_brief`                                                |
| `task:update`      | `create_task`, `update_task`, `mark_task_ready`                                      |
| `task:claim`       | `claim_task`, `heartbeat`, `start_task`, `submit_task`, `release_task`, `block_task` |
| `workspace:read`   | `list_workspaces`, `inspect_workspace`                                               |
| `workspace:create` | `create_workspace`                                                                   |
| `ownership:read`   | `list_ownership`                                                                     |
| `ownership:write`  | `register_ownership`                                                                 |
| `conflict:read`    | `detect_conflicts`, `list_conflicts`                                                 |
| `integration:plan` | `plan_integration`, `get_integration`                                                |

`agent register` grants all of these unless `--capabilities` limits them. Agents can change only their own tasks and tasks that nobody has.

There are no tools to complete a task, run checks, approve, apply or roll back an integration, or delete anything. People do that with the [command](cli.md).

> **This limits the MCP server, not the agent.** An agent that can also run shell commands can use `git` directly, or approve an integration by imitating a terminal, like any other program you start. Limit its shell access if that matters.

A refused call returns an error result containing `{"error":{"code","message"}}`, with the same codes as the command.
