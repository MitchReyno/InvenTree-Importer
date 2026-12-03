# Implementation and delivery tasks

## Plan context

- [Proposal](proposal.md): the problem, measured evidence and reuse assessment. The recommendation is runtime deduplication; precompiling was rejected on size.
- [Design assessment](design.md): the helper, the schema-position walk, compile-time registration and the verification strategy.
- Specs: skipped (`skip_specs: true`). The change preserves behaviour.
- Change name: `dedupe-contract-validation-schemas`. Linked BI items: None.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its work. Stage the `tasks.md` update in the same commit. Review, publication, CI and merge actions stay pending until they actually happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Rewrite helper and equivalence test | Behaviour-preserving implementation, test-first | None | Design: "Deduplicate at runtime"; verification rows 1–3 |
| 2. Compile validators from the rewritten schemas | Implementation | Task 1 | Design: goals; verification rows 1, 4 and 5 |
| 3. Confirm the flaky PG tests and document | Verification and documentation | Task 2 | Proposal: problem; verification row 6 |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Contract validators compile from deduplicated schemas, with proof of equivalence and the flaky-test re-measurement | Tasks 1–3 | One small module change and its tests; reviewers need the equivalence proof alongside the change | None | Base `interactive-app`; branch `perf/dedupe-contract-validation-schemas`; subject `perf(dedupe-contract-validation-schemas): compile contract validators from shared sub-schemas` | Contracts, intake fast and frontend tests; typechecks; readability lint; Prettier; PG tier results on the test server in the PR; independent review clean at the exact head; CI green |

## 1. Rewrite helper and equivalence test

- PR delivery: PR-A.
- Outcome: a pure, tested `sharedValidationSchemas` that turns the registered schemas into deduplicated ones plus their shared sub-schemas, and a differential test that proves validators built from them behave exactly like the inlined ones.
- Scope and approach: new `contracts/src/validation-schemas.ts` and `contracts/tests/validation-schemas.test.ts`, following the design's schema-position walk and content-derived `$id`. The test builds both kinds of validator itself; `index.ts` is unchanged in this task.
- Prerequisites: None.
- Acceptance: design, "Deduplicate at runtime", "Keep the identity derived, not declared", and verification rows 1–3.
- TDD approach: write the unit cases and the differential test against a stub that returns the schemas unchanged with no shared schemas. The differential test passes trivially; the "repeated sub-schemas are replaced" case must fail (RED). Implement the helper until both pass (GREEN). Then a negative control that also replaces `const` values must make the differential or unit tests fail.
- Verification: `pnpm --filter @invimport/contracts test`, contracts typecheck, Prettier.
- Risks and decisions: generated samples miss some union branches; fixtures supplement them (design risks).

- [ ] 1.1 Confirm the only compile site is `validatorFor` in `contracts/src/index.ts`, and check how existing contract tests load fixtures and build values.
- [ ] 1.2 RED: add the tests against a pass-through stub and confirm the replacement case fails for the intended reason.
  - [ ] 1.2.1 Unit cases: data keywords (`enum`, `const`, `required`, a `properties` map) are never replaced; repeated sub-schemas of at least 200 bytes become `$ref`s; smaller ones stay inline; shared schemas reference each other; ids are stable across calls.
  - [ ] 1.2.2 Differential test over every registered contract: `Value.Create` samples, mutations (required property removed, unknown property added, wrong-type replacements) and the repository's contract fixtures, comparing the result and the first error's `instancePath`, `keyword` and `params`.
- [ ] 1.3 GREEN: implement `sharedValidationSchemas`, including the `contract_schema_id_collision` refusal, and make the tests pass.
- [ ] 1.4 Negative control: temporarily treat `const` as a schema position, confirm a test fails, and restore the file from a backup copy.
- [ ] 1.5 Run the contracts tests, typecheck and Prettier; record the results.

## 2. Compile validators from the rewritten schemas

- PR delivery: PR-A.
- Outcome: `validate` and `validationIssues` compile from the deduplicated schemas, rewritten once per process on first use, with the public API and `schemas` export unchanged.
- Scope and approach: `contracts/src/index.ts` `validatorFor`. On the first compile, run `sharedValidationSchemas(schemas)`, register the shared schemas with `ajv.addSchema` and keep the rewritten schemas. Every compile uses the rewritten contract. Nothing is computed at import.
- Prerequisites: Task 1.
- Acceptance: design goals; verification rows 1, 4 and 5.
- TDD approach: characterisation by the existing suites. Behaviour must not change, so the existing contract, intake and frontend tests plus Task 1's differential test are the regression net. A timing assertion would be flaky, so speed is shown by measurement rather than a test.
- Verification: `pnpm --filter @invimport/contracts test`, `pnpm test:intake`, `pnpm --filter @invimport/frontend test`, `pnpm typecheck:intake`, the frontend typecheck, `pnpm lint:readability`, `pnpm format:check` (excluding files that already fail on `interactive-app`). Re-measure first-compile and compile-all times in a fresh process, before and after.
- Risks and decisions: None beyond the design.

- [ ] 2.1 Record the baseline: first-compile times for `SessionEnvelope`, `SessionStageProposeArgs` and `ProcessingInputV7`, and compile-all, in a fresh process.
- [ ] 2.2 Change `validatorFor` to register the shared schemas once and compile the rewritten contract; keep the lazy cache and the comment on import cost current.
- [ ] 2.3 Run the contracts, intake fast and frontend suites, the typechecks, readability lint and Prettier; record the results.
- [ ] 2.4 Re-measure the same compile times and record before and after for the PR.

## 3. Confirm the flaky PG tests and document

- PR delivery: PR-A.
- Outcome: evidence that the compile-in-transaction failures are gone from the PG tier, the README describes how validators are built, and notes record what was found.
- Scope and approach: rerun the five affected PG files under load on the test server, then the full PG tier, and compare `tool_failed`/`agent_unknown` failures with the pre-change runs. Update `contracts/README.md` and write `notes.md`.
- Prerequisites: Task 2.
- Acceptance: proposal problem statement; verification row 6.
- TDD approach: not test-first. This task measures an end-to-end effect of Task 2, and the PG tier is the regression evidence.
- Verification: `pnpm db:intake test` with the decoder and probe images; a targeted run of the five files at concurrency 4.
- Risks and decisions: the tier has other flakiness, such as the `validation_failed` identity refusal. Record any remaining failures with their causes rather than claiming the tier is clean.

- [ ] 3.1 Run the five affected PG files together at concurrency 4 on the test server, and count failures by cause.
- [ ] 3.2 Run the full PG tier and compare its failures with the pre-change baseline.
- [ ] 3.3 Update `contracts/README.md` with how validators are compiled and why.
- [ ] 3.4 Write `notes.md`: the switch from precompiling to deduplicating, the measured results, and any remaining flakiness with its cause.

## Delivery evidence and lifecycle follow-up

- [ ] Independent read-only review of the exact PR-A head, repeated until a round finds nothing new.
- [ ] PR-A published against `interactive-app` with evidence in the description.
- [ ] CI green and PR-A merged.

There are no indexed BI items to update. Synchronising or archiving the change happens only when authorized, after merge.
