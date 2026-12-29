# Security

## Reporting a problem

Please report vulnerabilities privately to the maintainer, not in a public issue. Once the repository is public, use **Security → Report a vulnerability** on GitHub. Say what an attacker needs, what they gain, and how to repeat it.

AgentMesh is pre-release software. Only the newest version gets fixes. It has had no independent security review: the audits so far were made by its own AI-assisted development process.

## What AgentMesh protects

| Against                                    | Protection                                                                                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agents losing or overwriting work          | Separate worktrees. Uncommitted, hidden and unmerged work is never removed without explicit agreement. Merges and rollbacks refuse to overwrite files, including ignored ones                        |
| Unreviewed work reaching the target branch | An integration is applied only after a person approves it, and it is exactly the commit that was checked. If the branch has moved, it must be planned again                                          |
| A workspace that an agent tampered with    | Git runs with the main repository's records and settings, not with those the workspace names                                                                                                         |
| Hostile text in tasks and names            | It is never run as a command. It is cleaned before it is shown in a terminal, and marked as quoted text in an agent's brief                                                                          |
| Secrets leaking                            | Checks do not get environment variables that look like secrets, and their values are hidden in output. Events contain no command output                                                              |
| Other users of a server                    | Every request is authenticated and checked against the user's role. Tokens and invitations are stored as hashes, expire, and can be revoked. Changes to access are recorded in a log nobody can edit |
| A hostile server                           | A server can change shared tasks. It cannot write local-only history such as approvals, and never receives code, paths or another server's token                                                     |

## What it does not protect

- **AgentMesh is not a sandbox.** Agents run as you. An agent that can run shell commands can use Git directly, read your access token, or imitate a terminal to approve its own work. Limit its shell access, or run it in a container or under another user, if that matters.
- **Checks run agents' code before anyone approves it.** By default they have your files and network, and the repository's own Git hooks can run too. Read the changes first, especially install scripts and test configuration, or [run checks in a container](docs/guides/cli.md#run-checks-in-a-container). A container is a strong barrier, but shares the kernel of its host. With network access, it can also reach services on your computer.
- **Whoever changes `.agentmesh/config.json` changes the protection.** It is a normal file of the repository, so an integration can turn the container off for later ones. Watch for it among the changed files.
- **Agents can disturb each other.** One can claim many tasks or slow down conflict detection. Limits exist for single requests, not for each user or agent.
- **Conflict detection is a help, not a guarantee.** It finds overlapping files and failed merges, not changes that merge well but do not work together.
- **Data is not encrypted at rest**, neither the local database nor the token file nor the server's database. Descriptions are stored as written, so keep secrets out of them.
- **The server's operator** can read and change everything on it.

More detail: [checks](docs/decisions/0008-integration.md#limits), [agents](docs/guides/mcp.md), [tokens](docs/guides/sharing.md#your-token), [running a server](docs/guides/server.md).
