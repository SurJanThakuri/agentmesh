# Using the `agentmesh` command

```sh
npm install --global @agentmesh-dev/cli
agentmesh --help
```

To use a version that is not on npm, [build it from source](../../README.md#building-from-source), and run `node <path to this repository>/packages/cli/dist/bin.js` instead of `agentmesh`.

Run the command anywhere in a Git repository, including in a workspace.

## A complete example

```sh
agentmesh init                               # creates .agentmesh/config.json; commit it
agentmesh agent register ada --provider claude-code

agentmesh task create "Add login" --ready    # prints an ID; any unique start of it works below
agentmesh task claim 3f2a --agent ada
agentmesh workspace create login --task 3f2a # prints the directory to work in
agentmesh task start 3f2a --agent ada
# ... change and commit files in that directory ...
agentmesh task submit 3f2a --agent ada

agentmesh conflicts detect
agentmesh integrate plan login               # changes no branch or file
agentmesh integrate validate 91bc            # shows the changes, asks, then runs your checks
agentmesh integrate approve 91bc             # always asks a person
agentmesh integrate apply 91bc               # moves the default branch forward
agentmesh task complete 3f2a
```

`agentmesh <command> --help` lists all options. Commands that act for an agent also read its name from `AGENTMESH_AGENT`.

To work on the same tasks from several machines, see [sharing a project](sharing.md).

## Settings

`.agentmesh/config.json` is meant to be committed. The rest of `.agentmesh` stays on this machine. Unknown settings are errors.

| Setting                           | Default                 | Meaning                                                                       |
| --------------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| `project.name`                    | set by `init`           |                                                                               |
| `project.defaultBranch`           | set by `init`           | Where work starts from and is integrated into                                 |
| `workspace.directory`             | `.agentmesh/workspaces` | Relative to the repository, and inside it                                     |
| `workspace.branchPrefix`          | `agentmesh/`            | Put before a workspace's name to make its branch name                         |
| `coordination.leaseMinutes`       | `30`                    | How long a claim lasts without a heartbeat                                    |
| `integration.checks`              | `[]`                    | Shell commands, run in order in a fresh checkout. Install dependencies first  |
| `integration.checkTimeoutMinutes` | `15`                    | For each command                                                              |
| `integration.allowedSecrets`      | `[]`                    | Names of secret-looking environment variables that checks may see, not values |
| `sync`                            | none                    | The server and its project, set by `agentmesh sync connect`                   |

> **Changes inside submodules are not seen.** AgentMesh reports which commit of a submodule a workspace uses, not the files edited in it. It does not remove a workspace whose submodules are checked out unless you agree to discard them.

> **Checks run agents' code with your permissions, before anyone approves it, and without a sandbox.** Read the changes first. `integrate validate` shows them and asks; `--yes` skips the question.

## Scripts

- `--json` prints the result to standard output. Errors go to standard error as `{"error":{"code","message"}}`. Codes are stable; messages may change.
- Nothing is asked when input is not a terminal, or with `--json`. Commands that need agreement then fail with `CONFIRMATION_REQUIRED` unless `--yes` is given. `integrate approve` has no `--yes`: a person must answer it in a terminal.

| Exit code | Meaning                                                                 |
| --------- | ----------------------------------------------------------------------- |
| 0         | Success                                                                 |
| 1         | Unexpected error                                                        |
| 2         | Wrong command or input                                                  |
| 3         | Something named does not exist                                          |
| 4         | Refused in the current state, or a check, plan or `doctor` did not pass |
| 5         | The setup, configuration, Git or database needs attention               |
| 130       | Interrupted                                                             |

## When something was interrupted

`agentmesh doctor` lists interrupted or abandoned work, and changes nothing. `agentmesh doctor --fix` repairs it: expired claims end, statuses are corrected, and leftover validation checkouts are deleted. It never deletes a workspace.

For updates, backups and other problems, see [upgrading and troubleshooting](upgrading.md).
