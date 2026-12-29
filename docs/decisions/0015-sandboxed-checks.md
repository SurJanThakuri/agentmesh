# 0015: Sandboxed checks

**Status:** accepted, 2026-12-29

## Decisions

- **Checks can run in a Docker container** that is new for each validation. Docker is the only isolation that works the same on Windows, macOS and Linux, and many developers have it.
- **It is a setting, not the default.** Only the user knows which image has the right tools, and AgentMesh must work without Docker. Validation says each time whether the checks are sandboxed.
- **It fails instead of falling back.** If the setting is there but Docker is not, nothing runs.
- **Files are copied, not shared.** A shared directory would let checks write to the computer, and is slow and has different permissions on Windows and macOS. The user's Git hooks do not run either.
- **The copy contains exactly the committed files.** `git archive` normally obeys `.gitattributes`, with which an agent could leave a failing test out of the checks. AgentMesh overrides these attributes.
- **There is no network unless the user allows it**, because it also reaches services on the computer.
- **All checks of a validation share one container**, so that the first can install what the others need. The code is the same in all of them, so separating them would protect nothing.
- **The container has no capabilities, cannot gain any, and has limits for memory and processes.** It ends by itself if AgentMesh stops before removing it.

## Limits

- A container shares the kernel of its host. A flaw there could let code escape. On Windows and macOS, Docker's virtual machine is a further barrier.
- Processor time and disk space are not limited, except by the time limit of the checks.
- The image is trusted, and its name can point to a newer version later. A name with a digest cannot.
- Agents themselves are still not sandboxed.
- Tested with Docker only, not with Podman. On Windows and macOS, CI does not test it, because its machines have no Linux containers.
