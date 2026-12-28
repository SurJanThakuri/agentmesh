# 0002: Package boundaries

**Status:** accepted, 2026-12-28

## Context

The specification requires a domain core free of infrastructure and warns against empty packages.

## Decisions

- **Start with `protocol`, `core` and `storage`.** Each has working, tested code. Other packages wait for the milestone that needs them.
- **`protocol` is the leaf, and `core` depends on it.** Entity types can then be inferred from one set of Zod schemas instead of being declared twice. This makes Zod an indirect dependency of `core`, which the specification allows.
- **Repository interfaces will live in `core`.** `storage` implements them.
- **ESLint enforces the direction**, so a violation fails CI.
- **`storage` opens SQLite in M0.** This is slightly ahead of M1, but it proves the native driver installs and runs on every CI platform, and avoids an empty package.

## Consequences

`openDatabase` currently exposes the `better-sqlite3` connection type. M1 must hide it behind the repository interfaces before any other package uses `storage`.

**Update, M1:** done. `storage` now exports only `openStorage` and its errors.
