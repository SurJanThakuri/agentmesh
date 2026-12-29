# TypeScript SDK

`@agentmesh-dev/sdk` is what the command and the MCP server are built on. Install it with `npm install @agentmesh-dev/sdk`. It can change until version 1.0.

```ts
import { DomainError, openProject } from "@agentmesh-dev/sdk";

const mesh = await openProject({ directory: process.cwd() });
try {
  const projectId = mesh.project.id;
  const agent = await mesh.agents.register({ projectId, name: "ada", provider: "custom" });
  const task = await mesh.tasks.create({ projectId, title: "Add login" });
  await mesh.workflow.markReady(task.id);
  await mesh.workflow.claim(task.id, agent.id);
} catch (error) {
  if (error instanceof DomainError && error.code === "ALREADY_CLAIMED") {
    // Another agent was faster.
  } else throw error;
} finally {
  await mesh.close();
}
```

`initProject` sets up a repository and opens it. `diagnoseProject` and `repairProject` do what `agentmesh doctor` does.

| Member         | Purpose                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------- |
| `project`      | The project's record                                                                     |
| `config`       | The settings from `.agentmesh/config.json`, with defaults                                |
| `tasks`        | Create, list, update and delete tasks and their dependencies                             |
| `workflow`     | Ready, assign, claim, heartbeat, start, submit, request changes, complete, block, cancel |
| `agents`       | Register, list and update agents                                                         |
| `workspaces`   | Create, inspect, archive, remove and reconcile workspaces                                |
| `ownership`    | Declare which files a task expects to change                                             |
| `conflicts`    | Detect, list, resolve and ignore conflicts                                               |
| `integrations` | Plan, validate, approve, apply, roll back and recover                                    |
| `events`       | Read the project's history in pages                                                      |
| `sync`         | Send and receive changes of a shared project, and see what is waiting or was rejected    |

- Inputs are validated. Expected failures are an `AgentMeshError` with a stable `code`: `DomainError`, `GitError`, `StorageError` or `ClientError`.
- Pass `{ actorId }` as the last argument to record which agent did something.
- Updates accept `expectedRevision`, and fail with `REVISION_CONFLICT` if someone else changed the item.
- `integrations.validate` accepts an `AbortSignal`. **It runs agents' code**, on this computer unless `config.integration.sandbox` is set, and the SDK does not ask first. Show `integrations.listChanges` and `integrations.checks` to a person before calling it.
- The SDK does not enforce agent capabilities. The MCP server does.
- Open a project once per process, and always close it.

## Shared projects

`logIn` stores a token, and `connectProject` connects a project to a server; see the [sharing guide](../guides/sharing.md). Afterwards the same services are used. Methods that need the server fail with a `RemoteError`, whose code is `SERVER_UNREACHABLE` if there is no connection. Other changes are saved locally until `sync.run()` sends them. `startSyncWorker` does that regularly; stop it before closing the client.
