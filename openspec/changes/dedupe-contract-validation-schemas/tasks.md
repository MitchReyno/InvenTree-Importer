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
| 1. Rewrite helper and equivalence test | Behaviour-preserving implementation, test-first | None | Design: "Deduplicate at runtime"; verification rows "The rewrite loses nothing", "The corpus reaches the registry's shapes", "Mutations near each sample", "Leaf edits at every depth", "The corpus is not all rejections", "Generator support for unused forms", "The rewrite only touches what it may" and "The tests tell plausible implementations apart" |
| 2. Compile validators from the rewritten schemas | Implementation | Task 1 | Design: goals; verification rows "Accept/reject results are unchanged", "Issue lists are unchanged", "A failed registration falls back", "A contract reaching no shared schema compiles once", "The contracts behind the flaky tests use their shared form", "A failed rewrite falls back", "A left-out contract validates apart", "The production tests tell plausible integrations apart", "No caller regresses" and "Compile speed" |
| 3. Confirm the flaky PG tests and document | Verification and documentation | Task 2 | Proposal: problem; verification row "The diagnosed timeouts do not recur in the recorded PG runs" |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Contract validators compile from deduplicated schemas, with checks of accept/reject agreement over the test corpus and of ordered issue lists for nine selected contracts and the flaky-test re-measurement | Tasks 1–3 | One small module change and its tests; reviewers need the equivalence checks alongside the change | None | Base `interactive-app`; branch `perf/dedupe-contract-validation-schemas`; subject `perf(dedupe-contract-validation-schemas): compile contract validators from shared sub-schemas` | Contracts, intake fast and frontend tests; typechecks; readability lint; Prettier; PG tier results on the test server in the PR; independent review clean at the exact head; CI green |

## 1. Rewrite helper and equivalence test

- PR delivery: PR-A.
- Outcome: a pure, tested `sharedValidationSchemas` that turns the registered schemas into deduplicated ones plus their shared sub-schemas, and a differential test that checks validators built from them accept and reject as the inlined ones do over its corpus, and give the same ordered issue lists for nine selected contracts.
- Scope and approach: new `contracts/src/validation-schemas.ts` and `contracts/tests/validation-schemas.test.ts`, following the design's schema-position walk and numbered `$id`s. The test builds both kinds of validator itself; `index.ts` is unchanged in this task.
- Prerequisites: None.
- Acceptance: design, "Deduplicate at runtime", "[Number shared schemas in discovery order](design.md#number-shared-schemas-in-discovery-order)", and verification rows "The rewrite loses nothing", "The corpus reaches the registry's shapes", "Mutations near each sample", "Leaf edits at every depth", "The corpus is not all rejections", "Generator support for unused forms", "The rewrite only touches what it may" and "The tests tell plausible implementations apart".
- TDD approach: write the unit cases and the differential test against a stub that returns the schemas unchanged with no shared schemas. The differential test passes trivially; the "repeated sub-schemas are replaced" case must fail (RED). Implement the helper until both pass (GREEN). Then a negative control that also replaces `const` values must make the differential or unit tests fail.
- Verification: `pnpm --filter @invimport/contracts test`, contracts typecheck, Prettier.
- Risks and decisions: generated samples miss some union branches; fixtures supplement them (design risks).

- [x] 1.1 Confirm the only compile site is `validatorFor` in `contracts/src/index.ts`, and check how existing contract tests load fixtures and build values.
- [x] 1.2 RED: add the tests against a pass-through stub and confirm the replacement case fails for the intended reason.
  - [x] 1.2.1 Unit cases: data keywords (`enum`, `const`, `required`, a `properties` map) are never replaced; repeated sub-schemas of at least 200 UTF-16 code units when serialised become `$ref`s; smaller ones stay inline; shared schemas reference each other; ids are numbered deterministically.
  - [x] 1.2.2 Differential test over every registered contract: samples built by the test targeting each discovered union branch, nested ones included (not asserted to match it), one-field mutations (nulled, removed, unknown key added, string replaced by realistic and boundary values including an `int64` overflow) and the repository fixture, compared against independently compiled inlined validators through the rewritten form wherever the rewrite returns one.
- [x] 1.3 GREEN: implement `sharedValidationSchemas`, numbering shared schemas in discovery order, and make the tests pass.
- [x] 1.4 Negative control: temporarily treat `const` as a schema position, confirm a test fails, and restore the file from a backup copy.
- [x] 1.5 Run the contracts tests, typecheck and Prettier; record the results.
- [x] 1.6 Cover the review findings: strict-mode contexts (untyped fragments, `anyOf` and `allOf` branches, `dependentSchemas`, and `propertyNames`) and `items` under `uniqueItems` stay inline and still compile; contracts with a nested `$schema` are left out; numbers are mutated to boundary values; contracts whose data is not plain JSON (array holes, cycles, accessors and `toJSON` included) are left out, and arrays are grown past common item limits; `LiveSubscribe` size limits are checked; contracts with their own ids or unserialisable values are left out; duplicated array items are mutated; a contract with resource-relative keywords is left whole, a type-dependent fragment stays inline, and a negative control for dropping `format` fails.

## 2. Compile validators from the rewritten schemas

- PR delivery: PR-A.
- Outcome: `validate` and `validationIssues` compile from the deduplicated schemas, rewritten once per process on first use, with the public API and `schemas` export unchanged.
- Scope and approach: `contracts/src/index.ts`. On the first compile, run `sharedValidationSchemas(schemas)`, keep an ajv instance for the shared form; each contract registers the shared schemas it reaches and compiles its rewritten schema, falling back to its original schema if either fails, and a failed rewrite disables the shared form. `validate` compiles from the rewritten schemas; `validationIssues` runs that validator and, on rejection only, takes its issues from a lazily compiled inlined validator. Nothing is computed at import.
- Prerequisites: Task 1.
- Acceptance: design goals; verification rows "Accept/reject results are unchanged", "Issue lists are unchanged", "A failed registration falls back", "A contract reaching no shared schema compiles once", "The contracts behind the flaky tests use their shared form", "A failed rewrite falls back", "A left-out contract validates apart", "The production tests tell plausible integrations apart", "No caller regresses" and "Compile speed".
- TDD approach: characterisation by the existing suites. Behaviour must not change, so the existing contract, intake and frontend tests plus Task 1's differential test are the regression net. A timing assertion would be flaky, so speed is shown by measurement rather than a test.
- Verification: `pnpm --filter @invimport/contracts test`, `pnpm test:intake`, `pnpm --filter @invimport/frontend test`, `pnpm typecheck:intake`, the frontend typecheck, `pnpm lint:readability`, `pnpm format:check` (excluding files that already fail on `interactive-app`). Re-measure first-compile and compile-all times in a fresh process, before and after.
- Risks and decisions: None beyond the design.

- [x] 2.1 Record the baseline: first-compile times for `SessionEnvelope`, `SessionStageProposeArgs` and `ProcessingInputV7`, and compile-all, in a fresh process.
- [x] 2.2 Register each contract's reachable shared schemas and fall back to its original schema on failure, compile `validate` from the rewritten schemas, and take `validationIssues` lists from inlined validators on rejection; keep the lazy caches and the comment on import cost current.
- [x] 2.3 Run the contracts, intake fast and frontend suites, the typechecks, readability lint and Prettier; record the results.
- [x] 2.4 Re-measure the same compile times and record before and after for the PR.
- [x] 2.5 Extend the differential test to production: `validate` agrees with the inlined validator for every contract, and `validationIssues` returns the same ordered issues for nine selected contracts.
- [x] 2.6 Cover the production review findings: a failed rewrite falls back to the original schemas (`tests/validation-rewrite-failure.test.ts`), a left-out contract validates apart (`tests/validation-left-out.test.ts`), a later contract can retry a registration failure that occurs before ajv stores the schema (`tests/validation-retry.test.ts`), and negative controls for taking issues from shared validators and for marking a failed registration as registered each fail.
- [x] 2.7 Add `--max-opt=1` to the contracts test command in `contracts/package.json` after the CI runner shut down while `tests/validation-schemas.test.ts` was running, then rerun the contracts suite.

## 3. Confirm the flaky PG tests and document

- PR delivery: PR-A.
- Outcome: evidence that the diagnosed timeouts do not recur in the recorded PG runs, the README describes how validators are built, and notes record what was found.
- Scope and approach: rerun the five affected PG files under load on the test server, then the full PG tier, and compare `tool_failed`/`agent_unknown` failures with the pre-change runs. Update `contracts/README.md` and write `notes.md`.
- Prerequisites: Task 2.
- Acceptance: proposal problem statement; verification row "The diagnosed timeouts do not recur in the recorded PG runs".
- TDD approach: not test-first. This task measures an end-to-end effect of Task 2, and the PG tier is the regression evidence.
- Verification: `pnpm db:intake test` with the decoder and probe images; a targeted run of the five files at concurrency 4.
- Risks and decisions: the tier has other flakiness, such as the `validation_failed` identity refusal. Record any remaining failures with their causes rather than claiming the tier is clean.

- [x] 3.1 Run the five affected PG files together at concurrency 4 on the test server, and count failures by cause.
- [x] 3.2 Run the full PG tier and compare its failures with the pre-change baseline.
- [x] 3.3 Update `contracts/README.md` with how validators are compiled and why.
- [x] 3.4 Write `notes.md`: the switch from precompiling to deduplicating, the decisions behind the measured trade-offs, and any remaining flakiness, its observed failure mode, and the cause where known. Measured results go in the PR description.

## Delivery evidence and lifecycle follow-up

- [ ] Independent read-only review of the exact PR-A head, repeated until a round finds nothing new.
- [ ] PR-A published against `interactive-app` with evidence in the description.
- [ ] CI green and PR-A merged.

There are no indexed BI items to update. Synchronising or archiving the change happens only when authorized, after merge.
