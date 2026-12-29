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
| `integration.sandbox`             | none                    | Runs the checks in a container. See [below](#run-checks-in-a-container)       |
| `sync`                            | none                    | The server and its project, set by `agentmesh sync connect`                   |

> **Changes inside submodules are not seen.** AgentMesh reports which commit of a submodule a workspace uses, not the files edited in it. It does not remove a workspace whose submodules are checked out unless you agree to discard them.

> **Checks run agents' code before anyone approves it.** Unless you set `integration.sandbox`, they run with your permissions and can reach your files. Read the changes first. `integrate validate` shows them and asks; `--yes` skips the question.

### Run checks in a container

With [Docker](https://docs.docker.com/get-started/get-docker/) installed, checks can run in a container instead of on your computer:

```json
"integration": {
  "checks": ["yarn install --immutable", "yarn test"],
  "sandbox": { "image": "node:24", "network": true }
}
```

| Setting    | Default  | Meaning                                                     |
| ---------- | -------- | ----------------------------------------------------------- |
| `image`    | required | A Linux image with `sh` and the tools that your checks need |
| `network`  | `false`  | Whether checks can use the network                          |
| `memoryMb` | `4096`   | The most memory they can use together                       |

Each validation gets a new container with a copy of the merged files, and nothing else from your computer: no directories, no Git history, and no environment variables except `CI` and those in `allowedSecrets`. Checks run one after another in the same container, which is then deleted. If Docker is not available, validation fails. It never falls back to running the checks directly.

**Keep `network` off if you can.** With it, checks can send your code away, and can reach services on your computer and network, such as a local database. Installing dependencies usually needs it. To avoid that, build an image that already contains them.

- Checks run as `root` in the container but without its special rights, so installing system packages fails. Put them in the image.
- Some programs, such as PostgreSQL, refuse to run as `root`.
- Files from Git LFS and submodules are missing, and Git commands do not work.
- `agentmesh doctor` shows whether Docker can be used.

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

It also shows a notice if `project.defaultBranch` is not the repository's main branch. That can be intended, so it does not count as a problem and `--fix` does not change it.

For updates, backups and other problems, see [upgrading and troubleshooting](upgrading.md).
