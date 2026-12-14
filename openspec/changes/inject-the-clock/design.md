# Design assessment

## Context and grounding

The [proposal](proposal.md) measures 153 direct time reads in 53 intake-server source files at `591ed052b`, and four different ways of passing time in. The pieces this design builds on already exist:

- `intake-server/src/time/clock.ts` defines `Clock` (`now()` in monotonic milliseconds and `after(ms, fire)`) and `systemClock`. The Match sweep's scheduler and drift memory take it.
- `intake-server/tests/support/clocks.ts` has `manualClock`, which moves only when a test advances it, and `fastClock`, which runs real time faster for a process under test.
- Root `eslint.config.mjs` already carries per-directory rules for `intake-server/src` and a `no-restricted-syntax` entry for it. `pnpm lint:readability` gates CI (`.github/workflows/lint.yml`).
- `tooling/data-layer/entries-shrink.cjs` compares a checked-in exception list with the pull request's base and refuses growth. CI runs it in the lint job.

Complexity: the design is small, and the work is wide. One interface gains two members, one lint rule is added, and about 53 files plus their callers change signature. No persisted state, contract, migration or process boundary changes. The risk is in the volume of mechanical edits and in changing the unit a deadline is measured in, not in any new mechanism.

## Goals and constraints

- Only `time/clock.ts` reads the time. Entry points pass `systemClock` in; nothing else imports it.
- One type, so a reader does not have to learn which of four shapes a function wants.
- Deadlines on the monotonic reading. Wall time only for values that are stored, shown, sent, or compared with a stored or sent time.
- Each conversion PR leaves every existing test passing with the same outcome, apart from tests rewritten to use a manual clock.
- The rule is useful from PR-A: a new file cannot read time directly while old files wait on the list.
- Constraints: the VM guest bundle and every worker import the same module. Open PRs that touch listed files must not be broken by PR-A.

## Decisions and alternatives

### D1. One `Clock` with a monotonic reading, a wall reading and a timer

```ts
export interface Clock {
  /** Monotonic milliseconds; only differences between readings mean anything. */
  now(): number
  /** Wall time, for a value that is stored, shown, sent, or compared with one that was. */
  wallNow(): Date
  /**
   * Calls `fire` once, `ms` from now. Returns a function that cancels it if it hasn't fired.
   * A pending timer keeps the process alive unless `background` is set.
   */
  after(ms: number, fire: () => void, options?: { background?: boolean }): () => void
}
```

`systemClock.wallNow` is `() => new Date()`. `background` is `unref()` on the real timer: 15 timers in non-test source are unreferenced today, among them the child's drain wake and the raw-output trailer's expiry, while the provider-status client deliberately keeps its timer referenced so an idle caller stays alive for its reply. Each converted timer keeps the reference behaviour it has. A function that needs one member takes `Pick<Clock, 'wallNow'>` or `Pick<Clock, 'now'>`, as `driftMemory` does today, so its signature says which kind of time it uses.

The existing shapes map onto it:

| Today | Becomes |
| --- | --- |
| `now?: () => Date` | `clock.wallNow()` |
| `now: () => number` defaulting to `Date.now` | `clock.wallNow().getTime()` |
| `now?: () => number` defaulting to `performance.now()` | `clock.now()` |
| `Clock` with a `systemClock` default | `Clock`, no default |
| A reading passed as a value (`now: Date`, `LaneOffers.next(waiter, now)`) | Unchanged where the caller already holds the reading; the caller gets it from its clock |

Alternatives rejected:

- **Two interfaces, a wall clock and a monotonic clock.** It would make the kind of time explicit at every signature, but most use cases need both (stamp a row, then wait), so they would carry two arguments. `Pick` gives the same signal where one is enough.
- **Keep `now()` and add an epoch-milliseconds number.** Two `number` readings on one object are easy to swap. A `Date` cannot be subtracted from a monotonic reading by accident without a visible `.getTime()`.
- **Rename `now()` to `monotonicNow()`.** Clearer, but it renames working Match code for no change in behaviour. The doc comment and D4 carry the distinction.

### D2. No default: the entry point passes the clock

A converted function takes its clock as a required argument: a member of its existing options or dependencies object when it has one, otherwise a parameter placed with its other dependencies, not as a trailing optional. Classes take it in the constructor. `systemClock` is imported only by the 25 entry points, which pass it to what they start: `main.ts`, `operations/main.ts`, the twenty `*-main.ts` files, `agents/shared-vm/tool-worker.ts`, `dev/setup.ts` and `operations/deployment-provision.ts`. The list is exact paths, not patterns, and PR-A builds it from what launches a process: `package.json` scripts, the Compose files and Dockerfiles under `tooling/deployment`, `tooling/dev.cjs` and its profile, `scripts/build-guest.cjs`, and every `fork`, `spawn` and `Worker` of an intake source file.

A function that only needs one reading to do a pure calculation takes the reading as a value from its caller. The clock stops at the use case; helpers below it stay pure. `catalogReadDue(row, now)` and backfill's `claim(…, now)` already work this way.

Rejected: **an optional clock defaulting to `systemClock`.** It keeps test call sites unchanged, which is why 19 files have it today, but then production code runs on real time whenever a caller forgets, and the rule cannot tell an entry point's import from a library's. The Match sweep's production caller shows the result: it passes no clock.

Accepted costs:

- **Threading.** The clock is passed down from every entry point that reaches a converted function, through each function on the way, including files that read no time themselves. Those files are not on the legacy list, so they cannot import `systemClock` as a stopgap; the whole path converts in one PR. Where the path already carries a dependencies object (`SessionRunnerDeps`, `SessionToolContext`, `SessionBridgeOptions`, a route's registration arguments), the clock rides in it. How deep these paths are has not been measured; each conversion task measures its own before it starts.
- **Test call sites.** Tests that call a converted function pass a clock. A `tests/support` builder that wraps the function passes one clock for all its users, and a value argument (the paragraph above) needs no clock at all. Each conversion task counts its test call sites first, so a function with hundreds of direct test callers is noticed and gets a support builder before it is converted.

### D3. A rule with a legacy list that only shrinks

`tooling/eslint/clock.mjs` builds the rule from `intake-server/clock-rule.json`:

```json
{
  "entryPoints": ["src/main.ts", "src/operations/deployment-provision.ts", "…"],
  "legacy": [{ "file": "src/agents/child.ts", "reads": 6 }, "…"],
  "realTime": [{ "file": "src/agents/raw-output.ts", "reads": 2, "reason": "the slicer yields after 1 ms of real work" }]
}
```

- **Direct reads.** For every non-test file under `intake-server/src` except `src/time/**` and the `legacy` files: `no-restricted-properties` on `Date.now`, `performance.now` and `performance.timeOrigin`, which reports a call and a read by reference, and `no-restricted-syntax` selectors for `new Date()` with no arguments and for `Date()` called as a function. `new Date(value)` and `Date.parse` stay allowed: they convert, they do not read the clock. Entry points get no exemption from this part; they use `systemClock` like anything else.
- **The real clock.** `no-restricted-imports` on `systemClock` from `#/time/clock.ts` or a relative path to it, and a `no-restricted-syntax` selector for a dynamic `import()` of that module, as the config already has for `#test/`, for every file except `entryPoints` and `legacy` files. A legacy file on the path to a converted function may pass `systemClock` until its own conversion, which removes both the import and its list entry. A file that is not on the list has no such stopgap.
- **Merging.** `no-restricted-syntax` and `no-restricted-imports` are already set for `intake-server/src`, and flat config replaces a rule's options, so `clock.mjs` exports the selectors and patterns and `eslint.config.mjs` composes one entry per rule. The data-layer blocks set `@typescript-eslint/no-restricted-imports`, a different rule, so they do not collide.
- **Exceptions.** Code that must measure real time and must not be driven by a fake clock keeps the direct call under `// eslint-disable-next-line <rule> -- real time: <reason>`, and its file is listed under `realTime` with the reason. One site qualifies today: the raw-output `slicer` (`agents/raw-output.ts:211–213`), which yields to the event loop after 1 ms of actual work; under a manual clock it would never yield or always yield.
- **The list only shrinks, by count.** Each entry carries the number of restricted reads in its file, counted by running the rule on it. `tooling/clock/legacy-shrinks.cjs <base-sha>`, run beside `entries-shrink.cjs` in the lint job, fails when the total for a file rises against the base or a file appears that the base did not list. So a new read in an exempt file fails, as a new statement does in the data-layer list. A moved file is the one allowed new entry: git must report it as a rename of a listed file, its count must not exceed the old entry's, and each old entry can be used once. A tooling test also fails when a listed file's actual count differs from its entry, when a listed file does not exist, or when a disable comment for these rules is not one of the reads a `realTime` entry counts. So converting a file forces its entry out, and a partly converted file must lower its count.
- **The end state.** When `legacy` is empty, PR-F deletes the key and the growth check for it. `entryPoints` and `realTime` stay.

Alternatives rejected: a compiler-API policy test (the proposal's table), and a rule with no list that lands only after every file is converted, which would leave new code unchecked for the length of the change.

Known gap: an aliased global (`const D = Date; D.now()`) and `globalThis.Date.now()` are not reported. No such code exists today; the guidelines name the rule's intent so review catches it.

### D4. Deadlines move to the monotonic reading, and cross a boundary as a `Deadline`

Every deadline, budget and interval reads `clock.now()`. The 55 that use `Date.now()` today change unit from epoch milliseconds to monotonic milliseconds. Comparing a reading in one unit with a deadline in the other is always true or always false, so the change must never be half done for one value.

Three rules prevent that and the other ways a change of clock goes wrong:

1. **A deadline that changes unit and leaves the function that made it is a `Deadline`, not a number.** `time/deadline.ts` adds:

   ```ts
   export interface Deadline {
     /** Whole milliseconds left, rounded down, never negative. */
     remainingMs(): number
     expired(): boolean
   }
   export function deadlineAfter(clock: Pick<Clock, 'now'>, ms: number): Deadline
   ```

   A function that receives a `Deadline` cannot compare it with the wrong reading. Inside one function a plain number is fine. `review/prepare-selection.ts` passes such a deadline to `review/match-gate.ts` and `review/part-attachments.ts`.

   A deadline that is already a monotonic number does not change unit, so it may stay a number: `agents/raw-output-storage.ts`'s `until`, `agents/credential-commands.ts`'s `commandDeadline`, and the raw-output capture cutoff. The cutoff is read in files of both PR-D (`raw-output.ts`, `session-runner.ts`, `session-adapters.ts`) and PR-E (`coordinator.ts`, `tool-client.ts`, `raw-output-trailer.ts`, `guest-turn.ts`, `worker-turn.ts`). It stays a monotonic `number` in this change, so the two PRs can land in either order without an intermediate interface.
2. **Before converting a wall-clock deadline, list every reader of that value and every timer set for the same budget**, including other files and other processes, and convert them in the same commit. Each conversion task records the list in its PR. For example, the turn-abort timer in `session-runner.ts` and the raw-output cutoff serve one turn budget.
3. **A duration handed to an interface that requires an integer stays an integer.** `Date.now()` returns whole milliseconds and `performance.now()` does not. `Deadline.remainingMs()` rounds down, and a conversion that computes a duration from two `clock.now()` readings rounds it the same way before it reaches such an interface, keeping each existing minimum and expiry check. Known integer interfaces: the Match transport's timeout (`inventory/transport.ts:313`), the guest's `within_ms` on status and catalogue requests (`shared-vm/model-catalog.ts:113`, `shared-vm/provider-status.ts:170`), and the raw-output `cutoff_ms` field, which already floors.

**A time that another process reads, or that is read after a restart, stays on wall time.** A monotonic reading means nothing outside the process that took it. The readings found:

| Reading | Why it outlives the process | Rule |
| --- | --- | --- |
| The credential command's and provider-status request's `expires_at` (`credential-command-channel.ts:423`, `provider-status-channel.ts:246`) | Sent to the session worker, which uses it for admission and for replay bookkeeping | Stamped from `wallNow()`. Admission and the replay fence keep comparing it with `wallNow()`. Every local wait uses a local `Deadline` instead: the sender's from its budget when it creates the request, the receiver's from `expires_at - wallNow()` once at receipt. That covers the client's listener setup and cleanup budget, both `notifyBefore` calls, and the server's reply after its work |
| The Codex login's `expires` (`shared-vm/codex-login.ts:948`) | Passed to `complete_login` and kept in the completion record, which the version store compares with wall time on later polls, including after a restart (`credential-versions.ts:402`, `:447`) | Stays on `wallNow()`, as an integer. A pending sign-in that needs a local wait gets a separate in-memory `Deadline` |
| The wake sweep's minute bucket (`session/session-execution.ts:188`) | It is part of a DBOS workflow id that a restarted worker looks up, in the current and previous buckets | Stays on `wallNow()`, with both lookups unchanged |
| The guest credential process's start time (`shared-vm/credential-process.ts:52`, from `performance.timeOrigin`) | Written to a marker file that says when the process started | `time/clock.ts` exports `processStartedAt(): Date`, the one place that reads `performance.timeOrigin`. The entry point calls it and passes the value in; importing it is restricted to entry points, as `systemClock` is. It is not replaced by `wallNow()` at write time, which would record a different instant |

Each conversion task checks its files for more readings of this kind before converting: a value written to a file, row, message or identifier is on wall time whatever it is used for.

Turn deadlines that DBOS steps create stay inside their existing `DBOS.runStep` callbacks, so a replay reuses the recorded result as it does today.

The raw-output capture cutoff already uses `performance.now()` in each process and is sent between host and guest as a remaining duration, not an instant; it keeps that form, and the frozen greeting and acceptance readings that rebuild the local cutoff stay as they are.

Rejected: **leave wall-clock deadlines on wall time and only inject the read.** It would preserve behaviour exactly, but it keeps #481 and every other wait that a clock step can stretch, and a manual clock would need its wall and monotonic readings advanced in step for a test to make sense.

Accepted trade-off: this is a deliberate, small behaviour difference inside a refactor. With rule 3 it is invisible unless the wall clock steps during a wait.

### D5. A timer set from a converted deadline uses the same clock

When a function computes a deadline from `clock.now()` and then waits for it, the wait uses `clock.after`, or `wait(clock, ms, { signal, background })` from a new `time/wait.ts`, a promise over `after` that rejects on abort and cancels its timer. A timer counts as tied when it enforces a budget the function measures on the clock, even if it is set from a duration the function was given rather than from a subtraction: the child's drain wake is set from an effect's `ms` and belongs to the same lifecycle deadline. Otherwise a test advancing a manual clock would move the deadline while the real timer never fired.

This covers the "tied" timers the proposal counts: about twenty files, including `setTimeout(…, deadline - now)`, poll loops that sleep until a deadline, and `AbortSignal.timeout` set from a computed remaining time. Timers that are not set from a clock reading stay as they are and stay outside the rule: socket and server timeouts, fixed poll sleeps with no deadline, jittered schedules, `AbortSignal.timeout` on a fetch.

A poll loop that sleeps a fixed interval inside a deadline (`delay(25)` until `endsAt`) is tied: its sleep becomes `wait(clock, …)`.

### D6. Test doubles

`manualClock(start = 0, wallStart = MANUAL_WALL_START)` gains `wallNow()`, which returns `wallStart` plus the monotonic time elapsed, and `stepWall(ms)`, which moves the wall reading without moving the monotonic one. `stepWall` is how a test shows that a deadline ignores a clock step. `fastClock` gains a `wallNow()` that advances at the same speed. `fastClock` passes `background` on to the real timer it creates; `manualClock` accepts the option and ignores it, since it does not model process liveness. Both stay in `tests/support/clocks.ts`: `Clock` belongs to intake-server, and the test kit has no other user for it. `processing/match/sweep-schedule.test.ts:30–35` builds its own `Clock` with a custom `after` that fires early; it gains `wallNow` and keeps that behaviour.

Tests of converted code pass `manualClock().clock`. A global mock of `Date`, `performance` or the timers is removed from a test when the code it covers no longer reads the global. A test that still needs real timers for an unconverted dependency keeps `t.mock.timers`.

### D7. Each process has its own clock

A child process, worker or VM guest gets `systemClock` from its own entry point. Nothing sends a clock, or a time offset, across a process boundary, and no environment variable swaps in a fake. A test that needs controlled time calls the unit in-process with a manual clock; a functional test that starts a real process runs on real time, as now. `fastClock` remains the tool for the few in-process tests that need real concurrency at a faster rate.

## State, authority and failure behavior

- **State.** No stored field is added or changed, so the change has no state table. A value written from JavaScript time today is written from `clock.wallNow()`, which is the same reading at the entry point. A value written by the database's `now()` is untouched.
- **Two clocks in one comparison.** The two sites that compare JavaScript time with a database timestamp (`agents/tools/handlers.ts:3175`, `media/figure-renders.ts` `sweepFigureRenders`) keep doing so, through `clock.wallNow()`. A test with a manual clock must set its wall start near the database's time for those comparisons to mean anything; the testing guide says so.
- **Authority and effects.** None change. No route, grant, contract or outbound request changes.
- **Failure behaviour.** A deadline that expires produces the same error or result as today. `wait` rejects on abort as `timers/promises` `setTimeout` does, with an `AbortError` whose cause is the signal's reason, so a caller that distinguishes abort from timeout still can. A site that waits another way today keeps the rejection its callers match on; each conversion checks it.
- **Cross-process expiry.** A request's wall-time expiry is still honoured by the receiver. Clock skew between host and guest affects it as it does today.

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| The rule reports each form of direct read and each wrong import, and allows the permitted forms | `tooling/tests/clock-eslint.test.mjs`, running ESLint with the real flat config on fixture sources: `Date.now()`, `Date.now` by reference, `new Date()`, `Date()`, `performance.now()`, `performance.timeOrigin`, a static and a dynamic `systemClock` import in a library file; and controls that pass: `new Date(value)`, `Date.parse`, an entry point importing `systemClock`, a `realTime` disable | ESLint configuration only |
| The list cannot grow and cannot go stale | `tooling/tests/clock-legacy.test.cjs` for `legacy-shrinks.cjs` (a new file refused, a higher count in a listed file refused, a git rename accepted once, an unrelated file claiming a deleted file's entry refused) and the count check against the real tree | The list file and the tree |
| A conversion preserved behaviour | The existing unit, policy, integration and functional tests of each converted file, unchanged where they did not patch time. The individual integration and functional files run locally; CI runs the full tiers | Whatever each existing test already establishes |
| A converted deadline works under a manual clock | For each converted module that had a test patching `Date`, `performance` or timers, that test rewritten on `manualClock`. Where a module with deadline logic had no such test, one unit test of expiry and one of the in-time path | The unit, in memory |
| A deadline ignores a wall-clock step | `stepWall` regressions for `AgentChild.close()` (#481) and for both channels: a step while a reply is pending does not change the client's or the server's wait, and the credential replay fence still refuses a replayed command | The unit, in memory |
| A time that outlives the process is still wall time | A Codex sign-in completed and then polled through a fresh store with a different monotonic origin still reads as unexpired until its wall expiry; the wake sweep finds a workflow enqueued under a clock with a different monotonic origin | The unit, in memory |
| An integer interface never receives a fraction | The Match transport and the guest's status and catalogue parsers called with deadlines from a manual clock at fractional readings | The real parsers, in memory |
| A converted timer keeps its reference behaviour | A unit test of `systemClock.after` with and without `background`, using the timer's `hasRef()`; review of each converted `unref()` site against the list in the PR body | `systemClock`; the per-site check is review |
| No value changed unit halfway | Typecheck, since `Deadline` is not a `number`; plus the reader list each task records | Compile time, and review |
| The guest bundle still builds and runs with `time/` in it | `scripts/build-guest.cjs` in PR-E, the guest unit and functional files, and a real-VM smoke run on `bench-agent-m1-local` | The bundle; the smoke run is the only real-guest evidence and needs Mitch's go-ahead |
| The seeded sequence tests still replay | The Match scheduler and drift sequence tests in PR-A; the child lifecycle and turn-error harnesses in the PR that converts their subject | Each harness |

Mutation check, once per conversion PR: reintroduce one direct read in a converted file and see lint fail; make one converted deadline read `wallNow()` and see its `stepWall` or manual-clock test fail. Restore from a copy made beforehand.

Limits: a functional test that starts a child or guest still runs on real time, so this change does not make those tests faster or deterministic. No test proves that every deadline's wait length is unchanged; that rests on review of each constant being carried over.

## Migration, rollout and recovery

No migration, no stored shape and no contract changes, so no rows are affected and nothing is dropped. Host and guest need not be upgraded together: nothing on the wire changes. Each PR is revertible on its own. A revert of a conversion PR re-adds its files' legacy entries, which the growth check refuses; such a revert names the entries in its body and needs Mitch's decision to merge with that step failing.

Order: PR-A first. PR-B to PR-E in any order. PR-F after all of them. Deployment needs no step.

## Risks and open decisions

- **Mixed units during a conversion.** A wall-clock deadline converted in its producer but not a reader hangs or fires at once. Mitigated by D4's `Deadline` type and reader list, and by keeping each producer and its readers in one PR.
- **A wall-time value mistaken for a deadline.** Review round 1 found three (the Codex login expiry, the wake bucket and the process start time) that the first classification had filed as deadlines or missed. D4's table and the per-task check cover the class; another may exist.
- **Threading depth and test call-site churn.** Neither is measured yet. A function deep under a workflow may need its clock passed through many files, and some converted functions have many test callers. Mitigated by D2's dependency objects, builders and value arguments, and by measuring first. A task that finds a path or function it cannot convert without hundreds of edits records it in `notes.md` and raises it before proceeding; PR-B's server wiring is the first real measure.
- **Merge conflicts with BI-052 and other open PRs** in `agents` and `processing`. Mitigated by short-lived conversion PRs and by the path-replacement allowance in the growth check.
- **A hidden reader of a global mock.** A test that patches `Date.now` may also cover code this change does not convert. Removing the patch could weaken it without failing. Each task checks what else the patched test exercised.
- **Real-guest evidence** for PR-E depends on a VM smoke run that needs Mitch's go-ahead each time. Without it, PR-E's guest evidence is the bundle build and in-process tests, stated as such.
- **Open, for Mitch:** D2 (no default), D4 (wall-clock deadlines become monotonic) and including `performance.now()` in the rule were decided in this plan without being asked. Each is recorded in the proposal's open decisions with its cost. Reversing D2 or D4 changes most tasks, so they are best settled before PR-B.
- **Deferred limit:** the two JavaScript-against-database comparisons stay. They belong to no planned change; if one causes a defect it becomes a known issue then.
