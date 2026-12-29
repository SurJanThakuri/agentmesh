# Releasing

For maintainers. **The release workflow has never run.**

## The first release

npm can recognize the release workflow only for packages that exist, so a maintainer uploads the first version. You need an npm account with two-factor authentication.

1. On npm, create the free organization `agentmesh-dev`.
2. Make the GitHub repository public. Everything in its history then becomes visible, including the names and email addresses in commits.
3. In a clean checkout of the commit to release:

   ```sh
   yarn install --immutable
   yarn release:check v0.6.0
   yarn check
   yarn npm login
   yarn workspaces foreach --all --topological --no-private npm publish --staged --access public --tolerate-republish
   ```

   Until they are approved, npm shows only an empty version `0.0.0-stage` of each package.

4. Approve them as described below, and try `npm install --global @agentmesh-dev/cli` on another computer.
5. In GitHub, create an environment named `npm`, and restrict it to tags that start with `v`.
6. In the settings of each package on npm, add a [trusted publisher](https://docs.npmjs.com/trusted-publishers): this repository, `release.yml` and the environment `npm`. Allow only staged publishing. npm removes it if it is not used within two days, so do this shortly before the next release, or add it again.
7. Tag the released commit `v0.6.0`, and push the tag. The workflow skips versions that npm already has.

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
