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

## Open items

- #481 and #508 stay open; this change converts their files without fixing them. #481 is owned by BI-062.
- Deferred limits owned by BI-062 (`monotonic-deadlines-and-clock-timers`): wall-clock deadlines still follow clock steps, and a manual clock does not drive timers.

## Review rounds

### PR-A, before round 1

- **2026-12-15T01:35+11:00, adversarial pass (mine) on the task 2 and 3 commit.** Tried against the rule, on a scratch project: `new Date` without parentheses, `Date['now']()`, `performance['now']()`, `const { now } = Date`, a namespace import of the clock module, `export { systemClock } from` and `export * from` it, and a template-literal dynamic import: all refused. `Reflect.get(Date, 'now')` passes, one more form of the aliased-global gap D3 accepts. `new Date(undefined)` passes, as any `new Date(value)` does. Tried against the list check: a new path, two new paths claiming one renamed file, a new path claiming a file that is still listed, a first list naming a file the change adds, a listed file that is gone or converted, a blanket disable comment (found unhandled, now counted), a disable with no reason (now refused). Mutations: dropping `performance.timeOrigin` or `processStartedAt` from the rule fails the fixture test. Removing the entry points from the library block's `ignores` does not, because the later entry-point block replaces the rule; the entry-point control lines cover that block.
- **2026-12-15T01:35+11:00, impact check.** Readers of what changed: `startMatchSweep`, `matchSweepRuns` and `registerMatchSweep` are called from `main.ts`, `tests/support/processing.ts`, `tests/processing/match.integration.test.ts` and `match-drift.integration.test.ts` (search: `grep -rnE 'startMatchSweep\(|matchSweepRuns\(|registerMatchSweep\(' intake-server`); each now passes a clock, and the two production paths pass `systemClock`, which the removed defaults supplied. Siblings: no other non-test source outside `time/` imports `systemClock`; the 54 files that read time directly are the later tasks'. Order: the clock's blocks come after the `#test/` block in `eslint.config.mjs` and restate its entries, since a later block replaces a rule's options; the fixture test checks the `#test/` refusals in a library, a legacy and an entry-point file, and `dev/fake-main.ts`'s exemption. State: none stored.
