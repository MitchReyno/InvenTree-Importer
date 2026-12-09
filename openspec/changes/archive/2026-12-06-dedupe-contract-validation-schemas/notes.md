# Implementation notes

Contract validators compile from deduplicated schemas, delivered through PR-A. The diagnosed compile-in-transaction timeouts did not recur in the recorded PG runs; the open items below are addressed by `harden-validation-follow-ups`.

## Changes to the plan

- **2026-12-03T23:56+11:00, planning:** The requested approach was to precompile validators with ajv standalone. Generated code measured 79 MB for all contracts (8 MB even deduplicated), so the change deduplicates sub-schemas at runtime instead. The proposal records the comparison.

## Unexpected challenges

- **2026-12-04T02:10+11:00, review round 1:** A referenced schema compiled as its own function stops at its first error inside `anyOf`, where the inlined copy keeps reporting, so issue lists from the shared validators were shorter in 72 contracts. Placing no reference beneath composite keywords fixed that but kept almost none of the speed-up, so `validationIssues` now takes its list from an inlined validator on rejection. The review also found that a failed registration poisoned later calls, and that the rewrite relied on unchecked schema assumptions; the design records the fixes.
- **2026-12-04T00:20+11:00, task 1:** TypeBox `Value.Create` builds a value for only 65 of the 296 contracts, because it cannot invent strings for patterns or arrays with unique items. The differential test builds its own samples instead, choosing pattern strings from a pool of realistic candidates checked against each pattern.

## Decisions made during implementation

- **2026-12-04T05:30+11:00, review rounds 7–8:** The shared form is treated as an optimisation of the original schemas. A contract whose shared form fails to register or compile, and every contract when the rewrite itself fails, uses its original schema, so one faulty fragment cannot block unrelated contracts. Ajv itself keeps a schema that failed its meta-schema check, so a second compile of that contract succeeds; that is unchanged from before, and was observed only for that kind of failure.
- **2026-12-04T03:40+11:00, review round 4:** Applicator branches are never shared, because strict mode reads a branch with every `required` in its value's scope, which a per-branch check cannot see across `allOf` siblings. Validating every contract for the first time then takes about 2.3 s rather than 1.4 s, still about a fifth of the 10.9 s baseline; `ProcessingInputV7` takes about 0.5 s rather than 2.4 s. Tracking the scope of each `required` was rejected as more complex than the gain.
- **2026-12-04T00:20+11:00, task 1.3:** Shared schemas are numbered in discovery order rather than named by a SHA-256 of their content, because `node:crypto` is unavailable in the browser bundle and numbering cannot collide. The design's identity decision was updated.
- **2026-12-04T00:55+11:00, task 2:** The rewrite runs once, on a process's first validation, so that first call pays about 240 ms. A process whose first contract is small gets that call about 120 ms slower (`SessionStageProposeArgs` 136 → 258 ms), while large first compiles fall from seconds to well under half a second. Rewriting at import was rejected: it would put that cost on every process, including servers that must answer their health check quickly.

- **2026-12-04T06:20+11:00, task 2.4:** The one-off rewrite cost rose during review. A process whose first validation is a small contract pays it on that call; this keeps the trade-off the task 2 entry accepted, and validation stays lazy. The PR description has the figures.
- **2026-12-04T08:10+11:00, PR-A:** The contracts job on CI lost its runner while `tests/validation-schemas.test.ts` ran; the cause of the shutdown is not confirmed. Locally the test's peak memory was several times higher with V8's optimizing compilers enabled, so the contracts test script now runs Node with `--max-opt=1`. The PR description has the measurements.

## Open items

All of these are addressed by [`harden-validation-follow-ups`](../2026-12-06-harden-validation-follow-ups/proposal.md).

- **2026-12-04T06:20+11:00, PR-A:** The rewrite serialises with `JSON.stringify` in each pass: eligibility screening serialises each contract that passes the plain-JSON check, and the counting and rewrite passes serialise every schema object they visit, so nested content is serialised again at each enclosing level. Caching those strings and the plain-JSON check by object identity, since TypeBox reuses objects across contracts, would keep the serialised string as the key and could cut much of the 300 ms. The saving is not measured and the change is not made here.
- **2026-12-04T06:20+11:00, task 3.2:** `media-executor.test.ts` "lost attachment ACK stays unknown until explicit hash-and-destination verification, never replacement" failed once in the final full tier during setup: the uploaded evidence version was still `queued`, not `ready`, before the test injects the lost ACK. It failed the same way in two full-tier runs before this change, so it is an existing intermittent media-preparation failure, not yet tracked.

- **2026-12-04T08:10+11:00, PR-A:** Whether a long-running process that validates the largest contracts often also spends large amounts of memory in V8's optimizing compilers was not measured. Production uses the smaller shared forms where it can.

- **2026-12-03T23:56+11:00, investigation:** Under load, one synthetic identity publish was refused with `validation_failed` because it cited no observation set. The synthetic lead only cites the set when the lot already has an `observation_set_version`. That is a separate timing issue in the synthetic agent or its reads; it is outside this change and not yet tracked.
- **2026-12-04T01:40+11:00, task 3.2:** `header-work.test.ts` "rotated target context fences cached connection observations" fails every time on the test server: the first connection read reports `unknown`, not `reachable`. It fails identically with this change reverted, so it is an existing failure on `interactive-app`, not yet tracked.

## Archive

2026-12-06T19:15+1100 — Archived; the change has no delta specs. Merged as #314. The three delivery checkboxes are now checked from #314: review round 76 (Codex GPT-6.2 Sol, read-only) found nothing new at `57e1f374`, the PR head; the PR was opened against `interactive-app` with its measurements in the description (Results, Validation, CI memory and Evidence sections); and its checks on that head passed (Changed paths, Frontend tests, Intake contracts and HTTP tests, TypeScript lint and Markdown lint; the path-gated Backend, workflow-sync, PostgreSQL and Backend lint jobs were skipped).
