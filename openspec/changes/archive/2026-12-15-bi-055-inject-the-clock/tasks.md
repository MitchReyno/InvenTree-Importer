# Implementation and delivery tasks

## Plan context

Change `bi-055-inject-the-clock`, linked to BI-055 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md). See the [proposal and reuse assessment](proposal.md) and the [design](design.md); decisions are cited as D1 to D8. D8 (2026-12-15) replaces D2's clock argument with a process-wide clock; tasks 1 to 5 were done under D2 and are kept as the record of that work. No spec delta (`skip_specs: true`): the change is a behaviour-preserving refactor with a lint rule.

Before the first edit in any task, read the [shared](../../../../CODE_GUIDELINES.md) and [intake-server](../../../../intake-server/CODE_GUIDELINES.md) code guidelines and both testing guides ([root](../../../../TESTING.md), [intake server](../../../../intake-server/TESTING.md)).

## Completion and commit ordering

Verify each action, check it and stage the `tasks.md` update with the commit that does the work. Review, CI and merge actions stay unchecked until they happen. Record departures, review rounds and their pre-review impact checks in `notes.md`, created when implementation starts.

## Task map and dependencies

| Task                                                             | Type                                     | Needs   |
| ---------------------------------------------------------------- | ---------------------------------------- | ------- |
| 1. Clock and test doubles                                        | Enabling code and tests                  | –       |
| 2. Rule, legacy list and checks                                  | Tooling                                  | 1       |
| 3. Guidelines and the Match sweep                                | Documentation and refactor               | 1, 2    |
| 4. Logging and request timing                                    | Refactor                                 | 3       |
| 5. Server modules                                                | Refactor                                 | 3       |
| 6. The process-wide clock                                        | Enabling code, tooling and documentation | 5       |
| 7. Media                                                         | Refactor                                 | 6       |
| 8. Remove the threaded clock from logging and the server modules | Refactor                                 | 6       |
| 9. Agent sessions, tools and channels                            | Refactor                                 | 6       |
| 10. Agent child and the VM guest                                 | Refactor                                 | 6       |
| 11. Close the legacy list                                        | Tooling and documentation                | 7 to 10 |
| 12. Sync specs and archive                                       | Lifecycle                                | 11      |

From task 7 on, a conversion edits only the files that read time and their tests: nothing is threaded (D8), so tasks 7 to 10 land in any order. The rest of this paragraph describes tasks 4 and 5 as they were done under D2. Tasks 4 to 8 as first planned did not depend on each other's code, but a conversion reaches outside its own file list: the clock is passed down from every entry point that reaches a converted function, in the same PR (D2). A legacy file on that path may pass `systemClock` until its own task; a file that is not on the list cannot (D3). A file takes the clock from its caller instead wherever the caller already has one, so tasks 4 to 8 can land in any order (D1).

### Steps every conversion task follows

Tasks 7, 9 and 10 each convert a set of files (tasks 4 and 5 followed the same steps with a clock argument where these say the process-wide clock). For each file:

1. **Count first.** List the direct reads that sit inside a database write, with `node tooling/data-layer/ownership.cjs report <module>`; each moves with its statement to the owner's repository function, which takes the clock's wall reader and calls it where the read is today (D4). List the functions that will take a clock, and for each that has an injected time today the direct reads reachable from it (D1's separate inputs). Then trace each function's callers up to every entry point that reaches it, searching the whole repository and not only `intake-server/src`: scripts, `tooling/` and the inline Node programs in shell tests import intake source too. Then count the files on those paths and the test call sites. A function with many direct test callers gets a builder in `tests/support` first, or takes a value argument instead (D2). Record the counts in the PR body. Record anything that cannot be converted without hundreds of edits in `notes.md` and raise it before going on.
2. **Convert, one expression at a time.** `new Date()` becomes `clock.wallNow()`, `Date.now()` becomes `clock.epochMs()`, and `performance.now()` becomes `clock.now()` (D1). Change nothing else: no read changes clock or moves to a different point in the code, no deadline changes unit, no rounding is added or removed, and no timer is touched (D4, D5). A function with an injected time whose callees also read a global keeps the two as separate clocks (D1). Remove an existing `now` parameter, reading the member D1's second table gives from the process-wide clock, after checking it is not a same-member split (D8). Put the clock in the function's options or dependencies object, or last; never before an existing positional parameter, and never so that an argument a caller may omit becomes present (D2).
3. **Tally.** Per file, count the reads of each kind removed and the clock reads of each kind added, and note any replaced by a value argument and any that moved with a database statement, each as a pair of the file it left and the repository file it arrived in. After matching those pairs the two must match per file (D4). Put the table in the PR body.
4. **Tests.** A test file that reaches a converted read calls `useSystemClock()` once, so its mocks and expectations are unchanged (D6, D8). A test that passed a fake `now` installs a clock with the same readings through `useClock` or `withClock`. A test that replaces a global after building a subject that captured it by reference installs a `capturedClock()` made beforehand. Change no expectation; a test that needs one changed is a finding, not an edit.
5. **Delist.** Remove the file from `legacy` in `intake-server/clock-rule.json` once it has no direct read left, and remove its `systemClock` import if it had a bridging one.

Each conversion PR runs, and records in its body with the commit they ran on:

- `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm format:check`.
- `node tooling/data-layer/ownership.cjs check`, after regenerating the map if a statement moved.
- `pnpm test:intake` (unit and policy) and `pnpm test:tooling`.
- `pnpm db:intake test:files <file>...` for each integration and functional file that covers a converted file. The full PostgreSQL and process tiers run in CI only.
- A start of each entry point the PR touches that can be started locally, or the process test that starts it, to show nothing reads time before the install.
- For a function whose signature the PR changes and that the deployment smoke tests call against a previous image, a check that the old signature still accepts the new call: `createServer` and `registerCapture` through `tests/support/processing.ts`, `startSessionBridge` and `runSessionTurn` through `shared-vm-cancellation.functional`, and `decodeIsolated` in `decoder-dispatch.sh`. Compare each call with the signature at `main` before the PR and list them in the PR body. No CI job runs those smoke tests; say whether they were run.
- The mutation check from the design: one direct read reintroduced in a converted file fails lint. Restore from a copy made beforehand.

## PR delivery map

| Bundle  | Outcome and included work                                                                                                                                | Task coverage | Why this boundary is sensible                                                                                                                                   | Prerequisites and merge order | Base, branch and subject                                                                                                                                      | Verification and merge gates                                                                                                                                                                                               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan PR | This plan, the index entry and the BI-062 follow-up scaffold                                                                                             | –             | The plan is reviewed before any code                                                                                                                            | None                          | Base `main`; branch `docs/inject-the-clock-plan`; `docs(inject-the-clock): plan the injected clock and its lint rule`                                         | Plan review rounds until no blocking finding; Markdown lint; `openspec validate`                                                                                                                                           |
| PR-A    | The extended `Clock`, the test doubles, the rule with every unconverted file listed, the guidelines, and the Match sweep taking its clock from `main.ts` | 1, 2, 3       | The rule needs the type, and the guidelines must describe a rule that exists. The Match sweep is the smallest real conversion and proves the pattern end to end | Plan PR merged                | Base `main`; branch `refactor/inject-the-clock-rule`; `refactor(inject-the-clock): add the clock rule and legacy list (PR-A)`                                 | Rule and list tests; fast suite; the Match integration files individually; review rounds until clean on the exact head; green CI                                                                                           |
| PR-B    | Logging, request timing and the server-only modules read time from the clock                                                                             | 4, 5          | These files run in the web process or are shared plumbing                                                                                                       | PR-A                          | Base `main`; branch `refactor/inject-the-clock-server`; `refactor(inject-the-clock): pass the clock to server modules (PR-B)`                                 | The conversion checks above; review; green CI including the full tiers                                                                                                                                                     |
| PR-C    | Superseded. [#901](https://github.com/MitchReyno/InvenTree-Importer/pull/901) converted media under D2 and is kept as an unmerged draft for comparison   | –             | D8 replaced its approach                                                                                                                                        | –                             | Branch `refactor/inject-the-clock-media`                                                                                                                      | Not merged                                                                                                                                                                                                                 |
| PR-G1   | This plan revision, the process-wide clock with its install, helpers and rule, and media reading time from it                                            | 6, 7          | The mechanism needs one real conversion to prove it, and media is the area D2's version of the same work covers, so the two can be compared                     | PR-B                          | Base `main`; branch `refactor/inject-the-clock-global`; `refactor(inject-the-clock): add the process-wide clock and convert media (PR-G1)`                    | The conversion checks; the clock and rule tests; the media and decoder files individually; review; green CI including the full tiers                                                                                       |
| PR-G2   | Logging, request timing and the server modules read the process-wide clock, and no longer take one                                                       | 8             | It undoes one decision across the files two PRs touched                                                                                                         | PR-G1                         | Base `main`; branch `refactor/inject-the-clock-unthread`; `refactor(inject-the-clock): read the process-wide clock in logging and the server modules (PR-G2)` | As PR-G1, with PR-B's test files                                                                                                                                                                                           |
| PR-D    | Agent sessions, tools, raw output and the host-side channels read time from the clock                                                                    | 9             | The session worker's files call each other                                                                                                                      | PR-G1                         | Base `main`; branch `refactor/inject-the-clock-sessions`; `refactor(inject-the-clock): read the clock in agent sessions (PR-D)`                               | As PR-G1, plus the seeded harnesses that cover the converted files                                                                                                                                                         |
| PR-E    | `AgentChild` and the VM guest files read time from the clock                                                                                             | 10            | These files are bundled into the guest, so they share one piece of evidence: the bundle builds and runs                                                         | PR-G1                         | Base `main`; branch `refactor/inject-the-clock-vm`; `refactor(inject-the-clock): read the clock in the agent child and VM guest (PR-E)`                       | As PR-G1, plus the guest bundle build and, with Mitch's go-ahead, a real-VM smoke run                                                                                                                                      |
| PR-F    | The legacy list is empty and its machinery is gone; the documents describe the finished rule                                                             | 11            | It can only be done once every conversion has merged                                                                                                            | PR-G1, PR-G2, PR-D, PR-E      | Base `main`; branch `refactor/inject-the-clock-close`; `refactor(inject-the-clock): remove the legacy list (PR-F)`                                            | Lint over the whole tree with no list; tooling tests; review; green CI                                                                                                                                                     |
| PR-Z    | Archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then.         | 12            | It closes the change once its delivered work has merged                                                                                                         | Every other bundle merged     | Base `main`; branch `docs/inject-the-clock-archive`; `docs(inject-the-clock): sync specs and archive`                                                         | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green |

PR-G2, PR-D and PR-E merge in any order after PR-G1. Each takes a merge of `main` before review if another has landed, and re-runs its checks. Because no read changes clock, a value produced in one PR's files and read in another's stays on one clock whichever lands first.

## 1. Clock and test doubles

- PR delivery: PR-A.

- Outcome: `Clock` has its two wall readings, and the test doubles control them.

- Scope and approach: `intake-server/src/time/clock.ts`, `intake-server/tests/support/clocks.ts`, `processing/match/sweep-schedule.test.ts`. D1 and D6.

- Prerequisites: None.

- Acceptance: design D1 and D6; the "doubles" verification row.

- TDD approach: new behaviour, so test first.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`.

- Risks and decisions: None.

- [x] 1.1 RED: unit tests that `manualClock`'s `wallNow()` and `epochMs()` start at its wall start and advance with the clock, that `stepWall` moves the wall readings and leaves `now()` and pending timers alone, that after a fractional advance `now()` keeps the fraction while `epochMs()` is a whole number equal to `wallNow().getTime()`, that `fastClock`'s wall members advance at its speed and are whole, and that a `capturedClock()` made before a mock keeps real time after it. Also that under `t.mock.method(Date, 'now')` `systemClock.epochMs()` follows the mock and `wallNow()` does not, that both follow `t.mock.timers` with `Date`, and that `now()` follows a mocked `performance.now`. They fail for lack of the members.

- [x] 1.2 GREEN: add `wallNow()` and `epochMs()` to `Clock` and `systemClock`, extend both doubles and add `capturedClock()`. `processStartedAt()` is added in task 10 with its caller, so no export is unused here.

- [x] 1.3 Give the hand-built `Clock` in `processing/match/sweep-schedule.test.ts` the wall members, keeping its early-firing `after`. Run the five Match test files and `pnpm typecheck:intake`, and confirm they pass with no other change.

## 2. Rule, legacy list and checks

- PR delivery: PR-A.

- Outcome: lint refuses a direct time read and a `systemClock` import outside the permitted files, and the list of unconverted files cannot grow or go stale.

- Scope and approach: new `tooling/eslint/clock.mjs`, `intake-server/clock-rule.json`, `tooling/clock/legacy-shrinks.cjs`, their tests under `tooling/tests/`, root `eslint.config.mjs`, `tooling/tests/formatting.test.mjs`, `.github/workflows/lint.yml`, and `.github/scripts/ci_paths.py` if 2.6 finds it needs the new path. D3.

- Prerequisites: Task 1.

- Acceptance: design D3 and the first two verification rows.

- TDD approach: test first, against fixture sources and temporary git repositories.

- Verification: `pnpm test:tooling`, `pnpm test:formatting`, `pnpm lint:readability`, `pnpm lint:tooling`, `pnpm lint:unused`.

- Risks and decisions: the existing `no-restricted-syntax` and `no-restricted-imports` entries for `intake-server/src` must keep applying to every file, legacy files included; 2.1 and 2.3 check it. D3's three known gaps are accepted and are not tested for.

- [x] 2.1 RED: `tooling/tests/clock-eslint.test.mjs` runs ESLint with the real config on fixture sources, in a fixture project with real TypeScript file paths and its own `clock-rule.json` so conversions do not change its cases, and expects a report for each of `Date.now()`, `Date.now` passed by reference, `new Date()`, `Date()`, `performance.now()`, `performance.timeOrigin`, a static and a dynamic `systemClock` import, and a `processStartedAt` import in a library file, and for a dynamic `#test/` import in a legacy file. Controls expect no report for `new Date(value)`, `Date.parse(…)`, an entry point importing `systemClock`, a legacy file importing it and reading time directly, a test file, and a `realTime` file's disable comment with a reason.

- [x] 2.2 GREEN: write `clock.mjs` and `clock-rule.json`.
  - [x] 2.2.1 Leave `realTime` empty: the slicer's file stays on `legacy` until task 7, where a disable comment would be unused. Generate `legacy` by running the clock's read rules over the tree, and review it against the proposal's inventory: 153 calls in 53 files, plus the two by-reference sites and the `performance.timeOrigin` read in `shared-vm/credential-process.ts`, so 156 sites in 54 files. Record the command and its totals in `notes.md`, with the reason for any difference from `main` having moved.
  - [x] 2.2.2 Build `entryPoints` as exact paths from what launches a process: `package.json` scripts, the Compose files and Dockerfiles under `tooling/deployment`, `tooling/dev.cjs` and its profile, `scripts/build-guest.cjs`, and every `fork`, `spawn` and `Worker` of an intake source file. Expect the 25 files the design names, with `operations/deployment-provision.ts` under whatever name `main` then gives it (it has since become `deployment-provision.service.ts`); record any difference in `notes.md`.

- [x] 2.3 Compose the selectors and patterns into `eslint.config.mjs` so a legacy file keeps the existing entries and every other file gets the clock's as well. Confirm the existing `#test/` import and dynamic-import refusals still fire, and that `dev/fake-main.ts` keeps its exemption from them, by their own tests or a fixture. Add `tooling/eslint/clock.mjs` and `intake-server/clock-rule.json` to the files `tooling/tests/formatting.test.mjs` copies into its fixture, and run `pnpm test:formatting`.

- [x] 2.4 RED then GREEN: `tooling/tests/clock-legacy.test.cjs` and `legacy-shrinks.cjs`.
  - [x] 2.4.1 On temporary git repositories with a base list: a new `legacy` path fails; a removed one passes.
  - [x] 2.4.2 A new path passes when git reports it as a rename of a listed file and that old path has not been used by another new path. An unrelated new file beside a deleted listed file fails.
  - [x] 2.4.3 With no list at the base: a list whose paths all exist in the base commit passes, and one naming a file the pull request adds fails.
  - [x] 2.4.4 Against the real tree: a listed file that does not exist, or that has no report under the clock's read rules, fails. A disable comment for these rules outside a `realTime` file, or a `realTime` count that differs from the file's disable comments, fails.

- [x] 2.5 Run `legacy-shrinks.cjs` in the lint job beside `entries-shrink.cjs`, and add the tests to `pnpm test:tooling`.

- [x] 2.6 Run `pnpm lint:readability` and confirm its only reports are the `systemClock` import in `processing/match/sweep.ts`, which task 3 removes; every direct read is in a listed file or in `time/clock.ts`. Run `.github/scripts/ci_paths.py`'s classifier on a change to `intake-server/clock-rule.json` alone and confirm it selects the lint job; add the path to the classifier and its test if it does not.

## 3. Guidelines and the Match sweep

- PR delivery: PR-A.

- Outcome: the documents state the rule, and the Match sweep is the first module with no clock default.

- Scope and approach: `intake-server/CODE_GUIDELINES.md` (a "Time" section: the two readings, no default, a conversion keeps the reading it had, timers are outside the rule, the exception form and list, and the three known gaps as things review looks for), `intake-server/ARCHITECTURE.md`, `intake-server/TESTING.md` and root `TESTING.md` (pass `systemClock` to keep a test as it is or a manual clock to control reads; one clock for a value's producer and its readers; a manual clock does not drive timers), `docs/PLANNED_FUNCTIONALITY.md`. `processing/match/sweep.ts` (since renamed `sweep.service.ts`) loses its `systemClock` default and `main.ts` passes the clock down.

- Prerequisites: Tasks 1 and 2.

- Acceptance: proposal scope items 3 and 5; design D2.

- TDD approach: a refactor under existing coverage; the seeded scheduler and drift sequence tests are the characterization.

- Verification: `pnpm lint:markdown`, link check of the edited documents, `pnpm test:intake`, the Match integration files individually.

- Risks and decisions: None.

- [x] 3.1 Write the guideline and testing-guide sections, and update the architecture document's description of `time/`.

- [x] 3.2 Find how the web process starts the sweep, thread `systemClock` from `main.ts` to `startMatchSweep` and `matchSweepRuns`, and remove both defaults. Update their test callers to pass a clock explicitly.

- [x] 3.3 Confirm `sweep.ts` is not on the legacy list and lints clean.

- [x] 3.4 Run `pnpm lint:readability` over the whole tree and confirm no report. This is PR-A's lint gate.

- [x] 3.5 Update the BI-055 index entry's status.

## 4. Logging and request timing

- PR delivery: PR-B.

- Outcome: `events/log.ts` and `events/request-recorder.ts` take the clock, and every entry point passes it when it builds its log.

- Scope and approach: `ProcessLogOptions.now` and `Formatter.now` become a clock; `discardLog` and `recordingLog` follow. Every entry point that calls `processLog` passes `systemClock`. `events/entrypoint.ts`'s `runEntrypoint` is not an entry point: it takes the clock as an argument, and each entry point that calls it passes `systemClock`. `duration_ms` keeps its `performance.now()` readings through `clock.now()`.

- Prerequisites: Task 3.

- Acceptance: the conversion steps; a log record's time and a request's duration are unchanged.

- TDD approach: a refactor under existing coverage, with the log format tests as characterization.

- Verification: the conversion checks, plus the log format and request recorder tests.

- Risks and decisions: 74 source files import `events/log.ts`. `discardLog` stamps a record when its logger is redirected, so it takes a clock too; 36 non-test and 84 test call sites construct one on 2026-12-15, 16 of the former as a default. Count the `processLog`, `discardLog` and `recordingLog` call sites first. `agents/raw-output-events.ts` builds its process-wide instance with a `discardLog()` default when the module loads; 4.4 moves that (D2).

- [x] 4.1 Count callers and record the numbers in the PR body.

- [x] 4.2 Convert `events/log.ts` and every caller, entry points and `runEntrypoint` included.

- [x] 4.3 Convert `events/request-recorder.ts` and its installers.

- [x] 4.4 `RawOutputEvents` holds no logger until `attach` and drops an event emitted before it (D2). Add the rule to the guidelines' "Time" section: a process that uses `rawOutputEvents` attaches a logger at start. List every entry point whose import graph reaches `agents/raw-output-events.ts`, with the command used, in the PR body. The four that attach a logger today keep doing so (`session-worker-main.ts`, `shared-vm/credential-main.ts`, `shared-vm/guest-main.ts`, `shared-vm/tool-worker.ts`); confirm each attaches before anything that can emit runs. Every other one attaches `discardLog(systemClock)` at start, which is what the default gave it. Tests that relied on the default attach a discard logger. Replace each other `discardLog()` default with the caller's logger or a clock passed in, as D2 says for any default.

- [x] 4.5 Run the conversion checks and delist both files.

## 5. Server modules

- PR delivery: PR-B.

- Outcome: capture, records, header, live, review and Match read time only through the clock.

- Scope and approach: `capture/routes.ts`, `capture/catalogue.ts`, `capture/capture.service.ts`, `records/existing.ts`, `header/binding.ts`, `header/connection.ts`, `header/work.ts`, `live/projection-gate.ts`, `review/match-gate.service.ts`, `review/part-attachments.service.ts`, `review/prepare-selection.service.ts`, `processing/match/search.service.ts`, `processing/match/answers.service.ts`, `processing/match/settle.service.ts`. The clock reaches routes through `createServer` and each `register` function.

- Prerequisites: Task 3.

- Acceptance: the conversion steps for each file.

- TDD approach: a refactor under existing coverage.

- Verification: the conversion checks; the integration files for capture, records, header, review and Match individually.

- Risks and decisions: `connectionStatus` takes an epoch `now` and a monotonic `elapsed`; both come from one clock, and `completed.at` keeps stamping `observed_at` and marking a future-dated observation stale from the wall reading, so `connection-status.test.ts`'s backward-step case passes unchanged. `settle.ts` also runs in the session worker, so its clock is threaded from `session-worker-main.ts` in this PR. If BI-052 has moved a file, convert it at its new path. If it has split one so that git reports no rename, the new service takes the clock as any new file must, and the old file leaves the legacy list once it has no direct read left.

- [x] 5.1 Thread the clock through `createServer` and the route registrations, and update the test support that assembles the app.

- [x] 5.2 Convert the capture and records files.

- [x] 5.3 Convert the header files, replacing `connectionStatus`'s two time parameters with one clock.

- [x] 5.4 Convert `live/projection-gate.ts` and the three review files.

- [x] 5.5 Convert the three Match files. `settle.ts` stamps time inside database writes, which move to the Match repository with the clock's wall reader, called at the same expression, after the result digest as today (D4). The sweep's clock and settlement's wall reading are separate inputs today (D1): `match.integration`'s lost-listener case drives the sweep with a `fastClock` while `settle.ts` stamps real time. Keep them separate, with production passing one clock for both.

- [x] 5.6 Run the conversion checks and delist all fourteen files.

## 6. The process-wide clock

- PR delivery: PR-G1.

- Outcome: `time/clock.ts` exports the process-wide `clock` and `installClock`; every entry point and fixture process installs `systemClock` first; tests have the install helpers; the rule and the guidelines describe D8.

- Scope and approach: `intake-server/src/time/clock.ts`, a new `src/time/install.ts`, the 25 entry points in `clock-rule.json`, the fixture processes under `intake-server/tests/fixtures` and `tests/qualification`, `tests/support/clocks.ts`, `tooling/eslint/clock.mjs`, `eslint.config.mjs`, `intake-server/CODE_GUIDELINES.md`, `intake-server/ARCHITECTURE.md`, both testing guides.

- Prerequisites: Task 5 (merged).

- Acceptance: design D8.

- TDD approach: unit tests first for the install guard, the throw before install and the facade following a swap; rule fixtures first for the new import refusals.

- Verification: `src/time/clock.test.ts`, `tests/app/clocks.test.ts`, `tooling/tests/clock-eslint.test.mjs`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm test:intake`, and one process test per kind of entry point this task can start locally.

- Risks and decisions: the code PR-A and PR-B converted keeps its clock parameters until task 8, so both styles exist side by side: a parameter named `clock` shadows the import, and both read `systemClock` in production. An entry point that both installs and passes `systemClock` is correct in the meantime.

- [x] 6.1 RED then GREEN: `installClock` refuses a second install and returns the function that removes the clock; each `clock` member throws `clock_not_installed` before an install and follows the installed clock after a swap, including through a member kept in a variable.

- [x] 6.2 Add `time/install.ts` and import it first in every entry point in `clock-rule.json` and in every fixture or qualification script that runs as its own process. Find the fixture processes from how tests spawn them, not by name.

- [x] 6.3 Add `useSystemClock()`, `useClock(t, clock)` and `withClock(clock, work)` to `tests/support/clocks.ts`, with tests that `useClock` restores the earlier clock after the test and can be called twice in one test.

- [x] 6.4 RED then GREEN in the rule's fixture test: a library file may import `clock`; `installClock` and `time/install.ts` are refused outside entry points; a test file other than `tests/support/clocks.ts` is refused both.

- [x] 6.5 Rewrite the guidelines' "Time" section, the architecture's "Time" section and both testing guides for D8, saying which code still takes a clock argument until task 8.

## 7. Media

- PR delivery: PR-G1.

- Outcome: media reads time only through the process-wide clock.

- Scope and approach: `media/backfill.service.ts`, `media/blob-store.service.ts`, `media/decoder-admission.ts`, `media/decoder-dispatcher.ts`, `media/dispatcher-client.ts`, `media/drain.ts`, `media/figure-render-consumer.ts`, `media/figure-renders.service.ts`, `media/gc-main.ts`, `media/local-launcher.ts`.

- Prerequisites: Task 6.

- Acceptance: the conversion steps for each file.

- TDD approach: a refactor under existing coverage. `media-backfill.functional`, `question-figures.integration` and `image-tools.dispatcher.functional` pass a fake `() => Date` today and install a clock with that `wallNow` instead.

- Verification: the conversion checks; the media and decoder files individually, with the decoder images built first. `tooling/deployment/tests/decoder-dispatch.sh` keeps its calls, since `decodeIsolated` and `withDecoderAdmission` keep their signatures. Its inline program is the entry module of the app image it runs in, so it imports `./src/time/install.ts` when the image has that file.

- Risks and decisions: `sweepFigureRenders` has two time inputs today: the injected date that picks due releases, and the `Date.now()` in `collectReleasedBlob` that sets the deletion cutoff. They are different members (`wallNow()` and `epochMs()`), so `question-figures.integration`'s 25-hour case installs `{ ...systemClock, wallNow: later }` (D8). The injected `() => Date` parameters and `BackfillOptions.now` are removed. The four `discardLog(systemClock)` bridges become `discardLog(clock)`: a delisted file may not import `systemClock`, and the process-wide clock reads the same clock in production. #508 stays open: keep its `TODO(#508)`. #902 stays open: keep its `TODO` if the staging test is touched.

- [x] 7.1 Convert `backfill.service.ts` and `figure-renders.service.ts`, removing their `() => Date` parameters.

- [x] 7.2 Convert `blob-store.service.ts` and `gc-main.ts`.

- [x] 7.3 Convert the admission, dispatcher, client and launcher files. Give `decoder-dispatch.sh`'s inline program the conditional import of `./src/time/install.ts`: it imports the file when the image has it.

- [x] 7.4 Convert `drain.ts` and `figure-render-consumer.ts`.

- [x] 7.5 Run the conversion checks and delist all ten files.

## 8. Remove the threaded clock from logging and the server modules

- PR delivery: PR-G2.

- Outcome: nothing PR-A or PR-B converted takes a clock argument; those files read the process-wide clock.

- Scope and approach: every signature PR-A and PR-B gave a clock: `events/log.ts`, `events/entrypoint.ts`, `events/request-recorder.ts`, `api/server.ts`, `agents/tools/server.ts`, the capture, records, header, live, review, attention and Match files and their routes, the Match sweep (`SweepOptions.clock` and `settleClock`), and the entry points that pass `systemClock`. `git diff ceccb7fde..c21838d3f --stat -- intake-server/src` lists them.

- Prerequisites: Task 6.

- Acceptance: design D8; no non-test file under `intake-server/src` outside `time/` and the `legacy` list names `systemClock`.

- TDD approach: a refactor under existing coverage.

- Verification: the conversion checks; the integration and functional files PR-B's body lists, individually.

- Risks and decisions: this is a second wide diff over PR-B's files and tests. Each removed parameter is checked for a same-member split first (D8): the Match sweep's schedule clock is the one that stays; its settlement clock and `connectionStatus`'s clock turned out not to need a parameter (`notes.md`). The remaining `discardLog(systemClock)` bridges go, and `RawOutputEvents` may take its logger at load again only if that reads no time before an install; otherwise it keeps `attach`. The signatures the deployment smoke tests call against a previous image (`createServer`, `registerCapture`) return to their shape before PR-B. A current build ignores an extra trailing argument, but an image built while these functions took a clock still requires it, so the files the smoke tests mount pass it through `withLegacyClock` and `legacyClockOption` (`tests/support/clocks.ts`).

- [x] 8.1 List every parameter and option member PR-A and PR-B added, from the two merge commits' diffs, with its callers.

- [x] 8.2 Remove them from logging, the entry-point helper and request timing, and from every caller.

- [x] 8.3 Remove them from the server modules and the Match sweep, and from every caller.

- [x] 8.4 Replace the tests' `systemClock` arguments with `useSystemClock()`, and their clock objects with `useClock`.

- [x] 8.5 Run the conversion checks. Update the guidelines to drop the wording about code that still takes a clock.

## 9. Agent sessions, tools and channels

- PR delivery: PR-D.

- Outcome: the session worker's own files, the agent tools, raw output and the host-side channels read time only through the process-wide clock.

- Scope and approach: `agents/credential-commands.ts`, `agents/credential-command-channel.ts`, `agents/provider-status.ts`, `agents/provider-status-channel.ts`, `agents/failure-model.ts`, `agents/model-catalog/worker.ts`, `agents/raw-output.ts`, `agents/raw-output-storage.ts`, `agents/session/session-execution.service.ts`, `session-runner.ts`, `session-worker-main.ts`, `sessions.ts`, `slots.service.ts`, `agents/tools/handlers.ts`, `inbox.ts`, `outbox.service.ts`.

- Prerequisites: Task 6.

- Acceptance: the conversion steps for each file.

- TDD approach: a refactor under existing coverage.

- Verification: the conversion checks; the seeded harnesses that cover these files (turn errors, raw-output redaction and storage, continuation) at the quick profile locally and the CI profile in CI; the session and channel integration and functional files individually.

- Risks and decisions: the injected time parameters these files have today (`nondecreasingClock`'s `now`, `workerStatusSource`'s `now` and `monotonicNow`, the model catalog worker's `now`, `RawOutputRecorderOptions.now`, `RawOutputSink`'s `now`) are removed, each after the same-member check. `RawOutputSink`'s cutoff is a value and stays one. The slicer keeps its real-time reads and gains its disable comments and `realTime` entry here (9.4). The three database stamps here are already values passed to repository functions, so each is read with `clock.wallNow()` where it is today.

- [x] 9.1 Convert `failure-model.ts`, `sessions.ts`, `slots.service.ts`, `inbox.ts`, `outbox.service.ts` and `session-execution.service.ts`. The slot claim's stamp is already a value passed to its repository function, so it is read in place (see `notes.md`).

- [x] 9.2 Convert `model-catalog/worker.ts` and `provider-status.ts`, removing their `() => Date` and monotonic parameters.

- [x] 9.3 Convert the two channels and `credential-commands.ts`.

- [x] 9.4 Convert `raw-output.ts` and `raw-output-storage.ts`. As `raw-output.ts` leaves `legacy`, put the slicer's two reads under their disable comments and add its `realTime` entry.

- [x] 9.5 Convert `session-runner.ts`, `session-worker-main.ts` and `handlers.ts`. Session completion's stamp is already a value passed to its repository function, so it is read in place (see `notes.md`).

- [x] 9.6 Run the conversion checks and delist all sixteen files.

## 10. Agent child and the VM guest

- PR delivery: PR-E.

- Outcome: `AgentChild` and the shared-VM files read time only through the process-wide clock.

- Scope and approach: `agents/child.ts` and `agents/shared-vm/` `api-key.ts`, `claude-credential.ts`, `codex-login.ts`, `coordinator.ts`, `credential-command.ts`, `credential-process.ts`, `credential-versions.ts`, `guest-turn.ts`, `lane-offers.ts`, `raw-output-trailer.ts`, `turn-timing.ts`, `worker-turn.ts`.

- Prerequisites: Task 6.

- Acceptance: the conversion steps for each file.

- TDD approach: a refactor under the child lifecycle and differential harnesses.

- Verification: the conversion checks; the child lifecycle, child differential and shared-VM unit and functional files individually; `node intake-server/scripts/build-guest.cjs`; a real-VM smoke run on `bench-agent-m1-local` if Mitch gives the go-ahead, otherwise state that guest evidence is the bundle build and in-process tests.

- Risks and decisions: #481 stays open: `close()`'s reap deadline keeps its wall reading and its `#481` TODO. `child-differential.functional` mocks `Date.now`, `performance.now` and a global at once; it installs `systemClock` and keeps all three. The guest bundle's entry points import `time/install.ts` first, from task 6; this task builds the bundle with it and runs the guest code in process; a run inside the VM is 10.9.

- [x] 10.1 Convert `child.ts`.

- [x] 10.2 Convert `lane-offers.ts` and `coordinator.ts` together. `startSessionBridge` keeps its signature.

- [x] 10.3 Convert the raw-output trailer and the two turn files, with the frozen greeting and acceptance readings as value arguments.

- [x] 10.4 Convert the credential files and `codex-login.ts`, removing their `() => Date` and monotonic options.

- [x] 10.5 Add `processStartedAt()` to `time/clock.ts` with a unit test. `credential-process.ts`'s entry point passes it, and the process calls it in `writeReady`, where it reads the origin today. The marker's content is unchanged.

- [x] 10.6 Convert `turn-timing.ts`; `at_ms` keeps its monotonic reading.

- [x] 10.7 Build the guest bundle and run the guest unit and functional files.

- [x] 10.8 Run the conversion checks and delist all thirteen files.

- [x] 10.9 Ask Mitch for a real-VM smoke run and record its result, or record that it was not run.

## 11. Close the legacy list

- PR delivery: PR-F.

- Outcome: no legacy list exists; the rule covers every non-test intake-server source file.

- Scope and approach: `intake-server/clock-rule.json`, `tooling/eslint/clock.mjs`, `tooling/clock/legacy-shrinks.cjs` and its tests, the guidelines, the index entry.

- Prerequisites: Tasks 7 to 10 merged.

- Acceptance: proposal outcome 2; design D3's end state.

- TDD approach: tooling; its tests change with it.

- Verification: `pnpm lint:readability` over the whole tree, `pnpm test:tooling`, and the closing search in 11.4.

- Risks and decisions: a file added to the list by a move during the change must be converted here if nothing else did.

- [x] 11.1 Confirm `legacy` is empty; convert any straggler under the conversion steps.

- [x] 11.2 Remove the `legacy` key, its handling in `clock.mjs`, and `legacy-shrinks.cjs` with its lint-job step. In `clock-legacy.test.cjs` remove the shrink-script and staleness cases and keep the `realTime` disable-comment check. In `clock-eslint.test.mjs` turn the legacy-file control into a case that expects reports, and keep the `#test/` and `realTime` cases.

- [x] 11.3 Confirm no non-test file under `intake-server/src` other than an entry point or `time/install.ts` imports `systemClock`, `installClock` or `processStartedAt`, and that no function outside `time/` takes a `Clock` parameter that task 8 did not record as a same-member split. Tests and test support may.

- [x] 11.4 Search non-test `intake-server/src` for the proposal's three patterns, for `Date.now` and `performance.now` without a call, for `performance.timeOrigin`, and for D3's known gaps: an inline `eslint` configuration comment naming these rules, an alias of `Date` or `performance`, and `globalThis.Date` or `globalThis.performance`. Expect only `time/clock.ts` and the slicer. Put the commands and results in the PR body.

- [x] 11.5 Update the guidelines to drop the legacy wording.

- [x] 11.6 Check each open item in `notes.md` about merged behaviour has a known issue.

## 12. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-055-inject-the-clock`, strict validation of the change, and no unchecked box left in `tasks.md`. After this pull request has merged into `main`, the change's worktrees and local branches are removed, and only then is the change fully archived.

- [x] 12.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask Mitch how to handle it.

- [x] 12.2 Run `pnpm openspec:overlap --change bi-055-inject-the-clock`. The change declares `skip_specs: true`, so there is nothing to sync.

- [x] 12.3 Record the final open items in `notes.md`, archive the change, and update to the archived path the BI-055 index entry's status and links, BI-062's index link to this change, and the link in `openspec/changes/bi-062-monotonic-deadlines-and-clock-timers/README.md`. Check each resolves after the move.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

For each bundle, record the reviewed commit, the check results and the published and merged state in its PR description after they exist. Before each commit, run the impact analysis pass on the staged content. Open each bundle as a draft pull request, make the adversarial pass, and get an independent read-only review of the exact head before marking it ready; fix and re-review until a round finds nothing blocking. Attach evidence to the PR, not the repository.

Findings outside a PR's scope become known issues with a priority and are listed in the PR body and `notes.md`. The blocking bar for the conversion PRs: a read that changed clock or moved, a changed stored or sent value, a changed wait, a changed test expectation, or a production path left on a default clock. A finding that a wait follows the wall clock, or that a timer is not on the clock, is BI-062's and is not a finding here. Test-only and wording findings are fixed in batch.

The BI-055 entry moves to In progress when PR-A opens and to Done only after PR-F has merged. PR-Z then archives the change. After that pull request merges into `main`, remove the change's worktrees and local branches. The change is fully archived only then.
