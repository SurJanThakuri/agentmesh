# Contributing

Read the [specification](docs/AGENTMESH_SPEC.md) first; it is the source of truth for scope. Work one milestone at a time, and record any deviation in [docs/decisions](docs/decisions).

## Commands

Use Yarn 4 through Corepack. Do not use npm: it ignores `yarn.lock`.

| Command              | Purpose                                                                       |
| -------------------- | ----------------------------------------------------------------------------- |
| `yarn check`         | Everything CI runs                                                            |
| `yarn test`          | Tests once (`yarn test:watch` to watch)                                       |
| `yarn typecheck`     | Type-check all packages, tests and TypeScript config                          |
| `yarn lint`          | ESLint, including package boundaries                                          |
| `yarn format`        | Apply Prettier                                                                |
| `yarn build`         | Build every package in parallel                                               |
| `yarn test:packages` | Install the built packages elsewhere, and test them there. Needs `yarn build` |
| `yarn bench`         | Measure the built packages. Needs `yarn build`                                |

Other tests and type checking read package source directly, so neither needs a build first.

## Coding standards

- **Package boundaries.** `core` never imports infrastructure. Define an interface (a port) in `core` and implement it elsewhere. ESLint enforces this; see the [architecture overview](docs/architecture/overview.md).
- **Exports.** Each package has one public entry, `src/index.ts`, with explicit named exports. No default exports or deep imports.
- **Imports.** ESM only. Relative imports end in `.js`, even from `.ts` files.
- **Naming.** Files are `kebab-case.ts`, types `PascalCase`, values `camelCase`, Zod schemas `somethingSchema`, and error codes `UPPER_SNAKE_CASE`.
- **Validation.** Parse external input and configuration with Zod where it enters the system. Trust the types after that.
- **Errors.** Throw an `AgentMeshError` subclass with a stable `code` for expected failures, and keep the original error as `cause`. Callers check `code`, never `message`. Let programming errors surface unchanged.
- **Processes.** Pass argument arrays to `spawn`. Never build shell strings from input.
- **User data.** Never discard uncommitted work or remove a dirty worktree without explicit approval.

## Tests

Put tests in `packages/<name>/test/**/*.test.ts` and import the package by name, so they exercise its public API. Tests that combine packages go in `tests/integration`. Use real SQLite files and real Git repositories in temporary directories rather than mocks. The server's tests start a private PostgreSQL server. They look for an installed version; set `AGENTMESH_TEST_POSTGRES_BIN` to the directory of `initdb` if yours is elsewhere. Close every handle: Windows will not delete open files.

## Changing the database

Edit `packages/storage/src/schema.ts`, run `yarn workspace @agentmesh-dev/storage db:generate --name <change>`, and review the SQL. Add `STRICT` to new tables by hand. For the server, edit `apps/server/src/database/schema.ts` and use `@agentmesh-dev/server` instead; add triggers by hand. Never edit a migration that has been released.

Upgrades are tested with real data from an older version: `packages/storage/test/fixtures/version-5.sql` for SQLite, and a test in `apps/server/test/program.test.ts` for PostgreSQL. When a release changes the tables, add the data of the version before it.

## Adding a package

Add one only when the current milestone needs it. Copy the manifest shape of an existing package, then add its allowed dependencies to `eslint.config.js` and the architecture overview.
