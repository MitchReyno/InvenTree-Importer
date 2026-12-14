# Implementation and delivery tasks

## Plan context

Change `inject-the-clock`, linked to BI-055 in [the functionality index](../../../docs/PLANNED_FUNCTIONALITY.md). See the [proposal and reuse assessment](proposal.md) and the [design](design.md); decisions are cited as D1 to D7. No spec delta (`skip_specs: true`): the change is a behaviour-preserving refactor with a lint rule.

Before the first edit in any task, read the [shared](../../../CODE_GUIDELINES.md) and [intake-server](../../../intake-server/CODE_GUIDELINES.md) code guidelines and both testing guides ([root](../../../TESTING.md), [intake server](../../../intake-server/TESTING.md)).

## Completion and commit ordering

Verify each action, check it and stage the `tasks.md` update with the commit that does the work. Review, CI and merge actions stay unchecked until they happen. Record departures, review rounds and their pre-review impact checks in `notes.md`, created when implementation starts.

## Task map and dependencies

| Task | Type | Needs |
| --- | --- | --- |
| 1. Clock, deadline and wait | Enabling code and tests | – |
| 2. Rule, legacy list and checks | Tooling | 1 |
| 3. Guidelines and the Match sweep | Documentation and refactor | 1, 2 |
| 4. Logging and request timing | Refactor | 3 |
| 5. Server modules | Refactor | 3 |
| 6. Media | Refactor | 3 |
| 7. Agent sessions, tools and channels | Refactor | 3 |
| 8. Agent child and the VM guest | Refactor, fixes #481 | 3 |
| 9. Close the legacy list | Tooling and documentation | 4 to 8 |
| 10. Sync specs and archive | Lifecycle | 9 |

Tasks 4 to 8 do not depend on each other's code, but a conversion reaches outside its own file list: the clock is passed down from every entry point that reaches a converted function, in the same PR (D2). A legacy file on that path may pass `systemClock` until its own task; a file that is not on the list cannot (D3).

### Steps every conversion task follows

Tasks 4 to 8 each convert a set of files. For each file:

1. **Count first.** List the functions that will take a clock, trace each one's callers up to every entry point that reaches it, and count the files on those paths and the test call sites. A function with many direct test callers gets a builder in `tests/support` first, or takes a value argument instead (D2). Record the counts in the PR body. Record anything that cannot be converted without hundreds of edits in `notes.md` and raise it before going on.
2. **List readers.** For each deadline that changes from wall to monotonic time, list every reader of that value and every timer set for the same budget, in this file, other files and other processes, and convert them together. Such a deadline that leaves its function becomes a `Deadline` (D4). Put the list in the PR body, with each timer's reference behaviour.
3. **Convert.** Replace each direct read with the clock's reading for its purpose, using the proposal's purpose table: `now()` for deadlines, budgets and durations; `wallNow()` for values stored, shown, sent, or compared with one that was. First check each value for D4's wall-time class: anything written to a file, row, message or identifier, or read after a restart, stays on wall time whatever it is used for. Carry every constant and wait length over unchanged. Round a duration that reaches an integer-only interface as D4 rule 3 says. Move every timer that enforces a converted budget to `clock.after` or `wait`, keeping its `unref()` as `background` (D1, D5). Thread the clock from the entry point, with no default.
4. **Tests.** Pass `manualClock().clock` where a test calls a converted function. Rewrite a test that patched `Date`, `performance` or timers for this code onto the manual clock, after checking what else the patch covered. Where converted deadline logic had no unit test, add one for expiry and one for the in-time path.
5. **Delist.** Remove the file from `legacy` in `intake-server/clock-rule.json`, and its `systemClock` import if it had a bridging one.

Each conversion PR runs, and records in its body with the commit they ran on:

- `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm format:check`.
- `pnpm test:intake` (unit and policy) and `pnpm test:tooling`.
- `pnpm db:intake test:files <file>...` for each integration and functional file that covers a converted file. The full PostgreSQL and process tiers run in CI only.
- The mutation check from the design: one direct read reintroduced fails lint; one converted deadline pointed at `wallNow()` fails its test. Restore from a copy made beforehand.

## PR delivery map

| Bundle | Outcome and included work | Task coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| Plan PR | This plan and the index entry | – | The plan is reviewed before any code | None | Base `main`; branch `docs/inject-the-clock-plan`; `docs(inject-the-clock): plan the injected clock and its lint rule` | Plan review rounds until no blocking finding; Markdown lint; `openspec validate` |
| PR-A | The extended `Clock`, `Deadline`, `wait`, the test doubles, the rule with every unconverted file listed, the guidelines, and the Match sweep taking its clock from `main.ts` | 1, 2, 3 | The rule needs the type, and the guidelines must describe a rule that exists. The Match sweep is the smallest real conversion and proves the pattern end to end | Plan PR merged | Base `main`; branch `refactor/inject-the-clock-rule`; `refactor(inject-the-clock): add the clock rule and legacy list (PR-A)` | Rule and list tests; fast suite; the Match integration files individually; review rounds until clean on the exact head; green CI |
| PR-B | Logging, request timing and the server-only modules read time from the clock | 4, 5 | These files run in the web process or are shared plumbing, and none shares a deadline with `agents` or `media` | PR-A | Base `main`; branch `refactor/inject-the-clock-server`; `refactor(inject-the-clock): pass the clock to server modules (PR-B)` | The conversion checks above; review; green CI including the full tiers |
| PR-C | Media reads time from the clock | 6 | One owner; its deadlines are shared only among media files | PR-A | Base `main`; branch `refactor/inject-the-clock-media`; `refactor(inject-the-clock): pass the clock to media (PR-C)` | As PR-B, plus the decoder process files individually |
| PR-D | Agent sessions, tools, raw output and the host-side channels read time from the clock | 7 | The session worker's files call each other; the two cross-process expiries convert on both of their sides here | PR-A | Base `main`; branch `refactor/inject-the-clock-sessions`; `refactor(inject-the-clock): pass the clock to agent sessions (PR-D)` | As PR-B, plus the seeded harnesses that cover the converted files |
| PR-E | `AgentChild` and the VM guest files read time from the clock; the reap deadline no longer follows the wall clock | 8 | These files are bundled into the guest, so they share one piece of evidence: the bundle builds and runs | PR-A | Base `main`; branch `refactor/inject-the-clock-vm`; `refactor(inject-the-clock): pass the clock to the agent child and VM guest (PR-E)`; body says `Fixes #481` | As PR-B, plus the guest bundle build and, with Mitch's go-ahead, a real-VM smoke run |
| PR-F | The legacy list is empty and its machinery is gone; the documents describe the finished rule | 9 | It can only be done once every conversion has merged | PR-B to PR-E | Base `main`; branch `refactor/inject-the-clock-close`; `refactor(inject-the-clock): remove the legacy list (PR-F)` | Lint over the whole tree with no list; tooling tests; review; green CI |
| PR-Z | Archive the change | 10 | It closes the change once its delivered work has merged | Every other bundle merged | Base `main`; branch `docs/inject-the-clock-archive`; `docs(inject-the-clock): sync specs and archive` | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green |

PR-B to PR-E merge in any order. Each takes a merge of `main` before review if another has landed, and re-runs its checks.

## 1. Clock, deadline and wait

- PR delivery: PR-A.
- Outcome: one `Clock` with a wall reading, a `Deadline` type and a cancellable wait, with test doubles that control all three.
- Scope and approach: `intake-server/src/time/clock.ts` (the wall reading and the `background` timer option), new `time/deadline.ts` and `time/wait.ts`, `intake-server/tests/support/clocks.ts`. D1, D4, D5 and D6.
- Prerequisites: None.
- Acceptance: design D1, D4 to D6; the first verification row that needs them.
- TDD approach: new behaviour, so test first.
- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`.
- Risks and decisions: None.

- [ ] 1.1 RED: unit tests for `deadlineAfter` (remaining time falls with the clock, is a whole number at fractional readings, never negative, `expired` at and after the instant) and `wait` (resolves when the clock reaches the time, rejects on abort with an `AbortError` whose cause is the signal's reason, cancels its timer on abort, rejects at once for an already aborted signal). They fail for lack of the modules.
- [ ] 1.2 GREEN: add `wallNow()` and the `background` option to `Clock` and `systemClock`, export `processStartedAt()`, and add `time/deadline.ts` and `time/wait.ts`. Test with `hasRef()` that a `background` timer is unreferenced and a default one is not.
- [ ] 1.3 Extend `manualClock` with `wallNow()` and `stepWall(ms)`, and `fastClock` with `wallNow()` and `background` passed to its real timer. Test that `stepWall` moves the wall reading and leaves `now()` and pending timers alone, and that advancing moves both.
- [ ] 1.4 Give the hand-built `Clock` in `processing/match/sweep-schedule.test.ts` a `wallNow`, keeping its early-firing `after`. Run the five Match test files and `pnpm typecheck:intake`, and confirm they pass with no other change.

## 2. Rule, legacy list and checks

- PR delivery: PR-A.
- Outcome: lint refuses a direct time read and a `systemClock` import outside the permitted files, and the list of unconverted files cannot grow or go stale.
- Scope and approach: new `tooling/eslint/clock.mjs`, `intake-server/clock-rule.json`, `tooling/clock/legacy-shrinks.cjs`, their tests under `tooling/tests/`, root `eslint.config.mjs`, `.github/workflows/lint.yml`. D3.
- Prerequisites: Task 1.
- Acceptance: design D3 and the first two verification rows.
- TDD approach: test first, against fixture sources.
- Verification: `pnpm test:tooling`, `pnpm lint:readability`, `pnpm lint:tooling`.
- Risks and decisions: the existing `no-restricted-syntax` and `no-restricted-imports` entries for `intake-server/src` must keep working after the merge into one entry per rule; 2.3 checks it.

- [ ] 2.1 RED: `tooling/tests/clock-eslint.test.mjs` runs ESLint with the real config on fixture sources and expects a report for each of `Date.now()`, `Date.now` passed by reference, `new Date()`, `Date()`, `performance.now()`, `performance.timeOrigin`, and a static and a dynamic `systemClock` import in a library file. Controls expect no report for `new Date(value)`, `Date.parse(…)`, an entry point importing `systemClock`, a test file, and a `realTime` file's disable comment with a reason.
- [ ] 2.2 GREEN: write `clock.mjs` and `clock-rule.json`.
  - [ ] 2.2.1 Generate `legacy` with per-file counts by running the rule on the tree, and review it against the proposal's inventory: 153 calls in 53 files, plus the two by-reference sites and the `performance.timeOrigin` read in `shared-vm/credential-process.ts`, so 156 sites in 54 files. Record the command and its totals in `notes.md`.
  - [ ] 2.2.2 Build `entryPoints` as exact paths from what launches a process: `package.json` scripts, the Compose files and Dockerfiles under `tooling/deployment`, `tooling/dev.cjs` and its profile, `scripts/build-guest.cjs`, and every `fork`, `spawn` and `Worker` of an intake source file. Expect the 25 files the design names, with `operations/deployment-provision.ts` under whatever name `main` then gives it (it has since become `deployment-provision.service.ts`); record any difference in `notes.md`.
- [ ] 2.3 Compose the selectors and patterns into `eslint.config.mjs`. Confirm the existing `#test/` import and dynamic-import refusals still fire, and that `dev/fake-main.ts` keeps its exemption from them, by their own tests or a fixture.
- [ ] 2.4 RED then GREEN: `tooling/tests/clock-legacy.test.cjs` and `legacy-shrinks.cjs`.
  - [ ] 2.4.1 A new `legacy` or `realTime` file against the base fails, and so does a higher count for a listed file.
  - [ ] 2.4.2 A new entry passes only when git reports its file as a rename of a listed file, its count is no higher, and that old entry has not been used by another new entry. An unrelated new file beside a deleted listed file fails.
  - [ ] 2.4.3 A listed file that does not exist, or whose actual count differs from its entry, fails.
  - [ ] 2.4.4 A disable comment for these rules that is not one of the reads a `realTime` entry counts fails.
- [ ] 2.5 Run `legacy-shrinks.cjs` in the lint job beside `entries-shrink.cjs`, and add the tests to `pnpm test:tooling`.
- [ ] 2.6 Run `pnpm lint:readability` over the whole tree and confirm no report: every direct read is in a listed file, in `time/`, or in the slicer under its disable.

## 3. Guidelines and the Match sweep

- PR delivery: PR-A.
- Outcome: the documents state the rule, and the Match sweep is the first module with no clock default.
- Scope and approach: `intake-server/CODE_GUIDELINES.md` (a "Time" section: the two readings and when each applies, no default, `Deadline` across a boundary, tied timers, the exception form and list), `intake-server/ARCHITECTURE.md`, `intake-server/TESTING.md` and root `TESTING.md` (manual clock over global mocks; a manual wall start near database time where the two are compared), `docs/PLANNED_FUNCTIONALITY.md`. `processing/match/sweep.ts` loses its `systemClock` default and `main.ts` passes the clock down.
- Prerequisites: Tasks 1 and 2.
- Acceptance: proposal scope items 3 and 5; design D2.
- TDD approach: a refactor under existing coverage; the seeded scheduler and drift sequence tests are the characterization.
- Verification: `pnpm lint:markdown`, link check of the edited documents, `pnpm test:intake`, the Match integration files individually.
- Risks and decisions: None.

- [ ] 3.1 Write the guideline and testing-guide sections, and update the architecture document's description of `time/`.
- [ ] 3.2 Find how the web process starts the sweep, thread `systemClock` from `main.ts` to `startMatchSweep` and `matchSweepRuns`, and remove both defaults. Update their test callers to pass a manual or fast clock explicitly.
- [ ] 3.3 Confirm `sweep.ts` is not on the legacy list and lints clean.
- [ ] 3.4 Update the BI-055 index entry's status and its measured size.

## 4. Logging and request timing

- PR delivery: PR-B.
- Outcome: `events/log.ts` and `events/request-recorder.ts` take the clock, and every entry point passes it when it builds its log.
- Scope and approach: `ProcessLogOptions.now` and `Formatter.now` become a clock; `discardLog` and `recordingLog` follow. Every entry point that calls `processLog` passes `systemClock`. `duration_ms` comes from `clock.now()` differences.
- Prerequisites: Task 3.
- Acceptance: the conversion steps; a log record's time and a request's duration are unchanged in form.
- TDD approach: a refactor under existing coverage, with the log format tests as characterization.
- Verification: the conversion checks, plus the log format and request recorder tests.
- Risks and decisions: 74 source files import `events/log.ts`. Count the `processLog`, `discardLog` and `recordingLog` call sites first; if `discardLog` reads no time it needs no clock.

- [ ] 4.1 Count callers and record the numbers in the PR body.
- [ ] 4.2 Convert `events/log.ts` and every caller, entry points included.
- [ ] 4.3 Convert `events/request-recorder.ts` and its installers.
- [ ] 4.4 Run the conversion checks and delist both files.

## 5. Server modules

- PR delivery: PR-B.
- Outcome: capture, records, header, live, review and Match read time only through the clock.
- Scope and approach: `capture/routes.ts`, `capture/catalogue.ts`, `capture/repository.ts`, `records/existing.ts`, `header/binding.ts`, `header/connection.ts`, `header/work.ts`, `live/projection-gate.ts`, `review/match-gate.ts`, `review/part-attachments.ts`, `review/prepare-selection.ts`, `processing/match/search.ts`, `processing/match/answers.ts`, `processing/match/settle.ts`. The clock reaches routes through `createServer` and each `register` function.
- Prerequisites: Task 3.
- Acceptance: the conversion steps for each file.
- TDD approach: a refactor under existing coverage, plus manual-clock tests where a test patched time (`connection-status.test`, `catalogue.test`) and for deadline logic with none.
- Verification: the conversion checks; the integration files for capture, records, header, review and Match individually.
- Risks and decisions: `review/prepare-selection.ts` creates a deadline that `review/match-gate.ts` and `review/part-attachments.ts` read; they convert in one commit as a `Deadline`. `settle.ts` also runs in the session worker, so its clock is threaded from `session-worker-main.ts` in this PR. If BI-052 has moved a file, convert it at its new path.

- [ ] 5.1 Thread the clock through `createServer` and the route registrations, and update the test support that assembles the app.
- [ ] 5.2 Convert the capture and records files.
- [ ] 5.3 Convert the header files, replacing the epoch `now` and monotonic `elapsed` parameters of `connectionStatus` with one clock.
- [ ] 5.4 Convert `live/projection-gate.ts` and the three review files, with the shared review deadline as a `Deadline`.
- [ ] 5.5 Convert the three Match files, with the search budget as a `Deadline`. Test that the transport receives a whole-millisecond timeout when the clock's readings are fractional.
- [ ] 5.6 Run the conversion checks and delist all fourteen files.

## 6. Media

- PR delivery: PR-C.
- Outcome: media reads time only through the clock.
- Scope and approach: `media/backfill.ts`, `media/blob-store.ts`, `media/decoder-admission.ts`, `media/decoder-dispatcher.ts`, `media/dispatcher-client.ts`, `media/drain.ts`, `media/figure-render-consumer.ts`, `media/figure-renders.ts`, `media/gc-main.ts`, `media/local-launcher.ts`, and the media entry points that pass the clock.
- Prerequisites: Task 3.
- Acceptance: the conversion steps for each file.
- TDD approach: a refactor under existing coverage; `media-backfill.functional`, `question-figures.integration` and `image-tools.dispatcher.functional` already pass a fake `() => Date` and move to the manual clock.
- Verification: the conversion checks; the media and decoder files individually, with the decoder images built first.
- Risks and decisions: `figure-renders.ts` compares JavaScript wall time with database timestamps; that stays, through `wallNow()`. `collectReleasedBlob` ignores an injected clock today and will take one. #508 stays open: keep its `TODO(#508)` and do not change the reservation's bound.

- [ ] 6.1 Convert `backfill.ts` and `figure-renders.ts`, replacing their `() => Date` parameters.
- [ ] 6.2 Convert `blob-store.ts` and `gc-main.ts`, keeping the GC age check on wall time.
- [ ] 6.3 Convert the admission, dispatcher, client and launcher deadlines to monotonic time, with tied waits on the clock.
- [ ] 6.4 Convert the two sweep schedules in `drain.ts` and `figure-render-consumer.ts`.
- [ ] 6.5 Run the conversion checks and delist all ten files.

## 7. Agent sessions, tools and channels

- PR delivery: PR-D.
- Outcome: the session worker's own files, the agent tools, raw output and the host-side channels read time only through the clock.
- Scope and approach: `agents/credential-commands.ts`, `agents/credential-command-channel.ts`, `agents/provider-status.ts`, `agents/provider-status-channel.ts`, `agents/failure-model.ts`, `agents/model-catalog/worker.ts`, `agents/raw-output.ts`, `agents/raw-output-storage.ts`, `agents/session/session-execution.ts`, `session-runner.ts`, `session-worker-main.ts`, `sessions.ts`, `slots.ts`, `agents/tools/handlers.ts`, `inbox.ts`, `outbox.ts`.
- Prerequisites: Task 3.
- Acceptance: the conversion steps for each file; D4's cross-process rule for the two channels.
- TDD approach: a refactor under existing coverage, plus RED `stepWall` regressions for both channels: a wall step while a reply is pending does not change how long the client or the server waits. Expected failure before conversion: the wait moves with the step.
- Verification: the conversion checks; the seeded harnesses that cover these files (turn errors, raw-output redaction and storage, continuation) at the quick profile locally and the CI profile in CI; the session and channel integration and functional files individually.
- Risks and decisions: `sessions.ts` and `failure-model.ts` have many test importers; count first and prefer a value argument for a single stamp. The raw-output cutoff is also read in PR-E's files; it stays a monotonic number, so neither PR waits for the other. `raw-output.ts`'s `RawOutputSink` is also built in `guest-turn.ts` and `worker-turn.ts`, both on the legacy list, which pass `systemClock` until task 8. The slicer keeps its real-time read and its `realTime` entry. The status rate limit in `handlers.ts` keeps comparing wall time with a database timestamp.

- [ ] 7.1 Count callers of the widely used functions and decide, per function, between a clock and a value argument. Record the decisions in the PR body.
- [ ] 7.2 Convert the wall stamps: `failure-model.ts`, `sessions.ts`, `slots.ts`, `inbox.ts`, `outbox.ts` and `session-runner.ts`'s `finishedAt`.
- [ ] 7.2a Convert `session-execution.ts`'s wake bucket to `wallNow()`, keeping the current and previous bucket lookups. Test that a sweep under a clock with a different monotonic origin finds the workflow an earlier sweep enqueued and does not enqueue a second.
- [ ] 7.3 Convert `model-catalog/worker.ts` and `provider-status.ts`, replacing their `() => Date` and monotonic parameters with one clock.
- [ ] 7.4 Convert the two channels and `credential-commands.ts`.
  - [ ] 7.4.1 RED: the `stepWall` regressions above, for the credential command channel and the provider-status channel, on the client and the server side.
  - [ ] 7.4.2 GREEN: the sender stamps `expires_at` from `wallNow()` and takes its own `Deadline` from its budget. The receiver takes a local `Deadline` from `expires_at - wallNow()` once at receipt. Listener setup, the cleanup budget, both `notifyBefore` calls and the server's reply after its work all use the local `Deadline`. Admission and replay bookkeeping keep comparing `expires_at` with `wallNow()`; `nondecreasingClock` wraps the clock's wall reading.
  - [ ] 7.4.3 Confirm the credential replay fence still refuses a replayed command after a wall step, and that the provider-status client's timer stays referenced.
- [ ] 7.5 Convert `raw-output.ts` and `raw-output-storage.ts`. `until` and the capture cutoff stay monotonic numbers (D4), with tied timers on the clock. Leave `session-adapters.ts` and the shared-VM readers of the cutoff reading the same number.
- [ ] 7.6 Convert the deadlines in `session-runner.ts`, `session-worker-main.ts` and `handlers.ts`. The turn-abort timer and the raw-output cutoff in `session-runner.ts` serve one turn budget and convert together. Turn deadlines stay inside their `DBOS.runStep` callbacks.
- [ ] 7.7 Run the conversion checks and delist all sixteen files.

## 8. Agent child and the VM guest

- PR delivery: PR-E.
- Outcome: `AgentChild` and the shared-VM files read time only through the clock, and the reap deadline is monotonic.
- Scope and approach: `agents/child.ts` and `agents/shared-vm/` `claude-credential.ts`, `codex-login.ts`, `coordinator.ts`, `credential-command.ts`, `credential-process.ts`, `credential-versions.ts`, `guest-turn.ts`, `lane-offers.ts`, `raw-output-trailer.ts`, `turn-timing.ts`, `worker-turn.ts`, with the five guest entry points passing `systemClock`. `child-lifecycle.ts` and `tool-client.ts` read no time but carry the child's drain wake and the cutoff, so they are on the path.
- Prerequisites: Task 3. Set #481's status to In progress when this task starts.
- Acceptance: the conversion steps for each file; #481's behaviour.
- TDD approach: RED for #481: with a manual clock, `stepWall` during `close()` does not move the reap deadline or the force point. Expected failure before conversion: both move. The rest is a refactor under the child lifecycle and differential harnesses.
- Verification: the conversion checks; the child lifecycle, child differential and shared-VM unit and functional files individually; `node intake-server/scripts/build-guest.cjs`; a real-VM smoke run on `bench-agent-m1-local` if Mitch gives the go-ahead, otherwise state that guest evidence is the bundle build and in-process tests.
- Risks and decisions: `child-differential.functional` mocks `Date.now`, `performance.now` and a global at once; check what each mock covers before removing it. The two frozen readings in `guest-turn.ts` and `worker-turn.ts` become value arguments. `coordinator.ts` pairs `AbortSignal.timeout` with `Date.now` end times in five places; each pair converts together.

- [ ] 8.1 RED: the #481 regression.
- [ ] 8.2 GREEN: convert `child.ts`, with its lifecycle timeouts, drain wake and reap loop on the clock, the drain wake staying unreferenced. Remove `TODO(#481)`.
- [ ] 8.3 Convert `lane-offers.ts` and `coordinator.ts` together, since the coordinator owns the lanes' time. `within_ms` sent to the guest stays a whole number; test the guest's status and catalogue parsers with deadlines taken at fractional readings.
- [ ] 8.4 Convert the raw-output trailer and the two turn files, keeping the cutoff a monotonic number in process and a remaining duration on the wire, the frozen greeting and acceptance readings as value arguments, and the trailer expiry timer unreferenced.
- [ ] 8.5 Convert the credential files and `codex-login.ts`, replacing their `() => Date` and monotonic options with one clock.
  - [ ] 8.5.1 The Codex login's `expires` stays on `wallNow()` as an integer, because it is kept in the completion record. Test a completed sign-in polled through a fresh store under a clock with a different monotonic origin.
  - [ ] 8.5.2 `credential-process.ts` takes the process start time as a value from its entry point, which gets it from `processStartedAt()` in `time/clock.ts`. The marker's content is unchanged.
- [ ] 8.6 Convert `turn-timing.ts`.
- [ ] 8.7 Build the guest bundle and run the guest unit and functional files.
- [ ] 8.8 Run the conversion checks and delist all twelve files.
- [ ] 8.9 Ask Mitch for a real-VM smoke run and record its result, or record that it was not run.

## 9. Close the legacy list

- PR delivery: PR-F.
- Outcome: no legacy list exists; the rule covers every non-test intake-server source file.
- Scope and approach: `intake-server/clock-rule.json`, `tooling/eslint/clock.mjs`, `tooling/clock/legacy-shrinks.cjs` and its tests, the guidelines, the index entry.
- Prerequisites: Tasks 4 to 8 merged.
- Acceptance: proposal outcome 2; design D3's end state.
- TDD approach: tooling; its tests change with it.
- Verification: `pnpm lint:readability` over the whole tree, `pnpm test:tooling`, a fresh run of the proposal's search showing no direct read outside `time/` and the `realTime` file.
- Risks and decisions: a file added to the list by a move during the change must be converted here if nothing else did.

- [ ] 9.1 Confirm `legacy` is empty; convert any straggler under the conversion steps.
- [ ] 9.2 Remove the `legacy` key, its handling in `clock.mjs` and the growth check for it. Keep the `realTime` growth and staleness checks.
- [ ] 9.3 Confirm no non-entry-point file imports `systemClock`.
- [ ] 9.4 Update the guidelines to drop the legacy wording, and re-run the search for the PR body.
- [ ] 9.5 Check each open item in `notes.md` about merged behaviour has a known issue.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.
- Outcome: every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`.
- Prerequisites: Every other task is complete and every other PR bundle has merged.
- Verification: `pnpm openspec:overlap --change inject-the-clock`, strict validation of the change, and no unchecked box left in `tasks.md`.

- [ ] 10.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask Mitch how to handle it.
- [ ] 10.2 Run `pnpm openspec:overlap --change inject-the-clock`. The change declares `skip_specs: true`, so there is nothing to sync.
- [ ] 10.3 Record the final open items in `notes.md`, archive the change, and update the BI-055 index entry's status and links to the archived path.

## Delivery evidence and lifecycle follow-up

For each bundle, record the reviewed commit, the check results and the published and merged state in its PR description after they exist. Before publication, run the impact analysis pass on the staged content, make the adversarial pass, and get an independent read-only review of the exact head; fix and re-review until a round finds nothing blocking. Attach evidence to the PR, not the repository.

Findings outside a PR's scope become known issues with a priority and are listed in the PR body and `notes.md`. The blocking bar for the conversion PRs: a changed wait length, a changed stored or sent value, a deadline compared in mixed units, or a production path left on a default clock. Test-only and wording findings are fixed in batch.

The BI-055 entry moves to In progress when PR-A opens and to Done only after PR-F has merged. PR-Z then archives the change.
