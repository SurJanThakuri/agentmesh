# 0003: Errors, identifiers and time

**Status:** accepted, 2026-12-28

## Decisions

- **Expected failures throw `AgentMeshError` subclasses with a stable string `code`.** The CLI, SDK and MCP can map codes to exit codes and responses. Each package owns its own union of codes.
- **UUIDs are lowercase.** SQLite compares text case-sensitively, so two spellings of one ID would not match.
- **Timestamps are UTC with exactly three fractional digits**, as produced by `toISOString()`. Text order then equals time order.
- **Time and ID generation are injected** through the `Clock` and `IdGenerator` ports, keeping domain tests deterministic.

## Consequences

Input from other systems with different UUID casing or timestamp precision is rejected and must be normalized first. Timestamps are not used to order events; M1 adds a sequence number for that.
