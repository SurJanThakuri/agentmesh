# Releasing

For maintainers. Version 0.6.0 was uploaded by hand, because npm trusts a workflow only for packages that exist. The release workflow has run once, for that version, and skipped every package because npm already had it. **It has not uploaded a new version yet.**

You need an npm account with two-factor authentication that belongs to the `agentmesh-dev` organization.

## Let npm trust the workflow

Do this once, shortly before the next release: npm removes the trust if it is not used within two days.

In the settings of each package on npm, add a [trusted publisher](https://docs.npmjs.com/trusted-publishers): this repository, `release.yml` and the environment `npm`. Allow only staged publishing. In GitHub, that environment exists already, and accepts only tags that start with `v`.

## Each release

1. Set the same version in every package. `yarn workspaces foreach --all --exclude agentmesh version <version>` does this.
2. If the release changes the tables, check that a [fixture of the version before it](../../CONTRIBUTING.md#changing-the-database) exists.
3. Add a section named after the version to the changelog.
4. Run `yarn release:check v<version>` and `yarn check`, and merge the result through a pull request.
5. Tag the merged commit `v<version>`, and push the tag.

The workflow repeats all checks on every supported system, and then uploads the packages. They are only [staged](https://docs.npmjs.com/staged-publishing): nobody can install them until a maintainer approves them.

If the workflow fails halfway, run it again. Versions that npm already has are skipped. A published version can never be replaced, so fix a mistake with a new version.

## Approve the packages

```sh
yarn npm login --web-login
yarn npm stage list
yarn npm stage approve <id>   # once for each package
yarn npm logout
```

- Approve them in the order in which they depend on each other: `protocol`, `core`, `adapters`, `git`, `storage`, `sdk`, `mcp`, `cli`, `server`.
- npm reviews new uploads automatically. If it says that the review has not finished, wait a few minutes and repeat the same command before you go on.
- If Windows opens the File Explorer instead of a browser, answer `n` when asked to open the browser, and open the printed link yourself.
- Log out afterwards. The login is stored in your home directory, where programs that run as you can read it.

Then install the new version in an empty directory, and try it. npm can take a few minutes to show it.

## If the workflow cannot upload

Upload from a fresh clone of the tagged commit, after `yarn npm login --web-login`:

```sh
yarn install --immutable
yarn release:check v<version>
yarn build
yarn workspaces foreach --all --topological --no-private npm publish --staged --access public --tolerate-republish
```

Do this only if CI has passed for that commit. Then approve the packages as above.

## What a version promises

From 1.0 on, these change incompatibly only in a new major version:

- the command's arguments, exit codes, `--json` output and error codes
- what the [SDK reference](../api/sdk.md) describes
- the MCP tools' names and inputs
- the HTTP API below `/api/v1`
- `.agentmesh/config.json`

Every version can open the databases of all earlier releases. Other packages, texts of messages, database tables and event contents that are not documented can change at any time. Before 1.0 nothing is promised, except that databases can be upgraded.
