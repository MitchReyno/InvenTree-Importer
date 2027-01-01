# Design assessment

## Context and grounding

The [proposal](proposal.md) measures 153 direct time reads in 53 intake-server source files at `591ed052b`, and four different ways of passing time in. The pieces this design builds on already exist:

- `intake-server/src/time/clock.ts` defines `Clock` (`now()` in monotonic milliseconds and `after(ms, fire)`) and `systemClock`. The Match sweep's scheduler and drift memory take it.
- `intake-server/tests/support/clocks.ts` has `manualClock`, which moves only when a test advances it, and `fastClock`, which runs real time faster for a process under test.
- Root `eslint.config.mjs` already carries per-directory rules for `intake-server/src` and a `no-restricted-syntax` entry for it. `pnpm lint:readability` gates CI (`.github/workflows/lint.yml`).
- `tooling/data-layer/entries-shrink.cjs` compared a checked-in exception list with the pull request's base and refused growth, in the lint job. It was removed when `bi-052-intake-services-and-repositories` was archived; `legacy-shrinks.cjs` follows its design.

Complexity: the design is small, and the work is wide. One interface gains one member, one lint rule is added, and about 54 files plus their callers change signature. No persisted state, contract, migration or process boundary changes, and no read changes which clock it uses. The risk is in the volume of mechanical edits.

An earlier draft of this design also moved wall-clock deadlines to the monotonic reading and timers onto the clock. Two review rounds found that each such site has its own semantics, and Mitch chose on 2026-12-14 to narrow this change to the reads. D4 and D5 record what was removed and where it went.

## Goals and constraints

- Only `time/clock.ts` reads the time. Entry points install `systemClock`; nothing else imports it (D8; D2 until 2026-12-15).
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

PR-E adds `processStartedAt(): Date` to `time/clock.ts`, the one place that reads `performance.timeOrigin`, together with its only caller: the guest credential process writes its start time to a marker file (`shared-vm/credential-process.ts:52`), and its entry point passes `processStartedAt` itself, and the process calls it where it reads the origin today, when it writes the marker. Importing it is restricted to entry points, as `systemClock` is.

Every direct read maps to the member that is the same expression:

| Today                              | Becomes                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------- |
| `new Date()`                       | `clock.wallNow()`                                                                           |
| `Date.now()`                       | `clock.epochMs()`                                                                           |
| `performance.now()`                | `clock.now()`                                                                               |
| `new Date(performance.timeOrigin)` | `processStartedAt()`, the function passed from the entry point and called at the same place |

The existing injected shapes map the same way:

| Today                                                                                                                       | Becomes                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `now?: () => Date`                                                                                                          | `clock.wallNow()`                                                                       |
| `now: () => number` defaulting to `Date.now`                                                                                | `clock.epochMs()`                                                                       |
| `now?: () => number` defaulting to `performance.now()`                                                                      | `clock.now()`                                                                           |
| `Clock` with a `systemClock` default                                                                                        | `Clock`, no default                                                                     |
| A reading passed as a value (`now: Date`, `LaneOffers.next(waiter, now)`)                                                   | Unchanged where the caller already holds the reading; the caller gets it from its clock |
| A frozen reading passed as a function (`() => greetedAt` in `guest-turn.ts:281`, `() => acceptedAt` in `worker-turn.ts:65`) | The reading passed as a value                                                           |

Two rules keep a conversion exact where the tables alone would not:

- **A function keeps every separate time input it has.** Where a function takes an injected time and something it calls also reads a global, those are two inputs today, and a test can set one without the other. `sweepFigureRenders` picks due releases from its injected date while `collectReleasedBlob` works out the deletion cutoff from `Date.now()` (`media/figure-renders.ts:702, 794`), and a test advances the first by 25 hours and requires a fresh file to survive. Such a function takes two clocks, each named for what it times; production passes the same clock for both. The count-first step of each conversion finds these by listing, for every function with an injected time, the direct reads reachable from it.
- **Either order between conversion PRs.** A file that needs a clock for something it calls takes it from its own caller when that caller already has one. Otherwise, if it is a legacy file, it passes `systemClock` until its own conversion. `guest-turn.ts` and `worker-turn.ts` build `RawOutputSink`, which PR-D converts and PR-E's files construct: whichever of the two lands second finds the other's work in place and uses the first form.
- **A read is live.** `connectionStatus` and the header binding take `Date.now` by reference (`header/connection.ts:157`, `header/binding.ts:72`), which fixes the function at that moment; `clock.epochMs()` reads the global at each call. Production never replaces the global, so nothing changes there. A test that replaces it after building the subject passes a clock made beforehand by `capturedClock()` (D6).

Alternatives rejected:

- **Two interfaces, a wall clock and a monotonic clock.** It would make the kind of time explicit at every signature, but many use cases need both, so they would carry two arguments. `Pick` gives the same signal where one is enough.
- **One wall member, with `Date.now()` written as `clock.wallNow().getTime()`.** A `Date` cannot be mistaken for a monotonic number, but one member cannot be both `new Date()` and `Date.now()` under a test that mocks only one of them. The member names, and D4's tally, guard against swapping `epochMs()` and `now()`.
- **Rename `now()` to `monotonicNow()`.** Clearer, but it renames working Match code for no change in behaviour.

### D2. No default: the entry point passes the clock

**Superseded by D8 on 2026-12-15** for everything after PR-B. PR-A and PR-B were built under this decision, and task 8 removes its parameters. It is kept as the record of what they did and why.

A converted function takes its clock as a required argument: a member of its existing options or dependencies object when it has one, otherwise a new last parameter. The clock is never placed before an existing positional parameter, and adding it never makes an absent optional argument present: where a caller may leave an options object out and its absence means something, the clock is a separate parameter and the object stays optional. `startSessionBridge` refuses tool turns when its options are omitted (`shared-vm/coordinator.ts:240, 1121`), so its clock is a new last parameter, and a caller without options passes `undefined` in their place as it does implicitly today. A function whose trailing parameters are optional for no such reason takes the clock in an options object. The reason is callers that run against an older build: the deployment smoke tests mount this checkout's tests and an inline program into a previous app image (`tooling/deployment/tests/dispatch/smoke.sh`, `decoder-dispatch.sh`), where an extra member or trailing argument is ignored but a shifted position puts every later argument in the wrong slot. A program that runs inside a previous image also loads that image's source, which may predate `time/clock.ts`, and a later previous image will include this change. So such a program chooses by what the image it runs in has, not by the image's role: it tries to import the clock, passes it on every call when the import succeeds, and passes nothing when the module is absent, which can only be an image that needs none. Classes take it in the constructor. `systemClock` is imported only by the 25 entry points, which pass it to what they start: `main.ts`, `operations/main.ts`, the twenty `*-main.ts` files, `agents/shared-vm/tool-worker.ts`, `dev/setup.ts` and `operations/deployment-provision.ts`. The list is exact paths, not patterns, and PR-A builds it from what launches a process: `package.json` scripts, the Compose files and Dockerfiles under `tooling/deployment`, `tooling/dev.cjs` and its profile, `scripts/build-guest.cjs`, and every `fork`, `spawn` and `Worker` of an intake source file.

A function that only needs one reading to do a pure calculation takes the reading as a value from its caller. The clock stops at the use case; helpers below it stay pure. `catalogReadDue(row, now)` and backfill's `claim(…, now)` already work this way.

Rejected: **an optional clock defaulting to `systemClock`.** It keeps call sites unchanged, which is why 19 files have it today, but then production code runs on real time whenever a caller forgets, and the rule cannot tell an entry point's import from a library's. The Match sweep's production caller shows the result: it passes no clock.

One import-time construction is in the way and PR-B moves it. `agents/raw-output-events.ts` builds the process-wide `rawOutputEvents` when the module loads, with `discardLog()` as its logger until an entry point attaches the real one, and `discardLog` stamps records with `new Date()`. A module cannot be handed a clock at load. So `discardLog` takes a clock like `processLog`, and `rawOutputEvents` holds no logger until `attach`. Four entry points attach their logger today. Any other entry point whose imports reach the module, such as the web process through `raw-output-reads.ts`, relies on the default; it now attaches `discardLog(systemClock)` itself, which formats exactly what the default did. An event emitted with nothing attached is dropped. No entry point is left in that state, so no behaviour changes, but one added later that forgot to attach would lose these events silently; the guidelines say so, and task 4 finds the entry points from the import graph, not by reading.

Accepted costs:

- **Threading.** The clock is passed down from every entry point that reaches a converted function, through each function on the way, including files that read no time themselves. Those files are not on the legacy list, so they cannot import `systemClock` as a stopgap; the whole path converts in one PR. Where the path already carries a dependencies object (`SessionRunnerDeps`, `SessionToolContext`, `SessionBridgeOptions`, a route's registration arguments), the clock rides in it. How deep these paths are has not been measured; each conversion task measures its own before it starts.
- **Test call sites.** Tests that call a converted function pass a clock. Test files may import `systemClock`, and D6 explains why that keeps an existing test's behaviour exactly. A `tests/support` builder that wraps the function passes one clock for all its users, and a value argument (the paragraph above) needs no clock at all. Each conversion task counts its test call sites first.

### D8. A process-wide clock with no default replaces the clock argument

Decided by Mitch on 2026-12-15, after PR-A and PR-B had merged under D2 and PR-C ([#901](https://github.com/MitchReyno/InvenTree-Importer/pull/901)) was in review. D2's threading changed about 270 files to pass `systemClock`, padded calls with `undefined` and gave a clock to functions that never read time. D8 replaces D2 for everything after PR-B, and task 8 removes D2's parameters from what PR-A and PR-B converted. #901 stays open as a draft, unmerged, for comparison until Mitch closes it.

```ts
// time/clock.ts
let installed: Clock | undefined

/** Installs the process's clock. Returns the function that removes it. */
export function installClock(next: Clock): () => void {
  if (installed) {
    throw new Error('clock_already_installed')
  }
  installed = next
  return () => {
    if (installed === next) {
      installed = undefined
    }
  }
}

function current(): Clock {
  if (!installed) {
    throw new Error('clock_not_installed')
  }
  return installed
}

/** The process's clock. Each member reads whichever clock is installed when it is called. */
export const clock: Clock = {
  now: () => current().now(),
  wallNow: () => current().wallNow(),
  epochMs: () => current().epochMs(),
  after: (ms, fire) => current().after(ms, fire),
}
```

- **Reads.** Converted code imports `clock` and calls the member D1's table gives: `clock.epochMs()` where it read `Date.now()`. Code PR-A and PR-B converted already says `clock.epochMs()` on a parameter; removing the parameter and importing `clock` leaves the expression as it is.
- **No default.** Nothing is installed when the module loads, so a read in a process or test that installed nothing throws `clock_not_installed` at the first read. That is D2's guarantee, moved from the compiler to the first run.
- **Nothing to capture.** `clock` is one object for the life of the process, and each member looks up the installed clock when called. Code that keeps `clock`, or one of its members, in a variable or a closure still follows a later install. The installed clock itself is not exported.
- **Entry points.** `time/install.ts` is `installClock(systemClock)` and nothing else. Each entry point imports it for its effect as its first import, so the clock is installed before any other module of the process is evaluated, including one that reads time when it loads. Only entry points import it, and a tooling test refuses an entry point on the list whose first import is anything else. A worker thread and a child process are their own module graphs and install their own, as D7 says.
- **Tests.** `tests/support/clocks.ts` gains `useSystemClock()`, `useClock(t, clock)` and `withClock(clock, work)`. A test file whose subject reads time calls `useSystemClock()` once at the top, which installs `systemClock` for that file; each file runs in its own process, so nothing leaks between files. A test that controls time calls `useClock(t, clock)`, which swaps the installed clock and puts the earlier one back in `t.after`. It may be called again within a test to change the clock between steps, and the test still ends on the clock from before its first call. `withClock` installs a clock for one awaited call and puts the earlier one back, for a test that runs one step at another time. Test files install only through these three; `pnpm lint:tests` refuses `installClock` and `#/time/install.ts` elsewhere. A fixture that runs as its own process is an entry point and imports `time/install.ts`.
- **One reading faked, the rest real.** A test that stepped an injected `() => Date` while the code's other reads stayed real installs `{ ...systemClock, wallNow: later }`. D1's "separate time inputs" rule is met this way where the two inputs are different members, which is every case found so far: the figure sweep picks what is due from `wallNow()` and its deletion cutoff from `epochMs()`, and the Match sweep schedules on `now()` and `after()` and stamps settlement with `wallNow()`. A function whose two inputs are the same member keeps one of them as a parameter; each conversion task looks for one before it removes a parameter. One is known: the Match sweep's schedule, whose tests speed `now()` and `after()` while HTTP request timing and the live projection gate in the same process read `now()` on real time.
- **The rule.** D3's direct-read rule is unchanged. Its import rule changes: any file may import `clock` and the `Clock` type; `systemClock`, `installClock`, `processStartedAt` and `time/install.ts` are refused outside the entry points (and `systemClock` outside `legacy` files, until the list is gone). The `entryPoints` list in `clock-rule.json` is the one PR-A wrote.

What is weaker than D2, accepted:

- A missing clock is found when the code runs, not at typecheck. Every entry point is started by at least one process test or by `pnpm dev`, and a test file that forgets fails at its first read.
- A signature no longer says that a function reads time, or which reading. BI-062 finds its sites by searching for `clock.` members, which the direct-read rule makes complete.
- A test file that needs any time-reading code carries one `useSystemClock()` line.
- A clock installed for one step is read by everything in the process during that step, not only by the function the test meant, and tests in one file that install different clocks cannot run concurrently.

Rejected:

- **A default of `systemClock` when nothing is installed**, or a test-wide setup file that installs it. Either brings back the silent real clock D2 was written to remove.
- **`AsyncLocalStorage`.** It scopes a clock to a call tree, which nothing needs once each test file is a process, and a callback that runs outside the scope (a timer, an emitter, a pool event) would lose its clock.
- **Bare functions (`epochMs()`, `now()`).** Many converted files already have a local named `now`, and PR-A and PR-B's code already reads `clock.x()`.

### D3. A rule with a list of unconverted files that only shrinks

`tooling/eslint/clock.mjs` builds the rule from `intake-server/clock-rule.json`:

```json
{
  "entryPoints": ["src/main.ts", "src/operations/deployment-provision.ts", "…"],
  "legacy": ["src/agents/child.ts", "…"],
  "realTime": [{ "file": "src/agents/raw-output.ts", "reads": 2, "reason": "the slicer yields after 1 ms of real work" }]
}
```

- **Direct reads.** For every non-test file under `intake-server/src` except `src/time/clock.ts` and the `legacy` files: `no-restricted-properties` on `Date.now`, `performance.now` and `performance.timeOrigin`, which reports a call and a read by reference, and `no-restricted-syntax` selectors for `new Date()` with no arguments and for `Date()` called as a function. `new Date(value)` and `Date.parse` stay allowed: they convert, they do not read the clock. Entry points get no exemption from this part; they use `systemClock` like anything else.
- **The real clock.** (Under D8 the same rule also refuses `installClock` and any import of `time/install.ts` outside the entry points, and `pnpm lint:tests` refuses both in test files other than `tests/support/clocks.ts`.) `no-restricted-imports` on `systemClock` and `processStartedAt` from `#/time/clock.ts` or a relative path to it, and a `no-restricted-syntax` selector for a dynamic `import()` of that module, as the config already has for `#test/`, for every file except `entryPoints` and `legacy` files. A legacy file on the path to a converted function may pass `systemClock` until its own conversion, which removes both the import and its list entry. A file that is not on the list has no such stopgap.
- **Merging.** `no-restricted-syntax` and `no-restricted-imports` are already set for `intake-server/src`, and flat config replaces a rule's options, so `clock.mjs` exports the clock selectors and patterns and `eslint.config.mjs` composes them: a legacy file gets the existing entries alone, every other file gets the existing entries plus the clock's. The existing `#test/` refusals therefore apply to a legacy file exactly as today. The data-layer blocks set `@typescript-eslint/no-restricted-imports`, a different rule, so they do not collide. `no-restricted-properties` is not set anywhere today.
- **Exceptions.** Code that must measure real time and must not be driven by a fake clock keeps the direct call under `// eslint-disable-next-line <rule> -- real time: <reason>`, and its file is listed under `realTime` with the number of such reads and the reason. One site qualifies today: the raw-output `slicer` (`agents/raw-output.ts:211–213`), which yields to the event loop after 1 ms of actual work; under a manual clock it would never yield or always yield. Its file is on the legacy list until PR-D, and a disable comment in a file the rule does not cover is itself a lint warning, so PR-D adds the comments and the entry when it takes the file off the list. A `realTime` entry is a reviewed exception like any other disable; nothing ratchets it.
- **The list only shrinks.** `tooling/clock/legacy-shrinks.cjs <base-sha>`, run in the lint job, fails when `legacy` names a path the base's list did not. A moved file is the one allowed new path: git must report it as a rename of a listed file, and each old path can be used once. When the base has no `clock-rule.json`, which is PR-A's case, every listed path must exist in the base commit, so PR-A can list only files that were already there.
- **The list is not stale.** A tooling test lints each `legacy` file through ESLint's Node API with only the clock's read rules and the TypeScript parser, and fails when a listed file does not exist or has no report, so a converted file must leave the list. The same test fails when a disable comment for the clock's rules sits outside a `realTime` file or a `realTime` file's count of them differs from its entry.
- **The end state.** When `legacy` is empty, PR-F deletes the key, its handling in `clock.mjs`, `legacy-shrinks.cjs` and the staleness half of the test. Nothing then reads a list of exempt files, so none can come back without a change to `clock.mjs`. `entryPoints`, `realTime` and the disable-comment check stay.

Alternatives rejected:

- **A compiler-API policy test** (the proposal's table).
- **A rule with no list that lands only after every file is converted.** New code would go unchecked for the length of the change.
- **A count of reads per listed file, or ESLint's bulk suppressions file as the list.** Either stops a listed file from gaining a read. Two review rounds of each found more machinery behind it every time: a second configuration to count what the first exempts, a baseline for the first PR, suppression counts shared with the unrelated `#test/` selector under one rule id, and a root file that every later ESLint run would load. That is out of proportion to a list that lives for six pull requests.

Known gaps, accepted for that reason:

- A listed file can gain a direct read until its conversion PR, which must remove every read to take it off the list.
- An inline `/* eslint no-restricted-properties: off */` comment turns the rule off for a file without a disable comment the test sees. Turning inline configuration off repository-wide would break the justified disables other rules rely on.
- An aliased global (`const D = Date; D.now()`) and `globalThis.Date.now()` are not reported.

The guidelines state the rule's intent so review catches them, and PR-F's closing search (task 9.4) looks for the last two.

### D4. Every read keeps the clock it uses today

A conversion changes where a reading comes from, never which reading it is. `Date.now()` becomes `clock.epochMs()` even where the value is a deadline, and `performance.now()` becomes `clock.now()` even where the value is logged. A value that is whole milliseconds today stays whole; one that is fractional stays fractional. A reading that feeds both a timestamp and an interval stays one reading, and a read happens at the point in the code where it happens today: a default parameter's read moves into the function body's first line only where nothing can run between the two.

This is a rule about the diff, so it can be checked: per file, the number of `new Date()` reads removed equals the number of `wallNow()` reads added, `Date.now()` removed equals `epochMs()` added, and `performance.now()` removed equals `now()` added, apart from reads replaced by a value argument and reads that move with a database statement (below), which the tally lists as a pair: the file the read left and the repository file it arrived in. The totals are checked per file after those pairs are matched. Each conversion PR puts that tally in its body.

One kind of read cannot be replaced in place. The data-layer ownership check places every SQL statement in its owner's repository, and its written-values rule refuses a value a repository decides for itself (`intake-server/CODE_GUIDELINES.md`, services and repositories). A `new Date()` written inside a Drizzle `.set()` or `.values()` is such an expression: a review probe on 2026-12-15 found four statements, in Match settlement, slot claims and session completion, and each conversion task lists its own before it starts. For these the statement moves to its owner's repository function, as that guideline requires for any changed SQL, and takes the clock's wall reader (`Pick<Clock, 'wallNow'>`), which it calls in the same expression of the statement where `new Date()` is today. The read therefore stays where it is relative to everything around it: `recordSettlement`, for one, hashes its result bytes while building the update, before the timestamp is evaluated, and a value read by the caller would come before that work. Whatever the statement computes moves with it in the same order, using helpers a repository may import. The map is regenerated and `entries-shrink.cjs` must pass. If BI-052's owner PR has already moved the statement, the conversion happens in the repository it left. If a statement cannot move without more of its module moving with it, the conversion of that file waits for BI-052's PR for that owner, and the task says so before going on.

What this deliberately leaves alone:

- **Fifty-five deadlines stay on the wall clock**, so a clock step can still stretch or cut those waits, and #481 stays open with its `#481` TODO.
- **No `Deadline` type.** Deadlines stay numbers in the unit they have.

Both moved to BI-062 (`bi-062-monotonic-deadlines-and-clock-timers`), whose README lists the sites the review rounds examined and what each needs: the header status's deliberate staleness after a backward step, the channels' wall expiry as a final publish gate, expiries that are persisted or sent, integer-only interfaces, and the VM timing log's monotonic samples.

Rejected for this change: **moving wall-clock deadlines to the monotonic reading.** It would fix #481 and its class, but it is a behaviour change at 55 sites, each with its own readers, and two review rounds kept finding sites the classification got wrong.

### D5. Timers stay as they are

`setTimeout`, `setInterval`, `setImmediate`, `AbortSignal.timeout` and `timers/promises` are not touched, including where a timer is set from a reading that now comes from the clock. The rule does not cover them. `Clock.after` keeps its Match users and gains none.

Consequence: a manual clock controls what converted code reads, not when its timers fire. A test that must control both keeps mocking the timers as it does today (D6). Moving timers onto the clock is BI-062.

Rejected for this change: **moving timers that enforce a clock-measured budget onto `Clock.after`.** It would let one manual clock drive a whole wait, but a budget's timers sit in adapters outside the converted file (the inventory transport, the bounded body reader), each with its own reference behaviour, and converting some but not all leaves a test advancing a deadline whose cancellation still waits on real time.

### D6. Tests keep their behaviour by passing `systemClock`, or take control with a manual clock

Under D8 "passing" a clock means installing it: `useSystemClock()` for a file that keeps its behaviour, `useClock(t, clock)` for a test that takes control. The rest of this section holds as written, with `capturedClock()` installed in place of being passed.

`systemClock` reads the globals each time it is called, each member with the expression it replaces (D1). A test that today patches `Date`, `Date.now`, `performance.now` or the timers with `t.mock.timers` or `t.mock.method`, and then calls code that reads those globals, behaves identically when that code reads them through `systemClock` instead, whichever of them it patches.

One test style needs more. A subject that captured `Date.now` by reference before the test replaced the global keeps real time today (`header/binding.connection-health.integration.test.ts:118–137`). `capturedClock()` in `tests/support/clocks.ts` returns a clock bound to `Date`, `Date.now` and `performance.now` as they are when it is called; such a test makes one before it mocks and passes it. So the default edit to an existing test is to pass `systemClock`, which test files may import; no mock is removed and no expectation changes.

A test may pass `manualClock().clock` instead where that is simpler, and new tests of converted code should. The 22 test files that pass a fake `now` through one of today's shapes change to the `Clock` shape, since the old parameter is gone.

`manualClock(start = 0, wallStart = MANUAL_WALL_START)` gains `wallNow()` and `epochMs()`, which give `wallStart` plus the monotonic time elapsed, rounded down to a whole millisecond as `Date.now()` is, and `stepWall(ms)`, which moves the wall reading alone. `now()` keeps any fraction. `fastClock` gains both wall members, advancing at its speed and whole in the same way. The two wall members of one double always agree. Both stay in `tests/support/clocks.ts`: `Clock` belongs to intake-server, and the test kit has no other user for it. `processing/match/sweep-schedule.test.ts:30–35` builds its own `Clock` with a custom `after` that fires early; it gains the wall members and keeps that behaviour.

One caution, which the testing guide states: a value produced on one clock must be read on the same clock. A test that gives a manual clock to the producer of a deadline while a reader of that deadline still reads real time gets nonsense. Passing the same clock to both, or `systemClock` to both, avoids it.

### D7. Each process has its own clock

A child process, worker or VM guest gets `systemClock` from its own entry point, which installs it (D8). Nothing sends a clock, or a time offset, across a process boundary, and no environment variable swaps in a fake. A test that needs controlled time calls the unit in-process; a functional test that starts a real process runs on real time, as now.

## State, authority and failure behavior

- **State.** No stored field is added or changed, so the change has no state table. A value written from JavaScript time is written from the same reading, obtained through the clock. A value written by the database's `now()` is untouched.
- **Two clocks in one comparison.** The two sites that compare JavaScript time with a database timestamp (`agents/tools/handlers.ts:3175`, `media/figure-renders.ts` `sweepFigureRenders`) keep doing so, through the clock's wall readings.
- **Values that outlive the process.** The channel expiries, the Codex login expiry kept in its completion record, the wake sweep's minute bucket in a DBOS workflow id and the credential process's start marker are wall time today and stay wall time under D4. Turn deadlines that DBOS steps create stay inside their `DBOS.runStep` callbacks.
- **Authority and effects.** None change. No route, grant, contract or outbound request changes.
- **Failure behaviour.** Unchanged: every deadline, timer, rejection and error path is the code it is today with one expression replaced. The raw-output events logger is attached explicitly in every process (D2).

## Verification strategy

| Outcome or risk                                                                                                                                                                                          | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Boundary it establishes                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| The rule reports each form of direct read and each wrong import, and allows the permitted forms                                                                                                          | `tooling/tests/clock-eslint.test.mjs`, running ESLint with the real flat config on fixture sources: `Date.now()`, `Date.now` by reference, `new Date()`, `Date()`, `performance.now()`, `performance.timeOrigin`, a static and a dynamic `systemClock` import and a `processStartedAt` import in a library file; and controls that pass: `new Date(value)`, `Date.parse`, an entry point importing `systemClock`, a test file, a `realTime` disable. Until PR-F a legacy file importing it and reading time directly also passed, with its dynamic `#test/` import still reported; since PR-F a file named under a `legacy` key is reported like any other | ESLint configuration only                                                            |
| The list cannot grow and cannot go stale (until PR-F, which removed the list and these cases; the disable-comment, first-import and installer checks stay in `tooling/tests/clock-rule-checks.test.cjs`) | `tooling/tests/clock-legacy.test.cjs`: for `legacy-shrinks.cjs` on temporary git repositories, a new path fails, a git rename passes once, an unrelated file claiming a deleted file's entry fails, and with no base list a path absent from the base commit fails while PR-A's own shape passes; against the real tree, every listed file exists and has a report, and every disable comment for the rules is counted by a `realTime` entry                                                                                                                                                                                                               | The list file, the base commit and the tree                                          |
| A conversion preserved behaviour                                                                                                                                                                         | Every existing unit, policy, integration and functional test of each converted file, with `systemClock` passed in and no expectation changed. The individual integration and functional files run locally; CI runs the full tiers                                                                                                                                                                                                                                                                                                                                                                                                                          | Whatever each existing test already establishes                                      |
| No read changed clock                                                                                                                                                                                    | The per-file tally of D4 in each PR body, and review of the diff against it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Review                                                                               |
| The doubles and the real clock do what they say                                                                                                                                                          | Unit tests of `manualClock`'s wall members and `stepWall`, `fastClock`'s wall members and `capturedClock`; `systemClock` under `t.mock.method(Date, 'now')` (only `epochMs()` follows), under `t.mock.timers` with `Date` (both wall members follow) and under a mocked `performance.now`                                                                                                                                                                                                                                                                                                                                                                  | The doubles and `systemClock`                                                        |
| The guest bundle still builds and runs with `time/` in it                                                                                                                                                | `scripts/build-guest.cjs` in PR-E, the guest unit and functional files, and a real-VM smoke run on `bench-agent-m1-local`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The bundle; the smoke run is the only real-guest evidence and needs Mitch's go-ahead |
| The seeded sequence tests still replay                                                                                                                                                                   | The Match scheduler and drift sequence tests in PR-A; the child lifecycle and turn-error harnesses in the PR that converts their subject                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Each harness                                                                         |

Mutation check, once per conversion PR: reintroduce one direct read in a converted file and see lint fail. Restore from a copy made beforehand.

Limits: no test would catch a read mapped to the wrong member where both are numbers and no assertion depends on the difference; the tally and review are the guard. A functional test that starts a child or guest still runs on real time.

## Migration, rollout and recovery

No migration, no stored shape and no contract changes, so no rows are affected and nothing is dropped. Host and guest need not be upgraded together: nothing on the wire changes. Each conversion PR is revertible on its own, apart from signature edits a later PR made to its callers, which the revert adapts back; PR-A is not once a conversion has merged, since conversions use its `Clock` members, so a fault in PR-A after that is fixed forward. A revert of a conversion PR re-adds its files' legacy entries, which the shrink check refuses; such a revert names the entries in its body and needs Mitch's decision to merge with that step failing.

Order: PR-A first. PR-B to PR-E in any order. PR-F after all of them. Deployment needs no step.

## Risks and open decisions

- **A read mapped to the wrong member.** `Date.now()` turned into `clock.now()` would compare epoch and monotonic numbers. Mitigated by D4's tally and the member names.
- **The config gains two files it loads.** `tooling/tests/formatting.test.mjs` copies the root ESLint config and its dependencies into a temporary repository, and CI chooses jobs by path. Task 2 adds `clock.mjs` and `clock-rule.json` to that fixture and confirms a change to `clock-rule.json` alone selects the lint job.
- **Threading depth and test call-site churn.** Neither is measured yet. Mitigated by D2's dependency objects, builders and value arguments, and by measuring first. A task that finds a path or function it cannot convert without hundreds of edits records it in `notes.md` and raises it before proceeding; PR-B's server wiring is the first real measure.
- **Statements that move.** D4's database writes move to repositories that BI-052 is also creating. Mitigated by doing the move the way BI-052's design does and by taking a merge of `main` before each review.
- **Merge conflicts with BI-052 and other open PRs** in `agents` and `processing`. Mitigated by short-lived conversion PRs and by the rename allowance in the growth check.
- **Real-guest evidence** for PR-E depends on a VM smoke run that needs Mitch's go-ahead each time. Without it, PR-E's guest evidence is the bundle build and in-process tests, stated as such.
- **Decided by Mitch, 2026-12-14:** this change converts reads only (D4, D5). Deadlines on monotonic time, timers on the clock and #481 are BI-062.
- **Settled, then changed:** D2 (no default) and including `performance.now()` in the rule were decided in this plan without being asked, and Mitch confirmed both on 2026-12-15 while PR-B was in review. Later that day he replaced D2's argument with D8's process-wide clock; "no default" and the rule's coverage stand.
- **A read before the clock is installed.** A module that reads time when it loads, in a process whose entry point imports `time/install.ts` late or not at all, throws at start. Mitigated by the first-import rule in the guidelines and by each entry point being started in a process test or by `pnpm dev`; task 6 starts each one it can.
- **A same-member split.** If a function needs two sources for one member, the process-wide clock cannot give them, and that parameter stays (D8). One is known: the Match sweep's schedule clock, which its tests speed while the rest of the process stays on real time (task 8). Tasks 9 and 10 each look before removing a parameter.
- **Deferred limits, owned by BI-062:** wall-clock deadlines still follow clock steps; a manual clock does not drive timers.
- **Deferred limit, no owner:** the two JavaScript-against-database comparisons stay. No planned change builds that behaviour; if one causes a defect it becomes a known issue then.
