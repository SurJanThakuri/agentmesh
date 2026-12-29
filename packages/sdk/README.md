# @agentmesh-dev/sdk

Use an AgentMesh project from TypeScript.

```ts
import { openProject } from "@agentmesh-dev/sdk";

const mesh = await openProject({ directory: process.cwd() });
console.log(await mesh.tasks.list(mesh.project.id));
await mesh.close();
```

See the [SDK reference](https://github.com/SurJanThakuri/agentmesh/blob/main/docs/api/sdk.md).

Part of [AgentMesh](https://github.com/SurJanThakuri/agentmesh), which coordinates several coding agents in one Git repository. It is pre-release software.
