# Implementation notes

In progress: PR-A (tasks 1 to 3) is implemented and in review. Tasks 4 to 10 remain.

## Changes to the plan

None.

## Unexpected challenges

None.

## Decisions made during implementation

- **2026-12-15T01:18+11:00, task 1 (PR-A):** `capturedClock()` also binds `setTimeout` and `clearTimeout` for its `after`, so a subject built before `t.mock.timers` keeps real timers as well as real readings. Rejected: delegating `after` to `systemClock`, which would follow a later timer mock while the readings did not.
- **2026-12-15T01:18+11:00, task 1 (PR-A):** the doubles' tests are `tests/app/clocks.test.ts`, registered as `outside-src`, since their subject is `tests/support/clocks.ts`. `systemClock`'s are beside it in `src/time/clock.test.ts`.
- **2026-12-15T01:35+11:00, task 2.2.1 (PR-A):** the `legacy` list was generated, not written by hand. From the repository root, with `legacy` empty, `pnpm exec eslint --config eslint.config.mjs intake-server/src -f json` reported 156 direct reads in 54 files, the plan's totals, and one `systemClock` import, in `processing/match/sweep.ts`. The list is those 54 paths. `entryPoints` is the 25 files the design names.
- **2026-12-15T01:35+11:00, task 2.1 (PR-A):** the fixture test builds its ESLint config from the pieces the root config uses (`clockConfig` and the `#test/` entries, now exported from `eslint.config.mjs`), not from the root config's default export, which reads the real `clock-rule.json` beside itself. The whole-tree `pnpm lint:readability` run is the check on the real config.
- **2026-12-15T01:35+11:00, task 2.4 (PR-A):** `legacy-shrinks.cjs` finds renames with `git diff -M <base>` against the working tree, so it sees a moved file only once git tracks the new path. A pull request's checkout always does; a local run needs the move staged.
- **2026-12-15T01:35+11:00, task 2.4.4 (PR-A):** the disable-comment check also counts a comment that names no rule (`/* eslint-disable */`), which turns the clock's rules off with the rest, and requires `-- real time: <reason>` on each. The plan named only comments for these rules.
- **2026-12-15T01:35+11:00, task 2.6 (PR-A):** `ci_paths.py` already selects the intake checks, and so the lint job, for `intake-server/clock-rule.json` and `tooling/clock/`; `test_ci_paths.py` now pins that.
- **2026-12-15T01:35+11:00, task 3.2 (PR-A):** `registerMatchSweep` is what `main.ts` calls, so it takes the clock as a new last parameter and passes it to `startMatchSweep`. `SweepOptions.clock` is required and `SweepOptions` itself no longer defaults to `{}`. `tests/support/processing.ts` passes `systemClock`, as the default did.
- **2026-12-15T02:08+11:00, task 2.2.1 (PR-A), after merging `main` at 13a432bac:** the list was generated again by the same command: 158 reads in 55 files. #868 renamed three listed files (`review/match-gate.ts`, `part-attachments.ts` and `prepare-selection.ts` became `.service.ts`, with their 8 reads unchanged), and #828 added `agents/shared-vm/api-key.ts` with two `Date.now()` reads, which is listed as merged code that predates the rule. Task 8's scope now names it, and the tasks use the new review file names.
- **2026-12-15T12:34+11:00, task 2.2.1 (PR-A), after merging `main` at f1513c3bc:** generated again: still 158 reads in 55 files. The capture and media splits (#871, #872) renamed four more listed files: `capture/repository.ts` to `capture/capture.service.ts` (1 read), and `media/backfill.ts`, `blob-store.ts` and `figure-renders.ts` to `.service.ts` (1, 1 and 3). The tasks use the new names. `tests/support/processing.ts` conflicted on one import line; both sides are kept.
- **2026-12-15T12:58+11:00, tasks 2.2.1 and 3.2 (PR-A), after merging `main` at bc5105385:** the Match split (#877) renamed `sweep.ts` to `sweep.service.ts` and moved `subscribeToCommits` to `ui-events-channel.ts`. Both conflicts took `main`'s files with this change's edits applied again: no `systemClock` import or default in `sweep.service.ts`, and `main.ts` passes the clock. The list, generated again, is still 158 reads in 55 files, with `answers.ts`, `search.ts` and `settle.ts` renamed to `.service.ts` (2 reads each). The root-config test lints at `sweep.service.ts`.

## Open items

- #481 and #508 stay open; this change converts their files without fixing them. #481 is owned by BI-062.
- Deferred limits owned by BI-062 (`monotonic-deadlines-and-clock-timers`): wall-clock deadlines still follow clock steps, and a manual clock does not drive timers.

## Review rounds

### PR-A, before round 1

- **2026-12-15T01:35+11:00, adversarial pass (mine) on the task 2 and 3 commit.** Tried against the rule, on a scratch project: `new Date` without parentheses, `Date['now']()`, `performance['now']()`, `const { now } = Date`, a namespace import of the clock module, `export { systemClock } from` and `export * from` it, and a template-literal dynamic import: all refused. `Reflect.get(Date, 'now')` passes, one more form of the aliased-global gap D3 accepts. `new Date(undefined)` passes, as any `new Date(value)` does. Tried against the list check: a new path, two new paths claiming one renamed file, a new path claiming a file that is still listed, a first list naming a file the change adds, a listed file that is gone or converted, a blanket disable comment (found unhandled, now counted), a disable with no reason (now refused). Mutations: dropping `performance.timeOrigin` or `processStartedAt` from the rule fails the fixture test. Removing the entry points from the library block's `ignores` does not, because the later entry-point block replaces the rule; the entry-point control lines cover that block.
- **2026-12-15T01:35+11:00, impact check.** Readers of what changed: `startMatchSweep`, `matchSweepRuns` and `registerMatchSweep` are called from `main.ts`, `tests/support/processing.ts`, `tests/processing/match.integration.test.ts` and `match-drift.integration.test.ts` (search: `grep -rnE 'startMatchSweep\(|matchSweepRuns\(|registerMatchSweep\(' intake-server`); each now passes a clock, and the two production paths pass `systemClock`, which the removed defaults supplied. Siblings: no other non-test source outside `time/` imports `systemClock`; the 54 files that read time directly are the later tasks'. Order: the clock's blocks come after the `#test/` block in `eslint.config.mjs` and restate its entries, since a later block replaces a rule's options; the fixture test checks the `#test/` refusals in a library, a legacy and an entry-point file, and `dev/fake-main.ts`'s exemption. State: none stored.

### PR-A, round 1 (GPT-6.2 Sol, on `263df6d71`)

Six blocking, two non-blocking. 2026-12-15T01:50+11:00:

- **Fixed: a `no-restricted-imports` disable hid a real-clock import** (the blanket-disable class again: every directive that turns off a clock restriction must be counted). The disable check now counts that rule too; no intake source disables it today.
- **Fixed: both doubles' wall readings could tick a millisecond early.** Adding a fraction just under 1 ms to a present-day epoch rounds up before the floor. The fraction is now floored first.
- **Fixed: `capturedClock().wallNow()` read through `Date.now`**, so a `Date.now` mock installed before the capture changed it, which `new Date()` would not. It now constructs the captured `Date`.
- **Fixed: the guidelines stated the `rawOutputEvents` logger rule as current.** The web process does not attach one yet. The bullet is removed and task 4.4, which builds it, now adds it.
- **Fixed (wording):** the guidelines name the rename allowance; the guidelines and architecture say the list is the files that still read time directly.
- **Declined: the first-list check accepts an existing file that gained its first read.** That branch runs only while the base has no list, which is this PR alone. The reviewer confirmed the list is exactly the 156 reads in 54 files the plan counted on `main`, so nothing was grandfathered, and the branch is dead once this merges.
- **Declined: `tests/support/processing.ts` importing `#/time/clock.ts` breaks the smoke run on an image older than the clock module.** That file already imports `#/operations/history-identity.service.ts`, added in 9631f1371, after the clock module (510caa419, an ancestor of it). An image without the clock module cannot load the file today, so this import changes nothing; `tests/support/lot-pipeline.ts` imports the clock on `main` as well.
- **Accepted in round 1, fixed in round 2: the fixture test assembles its own config**, so removing the `clockConfig` spread from the root config would not fail it. My round 1 reason was wrong: the staleness test builds its own ESLint instance too, and whole-tree lint has nothing left to report at this head.

Impact check of the fixes: `manualClock`'s `epochMs` and `stepWall`, and `fastClock`'s `epochMs`, are read only through `Clock` (search: `grep -rn "stepWall\|wallOffset\|wallStep" intake-server`: the doubles and their test). The readings are unchanged for whole-millisecond inputs, which every existing caller uses. `capturedClock` has no caller yet. The disable check's wider rule list is read by `disableFailures` alone; the real tree has no such comment.

### PR-A, round 2 (GPT-6.2 Sol, on `d15bb7b45`)

Three blocking, one non-blocking. 2026-12-15T01:55+11:00:

- **Fixed: `manualClock` with a fractional wall start gave a fractional `epochMs()`** that disagreed with `wallNow()`. Both doubles now floor the start's fraction with the elapsed time. No caller passes one.
- **Fixed: the guidelines said only entry points may import `systemClock`.** Lint also allows a `legacy` file to, as D3's bridge; both the no-default bullet and the lint summary now say so, and that the import goes when the file leaves the list.
- **Fixed: the guidelines said a manual clock does not control when a timer fires.** It fires timers set through `clock.after()`, which Match uses; the statement is now limited to platform timers, in the guidelines and the testing guide.
- **Fixed: no test ran the root config.** `clock-eslint.test.mjs` now lints text through the real `eslint.config.mjs` at an unlisted source path and at `src/main.ts`. Removing the `clockConfig` spread fails it.

Impact check of the fixes: the doubles' arithmetic is unchanged for a whole-millisecond start, which every caller uses (search as in round 1). The new test reads the real `clock-rule.json`: it lints `processing/match/sweep.ts`, which this PR converts and no later task lists again, and `src/main.ts`, which stays an entry point.

### PR-A, round 3 (GPT-6.2 Sol, on `c9fdbfad1`)

No blocking finding; four non-blocking. 2026-12-15T02:05+11:00, fixed in one batch after the round and not reviewed again:

- The architecture note described clock injection as true of every process; it now says the web entry point and the Match sweep today, and the pattern for the rest.
- The guidelines' rule on omitted arguments now separates an absence that means something from an options object that only held defaults, which may become required, as `startMatchSweep`'s did.
- The guidelines say `realTime.reads` counts disable comments, one for each read.
- Three test assertions compared a wall reading with an earlier real one; they now assert only that the reading is not the mock's value.

### PR-A, after round 3

- **2026-12-15T02:08+11:00:** merged `main` three times (13a432bac, f1513c3bc, bc5105385). The merge needed the list change recorded under the decisions above; `git diff` of `clock-rule.json` is ten renames and one added path. The third merge also re-applied the Match sweep's clock edits onto `main`'s renamed `sweep.service.ts`. Not reviewed again: the rule and the checks are unchanged, and the lint, the staleness test and the shrink check were rerun on the merged tree.
