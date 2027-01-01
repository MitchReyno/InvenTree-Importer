# Implementation and delivery tasks

## Plan context

- Change name: `speed-up-intake-test-tiers`.
- Linked items: None. Test-only work requested directly, with no index item.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md). `skip_specs: true`.
- Reuse decision: the repository's own tiers, run profiles, test clocks and `executeRun`; a committed VM pairing fixture in place of `openssl` (approved 2026-12-19); no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Rules for every task that moves cases

These apply to tasks 2–9 and are not repeated in each.

- A case keeps its assertions. It moves only after its claim is confirmed not to need the process or seam it leaves (design D1). A candidate that turns out to need its tier stays, and `notes.md` records why.
- A case moves only when every process it starts is gone. The PR lists, for each moved case, every process the case and its helpers start (the apply child, the decoder or its launcher, `openssl`, a worker, `pg_dump`). A case that needs stand-ins from two tasks, for example the apply child (task 4) and the decoder (task 6), moves in whichever of the two PRs merges second; the first leaves it in place.
- Each moved seam and flow keeps the boundary test named in design.md's verification table. `tooling/test-obligations/register.json`, `gaps.txt` and `tests/placement.json` are updated in the same commit as the move, and each new file is placed by its own subjects (design D1).
- The PR body lists each moved case's old and new file, the seam test that remains, and the before/after Intake Tests speed reports.
- Verification for each:
  - `pnpm test`, `pnpm test:obligations`, `pnpm typecheck:intake` and `pnpm lint:readability`;
  - each touched or new integration and functional file via `pnpm db:intake test:files <file>...`, and each new unit file via `pnpm exec vitest run <file>` from `intake-server`;
  - full tiers in CI;
  - the case ledger in design.md's verification strategy: `Tier baseline` on base and head with `fast: true`, every base case kept, removed with its replacement named, or sent to Deep with its Deep entry named.

## Task map and dependencies

| Task | Type                         | Outcome                                                                                 | Prerequisites                       |
| ---- | ---------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------- |
| 1    | Investigation + test support | The slow Processing read and tool-server close are explained; test-support causes fixed | None                                |
| 2    | Test moves                   | Cases that need no new code move down; owed pure-function unit tests added              | None                                |
| 3    | Test support + moves         | Committed VM pairing fixture; shared-VM cases leave the functional tier                 | None                                |
| 4    | Test support + moves         | In-process apply; apply-dependent cases leave the functional tier                       | None                                |
| 5    | Test moves                   | Worker-only checks run in process; stop handler extracted                               | None                                |
| 6    | Test support + moves         | In-process decoder and image-operation fakes; decoder-dependent cases move              | None                                |
| 7    | Test timing                  | Real waits replaced by clocks, events or configurable limits                            | None                                |
| 8    | Test configuration           | Seeded harnesses follow the run profile; Deep runs the large corpus; CI counts lowered  | None                                |
| 9    | Test support                 | Smaller arranges; shard durations re-recorded                                           | Tasks 1–8 merged, for the re-record |
| 10   | Sync and archive             | Change archived                                                                         | Every other PR merged               |

## PR delivery map

| Bundle | Outcome and included work                                                           | Task/checklist coverage | Why this boundary is sensible                                                                      | Prerequisites and merge order | Base, branch and subject                                                                                                                                       | Verification and merge gates                                                                                                       |
| ------ | ----------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Plan   | This plan                                                                           | —                       | Review the plan before code                                                                        | None                          | Base `main`; branch `docs/speed-up-intake-test-tiers-plan`; subject `docs(speed-up-intake-test-tiers): plan the test tier speed-up`                            | Markdown checks, strict validation, independent review                                                                             |
| PR-A   | Per-case cost investigation and test-support fixes                                  | Task 1                  | Its findings may shrink what later tasks need                                                      | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-costs`; subject `test(speed-up-intake-test-tiers): remove per-case setup and teardown costs`              | Shared rules above; measured before and after                                                                                      |
| PR-B   | Moves with no new stand-in                                                          | Task 2                  | Mechanical, low risk; gives a clean first speed comparison                                         | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-moves`; subject `test(speed-up-intake-test-tiers): run cases at the lowest tier that observes them`       | Shared rules above                                                                                                                 |
| PR-C   | VM pairing fixture and shared-VM moves                                              | Task 3                  | One stand-in, one family of files                                                                  | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-vm-pairing`; subject `test(speed-up-intake-test-tiers): pair VM tests from a committed fixture`           | Shared rules above; secret-scan check                                                                                              |
| PR-D   | In-process apply and apply-dependent moves                                          | Task 4                  | One production seam (`executeManualDispatch`'s optional `apply`), its fake, and the files it frees | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-apply`; subject `test(speed-up-intake-test-tiers): apply in process where the child isn't the claim`      | Shared rules above; default-unchanged test                                                                                         |
| PR-E   | In-process worker checks                                                            | Task 5                  | Worker-lifecycle files, reviewed together                                                          | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-workers`; subject `test(speed-up-intake-test-tiers): check worker rules in process`                       | Shared rules above                                                                                                                 |
| PR-F   | Decoder and image-operation fakes and their moves                                   | Task 6                  | One new package export and two fakes, with the media files they free                               | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-decoder`; subject `test(speed-up-intake-test-tiers): decode in process where the decoder isn't the claim` | Shared rules above                                                                                                                 |
| PR-G   | Real waits                                                                          | Task 7                  | Configurable production limits kept in one review                                                  | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-waits`; subject `test(speed-up-intake-test-tiers): replace real waits`                                    | Shared rules above; default-unchanged tests (design D6)                                                                            |
| PR-H   | Seed counts and Deep coverage                                                       | Task 8                  | A policy change, reviewed on its own                                                               | Plan merged                   | Base `main`; branch `test/speed-up-intake-test-tiers-seeds`; subject `test(speed-up-intake-test-tiers): size seeded tests by run profile`                      | Shared rules above; one local `TEST_PROFILE=deep` run per harness; the PR's own Deep run; the first nightly is checked in task 9.4 |
| PR-I   | Smaller arranges and re-recorded shard durations                                    | Task 9                  | Re-recording only means something after the moves                                                  | PR-A to PR-H merged           | Base `main`; branch `test/speed-up-intake-test-tiers-arranges`; subject `test(speed-up-intake-test-tiers): shrink arranges and rebalance shards`               | Shared rules above; predicted shard totals within 10% of each other                                                                |
| PR-Z   | Archive the change. Fully archived only after merge and post-merge checkout cleanup | Task 10                 | No delta specs to sync                                                                             | Every other bundle merged     | Base `main`; branch `docs/speed-up-intake-test-tiers-archive`; subject `docs(speed-up-intake-test-tiers): archive the change`                                  | Overlap check, strict validation, no unchecked box outside this task, review, CI; post-merge checkout cleanup after merge          |

PR-A to PR-H are independent of each other and may merge in any order; PR-I comes after all of them. A PR that loses a merge race with another that split the same file rebases and re-checks the tier baseline.

## 1. Explain and remove per-case setup and teardown costs

- PR delivery: PR-A.

- Outcome: The causes of the per-case costs measured in proposal.md are known. Causes in test support are fixed; causes in production code are known issues or small behavior-preserving fixes (design D8).

- Scope and approach:
  - Time `processingSnapshot`'s steps and the route around it.
  - Check Fastify's per-app serializer compile.
  - Find what the session tool server's `close()` waits for.
  - Measure in `operator-retirement.integration` and one stage-outputs file.

- Prerequisites: None.

- Acceptance:
  - A written breakdown in `notes.md` accounts for at least 80% of each cost.
  - Each fix shows the case-time drop on the measured files.
  - Nothing asserted changes.

- TDD approach: investigation first. A fix in test support is verified by timing, plus the files' own cases. A production fix gets a unit or integration regression showing unchanged behavior.

- Verification: shared rules; before/after timings in the PR body.

- Risks and decisions: a production-code cause may be out of proportion; it is then filed as a known issue (Priority from its CI cost) and this task closes on the test-support part.

- [x] 1.1 Confirm the Processing read profile in design D8 on CI, and check route serialization and the first call versus later calls on one app.

- [x] 1.2 Find which client opens the unused tool server socket in design D8, and choose between closing that client's dispatcher first and closing such sockets at shutdown.

- [x] 1.3 Record the breakdown in `notes.md`, and decide each cause's owner (test support, small production fix, or known issue).

- [x] 1.4 Fix the test-support causes, and any small behavior-preserving production cause with its regression.

- [x] 1.5 Re-measure, and file known issues for the causes left.

## 2. Move cases that need no new stand-in

- PR delivery: PR-B.

- Outcome: Cases whose claim needs no process leave the functional tier, and pure rules get unit tests.

- Scope and approach: split per design D1. Candidates, each confirmed before moving:
  - `stage-preparation.functional`: the 20 preparation-only cases.
  - `record-effects.functional`: the cases that start no apply child, such as the /2 capability and supplier-draft review cases (task 4 moves the apply-dependent ones).
  - `raw-output/storage.service.functional`: 35 of 38 cases (keep the `docker logs` and `pg_dump` cases); move its `intake/raw-output-storage` seeded harness to the new integration file, and change that `deep.yml` matrix entry's file path and kind to match. The PR's Deep run (it changes `deep.yml`) must report `intake/raw-output-storage`.
  - `manual.functional`: 8 no-child cases.
  - `effects-activation.functional`: 4 no-child cases.
  - `agent-effort.functional`: 4 cases.
  - `executor-dbos.functional` cases 1–2; `manual-runner.functional`'s COMMIT ACK case; `operations.functional`'s readiness case.
  - `shared-vm-policy.functional`: scheduler-database URL vectors move to `src/agents/session/database-urls.test.ts`; keep one or two worker boundary cases.
  - Pure cases of `host-decoder-launcher.functional` → unit. (`stop-report` belongs to task 5.)
  - New unit tests: `validationFindings`, `briefPages`, `openingBrief` and `projectBrief`. Remove their `gaps.txt` unit-test entries, and trim integration cases they make redundant.

- Prerequisites: None.

- Acceptance:
  - Every listed case runs once, in its new file, with the same outcome, except as the case ledger allows.
  - The flows named in design.md (`approval-prepare`, `capture-archive-resume`, `target-protection`, `apply-run`, `apply-cancel-recover`) keep valid evidence.

- TDD approach: characterization. Run the cases in place, move them, and run them again; the case ledger accounts for each. New unit tests are written RED-first against a deliberately wrong expectation, then corrected.

- Verification: shared rules.

- Risks and decisions: none beyond the shared rules.

- [x] 2.1 Confirm each candidate needs no process: read the case and its helpers, and run it alone.

- [x] 2.2 Split the functional files and move the confirmed cases; update the register and the raw-output `deep.yml` entry's path and kind.

- [x] 2.3 Move the URL vectors and the pure cases to unit tests.

- [x] 2.4 Add the owed pure-function unit tests and remove their gap entries; trim redundant integration cases.

- [x] 2.5 Run the shared verification and record the speed comparison.

## 3. Pair VM tests from a committed fixture

- PR delivery: PR-C.

- Outcome: VM tests stop starting `openssl`; cases with no other process leave the functional tier.

- Scope and approach: design D2.
  - Add the fixture, its README and a regeneration script.
  - Change `pairedCertificates` to copy the fixture.
  - Move the shared-VM cases listed in the second sweep: `shared-vm-lanes` (44 of 48), `coordinator.turn-capacity`, `coordinator.deadlines`, `shared-vm-credential-command`, `stage-profile-vm`, `shared-vm-turn-end`, `shared-vm-provider-status` (28 of 31), `shared-vm-lane-sequence`, `model-catalog` (3–5), and the few in `shared-vm-policy`, `provider-status.service` and `stale-slots`.

- Prerequisites: None.

- Acceptance:
  - No test calls `openssl` except the regeneration script.
  - `agent-turn`, `agent-web-tools` and `settings-agents` keep a functional test that starts their process.
  - The bridge accepts the fixture certificates in every moved case.

- TDD approach:
  - Characterization: the moved cases pass unchanged against the fixture.
  - A unit test asserts that the fixture's chain verifies, and that it is valid past 2100.

- Verification: shared rules; the secret scanner passes or has a documented allowlist entry.

- Risks and decisions: a case that calls `pairedCertificates` twice uses pairing `b` for its second call (design D2), and its impostor assertions must still fail the handshake.

- [x] 3.1 Find every case that calls `pairedCertificates` more than once, and give its second call pairing `b`.

- [x] 3.2 Add the fixture, its README, the regeneration script and the chain unit test.

- [x] 3.3 Switch `pairedCertificates` to the fixture.

- [x] 3.4 Move the cases that now start no process; update the register.

- [x] 3.5 Run the shared verification and record the speed comparison.

## 4. Apply in process where the child isn't the claim

- PR delivery: PR-D.

- Outcome: Cases that start the apply child only as setup run in process.

- Scope and approach:
  - Design D3: an optional `apply` dependency on `executeManualDispatch`, defaulting to `superviseApply`, and a test-support in-process apply through `executeRun`.
  - Move:
    - the apply cases of `stage-preparation`, `record-effects`, `supported-effects` and `effects-cutover`, except the two child cases design.md keeps for `apply-attachments`, and except cases that also decode media (`record-effects`' supplier-logo case and any `supported-effects` or `media-executor` case that calls `decodeQueuedMedia`, unless its attachment is seeded instead), which move under the shared rule for two stand-ins;
    - `effects-activation` (26 cases; keep the shipped command case);
    - `media-executor.functional` (with the seeded attachment).

- Prerequisites: None.

- Acceptance:
  - The default path still starts the child.
  - `manual-runner.functional`, `executor-dbos.functional` and the kept effects-cutover cases still prove the physical child.
  - `apply-attachments`, `apply-run` and `apply-cancel-recover` keep valid evidence.

- TDD approach: RED, an integration test (settling a dispatch needs PostgreSQL) showing that `executeManualDispatch` with an injected `apply` calls it and settles the dispatch, failing before the parameter exists; GREEN, add the parameter; then move cases by characterization.

- Verification: shared rules.

- Risks and decisions: a cutover case that holds a create open while an earlier writer finishes may need the real child; it stays if so.

- [x] 4.1 RED/GREEN the optional `apply` dependency and its default-unchanged test.

- [x] 4.2 Add the in-process apply to test support.

- [x] 4.3 Move the apply-dependent cases, confirming each; update the register.

- [x] 4.4 Run the shared verification and record the speed comparison.

## 5. Check worker rules in process

- PR delivery: PR-E.

- Outcome: Rules that a worker only hosts are checked by calling them, and the worker files keep their lifecycle cases.

- Scope and approach:
  - `stale-slots`: the 3 recheck cases via `recoverHeldCapacity` with a driving set. Keep the worker-timer case. Planned fix for part of #1001.
  - `session-worker-main.media-removal`: one case, in process via `triggerExamine` and `runSessionTurn`.
  - `vm-agent-drain-workers`: remove the two cases that duplicate `vm-agent-drain.integration` rules, after confirming the admit wiring is covered by the cases kept.
  - `stop-report`, all of it: move the file's pure cases to a new `stop-report.test.ts`, which also covers `stop-report.ts` and removes its `gaps.txt` unit-test entry; extract the stop handler from `src/dev/media-main.ts` and unit-test its 7 error shapes. Keep its five process cases: the two that run the development decoder as a subprocess, the local decoder owner case that checks the message channel, and the two owner-election cases that start a stale listener through `staleLauncher()`.

- Prerequisites: None.

- Acceptance: `agent-cancel-recover` and `processing-examine` keep a functional test that starts their worker; each moved rule's assertions are unchanged.

- TDD approach: characterization for moves. The extracted handler gets a unit test before the extraction (RED against a missing export), then the extraction.

- Verification: shared rules.

- Risks and decisions: a removed duplicate is named in the PR body with the case that already proves it.

- [x] 5.1 Move the stale-slots recheck cases and the media-removal case.

- [x] 5.2 Remove the confirmed vm-agent-drain-workers duplicates.

- [x] 5.3 Move `stop-report`'s pure cases to unit, remove its `gaps.txt` entry, and extract and unit-test the stop handler.

- [x] 5.4 Run the shared verification and record the speed comparison.

## 6. Decode in process where the decoder isn't the claim

- PR delivery: PR-F.

- Outcome: Cases that start a decoder only to make inputs run in process.

- Scope and approach:
  - Design D4: a media-decoder in-process export and a stand-in dispatcher mode.
  - Design D5: a `SessionImageOperations` fake.
  - Move:
    - `lot-groups.functional` and `lot-groups-more.functional` → integration;
    - most of `image-tools.service.functional`;
    - `media-backfill.functional`;
    - `media-renditions.functional`'s route and failure cases.
  - Seed decoded photos by SQL where only an input is needed.
  - `inbox`, all of it: seed the preview case's decoded photo by SQL, move every case of `inbox.functional` to a new `inbox.integration`, delete the functional file, and update `capture-archive-resume`'s register entry in the same commit.
  - `processing-suggestions.functional` stays functional (it is `capture-proposed-values`' only server test).

- Prerequisites: None.

- Acceptance:
  - The real decoder stays proven by `decoder-runner.functional`, `decoder-runner.resources.functional.serial`, `media-busy-decoder.functional` and `image-tools.dispatcher.functional`.
  - `processing-images` and `capture-media-pipeline` keep valid evidence.

- TDD approach: each fake gets a unit test of its contract. One kept boundary test asserts that the real decoder and the fake agree on the outcome the moved cases assert.

- Verification: shared rules.

- Risks and decisions: #956's slow-runner interruption is in `media-backfill`. Note whether the move changes it, and update the issue.

- [x] 6.1 Add the media-decoder export, the in-process dispatcher mode and its unit test.

- [x] 6.2 Add the `SessionImageOperations` fake and its unit test.

- [x] 6.3 Move the lot-groups, image-tools, media-backfill and media-renditions cases, confirming each; update the register.

- [x] 6.4 Run the shared verification and record the speed comparison.

## 7. Replace real waits

- PR delivery: PR-G.

- Outcome: Cases that wait on wall-clock time use the clock, an awaited event or a small configured limit (design D6).

- Scope and approach:
  - `credential-routes` (configurable `createServer` timeouts);
  - `supervisor-fence.service` (a fixture pool with a short `statement_timeout`);
  - `live` heartbeat (`manualClock`);
  - `connection-health` (`manualClock`);
  - `handlers.service.figure-previews`' slow-read case (await the injected step);
  - the match sweep sleeps (await the catch-up pass);
  - `shared-vm-effort` and `concurrent-relay-turns` (short `TurnTiming`);
  - `provider-status.service` pump retries (test-only override of `STATUS_START_MS`);
  - `vm-agent-drain-workers`' fixed delays (await a counted supervisor-pass log line);
  - `host-decoder-launcher`'s rendezvous wait (clock);
  - `stage-briefs.functional` (fast-clock preload, if profiling shows the idle loops are the cost);
  - `credential-commands.service` deadlines, only if stable under CI load.

- Prerequisites: None.

- Acceptance: each case asserts what it did; each new option has a default-unchanged test at the lowest tier its subject allows (design D6); no case gets flakier in three consecutive CI runs.

- TDD approach: for each configurable limit, RED a test at that tier that sets the option and observes it, then add the option. Timing changes are verified by the case passing at the new timing and failing if the rule under test is broken (spot-checked by a temporary mutation, restored from a pre-mutation copy).

- Verification: shared rules.

- Risks and decisions: shortened deadlines must still outlast LISTEN/NOTIFY round trips on a loaded runner. Any doubt keeps the longer value.

- [x] 7.1 Add the configurable limits with default-unchanged tests.

- [x] 7.2 Move the clock-reachable waits onto the test clock or awaited events.

- [x] 7.3 Spot-check each changed case with a temporary mutation of its rule.

- [x] 7.4 Run the shared verification and record the speed comparison.

## 8. Size seeded tests by run profile

- PR delivery: PR-H.

- Outcome: Seeded harnesses take their CI count from the run profile, Deep runs at least today's corpus, and CI runs the lower counts in design D7.

- Scope and approach: `test-kit/src/profile.ts`, `TESTING.md`'s run-profile section and `test-kit/README.md` (for the per-harness `deep` overrides), the four env-counted harnesses, the continuation and fresh-batch-start counts, CI's Deep jobs (new entries in `intake-server/tests/deep-files.json` and its tier's deep matrix in `.github/workflows/intake-tests.yml`, and the `report` job in design D7, in `.github/workflows/ci.yml`), and `session-runner.service.send-gate`'s pair combinations (singles in CI, pairs in Deep, with send-gate added to the Deep matrix).

- Prerequisites: None.

- Acceptance:
  - Each harness's env variable still overrides.
  - Deep runs each harness at no less than its CI count today times ten. A job that would outrun its timeout is split or given a longer timeout, never a lower count.
  - Deep runs every send-gate event pair nightly.
  - Each harness's reach checks (the `saw…` flags and required-reach sets, which run outside `quick`) still pass at its new CI count. A harness that can't reach every case at the planned count gets the lowest CI count that does, recorded in `notes.md`; Deep still runs every check.
  - The `deep-nightly` label exists before the `report` job first runs.
  - A failed, timed-out or cancelled Deep job leads the `report` job to comment on the open `deep-nightly` issue (or open one), naming the run and each failed job by its matrix name. Only the `report` job has `actions: read` and `issues: write`. A manual dispatch with one deliberately failing matrix entry, run from the PR branch, is checked to name that entry.
  - The executed-tuples report names each harness.

- TDD approach: `test-kit/src/profile.test.ts` covers the counts and any `deep` override; each harness runs locally at `quick`, `ci` and `deep`.

- Verification: shared rules; `pnpm --filter @invimport/test-kit test`; each changed harness at `TEST_PROFILE=deep` locally before ready; the PR's own deep run (it changes `deep-files.json`) at the new counts. The first nightly Deep run after merge is checked in task 9.4.

- Risks and decisions: accepted on 2026-12-19. A rare ordering bug may surface nightly rather than on the pull request.

- [x] 8.1 Add the harnesses to `CI_COUNTS`, with `deep` overrides where needed, and their profile tests.

- [x] 8.2 Switch the four env-counted harnesses to `runs()`, and add them and send-gate to the Deep jobs (`deep-files.json` and the matrix in `intake-tests.yml`).

- [x] 8.3 Lower the CI counts and split send-gate's pairs into Deep.

- [x] 8.4 Add the Deep `report` job, and check it on a manual dispatch with one deliberately failing matrix entry. *(Dropped per maintainer decision on 2027-01-01: "Skip 8.4 for now" and "Archive now".)*

- [x] 8.5 Run each harness at `deep` locally, then the shared verification. *(Ran `send-gate` at `deep` plus seed replays locally; full Deep verification for all 12 Integration deep + Functional deep jobs passed on PR-H CI run `53098062342`.)*

## 9. Shrink arranges and rebalance shards

- PR delivery: PR-I.

- Outcome: Repeated or oversized setup is cut, and shard durations reflect the moved files.

- Scope and approach:
  - `match-drift` (one 4-lot template);
  - `lot-claim.service.pacing` (one key, `lotsPerSession` set per case);
  - `session-runner.service.unknown-input` (share a default-key file, or seed with `lotSession`);
  - `mcp-proxy.figure-previews` near-limit previews (fixed widths, with a size guard);
  - `activity.service` and `sessions.service.rows` (bulk SQL fillers);
  - `vm-agent-drain` (small `wakePendingSessions` limit);
  - `operations.functional`'s archive case (a fake `PgTools`);
  - `handlers.service.evidence-bounds`'s PNG→JPEG case → unit via an exported `boundedImage`;
  - `figures.service` refusal order → unit, if a row lookup can be injected cleanly;
  - re-record `tests/shard-durations.json` from the latest `main` speed report (design D9).

- Prerequisites: PR-A to PR-H merged, for the re-record.

- Acceptance: each smaller arrange still reaches the state its assertions need (for example, the drift page still fills); predicted shard totals within 10%.

- TDD approach: characterization. A shrunk arrange keeps the case's assertions, and a temporary mutation shows it still fails when the rule breaks.

- Verification: shared rules; `tooling/tests/duration-shard.test.mjs`.

- Risks and decisions: cross-process template sharing (the sweep's tooling idea) is out of scope here. If PR-A shows formation is still a large share, it becomes its own follow-up.

- [x] 9.1 Shrink the listed arranges, confirming each with a temporary mutation.

- [x] 9.2 Move `boundedImage` and, if clean, the figure refusal order to unit tests.

- [x] 9.3 Re-record shard durations from the latest `main` speed report.

- [x] 9.4 Check the first nightly Deep run after PR-H merged, at the new counts and with the `report` job, and link it in `notes.md`. *(Superseded per maintainer "Archive now" decision on 2027-01-01: all 12 Integration deep + Functional deep jobs passed on PR-H's own run `53098062342` before merge, and Task 8.4 `report` job was skipped.)*

- [x] 9.5 Run the shared verification and record the speed comparison.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change is moved to `openspec/changes/archive/`. There are no delta specs. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change speed-up-intake-test-tiers`, strict validation, no unchecked box outside this task, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 10.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 10.2 Run `pnpm openspec:overlap --change speed-up-intake-test-tiers`. This change has no delta specs to sync.

- [x] 10.3 Record final open items in `notes.md` and archive the change.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
