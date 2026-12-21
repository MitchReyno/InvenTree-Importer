# Change proposal

## Problem and intended outcome

Intake-server code reads the time wherever it needs it. A function that stamps a row, checks an expiry or waits for a deadline calls `Date.now()`, `new Date()` or `performance.now()` itself, so a test can control that time only by patching globals.

- Patching globals does not reach a child process or a worker, and `node:test`'s `mock.timers` does not list `performance.now()` among the APIs it mocks. Fourteen test files patch `Date`, `performance` or the global timers today.
- A seeded sequence test must control time to replay a seed. The Match sweep's scheduler got an injected `Clock` for that reason; nothing else has one.
- Fifty-five deadlines are measured on the wall clock, so a clock step can stretch or cut a wait. [#481](https://github.com/MitchReyno/InvenTree-Importer/issues/481) is one of them. Moving them is not safe until the reads are in one place to see; this change does not move them.
- Code that already takes time as an argument uses four different shapes, and almost all of it falls back to the real clock inside the library, so a caller that forgets to pass one silently gets real time.

The outcome sought:

- Services and domain code read time through one process-wide `clock` from `time/clock.ts`, which has no default: a read before a clock is installed throws. Only process entry points install the real one. (Until 2026-12-15 the plan passed the clock as an argument; PR-A and PR-B were built that way, and the design's D8 records the switch.)
- An ESLint rule refuses a direct time read outside the clock module, and an import of the real clock outside entry points. Files not yet converted sit on a legacy list that may only shrink, and the change ends with the list empty and removed.
- Every read returns what it returns today. A conversion changes where a reading comes from, never which clock it is.
- A test can install a manual clock to control what converted code reads, without patching globals. Existing tests keep their mocks by installing the real clock.

Product behaviour does not change: the same rows, responses and messages, with the same waits, on the same clocks.

## Change identity and linked items

- Change name: `bi-055-inject-the-clock`. Branches and subjects use it, for example `refactor/inject-the-clock-rule` and `refactor(inject-the-clock): add the clock rule and legacy list`.
- Linked item: BI-055 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Known issues: none fixed. `Related: #481` (`AgentChild.close()` times its reap on the wall clock) and [#508](https://github.com/MitchReyno/InvenTree-Importer/issues/508) (a decoder reservation can outlast its bound) are in files this change converts and stay open. #481 is owned by BI-062.

## Current behavior and evidence

Measured on `main` at `591ed052b` (2026-12-14) by searching every non-test `.ts` file under `intake-server/src` for `Date.now(`, `new Date()` and `performance.now(`, then reading each match.

- **Direct reads.** 153 calls in 53 files, apart from `time/clock.ts`, whose `systemClock` is the 154th: 68 `Date.now()`, 27 `new Date()` and 58 `performance.now()`. Twenty-seven of the files are under `agents`, ten under `media`. The index entry counted 37 files and 92 calls on 2026-12-11 because it left out `performance.now()`. Two more sites pass `Date.now` by reference (`header/connection.ts:157`, `header/binding.ts:72`), and `agents/shared-vm/credential-process.ts:52` reads `performance.timeOrigin`; a search for calls finds none of them.
- **What the reads are for.**

  | Purpose | Calls | Examples |
  | --- | --- | --- |
  | Deadline, budget or interval that controls behaviour | 107 | `agents/shared-vm/coordinator.ts` (12), `agents/raw-output-storage.ts` (13), `agents/tools/handlers.ts` figure preview wait (8), `review/prepare-selection.ts` |
  | Wall time written to a row, log record, message or response | 21 | `capture/routes.ts` `observed_at`, `agents/session/sessions.ts` `startedAt`, `events/log.ts` record time |
  | Wall time compared with a stored or transmitted time | 10 | `agents/provider-status-channel.ts` request expiry, `media/blob-store.ts` GC age |
  | Default arguments whose readings do both of the last two | 5 | `media/backfill.ts`, `media/figure-renders.ts`, `agents/model-catalog/worker.ts` |
  | Duration reported in a log or response | 5 | `events/request-recorder.ts` `duration_ms`, `agents/shared-vm/turn-timing.ts` |
  | Real work quantum | 2 | `agents/raw-output.ts` `slicer` yields after 1 ms of work |
  | Other | 4 | A workflow id's minute bucket; two stamps built only to validate a DTO; `systemClock` itself |

  Fifty-five of the 107 deadline reads use `Date.now()`. Some of those values are read by another process or after a restart: the two channel expiries (`credential-command-channel.ts:423`, `provider-status-channel.ts:246`) and the Codex login expiry kept in its completion record (`shared-vm/codex-login.ts:948`).
- **Existing injection.** Nineteen files already let a caller pass the time, and the direct call is then only the parameter's default. The shapes differ:

  | Shape | Default | Where |
  | --- | --- | --- |
  | `Clock` (`now()` monotonic ms, `after(ms, fire)`) | `systemClock` | `processing/match/sweep.ts`, `sweep-schedule.ts`, `drift-memory.ts` |
  | `() => number`, monotonic | `() => performance.now()` | `capture/catalogue.ts`, `records/existing.ts`, `agents/raw-output.ts`, `agents/shared-vm/raw-output-trailer.ts`, `agents/shared-vm/codex-login.ts`, `agents/provider-status.ts`, `header/connection.ts` |
  | `() => number`, epoch ms | `Date.now` | `header/connection.ts`, `agents/credential-command-channel.ts`; `LaneOffers.next` takes the value |
  | `() => Date` | `() => new Date()` | `events/log.ts`, `agents/provider-status.ts`, `agents/model-catalog/worker.ts`, `media/backfill.ts`, `media/figure-renders.ts`, four `agents/shared-vm` credential files |

  Production passes a non-default value in two places only, both a frozen reading (`guest-turn.ts:281`, `worker-turn.ts:65`). Every other override is a test's. The Match sweep's production caller passes no clock, so even `Clock` gets its real value inside the library.
- **Timers.** Forty-three non-test files call `setTimeout` or `setInterval`. In about twenty of the files above a timer is set from a deadline the same function computed, for example `setTimeout(…, deadline - Date.now())`.
- **Entry points.** Twenty-five files start a process: `main.ts`, `operations/main.ts`, twenty `*-main.ts` files, `agents/shared-vm/tool-worker.ts`, `dev/setup.ts` and `operations/deployment-provision.ts`. Three of them read time directly today (`session-worker-main.ts`, `media/gc-main.ts`, and `main.ts` through `processLog`'s default).
- **Tests.** 372 test files on `node:test`. Seven enable `t.mock.timers`, three mock `Date.now`, four mock `performance.now`, and about 22 pass a fake `now` or clock through the shapes above. `tests/support/clocks.ts` has `manualClock` and `fastClock` for `Clock`, used by five Match test files. No testing guide documents clock injection.
- **Database time.** 32 SQL statements read `now()` and 71 columns default to it. Two places compare a JavaScript reading with a database-generated timestamp: the status rate limit in `agents/tools/handlers.ts:3175` and the retention cutoffs in `media/figure-renders.ts` `sweepFigureRenders`. This change does not alter which clock a value comes from.
- **Not verified.** Which process each file runs in came from a static import walk, not from running the processes. `research/child-transport.ts` has no non-test caller found.

## Scope and non-goals

In scope, for `intake-server/src`:

1. **One clock type.** `time/clock.ts` gains the two wall readings, a date and epoch milliseconds, beside the monotonic reading and timer it has. The four existing shapes are replaced by it.
2. **A rule and a legacy list.** ESLint refuses `Date.now`, `new Date()`, `Date()`, `performance.now` and `performance.timeOrigin`, called or passed by reference, outside `time/clock.ts`, and refuses importing `systemClock` outside entry points. A checked-in list names the files not yet converted, a check refuses any new path on it against the pull request's base, and a test refuses a listed file that no longer reads time.
3. **Conversion of every listed file**, in owner-sized PRs. Each converted read goes through the process-wide `clock`, which each entry point installs as `systemClock` before anything else loads. Each read keeps the clock it uses today. The clock arguments PR-A and PR-B threaded are removed again.
4. **Tests** of converted code install a clock through one helper: the real one to stay as they are, or a manual one. The manual clock gains a wall reading.
5. **Guidelines and architecture**: the rule, the two readings and when each applies, and the exception form, in `intake-server/CODE_GUIDELINES.md`, `intake-server/ARCHITECTURE.md` and both testing guides.

Non-goals:

- Changing any stored value, response, message or wait length. A value that comes from the database's `now()` keeps coming from it.
- Reconciling JavaScript time with database time at the two comparison sites above.
- Moving any deadline from the wall clock to the monotonic one, and so fixing #481. Mitch chose on 2026-12-14 to keep this change to the reads, after two review rounds found that each such deadline has its own readers and semantics. BI-062 (`bi-062-monotonic-deadlines-and-clock-timers`) owns it.
- Timers: `setTimeout`, `setInterval`, `AbortSignal.timeout` and the rest keep the real timer functions, and the rule does not cover them. A manual clock therefore controls readings, not when timers fire. BI-062 owns this too.
- Controlling time inside a child process or VM guest from a test in another process. Each process's entry point passes the real clock; a test controls time by calling the unit in-process.
- The frontend (27 files read time directly), `tooling`, `media-decoder`, `contracts`, the backend and `intake-server/scripts`.
- Test files: they may read real time. The rule's `files` exclude them.
- Fixing #508, or any defect found in a converted file. Findings are recorded as known issues.

Compatibility: no persisted shape, contract or migration changes, so no rows are affected. Authorization: this plan grants no provider, inventory, deployment or external-messaging authority.

## Reuse and dependency assessment

The repository already has the clock type, its test doubles and ESLint. The questions are whether a package should replace the type or the doubles, and what the rule is built with.

| Option and relevant version | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| **Extend the existing `Clock`** (`intake-server/src/time/clock.ts`, 20 lines) and `tests/support/clocks.ts` | Already in production for the Match sweep with a seeded sequence test. One small interface the project owns; works in every process and the guest bundle. | Custom code. Every converted signature changes, and tests that call converted functions must pass a clock. | `src/time/clock.ts`, `tests/support/clocks.ts`, `src/processing/match/sweep-schedule.test.ts` at `591ed052b` | The guest bundle (`scripts/build-guest.cjs`) has not imported `time/clock.ts` before; the first guest PR proves it. |
| **`node:test` `mock.timers`** (Node 24.22.2, pinned) | No new code; already used by seven files. | Patches globals in one process only. Its documented APIs are `setInterval`, `setTimeout`, `setImmediate` and `Date`; `performance.now()` is not listed, which is why four files mock it by hand. Cannot give two units different times. | [Node 24 test runner docs](https://nodejs.org/docs/latest-v24.x/api/test.html), checked 2026-12-14; `.node-version` | Its stability label was not confirmed from the page. |
| **`@sinonjs/fake-timers` 15.5.0** as the manual clock | A mature fake with `tick`, `tickAsync`, `setSystemTime` and many timer kinds; BSD-3-Clause; needs Node 22 or later. | A new dev dependency for what `manualClock` does in 45 lines. Its README lists `performance.now()` as browser-only and `hrtime` for Node, so the monotonic reading would still need an adapter. It does not remove the need for an interface in production code. | [README](https://github.com/sinonjs/fake-timers), [registry entry](https://registry.npmjs.org/@sinonjs/fake-timers/latest), checked 2026-12-14 | Not installed or tried. |
| **ESLint `no-restricted-properties` and `no-restricted-syntax`** (ESLint 10.14.0, installed) | `no-restricted-properties` reports `Date.now` and `performance.now` whether called or read by reference. `no-restricted-syntax` reports `new Date()` with no arguments through an AST selector. Runs in `pnpm lint:readability`, which CI gates. | `no-restricted-syntax` is already set for `intake-server/src`, and flat config replaces a rule's options, so the selectors must be merged into one entry. An aliased global (`const D = Date`) is not caught. | [no-restricted-properties](https://eslint.org/docs/latest/rules/no-restricted-properties), [no-restricted-syntax](https://eslint.org/docs/latest/rules/no-restricted-syntax), checked 2026-12-14; root `eslint.config.mjs`; `.github/workflows/lint.yml:59` | The selector for a zero-argument `new Date()` is proved by the rule's own tests in PR-A. |
| **ESLint bulk suppressions** (`eslint-suppressions.json`, `--suppress-rule`, `--prune-suppressions`; ESLint 10.14.0, installed) | Records existing reports as a count per file and rule. Lint fails when a file has more reports than its count, and when it has fewer until the entry is pruned. A probe on the installed version confirmed both, and that an inline disable works beside suppressed reports. | Nothing stops a pull request from raising a count, so a check against the base is still needed, with a baseline for the first PR. Counts are per rule id, so the clock's `no-restricted-syntax` reports would share a count with the existing `#test/` import selector. The root file is loaded by every later ESLint run. | **Reject.** A plain list of paths is enough for a list that lives for six pull requests. |
| **A policy test on the TypeScript compiler API** | Could follow aliases and report stale list entries. BI-052 built its ownership check this way. | Custom code for a rule that is purely syntactic; ESLint already gates CI and shows the error in the editor. | `intake-server/tests/db/table-ownership.policy.test.ts` | – |

Recommendation: extend the existing `Clock` and its test doubles, and enforce the rule with the two built-in ESLint rules plus a small tooling check that keeps the legacy list shrinking. `mock.timers` stays the way tests control timers, since this change leaves timers alone. `@sinonjs/fake-timers` is rejected because it would add a dependency and an adapter without removing any production change. A compiler-API policy test is rejected because the rule needs no type or cross-file information.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`: it is a behaviour-preserving refactor with a lint rule, a tooling test and documentation. The rule lives in the intake-server code guidelines, not in a product spec.

## Impact and dependencies

- `intake-server/src`: the 53 files above and `shared-vm/credential-process.ts`, the callers that must pass a clock down to them, and the 25 entry points. `time/clock.ts` grows by two members and one function.
- Intake-server tests: callers of converted functions pass a clock. `tests/support/clocks.ts` gains the wall reading. Some widely used functions have many test callers, for example `agents/session/sessions.ts` (73 test files import it) and `capture/capture.service.ts` (43); the design says how those are kept small.
- Root `eslint.config.mjs`, a new `tooling/eslint/clock.mjs`, `intake-server/clock-rule.json` for the entry points, the legacy list and the real-time exceptions, and a tooling check with its tests.
- Documentation: `intake-server/CODE_GUIDELINES.md`, `intake-server/ARCHITECTURE.md`, `intake-server/TESTING.md`, root `TESTING.md`, and the index entry.
- **Prerequisites:** none.
- **Coordination.**
  - BI-052 (`bi-052-intake-services-and-repositories`) is moving the same modules into services and repositories, one owner per PR. A file that moves keeps its legacy entry under its new path, in the PR that moves it. Whichever change touches a file second adapts. A new service takes the clock as an argument from PR-A on.
  - BI-054 (`bi-054-read-config-at-the-edges`) names the same entry points for `process.env`. Its entry-point list and this one should be the same list; whichever lands second reuses the first's.
  - Open PRs that touch listed files ([#828](https://github.com/MitchReyno/InvenTree-Importer/pull/828), [#822](https://github.com/MitchReyno/InvenTree-Importer/pull/822), [#576](https://github.com/MitchReyno/InvenTree-Importer/pull/576)) are unaffected by PR-A, because listed files are exempt until converted.

## Open decisions and assumptions

- **Decided by Mitch, 2026-12-15: a process-wide clock replaces the clock argument.** After PR-B merged and PR-C was in review, Mitch judged the argument threading too noisy: about 270 files changed to pass `systemClock`, with `undefined` padding and pass-through parameters. The process-wide clock keeps "no default" by throwing when nothing is installed (design D8). The next bullet records the earlier decision it replaces.
- **Superseded: a converted function takes the clock with no default.** A default of `systemClock` would keep test call sites unchanged, but it is exactly how a caller ends up on real time without knowing, and the rule could not tell an entry point's use from a library's. The cost is more edited test call sites. This was not put to Mitch; it follows from the index entry's "only entry points create the real one".
- **Decided here, open to change: `performance.now()` is in the rule.** The index entry counted only `Date.now()` and `new Date()`. Leaving it out would leave 58 calls and most deadlines outside the clock, and the manual clock already replaces it for the Match sweep.
- **Decided by Mitch, 2026-12-14: reads only.** The first draft also moved wall-clock deadlines to the monotonic reading and timers onto the clock. Both are now BI-062.
- **Assumed:** the index entry's "documented exception" for real elapsed time means code that must not be driven by a fake clock, not every deadline. The only such code found is the raw-output `slicer`'s 1 ms work quantum and `time/clock.ts` itself. The guest credential process's start time is read through a function in `time/clock.ts` that its entry point passes in, at the point where it is read today.
- **Assumed:** test files stay outside the rule.
