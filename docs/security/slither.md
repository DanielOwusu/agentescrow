# Slither report

Command: `slither . --filter-paths "vendor|test|script" --exclude-dependencies` (from `contracts/`). Slither via `uv tool install slither-analyzer`. Run 2026-12-11.

| Impact | Detector | Location | Triage |
|---|---|---|---|
| Low | reentrancy-events | `CeloTrustHook._score`: `FeedbackWritten`/`FeedbackFailed` emitted after `giveFeedback` | Accepted. The event reports the try/catch result, so it must come after the call. The callee is an immutable, trusted registry, and the whole path runs inside the core's `nonReentrant` guard. `JobOutcome` is emitted **before** the call. |
| Low | timestamp | `SignedVerdictEvaluator.submitVerdict`: `block.timestamp > deadline` | Accepted. Deadline granularity is minutes to hours, and validator timestamp drift is irrelevant at that scale. |

High: 0. Medium: 0. The vendored ERC-8183 core is excluded: it is unmodified upstream code (see the upstream repo for its own review status).
