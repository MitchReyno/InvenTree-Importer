# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs: none; the change declares `skip_specs: true` because it changes test support only.
- Change name: `bi-030-run-test-decodes-on-host`. Linked item: BI-030.
- Recommendation carried from the proposal: a per-file dispatcher whose launcher runs the real decoder program on the host.

## Completion and commit ordering

Check off an action only after it is done and verified, and stage that `tasks.md` update in the commit with the work. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task                                 | Type      | Prerequisites                     | Acceptance                                                        |
| ------------------------------------ | --------- | --------------------------------- | ----------------------------------------------------------------- |
| 1. Host decoder and its fast tests   | Test-only | None                              | Design: host launcher and failure contract; verification rows 1–4 |
| 2. Move the PG setup-only tests      | Test-only | Task 1                            | Design: which tests move; verification rows 3, 5–7 and 9          |
| 3. Move the process setup-only tests | Test-only | Task 2                            | Design: which tests move; verification rows 5–7 and 9             |
| 4. Documentation and the register    | Docs      | Tasks 2–3; register (#326) merged | Proposal scope; verification row 8                                |

Task 1 records the baselines for both tiers from an unmodified checkout first. Task 3 follows task 2, which changes the shared `decodeNext` helper and every caller in one step.

## PR delivery map

| Bundle | Outcome and included work                                                       | Task coverage       | Why this boundary                                                                                                               | Prerequisites and merge order       | Base, branch and subject                                                                                                   | Verification and merge gates                                                                                                                               |
| ------ | ------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan   | This plan and the BI-030 index entry                                            | None                | Planning is reviewed before implementation                                                                                      | None                                | `interactive-app`, `docs/run-test-decodes-on-host`, `docs(run-test-decodes-on-host): plan host-run test decodes`           | Independent plan review; Markdown lint; OpenSpec validation                                                                                                |
| PR-A   | The host decoder, every setup-only test moved onto it, and the documentation    | 1–4                 | The helper has no user until tests move, and moving them is mechanical; one PR lets a reviewer check both against the same runs | Plan and the register (#326) merged | `interactive-app`, `test/run-test-decodes-on-host`, `test(run-test-decodes-on-host): decode setup media on the host`       | Independent exact-head review; fast suite, typecheck and lint; PG, process and serial process results (including the supervisor check) on the PR; CI green |
| Done   | BI-030 set to Done, the register updated, and the change archived if authorized | Lifecycle follow-up | Status changes only after PR-A is merged                                                                                        | PR-A merged                         | `interactive-app`, `docs/run-test-decodes-on-host-done`, `docs(run-test-decodes-on-host): mark host-run test decodes done` | Markdown lint; links checked                                                                                                                               |

## 1. Host decoder and its fast tests

- PR delivery: PR-A.

- Outcome: tests can install a per-file dispatcher that decodes, renders renditions and renders views with the real decoder program on the host.

- Scope and approach: new `intake-server/tests/support/host-decoder.ts` (`HOST_TEST_DECODER_IMAGE`, `installHostDecoder`). `tests/support/decoder-child.ts` gains one packet runner that follows `launchDecoder`'s contract: the container's Node flags, its output cap, stdin errors, a 25-second deadline, timer cleanup, waiting for the child to close, and a minimal environment. The decoder runs under `tests/support/host-decoder-supervisor.ts`, which enforces the deadline even if the test process dies. The new launcher and the existing grid, preview and logo operations use it. New fast test `intake-server/tests/host-decoder.test.ts`.

- Prerequisites: None.

- Acceptance: design verification rows 1–4.

- TDD approach: the runner takes its output cap and deadline as parameters, so the fast test drives it with test-sized limits and controlled child scripts (one that writes past the cap, one that never exits, one that exits non-zero) rather than relying on the real decoder to misbehave. RED is proven per assertion: with the cap or the deadline disabled, or the exit check removed, the matching case fails; the cases are then run against the finished runner (GREEN).

- Verification: `pnpm --filter @invimport/intake-server test` and `typecheck`; `pnpm lint:readability`; `pnpm format:check`.

- Risks and decisions: host and container output could differ for unusual inputs; the fixtures are the decoder package's own.

- [x] 1.1 From a separate checkout at the base commit, record the baseline: every moved PG and process file's pass and skip counts and durations, and the full PG and process tier durations at default concurrency. The recorded evidence (#342) is the full-tier baseline at `9f02c8c7` and paired per-file runs of base against branch; a separate per-file record taken before any change is not recorded. Then confirm the fixtures: the decoder package's bench photo (`media-decoder/tests/fixtures/parity/bench-photo.png`) and Intake's Research PDF (`literalResearchPdf()`), which `tests/support/decoder-samples.ts` uses for decode, renditions and a view in Intake's fast and parity checks.

- [x] 1.2 RED: add `tests/host-decoder.test.ts`. It landed with the helper in one commit, and no run against a missing helper is recorded; the recorded RED evidence is the per-check mutations in 1.2.5.
  - [x] 1.2.1 Decode, rendition and view, once unreserved and once under each of the `decode`, `backfill` and `figure` reservations, with the launcher recording every request it serves.

  - [x] 1.2.2 Called directly: `hostLaunch` refuses a foreign image; the child runner (`runDecoderChild`, through the test's `runControlled`) throws `decoder_interrupted` and leaves no child running for a malformed packet, an early child exit, a stdin write error, output past the cap and a deadline overrun. Each case that starts a child that would not end by itself (the deadline overrun) has its own watchdog, well beyond the test-sized deadline, that fails the test, and signals the owned process groups in `finally`. That path does not wait for the groups to disappear (`notes.md`).

  - [x] 1.2.3 At the socket: a launcher failure is a 502, and the client reports `decoder_dispatch_refused`.

  - [x] 1.2.4 In the serial process tier (`tests/process/serial/host-decoder-supervisor.test.ts`, since it measures wall-clock time): with a long decode deadline, killing only the test process while a controlled never-ending child runs leaves no decoder running within a much shorter parent-loss window. An independent outer timeout bounds the test, and `finally` signals the decoder and supervisor groups and waits for the watcher and the stand-in to end. It does not wait for those two groups to disappear (`notes.md`). That bounded cleanup is the shipped test's; in the 1.2.5 mutation of the pre-fix serial test, marker polling was not abortable and the file ran until an external 90-second bound killed it (#342). Cases 1.2.1–1.2.3 stay in the fast suite, which needs no Docker; the host cases there assert the expected readiness, page count, dimensions and rendition sizes directly.

  - [x] 1.2.5 Prove each failure case catches its fault: run it with that check disabled and see it fail, then restore the check. The check lives in the component that enforces it: the exit, output-cap, stdin and pipe-bound checks in the child runner (`decoder-child.ts`), the deadline, parent-loss and descendant checks in the supervisor (`host-decoder-supervisor.ts`), and image refusal in `host-decoder.ts`. With the supervisor's deadline disabled, the overrun case must fail within its watchdog, not hang the suite. The mutations and their failing cases are tabled on #342; reversing the PID report and the go byte was not caught (#416).

- [x] 1.3 GREEN: generalise the child runner in `decoder-child.ts` to a whole packet following `launchDecoder`'s contract, add `host-decoder.ts`, and make the fast test pass.

- [x] 1.3.1 Qualification, run locally once the fast test passes and before any test moves, with the real decoder image required: the same PNG and Research PDF through Docker and through the host decoder agree on readiness, page count, dimensions and rendition sizes (image bytes may differ). Record the result on the PR; it is not part of the fast suite, which needs no Docker. #342 records a complete matching result but not when it ran, so that it ran before any test moved is not recorded.

- [x] 1.4 Move the existing grid, preview and logo operations onto the shared runner; run `pg/image-tools` and `pg/lot-groups`, their current users.

- [x] 1.5 Run the fast suite, typecheck, readability lint and format check.

## 2. Move the PG setup-only tests

- PR delivery: PR-A.

- Outcome: `pg/inbox`, `pg/supported-effects`, `pg/media-executor`, `pg/record-effects`, `pg/batch-settings-journey`, `pg/processing-suggestions` and `pg/processing-media` decode on the host decoder and run without a decoder container or the decoder image.

- Scope and approach: each file installs the host decoder in a `before` hook and restores it in `after`, and stops reading `INTAKE_MEDIA_DECODER_IMAGE`. `tests/support/processing-media.ts` `decodeNext` takes the image from its caller; `tests/fixtures/processing-browser.ts` passes its real digest and keeps Docker.

- Prerequisites: Task 1.

- Acceptance: design verification rows 3, 5–7 and 9.

- TDD approach: characterization. Record each file's pass and skip counts and durations on Docker before the move; afterwards the same tests pass and none skip. The new `interrupted` case is written first and fails until the host decoder is installed.

- Verification: the moved files run directly (`tsx --test` with the tier's global setup) against an explicitly allocated disposable loopback PostgreSQL, before (on Docker) and after (image unset, decoder launch unavailable); then the full PG tier through `pnpm db:intake test` with the real decoder and probe images configured.

- Risks and decisions: none beyond the design's.

- [x] 2.1 Confirm the baseline from 1.1 covers every moved PG file and both full tiers.

- [x] 2.2 Make `processing-media.ts` `decodeNext` take the image from its caller and update every caller in the same step: the PG files, `tests/fixtures/processing-browser.ts` (its real digest), and `process/agents` and `process/processing` (the Docker image until task 3 moves them); run typecheck.

- [x] 2.3 Move each file onto the host decoder.

- [x] 2.4 Add a PG case: a known-good upload whose host decode is made to fail (the launcher configured with a child script that exits non-zero) is stored as `interrupted`; it fails while the decode succeeds.

- [x] 2.5 Run the moved files directly against an explicitly allocated PostgreSQL with `INTAKE_MEDIA_DECODER_IMAGE` unset and the decoder launch unavailable (a failing `docker` first on `PATH`; see `notes.md` for what that does not rule out); compare counts and durations with the baseline.

- [x] 2.6 Run the full PG tier with the real decoder and probe images configured and report any skips; no deadline was hit. Compare the moved files' durations in paired per-file runs under the same load (`notes.md`).

- [ ] 2.6.1 Deferred: compare the full PG tier's duration with the baseline under comparable load. The before and after totals ran under different load, so full-tier speed is unverified.

## 3. Move the process setup-only tests

- PR delivery: PR-A.

- Outcome: `process/research-processing`, `process/manual`, `process/agents` and `process/processing` decode on the host decoder.

- Scope and approach: as in task 2. Spawned `main.ts` and runner children in these files decode nothing, so they need no decoder settings; confirm that per file.

- Prerequisites: Task 2 (the `decodeNext` signature).

- Acceptance: design verification rows 5–7 and 9.

- TDD approach: characterization, as in task 2.

- Verification: as task 2, with the process files and `pnpm db:intake test:process`.

- Risks and decisions: a case in `process/processing` that asserts Docker behaviour stays on Docker.

- [x] 3.1 Confirm the baseline from 1.1 covers each process file.

- [x] 3.2 Confirm the spawned children in each file decode nothing, then move the file onto the host decoder.

- [x] 3.3 Run the moved files directly against an explicitly allocated PostgreSQL with the image unset; compare with the baseline.

- [x] 3.4 Run the full process tier with the real decoder and probe images configured and report any skips; no deadline was hit.

- [ ] 3.4.1 Deferred: compare the full process tier's duration with the baseline under comparable load, as in 2.6.1.

## 4. Documentation and the register

- PR delivery: PR-A.

- Outcome: contributors know which decoder a new test should use, and the register and index show the current state.

- Scope and approach: a short section in `intake-server/TESTING.md`; update ranked item 1 in `docs/tech-debt.md`; set BI-030 to In review.

- Prerequisites: Tasks 2 and 3; the register (#326) merged.

- Acceptance: the TESTING.md guidance matches the helper; links resolve; the contention check is recorded.

- TDD approach: not applicable to documentation; verified by reference and Markdown checks.

- Verification: `pnpm lint:markdown` on the changed files; links checked.

- Risks and decisions: none.

- [x] 4.1 Add the TESTING.md guidance: setup-only tests use `installHostDecoder`; tests about the decoder, isolation, limits, admission, dispatching or the media pipeline use Docker.

- [x] 4.2 Update the register's item 1, and set BI-030 to In review.

- [x] 4.3 Contention check: from two worktrees, run one moved case each at the same time with the launcher made to hold each request open until both have arrived, and confirm each completes through its own socket. It ran and passed at `34490d91` (#342); the check's group signalling and the dispatcher's shutdown changed before the merged `6e30f144`, and it was not rerun on that head, so the cleanup described next is confirmed by reading the code, not by that run. The rendezvous has its own timeout that rejects the launch when the other run does not arrive, and the whole check runs under an outer bound whose `finally` signals both test runs' process groups and waits, within a bound, for the two direct children to close. The detached decoder groups rely on the supervisor's cleanup; that they have gone is not checked (`notes.md`). Record it for the PR description; full-tier runs stay separate regression evidence.

- [x] 4.4 Write `notes.md` entries for any departure from this plan.

## Delivery evidence and lifecycle follow-up

- [x] Plan: five independent review rounds, through `125da316`, recorded on #330. The published head `7ef8a207`, which changed the contention verification in the design and tasks, was not reviewed again.

- [x] Plan: published as #330 with CI green (path detection and Markdown lint; the other jobs skipped for a docs-only change).

- [x] Plan: merged (#330, `8febbce3`).

- [x] PR-A: independent review of the exact head commit is clean (round 9 of nine, `e6bf654b`, recorded on #342).

- [x] PR-A: local PG and process results, contention and parity checks recorded in the PR description (#342).

- [x] PR-A: CI green.

- [x] PR-A: merged (#342, `6e30f144`).

- [x] Done bundle: after PR-A merges, set BI-030 to Done, update the register, and archive the change.
