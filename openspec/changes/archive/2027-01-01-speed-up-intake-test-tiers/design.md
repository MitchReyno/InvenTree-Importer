# Design assessment

## Context and grounding

See [proposal.md](proposal.md) for the measurements and evidence. This is test-only work across many files, built from a few reusable stand-ins. Each delivery is mechanical once its stand-in exists, but the change is nontrivial: it moves the proof of several core flows and touches four production seams (made configurable, defaults unchanged).

Existing patterns this builds on:

- **Tiers and placement.** A test's kind is its file suffix. The placement guard fails a unit or integration file that starts a process, and a functional file that starts none (`tooling/test-placement/intake-guard.mjs`). The obligations check reads `tooling/test-obligations/register.json` and `gaps.txt`.
- **Duration shards.** `intake-server/scripts/run-duration-shard.cjs` balances files by `tests/shard-durations.json`, recorded from a CI speed report. A file with no recorded time takes the median.
- **Run profiles.** `test-kit/src/profile.ts` pins each harness's `ci` count; `deep` is ten times that, and `quick` about a tenth. `ci.yml` runs the files named in `intake-server/tests/deep-files.json` at `TEST_PROFILE=deep` nightly.
- **Test clocks.** `useSystemClock`, `manualClock` and `withClock` (`intake-server/tests/support/clocks.ts`). The fast-clock preload starts a child on a sped-up clock (`tests/support/workers/fast-clock-preload.ts`).
- **Formed batches.** `formedBatch` seals one template per option key per process and clones it for later cases (`intake-server/tests/support/lot-pipeline.ts:152-215`).
- **In-process apply.** `executeRun` with an explicit gate claim and writer (`tests/support/fourth-effects.ts:127-157`, `tests/support/executor.ts:106`).

The earlier archived change `reuse-formed-batches` kept the 64-version preparation, the large question-figure previews and the 16 fresh-batch-start orders as they were. This change revisits the last two under the maintainer's 2026-12-19 decision on seed counts and fixed generated inputs.

## Goals and constraints

- Every case keeps its assertions. A case moves only when its claim does not depend on the process or seam it leaves behind.
- Every seam that production crosses keeps at least one test at its real boundary (`TESTING.md`, "Where does my test go"). Each PR names the test that keeps it.
- Every core flow keeps a test of a kind that proves its side. A `process: true` flow keeps a functional test among its server tests (`TESTING.md`, "Core flows").
- No new `tests/placement.json` allowance, and no change to the guard or the placement rules.
- Production defaults do not change. A limit becomes configurable only where a test cannot reach it through the clock.

## Decisions and alternatives

### D1. Split a file; don't rename it, when it holds a flow's proof or a real seam

Cases that move go to a new file of the lower kind. The original keeps the cases that need its tier. A file whose every case moves, and which proves no flow, is renamed instead.

Each resulting file is placed by its own subjects, following `intake-server/TESTING.md`'s placement rules, not beside the file it came from. A split can change a file's subjects. For example, `stage-preparation.functional` is registered as Review and Execution (`tests/placement.json`), and its preparation-only cases may assert on Review alone, so they belong beside their Review subject in `src/`, not under `tests/`. The PR updates `tests/placement.json` for every file under `tests/` it adds, changes or empties, and the register's flow entries name each file at its final path.

- Rejected: renaming whole files and moving the boundary cases elsewhere. That churns `register.json` flow entries and `deep.yml` names for no gain.
- Trade-off: more files, sometimes in another directory. The placement rules already allow several test files beside one subject, and the placement check fails a misplaced or unregistered file.

### D2. Committed VM pairing certificates

Two independent pairings, `a` and `b`, each a long-lived test CA plus coordinator and guest key/cert, under `intake-server/tests/fixtures/vm-pairing/<name>/`. `pairedCertificates(root, pairing = 'a')` copies one instead of running `openssl`. The second pairing serves tests that need an identity from another pairing, such as the impostor-coordinator cases in `shared-vm-credential-command.functional` and `shared-vm-provider-status.functional`, which call `pairedCertificates` twice.

- A script under `intake-server/scripts/` regenerates them with `openssl`, so the fixture is reproducible. It is never run by tests.
- Validity runs to 2126, so expiry is not a practical concern.
- The README beside the fixture says the keys are test-only and trusted nowhere else.
- Rejected: a pure-JS generator (a new dependency, and key generation still costs time per use), and keeping `openssl` (keeps \~190 s in the slower tier). Approved by the maintainer on 2026-12-19.
- Before switching, every caller that calls `pairedCertificates` more than once in a case is found by search and given pairing `b` for its second call, so no two pairings in a case share a CA. A caller needing a third distinct pairing would add fixture `c`; none is known.

### D3. An in-process apply for manual dispatch

`executeManualDispatch` takes an optional `apply` dependency, defaulting to today's `superviseApply`, which starts the child. Test support passes one that calls `executeRun` in process, with the same gate claim and writer the child would take.

- The dispatch's locking, binding checks and settlement are unchanged.
- The physical child stays proven by `manual-runner.functional` (separate web and runner processes), `executor-dbos.functional` (SIGKILL, connection loss, supervisor kill) and the effects-cutover cases that keep the child.
- Rejected: calling `executeRun` directly from tests without going through `executeManualDispatch`. That skips the dispatch's authority and settlement rules, which several moved cases assert.

### D4. An in-process decoder for the stand-in dispatcher

A stand-in dispatcher mode that answers in process by calling media-decoder's `decode()` and `renderRetained()` (`media-decoder/src/decode.ts`), framing the reply as `decoder-main.ts` does.

- It needs a new media-decoder package export; today only `./protocol` is exported. Its `fail` mode keeps the interruption paths.
- The real container decoder stays proven by `decoder-runner.functional`, `decoder-runner.resources.functional.serial` and `media-busy-decoder.functional`.
- Rejected: seeding ready versions by SQL everywhere. That works for cases that only need a decoded photo (`photoWithNote`, `stockAttachment` already do it) and is preferred there. It cannot serve backfill cases whose claim is what the decoder is asked for.

### D5. A `SessionImageOperations` fake

An in-process fake of `SessionImageOperations` that returns fixed images within budget and records calls, for the lot-groups shared-preview cases and the `image-tools.service` cases whose claim is tools, budgets and citations. `image-tools.dispatcher.functional` keeps the real decoder through the tools, and stays the functional proof of the `processing-images` flow.

### D6. Real waits: clock first, then a configurable limit

1. Where the waiting code already reads the injected clock (the live heartbeat's `every`, health polls, `TurnTiming`), the test uses `manualClock` or a short timing.
2. Where the test waits for something it controls, it awaits that event instead of sleeping.
3. Where the limit lives in a library or another process (Fastify's `requestTimeout`, pg's `statement_timeout`, the relay's `STATUS_START_MS`), the limit becomes an option with today's value as the default, and the test passes a small one. The claim (for example "a reply slower than the socket limit still arrives") is unchanged.

Rejected: a global fast clock for integration processes. It would change every timer in the process, including ones a case relies on being real.

### D7. Seed counts follow the run profile, and Deep runs the large corpus

The four env-counted harnesses (`fourth-effects-sequence`, `vm-agent-drain-sequence`, `capture-stock-details`, `capture-catalogue-drafts`) get `CI_COUNTS` entries and read `runs()`. Each env variable still overrides, for replay. Each joins `deep-files.json` and its tier's deep matrix in `intake-tests.yml` before its CI count drops.

The proposed CI counts, which each PR confirms against its harness's run history:

| Harness                        | CI now | CI after | Deep after (today's CI × 10) |
| ------------------------------ | -----: | -------: | ---------------------------: |
| continuation (one lot)         |     30 |       10 |                          300 |
| continuation (groups)          |      4 |        2 |                           40 |
| fresh-batch-start              |     16 |        5 |                          160 |
| fourth-effects-sequence        |     12 |        4 |                          120 |
| vm-agent-drain-sequence        |      8 |        3 |                           80 |
| capture-stock-details steps    |    300 |      100 |                         3000 |
| capture-catalogue-drafts steps |    300 |      100 |                         3000 |

The profile's `deep` is ten times the `ci` count, which after the cut would shrink Deep. Each harness therefore takes a `deep` count of its own, set to today's CI count times ten, so Deep never runs less than it would have. If a Deep job's runtime grows past its timeout, the job is split (one matrix entry per file already exists for the continuation files) or its timeout raised. A count below that floor needs a new decision from the maintainer.

`session-runner.service.send-gate`'s event pairs leave CI too, so it joins the Deep matrix as well, running every pair nightly.

A nightly deep failure opens nothing today, and `ci.yml` can only read issues. With more coverage moving there, task 8 adds a final `report` job:

- It `needs` every other Deep job and runs `if: always()` on `schedule` and `workflow_dispatch` events only, so a failed, timed-out or cancelled matrix entry still reaches it (a step inside a timed-out job cannot report reliably).
- When any needed job's result is `failure` or `cancelled`, it lists the run's jobs through the workflow run jobs API (`gh run view <run> --json jobs`), because a matrix job's `needs` result does not say which entry failed. It then comments on the open issue labelled `deep-nightly`, naming the run and each failed or cancelled job by its matrix name. If no such issue is open, it opens one with that label.
- Only this job gets `actions: read` and `issues: write`; every other job keeps `contents: read`.

Each failure is then triaged into a `known-issue` issue by the usual rules, which set the type and Priority a workflow can't judge. Rejected: relying on someone reading each night's summary, which nothing enforces; and opening `known-issue` issues from the workflow, which can't set their type and Priority.

### D8. Measure before fixing the per-case costs

Measured locally: `GET /batches/:id/processing` takes 0.7–1.2 s per call, and the session tool server's `close()` takes 0.6–2.6 s. A first profile (in `notes.md`) found:

- **Processing read.** The time is production read work. About 550 ms goes to the continuation gates of the session views: each grouped view spends about 86 ms in `resumeOwed` (`groupNeedsWake`) and 38 ms in `deliveryLineages`, and a read has about five views. About 270 ms goes to Start fresh's per-job eligibility, about 64 ms per stopped job. Every other step is under 50 ms.
- **Tool server close.** At close, one connection stays open with no request in flight. It is a socket the client opened and never sent a request on, which Node counts as active rather than idle, so `closeIdleConnections()` leaves it and `app.close()` returns only when the client drops it, 2–3 s later.

Task 1 confirms both on CI before anything is chosen.

- A cause in test support (for example a keep-alive connection the fixture leaves open) is fixed in this change.
- A cause in production code is filed as a known issue with its measurement. It is fixed here only if the fix is small and behavior-preserving, and the read is already covered by `read.query-counts.integration`.

### D9. Shard durations are re-recorded after moves

A moved case shifts time between files and tiers, and a new file takes the median until recorded. PR-I re-records `tests/shard-durations.json` once, from the latest `main` speed report after every other delivery PR has merged, using the same method as `reuse-formed-batches` task 4. Until then a new sibling file takes the median; a shard that outgrows the others in the meantime is accepted, as the job's critical path is checked again after the re-record.

## State, authority and failure behavior

No persisted product state, stored shape or external effect changes, so no state table applies.

The production touches are optional parameters whose defaults reproduce today's behavior exactly:

- `createServer` timeouts;
- the `apply` dependency of `executeManualDispatch`;
- the relay's status-start wait;
- `guestTurn` and bridge timings, which are test support only.

Each gets a test showing the default is unchanged, at the lowest tier its subject allows: a unit test where the module can be imported in one, and an integration test for an option on `src/api/server.ts` (for example the Fastify timeouts), since importing it assembles the app. Test-only overrides are named so a deployment cannot set them by accident; the relay override follows the existing `INTAKE_TEST_*` convention.

## Verification strategy

- **Per PR.**
  - `pnpm test` (unit and policy), `pnpm test:obligations`, and the placement and collection checks.
  - Each moved or new integration and functional file run locally with `pnpm db:intake test:files <file>...`; each moved or new unit file with `pnpm exec vitest run <file>` from `intake-server`.
  - The full Integration and Functional tiers run in CI.
  - A case ledger, the one rule for what may leave a tier. The `Tier baseline` workflow runs on the base and head commits with `fast: true`, so the fast suite's unit cases are counted with the integration and functional ones. Every base case ends in exactly one class:
    - **kept:** it runs once on the head with the same outcome, in the same file or a new one;
    - **removed:** the PR body names it and the kept case that proves the same assertion;
    - **sent to Deep:** a seeded or event-pair case that leaves the CI count under D7. The PR body names the Deep matrix entry and count that still run it.
      No other case may leave the inventory.
      `pnpm tier:reports` does not fetch the fast suite (`.github/scripts/tier_reports.py` skips `intake-shard-fast`). Until it does, the ledger dispatches `Tier baseline` directly (`gh workflow run tier-baseline.yml -f fast=true -f sha=<commit>`) for each commit and downloads every `intake-shard-*` report artifact of both runs, the fast one included.
  - The PR body lists each moved case's old and new file, and the seam test that remains.
- **Speed evidence.** The PR body compares the Intake Tests speed reports of `main` before and the PR head after: tier sums, slowest shard and the critical-path job.
- **Stand-ins.**
  - Each fake (D3, D4, D5) gets a unit test of its own contract.
  - Where it replaces a real process, one kept boundary test shows the real process and the fake agree on the outcome the moved cases assert.
- **Seed counts.** Each changed harness runs once locally at `TEST_PROFILE=deep` before its PR is marked ready, and its first nightly Deep run after merge is checked.

Core flows touched. No flow's behavior changes. Some flows' named server tests change: the moved cases leave the named functional file, and the register keeps naming a test that still proves each side.

| Flow                                                                                                           | What changes                                                                                                                                                                | Evidence after the change                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apply-attachments` (process)                                                                                  | Non-child cases of `stage-preparation` and `record-effects` move to integration (task 2), and most child cases run in process (task 4)                                      | `manual-runner.functional` keeps the physical child. Each named file keeps one case that starts the apply child for an attachment: `stage-preparation.functional` keeps "an entire /3 add-stock run sets the Part image, then adds the stock with both stock photos attached", and `record-effects.functional` keeps "a stock attachment completes on stock placed in a location created by the same run" |
| `approval-prepare`                                                                                             | Preparation cases of `stage-preparation` move to integration                                                                                                                | `routes.preparation-tree.integration` and `manual.functional`; add the new `stage-preparation.integration`                                                                                                                                                                                                                                                                                                |
| `apply-run`, `apply-cancel-recover` (process)                                                                  | No-child cases of `manual.functional` move (task 2)                                                                                                                         | `manual-runner.functional`, `review-apply.spec.ts`; `manual.functional` keeps both dispatch cases, which start the apply child ("manual HTTP/PG approval selects only A…" and "unknown A blocks B…"). Task 4 does not move them                                                                                                                                                                           |
| `target-protection`                                                                                            | No-child cases of `manual.functional` move                                                                                                                                  | `capture-catalogue.integration`; name the new `manual.integration` if the protected cases move                                                                                                                                                                                                                                                                                                            |
| `capture-archive-resume`                                                                                       | All `inbox.functional` cases move to a new `inbox.integration` (task 6, with the preview's photo seeded by SQL)                                                             | `capture.integration`; the register names the new `inbox.integration` in place of the functional file                                                                                                                                                                                                                                                                                                     |
| `capture-media-pipeline` (process)                                                                             | `media-renditions` route and failure cases move with D4                                                                                                                     | `media-renditions.functional` keeps its `gc-main.ts` case; `media-busy-decoder.functional`, `media.spec.ts`                                                                                                                                                                                                                                                                                               |
| `capture-proposed-values` (process)                                                                            | Its only server test is `processing-suggestions.functional`                                                                                                                 | Stays functional unless another functional test proves the flow; the plan does not move it                                                                                                                                                                                                                                                                                                                |
| `processing-images` (process)                                                                                  | Most `image-tools.service` cases move with D5                                                                                                                               | `image-tools.dispatcher.functional`                                                                                                                                                                                                                                                                                                                                                                       |
| `processing-examine` (process)                                                                                 | `session-worker-main.media-removal` may move in process                                                                                                                     | `stage-briefs.functional` keeps the worker; the register names the new integration test at its final path (D1)                                                                                                                                                                                                                                                                                            |
| `live-updates`                                                                                                 | `live.integration`'s heartbeat waits move to `manualClock` (task 7)                                                                                                         | `live.integration` stays integration with the same assertions                                                                                                                                                                                                                                                                                                                                             |
| `agents-overview`                                                                                              | `agent-session-rows.integration`'s arrange moves to bulk SQL (task 9)                                                                                                       | `agent-session-rows.integration` and `session-failures.integration` stay integration with the same assertions                                                                                                                                                                                                                                                                                             |
| `processing-match` (process)                                                                                   | `stage-briefs.functional`'s idle waits may shorten (task 7); `match/start.service.integration`'s `intake/fresh-batch-start` harness drops from 16 to 5 seeds in CI (task 8) | `match/start.service.integration` keeps 5 fresh-batch-start seeds in CI, and Deep runs 160; `match/settle.service.integration`, the flow's registered test, and the other Match suites keep every other case; `stage-briefs.functional` stays functional and keeps its process                                                                                                                            |
| `processing-stages` (process)                                                                                  | `stage-briefs.functional`'s idle waits may shorten (task 7)                                                                                                                 | `stage-briefs.functional`, its only server test, stays functional and keeps its process                                                                                                                                                                                                                                                                                                                   |
| `agent-turn`, `agent-web-tools`, `agent-cancel-recover`, `settings-agents`, `operations-maintenance` (process) | Files lose cases that start no process                                                                                                                                      | Each keeps at least one functional file that starts the process the flow crosses (`shared-vm.functional`, `shared-vm-tools.functional`, `sessions.service.functional`, `provider-status.service.functional`, `operations-recovery.functional`)                                                                                                                                                            |

The obligations check enforces that each named test exists and is of a kind that can prove its side. Review checks that the kept test still exercises the flow.

## Migration, rollout and recovery

Not applicable to product state.

- **Rollout** is per PR. Each PR is independently revertible, because a moved case lives in one file at a time and the stand-ins are additive.
- **Interaction with other PRs.** A PR open while this change is in flight that adds a case to a file that is splitting may land in the wrong half. The tier-baseline comparison catches a case that disappears or runs twice.

## Risks and open decisions

- **A fake drifts from the real process.** Mitigated by D3–D5's kept boundary tests, which assert the same outcomes through the real process.
- **Lower CI counts.** A rare ordering bug can show up nightly instead of on the pull request. This was accepted on 2026-12-19. A nightly Deep failure opens nothing today; task 8 adds the issue step in D7, so a failure is recorded.
- **Committed private keys.** They are test-only and trusted nowhere. Secret scanners may flag them, so the fixture README and a scanner allowlist entry, if one is needed, explain them.
- **Unexplained per-case costs** (D8). If the cause is in production code and not small, the saving moves to a known issue's fix.
- **Speed estimates are from reading code.** Each task confirms its candidates and reports what it actually saved. A candidate that turns out to need its tier stays, and `notes.md` records why.
- Related known issues:
  - [#1001](https://github.com/MitchReyno/InvenTree-Importer/issues/1001) (stale-slots takes about two minutes). Task 5 is a planned fix for part of it.
  - [#956](https://github.com/MitchReyno/InvenTree-Importer/issues/956) (a media-backfill interruption on slow runners). Related to task 7; D4 changes what that file runs.
