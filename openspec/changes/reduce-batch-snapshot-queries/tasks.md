# Implementation and delivery tasks

## Plan context

- Change name: `reduce-batch-snapshot-queries` (appears in every delivering branch and commit/PR subject).
- Related changes: `speed-up-intake-test-tiers`, which does not overlap.
- Artifacts: [proposal](proposal.md), [design](design.md), `skip_specs: true`.
- Reuse decision: existing code for tasks 1 and 2; `pg` 8.23.1 pipelining for task 3.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type        | Outcome                                                                  | Prerequisites         |
| ---- | ----------- | ------------------------------------------------------------------------ | --------------------- |
| 1    | Refactor    | Callers that need only the scope check stop reading the batch            | None                  |
| 2    | Refactor    | Media inputs stop reading the whole batch                                | 1                     |
| 3    | Improvement | The snapshot's statements are pipelined                                  | 2                     |
| 4    | Measurement | More HTTP connections, or a recorded reason not to                       | 3                     |
| 5    | Test-only   | Cheaper test database clones, if they measure faster                     | 3                     |
| 6    | Test-only   | Named integration files can run beside PostgreSQL, if it measures faster | 3                     |
| 7    | Archive     | Change archived                                                          | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                       | Task/checklist coverage | Why this boundary is sensible                                 | Prerequisites and merge order | Base, branch and subject                                                                                                                | Verification and merge gates                                   |
| ------ | ----------------------------------------------- | ----------------------- | ------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| PR-A   | This plan and the scope check                   | 1                       | Small, and the largest gain for image requests                | None                          | `main`; `perf/reduce-batch-snapshot-queries-scope`; `perf(reduce-batch-snapshot-queries): check a batch's scope without reading it all` | Unit, affected integration files, review, CI                   |
| PR-B   | Media inputs read only what they use            | 2                       | Media inputs feed every session, so they get their own review | PR-A                          | `main`; `perf/reduce-batch-snapshot-queries-reuse`; `perf(reduce-batch-snapshot-queries): read only what media inputs use`              | As PR-A                                                        |
| PR-C   | `pg` upgrade and pipelining                     | 3                       | Driver risk kept apart from call-site changes                 | PR-B                          | `main`; `perf/reduce-batch-snapshot-queries-pipeline`; `perf(reduce-batch-snapshot-queries): pipeline the batch snapshot`               | As PR-A, plus cancel and failure cases                         |
| PR-D   | HTTP connections, only if task 4 finds the need | 4                       | Changes a deployment limit                                    | PR-C                          | `main`; `perf/reduce-batch-snapshot-queries-connections`; `perf(reduce-batch-snapshot-queries): give HTTP more connections`             | As PR-A. With no need, the result goes in `notes.md` with PR-E |
| PR-E   | Test database clones                            | 5                       | Test support only                                             | PR-C                          | `main`; `test/reduce-batch-snapshot-queries-clones`; `test(reduce-batch-snapshot-queries): clone test databases by file copy`           | Alternating runs, review, CI                                   |
| PR-F   | Integration files beside PostgreSQL             | 6                       | Developer tooling only                                        | PR-C                          | `main`; `test/reduce-batch-snapshot-queries-beside-pg`; `test(reduce-batch-snapshot-queries): run named files beside PostgreSQL`        | Alternating runs, review, CI                                   |
| PR-Z   | Archive                                         | 7                       | Closes the change                                             | Every other bundle merged     | `main`; `docs/reduce-batch-snapshot-queries-archive`; `docs(reduce-batch-snapshot-queries): archive`                                    | Strict validation, review, CI                                  |

## 1. Check a batch's scope without reading it all

- PR delivery: PR-A.

- Outcome: image requests, media steps and the other callers in design D1 send two statements instead of about 20.

- Scope and approach: `capture/capture.service.ts`; `media` content, inputs, pins, worker, backfill and figure renders; session progress; answers; review authority; Match settlement.

- Prerequisites: None.

- Acceptance: the same refusals and locks; no capture contents read for an image.

- TDD approach: a statement-count test that fails on the old code. Existing tests cover the refusals.

- Verification: unit tests of the touched modules; `media-renditions`, `capture.service.locks`, `content.service` and Match settlement integration files.

- Risks and decisions: design D1's two edge cases.

- [x] 1.1 List every caller and what it uses from the snapshot.

- [x] 1.2 RED: a thumbnail request reads no capture contents.

- [x] 1.3 GREEN: add `scopedBatchInTransaction` and move the callers that need only it.

- [x] 1.4 Run the affected unit and integration files.

## 2. Read only what media inputs use

- PR delivery: PR-B.

- Outcome: the repeats with no write in between, mostly from media inputs, nearly disappear.

- Scope and approach: design D2, in `media/inputs.service.ts`, `media/read.service.ts` and `capture/capture.service.ts`.

- Prerequisites: PR-A merged.

- Acceptance: the same scope, source, unknown-subject and media-limit refusals, and the same locks; the same manifests byte for byte. Reading or reserving media inputs, and `mediaSnapshot`, no longer fail with `capture_capacity` or on a damaged Capture (design D2). The operator's media page and removal preview use Capture facts, so they still do, and a test shows it while the Capture read still refuses.

- TDD approach: a statement-count test for reading and reserving a lot's media. Existing tests cover refusals and manifests.

- Verification: the touched modules' unit and integration files; the repeat trace before and after.

- Risks and decisions: repeats that are deliberate second reads stay.

- [x] 2.1 Trace the repeats left after PR-A, by caller.

- [x] 2.2 RED: a statement-count test for media inputs.

- [x] 2.3 GREEN: read the scope and subject IDs alone, and the batch row once.

- [x] 2.4 Measure and run the affected files.

## 3. Pipeline the snapshot

- PR delivery: PR-C.

- Outcome: a snapshot takes two round trips, plus those for active groups when a group has a location.

- Scope and approach: `pg` 8.23.1 in `intake-server` and `e2e`; `pipeline: true` in `database()`; `allAnswered` in `snapshot()`; `cancelRunningStatement` without the deprecated property.

- Prerequisites: PR-B merged.

- Acceptance: equal snapshots; the first failure is the one reported; cancelling and shutdown work as before.

- TDD approach: a failing-statement test and an equality test on a real database, and a test that the statements are sent before the first answer.

- Verification: `db`, capture, live projection, raw output and figure preview deadline tests; the three-file measurement.

- Risks and decisions: design D3.

- [x] 3.1 Check every use of `pg` internals, and DBOS's own `pg`, against 8.23.1.

- [x] 3.2 RED: the statements are sent together, and a failure inside reports itself.

- [x] 3.3 GREEN: upgrade, turn pipelining on and issue the statements together.

- [x] 3.4 Measure and run the affected files.

## 4. Decide on more HTTP connections

- PR delivery: PR-D, or a note in PR-E when it is not needed.

- Outcome: a measured decision by design D4.

- Scope and approach: time the wait for a connection with 20 image requests and a page read at once.

- Prerequisites: PR-C merged.

- Acceptance: the numbers and the decision are recorded.

- TDD approach: a measurement; if the limit changes, the connection budget tests change first.

- Verification: as the decision requires.

- Risks and decisions: D4.

- [x] 4.1 Measure waiting and use time at two connections.

- [x] 4.2 Raise the limit, or record why not.

## 5. Cheaper test database clones

- PR delivery: a note in PR-F, since the gain was not there.

- Outcome: clones use the faster strategy, if runs are shorter.

- Scope and approach: `intake-server/tests/support/database.ts`.

- Prerequisites: PR-C merged.

- Acceptance: design D5.

- TDD approach: a measurement; existing template tests cover behaviour.

- Verification: alternating runs of the same files; the template and stale-allocation tests.

- Risks and decisions: forced checkpoints under load.

- [x] 5.1 Compare both strategies with files running side by side.

- [x] 5.2 Adopt the faster one, or record the result.

## 6. Run named files beside PostgreSQL

- PR delivery: PR-F.

- Outcome: an option on the named-file launcher, if runs are shorter.

- Scope and approach: a container on the test server's network, with its own Linux packages.

- Prerequisites: PR-C merged.

- Acceptance: design D5; refuses functional files; changes nothing in CI.

- TDD approach: launcher tests for the refusal and arguments.

- Verification: alternating runs of the same files; tooling tests.

- Risks and decisions: pipelining may already have removed most of the gain.

- [x] 6.1 Time the same files from the Mac and beside the server.

- [x] 6.2 Add the option, or record the result.

## 7. Archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: the change is moved to `openspec/changes/archive/`. It is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change reduce-batch-snapshot-queries`, strict validation, no unchecked box, then post-merge checkout cleanup.

- [ ] 7.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 7.2 Run the overlap check. There are no delta specs to sync.

- [ ] 7.3 Record final open items in `notes.md`, archive the change and repair active links.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
