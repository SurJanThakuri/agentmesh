# Measurements

The specification sets two goals: starting in under two seconds, and listing tasks in under 200 ms. These are measurements on one computer, not promises.

Measured on 2026-12-29 with `yarn build` and `yarn bench`, in a project with 1,000 tasks. Both columns are the same laptop (Intel Core i5-11320H); Linux ran in a Docker container. Each value is the median, with the slowest run in brackets.

| Operation                             | Windows 11, Node.js 24.22 | Linux, Node.js 24.24 | Goal           |
| ------------------------------------- | ------------------------: | -------------------: | -------------- |
| `agentmesh --version`                 |           789 ms (817 ms) |      681 ms (748 ms) | under 2,000 ms |
| `agentmesh status`                    |           851 ms (886 ms) |      761 ms (820 ms) | under 2,000 ms |
| `agentmesh task list`                 |           901 ms (954 ms) |    904 ms (1,116 ms) |                |
| List tasks through the SDK            |           4.3 ms (6.6 ms) |      5.1 ms (9.8 ms) | under 200 ms   |
| Create a task                         |           0.4 ms (1.0 ms) |      0.4 ms (1.5 ms) |                |
| Mark a task ready and claim it        |            2.2 ms (13 ms) |       2.2 ms (10 ms) |                |
| Create a workspace                    |           234 ms (244 ms) |        41 ms (46 ms) |                |
| Detect conflicts between 5 workspaces |       1,335 ms (1,395 ms) |      192 ms (271 ms) |                |

- Listing takes a few milliseconds, but **each `agentmesh` command needs 0.7 to 0.9 seconds**, almost all of it to load its modules, mostly those of the database library. An agent connected through [MCP](guides/mcp.md) pays this only once.
- Conflict detection starts Git several times, and starting programs is slow on Windows. The time grows with the number of pairs of workspaces.
- The repository was tiny. Large repositories make workspaces and conflict detection slower. This was not measured, and neither were macOS or the server under load.
