# Design assessment

## Context and grounding

The [proposal](proposal.md) measures 153 direct time reads in 53 intake-server source files at `591ed052b`, and four different ways of passing time in. The pieces this design builds on already exist:

- `intake-server/src/time/clock.ts` defines `Clock` (`now()` in monotonic milliseconds and `after(ms, fire)`) and `systemClock`. The Match sweep's scheduler and drift memory take it.
- `intake-server/tests/support/clocks.ts` has `manualClock`, which moves only when a test advances it, and `fastClock`, which runs real time faster for a process under test.
- Root `eslint.config.mjs` already carries per-directory rules for `intake-server/src` and a `no-restricted-syntax` entry for it. `pnpm lint:readability` gates CI (`.github/workflows/lint.yml`).
- `tooling/data-layer/entries-shrink.cjs` compares a checked-in exception list with the pull request's base and refuses growth. CI runs it in the lint job.

Complexity: the design is small, and the work is wide. One interface gains one member, one lint rule is added, and about 54 files plus their callers change signature. No persisted state, contract, migration or process boundary changes, and no read changes which clock it uses. The risk is in the volume of mechanical edits.

An earlier draft of this design also moved wall-clock deadlines to the monotonic reading and timers onto the clock. Two review rounds found that each such site has its own semantics, and Mitch chose on 2026-12-14 to narrow this change to the reads. D4 and D5 record what was removed and where it went.

## Goals and constraints

- Only `time/clock.ts` reads the time. Entry points pass `systemClock` in; nothing else imports it.
- One type, so a reader does not have to learn which of four shapes a function wants.
- Every read returns exactly what it returns today: the same clock, the same unit, the same precision.
- Each conversion PR leaves every existing test passing with the same outcome.
- The rule is useful from PR-A: a new file cannot read time directly while old files wait on the list.
- Constraints: the VM guest bundle and every worker import the same module. Open PRs that touch listed files must not be broken by PR-A.

## Decisions and alternatives

### D1. One `Clock`: a monotonic reading, the two wall readings and the timer it has

```ts
export interface Clock {
  /** Monotonic milliseconds; only differences between readings mean anything. */
  now(): number
  /** Wall time as a date. */
  wallNow(): Date
  /** Wall time as milliseconds since the epoch. */
  epochMs(): number
  /** Calls `fire` once, `ms` from now. Returns a function that cancels it if it hasn't fired. */
  after(ms: number, fire: () => void): () => void
}
```

Each `systemClock` member is the expression it replaces: `now` is `performance.now()`, `wallNow` is `new Date()` and `epochMs` is `Date.now()`. The two wall members are separate because existing tests tell them apart: replacing `Date.now` alone changes `Date.now()` and leaves `new Date()` on real time, and the drain harness (`tests/support/session-scheduler.ts:111–121`) relies on that. `after` is unchanged and keeps its Match users; this change gives it no new ones (D5). A function that needs one member takes `Pick<Clock, 'wallNow'>`, `Pick<Clock, 'epochMs'>` or `Pick<Clock, 'now'>`, as `driftMemory` does today, so its signature says which kind of time it uses.

PR-E adds `processStartedAt(): Date` to `time/clock.ts`, the one place that reads `performance.timeOrigin`, together with its only caller: the guest credential process writes its start time to a marker file (`shared-vm/credential-process.ts:52`), and its entry point calls `processStartedAt()` and passes the value in. Importing it is restricted to entry points, as `systemClock` is.

Every direct read maps to the member that is the same expression:

| Today | Becomes |
| --- | --- |
| `new Date()` | `clock.wallNow()` |
| `Date.now()` | `clock.epochMs()` |
| `performance.now()` | `clock.now()` |
| `new Date(performance.timeOrigin)` | The value of `processStartedAt()`, passed from the entry point |

The existing injected shapes map the same way:

| Today | Becomes |
| --- | --- |
| `now?: () => Date` | `clock.wallNow()` |
| `now: () => number` defaulting to `Date.now` | `clock.epochMs()` |
| `now?: () => number` defaulting to `performance.now()` | `clock.now()` |
| `Clock` with a `systemClock` default | `Clock`, no default |
| A reading passed as a value (`now: Date`, `LaneOffers.next(waiter, now)`) | Unchanged where the caller already holds the reading; the caller gets it from its clock |
| A frozen reading passed as a function (`() => greetedAt` in `guest-turn.ts:281`, `() => acceptedAt` in `worker-turn.ts:65`) | The reading passed as a value |

Two rules keep a conversion exact where the tables alone would not:

- **A function keeps every separate time input it has.** Where a function takes an injected time and something it calls also reads a global, those are two inputs today, and a test can set one without the other. `sweepFigureRenders` picks due releases from its injected date while `collectReleasedBlob` works out the deletion cutoff from `Date.now()` (`media/figure-renders.ts:702, 794`), and a test advances the first by 25 hours and requires a fresh file to survive. Such a function takes two clocks, each named for what it times; production passes the same clock for both. The count-first step of each conversion finds these by listing, for every function with an injected time, the direct reads reachable from it.
- **A read is live.** `connectionStatus` and the header binding take `Date.now` by reference (`header/connection.ts:157`, `header/binding.ts:72`), which fixes the function at that moment; `clock.epochMs()` reads the global at each call. Production never replaces the global, so nothing changes there. A test that replaces it after building the subject passes a clock made beforehand by `capturedClock()` (D6).

Alternatives rejected:

- **Two interfaces, a wall clock and a monotonic clock.** It would make the kind of time explicit at every signature, but many use cases need both, so they would carry two arguments. `Pick` gives the same signal where one is enough.
- **One wall member, with `Date.now()` written as `clock.wallNow().getTime()`.** A `Date` cannot be mistaken for a monotonic number, but one member cannot be both `new Date()` and `Date.now()` under a test that mocks only one of them. The member names, and D4's tally, guard against swapping `epochMs()` and `now()`.
- **Rename `now()` to `monotonicNow()`.** Clearer, but it renames working Match code for no change in behaviour.

### D2. No default: the entry point passes the clock

A converted function takes its clock as a required argument: a member of its existing options or dependencies object when it has one, otherwise a parameter placed with its other dependencies, not as a trailing optional. Classes take it in the constructor. `systemClock` is imported only by the 25 entry points, which pass it to what they start: `main.ts`, `operations/main.ts`, the twenty `*-main.ts` files, `agents/shared-vm/tool-worker.ts`, `dev/setup.ts` and `operations/deployment-provision.ts`. The list is exact paths, not patterns, and PR-A builds it from what launches a process: `package.json` scripts, the Compose files and Dockerfiles under `tooling/deployment`, `tooling/dev.cjs` and its profile, `scripts/build-guest.cjs`, and every `fork`, `spawn` and `Worker` of an intake source file.

A function that only needs one reading to do a pure calculation takes the reading as a value from its caller. The clock stops at the use case; helpers below it stay pure. `catalogReadDue(row, now)` and backfill's `claim(…, now)` already work this way.

Rejected: **an optional clock defaulting to `systemClock`.** It keeps call sites unchanged, which is why 19 files have it today, but then production code runs on real time whenever a caller forgets, and the rule cannot tell an entry point's import from a library's. The Match sweep's production caller shows the result: it passes no clock.

One import-time construction is in the way and PR-B moves it. `agents/raw-output-events.ts` builds the process-wide `rawOutputEvents` when the module loads, with `discardLog()` as its logger until an entry point attaches the real one, and `discardLog` stamps records with `new Date()`. A module cannot be handed a clock at load. So `discardLog` takes a clock like `processLog`, and `rawOutputEvents` holds no logger until `attach`. Four entry points attach their logger today. Any other entry point whose imports reach the module, such as the web process through `raw-output-reads.ts`, relies on the default; it now attaches `discardLog(systemClock)` itself, which formats exactly what the default did. An event emitted with nothing attached is dropped. No entry point is left in that state, so no behaviour changes, but one added later that forgot to attach would lose these events silently; the guidelines say so, and task 4 finds the entry points from the import graph, not by reading.

Accepted costs:

- **Threading.** The clock is passed down from every entry point that reaches a converted function, through each function on the way, including files that read no time themselves. Those files have no read suppression, so they cannot import `systemClock` as a stopgap; the whole path converts in one PR. Where the path already carries a dependencies object (`SessionRunnerDeps`, `SessionToolContext`, `SessionBridgeOptions`, a route's registration arguments), the clock rides in it. How deep these paths are has not been measured; each conversion task measures its own before it starts.
- **Test call sites.** Tests that call a converted function pass a clock. Test files may import `systemClock`, and D6 explains why that keeps an existing test's behaviour exactly. A `tests/support` builder that wraps the function passes one clock for all its users, and a value argument (the paragraph above) needs no clock at all. Each conversion task counts its test call sites first.

### D3. A rule, with ESLint's own suppressions file as the list that only shrinks

`tooling/eslint/clock.mjs` builds the rule; `intake-server/clock-rule.json` holds `entryPoints` (exact paths) and `realTime` (`[{ "file": "src/agents/raw-output.ts", "reads": 2, "reason": "the slicer yields after 1 ms of real work" }]`).

- **Direct reads.** For every non-test file under `intake-server/src` except `src/time/clock.ts`: `no-restricted-properties` on `Date.now`, `performance.now` and `performance.timeOrigin`, which reports a call and a read by reference, and `no-restricted-syntax` selectors for `new Date()` with no arguments and for `Date()` called as a function. `new Date(value)` and `Date.parse` stay allowed: they convert, they do not read the clock. Entry points get no exemption from this part; they use `systemClock` like anything else.
- **The legacy list is ESLint's bulk suppressions file.** The rule is on for unconverted files too. PR-A records their existing reports in the root `eslint-suppressions.json` with `eslint --suppress-rule`, which stores a count per file and rule. ESLint then fails when a file has more reports of a rule than its count, and, with the unused-suppression check left on, when it has fewer. So a new read in a listed file fails lint, and a converted file must have its entry lowered or removed with `--prune-suppressions`. A probe on the pinned ESLint 10.14.0 confirmed each of these, and that a justified inline disable still works beside a file's suppressed reads. No file is exempt from the rule, so there is no separate configuration in which to count.
- **The real clock.** `no-restricted-imports` on `systemClock` and `processStartedAt` from `#/time/clock.ts` or a relative path to it, and a `no-restricted-syntax` selector for a dynamic `import()` of that module, as the config already has for `#test/`. It applies to every file except `entryPoints` and the files that still have a read suppression, which `clock.mjs` reads from the suppressions file. A listed file on the path to a converted function may therefore pass `systemClock` until its own conversion empties its entry, at which point the import is reported. A file that is not listed has no such stopgap.
- **Merging.** `no-restricted-syntax` and `no-restricted-imports` are already set for `intake-server/src`, and flat config replaces a rule's options, so `clock.mjs` exports the selectors and patterns and `eslint.config.mjs` composes one entry per rule. The data-layer blocks set `@typescript-eslint/no-restricted-imports`, a different rule, so they do not collide. `no-restricted-properties` is not set anywhere today.
- **Exceptions.** Code that must measure real time and must not be driven by a fake clock keeps the direct call under `// eslint-disable-next-line <rule> -- real time: <reason>`, and its file is listed under `realTime` with the number of such reads and the reason. One site qualifies today: the raw-output `slicer` (`agents/raw-output.ts:211–213`), which yields to the event loop after 1 ms of actual work; under a manual clock it would never yield or always yield. That file's other reads are suppressed until PR-D converts them.
- **The list cannot grow.** `tooling/clock/suppressions-shrink.cjs <base-sha>`, run beside `entries-shrink.cjs` in the lint job, compares the suppressions for these two rules under `intake-server/src` with a baseline per file: the base commit's entry when the base has a suppressions file, otherwise the number of reports ESLint gives the base commit's version of that file under the pull request's rule (zero when the base has no such file). A count above its baseline fails. The second form is what checks PR-A, whose base has no suppressions file: it can seed only reads that were already there. A moved file is checked against the entry or source of the path git reports it was renamed from, and each old path can be used once. The same script fails when a disable comment for these rules is not one of the reads a `realTime` entry counts, or a `realTime` entry is new or larger than the base's.
- **The end state.** When no suppression for these rules remains, PR-F removes the suppressions file if it is then empty and the shrink check's suppression half. `entryPoints`, `realTime` and the disable-comment check stay.

Alternatives rejected: a compiler-API policy test (the proposal's table); a rule with no list that lands only after every file is converted, which would leave new code unchecked for the length of the change; and a hand-kept list of exempt files with counts, which needs a second configuration to count reads the first one exempts and a bootstrap rule of its own.

Known gaps, accepted for a list that lives for six PRs and is then deleted:

- A read removed from a listed file and another added keeps the count, so the swap passes. The count is per rule, so this also holds across the selectors of `no-restricted-syntax`.
- An inline `/* eslint no-restricted-properties: off */` comment turns the rule off for a file without a disable comment the check sees. Turning inline configuration off repository-wide would break the justified disables other rules rely on.
- An aliased global (`const D = Date; D.now()`) and `globalThis.Date.now()` are not reported.

None exists in the tree today. The guidelines state the rule's intent so review catches them, and PR-F's closing search (task 9.4) looks for all three.

### D4. Every read keeps the clock it uses today

A conversion changes where a reading comes from, never which reading it is. `Date.now()` becomes `clock.epochMs()` even where the value is a deadline, and `performance.now()` becomes `clock.now()` even where the value is logged. A value that is whole milliseconds today stays whole; one that is fractional stays fractional. A reading that feeds both a timestamp and an interval stays one reading, and a read happens at the point in the code where it happens today: a default parameter's read moves into the function body's first line only where nothing can run between the two.

This is a rule about the diff, so it can be checked: per file, the number of `new Date()` reads removed equals the number of `wallNow()` reads added, `Date.now()` removed equals `epochMs()` added, and `performance.now()` removed equals `now()` added, apart from reads replaced by a value argument. Each conversion PR puts that tally in its body.

What this deliberately leaves alone:

- **Fifty-five deadlines stay on the wall clock**, so a clock step can still stretch or cut those waits, and #481 stays open with its `TODO(#481)`.
- **No `Deadline` type.** Deadlines stay numbers in the unit they have.

Both moved to BI-062 (`monotonic-deadlines-and-clock-timers`), whose README lists the sites the review rounds examined and what each needs: the header status's deliberate staleness after a backward step, the channels' wall expiry as a final publish gate, expiries that are persisted or sent, integer-only interfaces, and the VM timing log's monotonic samples.

Rejected for this change: **moving wall-clock deadlines to the monotonic reading.** It would fix #481 and its class, but it is a behaviour change at 55 sites, each with its own readers, and two review rounds kept finding sites the classification got wrong.

### D5. Timers stay as they are

`setTimeout`, `setInterval`, `setImmediate`, `AbortSignal.timeout` and `timers/promises` are not touched, including where a timer is set from a reading that now comes from the clock. The rule does not cover them. `Clock.after` keeps its Match users and gains none.

Consequence: a manual clock controls what converted code reads, not when its timers fire. A test that must control both keeps mocking the timers as it does today (D6). Moving timers onto the clock is BI-062.

Rejected for this change: **moving timers that enforce a clock-measured budget onto `Clock.after`.** It would let one manual clock drive a whole wait, but a budget's timers sit in adapters outside the converted file (the inventory transport, the bounded body reader), each with its own reference behaviour, and converting some but not all leaves a test advancing a deadline whose cancellation still waits on real time.

### D6. Tests keep their behaviour by passing `systemClock`, or take control with a manual clock

`systemClock` reads the globals each time it is called, each member with the expression it replaces (D1). A test that today patches `Date`, `Date.now`, `performance.now` or the timers with `t.mock.timers` or `t.mock.method`, and then calls code that reads those globals, behaves identically when that code reads them through `systemClock` instead, whichever of them it patches.

One test style needs more. A subject that captured `Date.now` by reference before the test replaced the global keeps real time today (`header/binding.connection-health.integration.test.ts:118–137`). `capturedClock()` in `tests/support/clocks.ts` returns a clock bound to `Date`, `Date.now` and `performance.now` as they are when it is called; such a test makes one before it mocks and passes it. So the default edit to an existing test is to pass `systemClock`, which test files may import; no mock is removed and no expectation changes.

A test may pass `manualClock().clock` instead where that is simpler, and new tests of converted code should. The 22 test files that pass a fake `now` through one of today's shapes change to the `Clock` shape, since the old parameter is gone.

`manualClock(start = 0, wallStart = MANUAL_WALL_START)` gains `wallNow()` and `epochMs()`, which give `wallStart` plus the monotonic time elapsed, and `stepWall(ms)`, which moves the wall reading alone. `fastClock` gains both wall members, advancing at its speed. Both stay in `tests/support/clocks.ts`: `Clock` belongs to intake-server, and the test kit has no other user for it. `processing/match/sweep-schedule.test.ts:30–35` builds its own `Clock` with a custom `after` that fires early; it gains the wall members and keeps that behaviour.

One caution, which the testing guide states: a value produced on one clock must be read on the same clock. A test that gives a manual clock to the producer of a deadline while a reader of that deadline still reads real time gets nonsense. Passing the same clock to both, or `systemClock` to both, avoids it.

### D7. Each process has its own clock

A child process, worker or VM guest gets `systemClock` from its own entry point. Nothing sends a clock, or a time offset, across a process boundary, and no environment variable swaps in a fake. A test that needs controlled time calls the unit in-process; a functional test that starts a real process runs on real time, as now.

## State, authority and failure behavior

- **State.** No stored field is added or changed, so the change has no state table. A value written from JavaScript time is written from the same reading, obtained through the clock. A value written by the database's `now()` is untouched.
- **Two clocks in one comparison.** The two sites that compare JavaScript time with a database timestamp (`agents/tools/handlers.ts:3175`, `media/figure-renders.ts` `sweepFigureRenders`) keep doing so, through the clock's wall readings.
- **Values that outlive the process.** The channel expiries, the Codex login expiry kept in its completion record, the wake sweep's minute bucket in a DBOS workflow id and the credential process's start marker are wall time today and stay wall time under D4. Turn deadlines that DBOS steps create stay inside their `DBOS.runStep` callbacks.
- **Authority and effects.** None change. No route, grant, contract or outbound request changes.
- **Failure behaviour.** Unchanged: every deadline, timer, rejection and error path is the code it is today with one expression replaced. The raw-output events logger is attached explicitly in every process (D2).

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| The rule reports each form of direct read and each wrong import, and allows the permitted forms | `tooling/tests/clock-eslint.test.mjs`, running ESLint with the real flat config on fixture sources: `Date.now()`, `Date.now` by reference, `new Date()`, `Date()`, `performance.now()`, `performance.timeOrigin`, a static and a dynamic `systemClock` import and a `processStartedAt` import in a library file; and controls that pass: `new Date(value)`, `Date.parse`, an entry point importing `systemClock`, a file with a read suppression importing it, a test file, a `realTime` disable | ESLint configuration only |
| The list cannot grow and cannot go stale | `tooling/tests/clock-suppressions.test.cjs` for `suppressions-shrink.cjs`, on temporary git repositories: a base with no suppressions file and a pull request that seeds only existing reads passes, one that also adds a read fails; with a base file, a higher count or a new file fails, a git rename passes once, and an unrelated file claiming a deleted file's entry fails; a disable comment outside `realTime` fails. ESLint itself fails a stale entry, which `pnpm lint:readability` shows on the real tree | The suppressions file, the base commit and the tree |
| A conversion preserved behaviour | Every existing unit, policy, integration and functional test of each converted file, with `systemClock` passed in and no expectation changed. The individual integration and functional files run locally; CI runs the full tiers, and `tier-baseline.yml` shows the tiers run the same tests as the base | Whatever each existing test already establishes |
| No read changed clock | The per-file tally of D4 in each PR body, and review of the diff against it | Review |
| The doubles and the real clock do what they say | Unit tests of `manualClock`'s wall members and `stepWall`, `fastClock`'s wall members and `capturedClock`; `systemClock` under `t.mock.method(Date, 'now')` (only `epochMs()` follows), under `t.mock.timers` with `Date` (both wall members follow) and under a mocked `performance.now` | The doubles and `systemClock` |
| The guest bundle still builds and runs with `time/` in it | `scripts/build-guest.cjs` in PR-E, the guest unit and functional files, and a real-VM smoke run on `bench-agent-m1-local` | The bundle; the smoke run is the only real-guest evidence and needs Mitch's go-ahead |
| The seeded sequence tests still replay | The Match scheduler and drift sequence tests in PR-A; the child lifecycle and turn-error harnesses in the PR that converts their subject | Each harness |

Mutation check, once per conversion PR: reintroduce one direct read in a converted file and see lint fail. Restore from a copy made beforehand.

Limits: no test would catch a read mapped to the wrong member where both are numbers and no assertion depends on the difference; the tally and review are the guard. A functional test that starts a child or guest still runs on real time.

## Migration, rollout and recovery

No migration, no stored shape and no contract changes, so no rows are affected and nothing is dropped. Host and guest need not be upgraded together: nothing on the wire changes. Each PR is revertible on its own. A revert of a conversion PR re-adds its files' suppressions, which the shrink check refuses; such a revert names the entries in its body and needs Mitch's decision to merge with that step failing.

Order: PR-A first. PR-B to PR-E in any order. PR-F after all of them. Deployment needs no step.

## Risks and open decisions

- **A read mapped to the wrong member.** `Date.now()` turned into `clock.now()` would compare epoch and monotonic numbers. Mitigated by D4's tally and the member names.
- **Partial lint runs.** The suppressions file is read by every ESLint run, including editor and pre-commit runs on a few files. Task 2 confirms those runs pass on a listed file and on an unlisted one.
- **Threading depth and test call-site churn.** Neither is measured yet. Mitigated by D2's dependency objects, builders and value arguments, and by measuring first. A task that finds a path or function it cannot convert without hundreds of edits records it in `notes.md` and raises it before proceeding; PR-B's server wiring is the first real measure.
- **Merge conflicts with BI-052 and other open PRs** in `agents` and `processing`. Mitigated by short-lived conversion PRs and by the rename allowance in the growth check.
- **Real-guest evidence** for PR-E depends on a VM smoke run that needs Mitch's go-ahead each time. Without it, PR-E's guest evidence is the bundle build and in-process tests, stated as such.
- **Decided by Mitch, 2026-12-14:** this change converts reads only (D4, D5). Deadlines on monotonic time, timers on the clock and #481 are BI-062.
- **Open, for Mitch:** D2 (no default) and including `performance.now()` in the rule were decided in this plan without being asked. Reversing D2 changes most tasks, so it is best settled before PR-B.
- **Deferred limits, owned by BI-062:** wall-clock deadlines still follow clock steps; a manual clock does not drive timers.
- **Deferred limit, no owner:** the two JavaScript-against-database comparisons stay. No planned change builds that behaviour; if one causes a defect it becomes a known issue then.
