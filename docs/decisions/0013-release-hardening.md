# 0013: Release hardening

**Status:** accepted, 2026-12-29

## Decisions

- **The end-to-end scenarios run against installed packages**, not the source. This also tests what is easily forgotten in a package: files, dependencies, types and the migrations' location.
- **Upgrades are tested with data that an older version wrote**, and the local database is saved before each one. There is no way to downgrade tables, because such code is rarely tested and can lose data. The copy is safer.
- **Git gets a workspace's records from the main repository.** A workspace's `.git` file belongs to its agent. Trusting it would let the agent choose settings that run commands on the reviewer's machine.
- **What Git ignores is still someone's file.** Merging and rolling back refuse to overwrite ignored files, although Git itself would.
- **A server is not trusted with local history.** Events from it are always marked as remote, and only types that a server can decide are accepted.
- **Requests are limited before their token is checked**, so that guessing tokens is limited too.
- **Publishing needs a person twice:** to push a tag, and to approve the uploaded packages with two-factor authentication. No npm token is stored. All packages have the same version, because they are tested together.
- **Speed is measured, not tested.** The [results](../benchmarks.md) depend on the computer, so a slow one does not fail the build.

## Differences from the specification

- The specification asks for an audit. It was made by AI agents that had not written the code, and the fixes have tests that fail on the code before them. This does not replace a review by an independent person.

## Limits

- Checks ran without a sandbox in this release. [Decision 0015](0015-sandboxed-checks.md) added one.
- There are no limits for each user of a server, and no command that revokes all tokens at once.
- Version 0.6.0 was uploaded by hand. The release workflow uploaded a new version for the first time with 0.7.0.
- Nobody had used AgentMesh for a real project in this release. Since then, it has been used for three small changes to this repository, which are part of 0.7.0.
