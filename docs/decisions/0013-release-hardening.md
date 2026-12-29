# 0013: Release hardening

**Status:** proposed

## Decisions

- **The end-to-end scenarios run against installed packages**, not the source. This also tests what is easily forgotten in a package: files, dependencies, types and the migrations' location.
- **Upgrades are tested with data that an older version wrote**, and the local database is saved before each one. There is no way to downgrade tables, because such code is rarely tested and can lose data. The copy is safer.
- **Git gets a workspace's records from the main repository.** A workspace's `.git` file belongs to its agent. Trusting it would let the agent choose settings that run commands on the reviewer's machine.
- **What Git ignores is still someone's file.** Merging and rolling back refuse to overwrite ignored files, although Git itself would.
- **A server is not trusted with local history.** Events from it are always marked as remote, and only types that a server can decide are accepted.
- **Requests are limited before their token is checked**, so that guessing tokens is limited too.
- **Publishing needs a person twice:** to push a tag, and to approve the uploaded packages with two-factor authentication. No npm token is stored. All packages have the same version, because they are tested together.
- **`"private": true` stays until someone decides to publish.** The license and npm names are still open.
- **Speed is measured, not tested.** The [results](../benchmarks.md) depend on the computer, so a slow one does not fail the build.

## Differences from the specification

- The specification asks for an audit. It was made by AI agents that had not written the code, and the fixes have tests that fail on the code before them. This does not replace a review by an independent person.

## Limits

- Checks still run without a sandbox. That needs a container or another user account, and should come before AgentMesh is recommended for untrusted agents.
- There are no limits for each user of a server, and no command that revokes all tokens at once.
- The release workflow has never run, because nothing is published.
- Nobody has used AgentMesh for a real project yet.
