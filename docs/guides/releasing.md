# Releasing

For maintainers. Nothing has been released yet, and **the release workflow has never run**.

## Before the first release

1. Choose a license. Add a `LICENSE` file to every package, and `"license"` to every `package.json`.
2. Create or join the `@agentmesh` organization on npm, or rename the packages if it is not available.
3. In GitHub, create an environment named `npm`, and restrict it to tags that start with `v`.
4. On npm, add this repository, `release.yml` and the environment `npm` as a [trusted publisher](https://docs.npmjs.com/trusted-publishers) for each package. We have not confirmed that npm allows this for a package that does not exist yet. If it does not, publish the first version by hand.
5. Remove `"private": true` from every package. Until then, Yarn refuses to publish them.

## Each release

1. Set the same version in every package. `yarn workspaces foreach --all --exclude agentmesh version <version>` does this.
2. If the release changes the tables, check that a [fixture of the version before it](../../CONTRIBUTING.md#changing-the-database) exists.
3. Give the "Unreleased" section of the changelog the version as its name.
4. Run `yarn release:check v<version>` and `yarn check`, and merge the result.
5. Tag that commit `v<version>`, and push the tag.

The workflow repeats all checks on every supported system, and then uploads the packages. They are only [staged](https://docs.npmjs.com/staged-publishing): a maintainer must approve each one, with two-factor authentication, before anyone can install it. Use `yarn npm stage list` and `yarn npm stage approve`. Approve packages in the order in which they depend on each other: `protocol`, `core`, `adapters`, `git`, `storage`, `sdk`, `mcp`, `cli`, `server`.

If the workflow fails halfway, run it again. Versions that are already uploaded are skipped. A published version can never be replaced, so fix a mistake with a new version.

## What a version promises

From 1.0 on, these change incompatibly only in a new major version:

- the command's arguments, exit codes, `--json` output and error codes
- what the [SDK reference](../api/sdk.md) describes
- the MCP tools' names and inputs
- the HTTP API below `/api/v1`
- `.agentmesh/config.json`

Every version can open the databases of all earlier releases. Other packages, texts of messages, database tables and event contents that are not documented can change at any time. Before 1.0 nothing is promised, except that databases can be upgraded.
