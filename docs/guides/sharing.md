# Sharing a project

Several people can work on the same tasks through a [server](server.md). Each machine keeps its own copy, so most work continues when the server cannot be reached.

## Connect

You need an access token from the server's operator, or from [accepting an invitation](../api/server.md#users-and-tokens).

```sh
agentmesh login https://agentmesh.example.com
agentmesh sync connect https://agentmesh.example.com --create
git add .agentmesh/config.json && git commit -m "Share the project"
```

`--create` makes a project on the server, in the organization you belong to; choose one with `--organization` if there are several. To use a project that exists already, give `--project <id>` instead.

If you already have tasks and agents here, connecting asks first and then uploads them. This works only if the server's project is still empty, and no task is claimed. Two projects that both have work are never mixed.

Others clone the repository, and run `agentmesh login` and `agentmesh sync connect`. The server and project come from the configuration. They must first be added to the project, for now through the [HTTP API](../api/server.md#projects-and-agents).

## What works offline

| Works offline, and is sent later                                                  | Needs the server                                                     |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Create and edit tasks, add and remove dependencies, mark ready, return to backlog | Claim, assign and release tasks, extend claims, recover expired ones |
| Start, submit and block a task that you have already claimed                      | Complete, cancel and delete tasks, request changes                   |
| Workspaces, file ownership, conflicts and integrations, which are never shared    | Register and edit agents                                             |

A claim is never granted offline, because someone else could have the task. A claim you hold can still expire while you are offline. Someone may then recover it, and the server rejects what you did with it afterwards. Your files are not affected.

## Synchronize

Commands send their changes at once if they can. While an agent is connected through MCP, changes are exchanged every 30 seconds and after each change; `sync.intervalSeconds` in the configuration changes this. Otherwise, run:

```sh
agentmesh sync           # send and receive
agentmesh sync status    # what is waiting, and what was rejected
```

Lists show what was known at the last synchronization, which `agentmesh status` displays.

## Rejected changes

The server checks every change again. It rejects, for example, an edit of a task that someone else has edited since you last synchronized. Your copy then follows the server, and `agentmesh sync status` shows what was rejected and why. Make the change again if it is still needed, and run `agentmesh sync dismiss`.

## Your token

It is stored in `.agentmesh/credentials.json` in your home directory, or in the directory that `AGENTMESH_HOME` names. It is not encrypted. On macOS and Linux only you can read the file. On Windows it has the permissions of the directory it is in, so do not point `AGENTMESH_HOME` at a shared one. The token is sent only to the server you entered it for, and only over HTTPS, except to your own machine. For a certificate from a private authority, set `NODE_EXTRA_CA_CERTS`.

> **Agents that can run commands can read this file** and act as you on the server, including completing tasks if you are a maintainer. Use a token of a user who is only a contributor for such agents if that matters.

`agentmesh logout` removes the token here. To make it useless everywhere, [revoke it](../api/server.md#users-and-tokens).
