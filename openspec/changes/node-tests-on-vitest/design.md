# Design assessment

## Context and grounding

The proposal gives the counts and the trial. The trial branch holds the codemod (`tooling/vitest-trial/to_vitest.py`) and three trial configurations; nothing from it merges as it is.

Runner features the four packages use, counted on `8270c6df7`: 518 files import `node:assert`; none use `expect`; 26 files call `mock.method` and 10 use `mock.timers` (about 94 call sites); about 58 take the test context; 27 set `concurrency`; 88 pass per-test options such as `timeout` or `skip`; 24 sites use subtests.

## Goals and constraints

- Each test keeps its file, its name and its outcome. A test's full name under Vitest is its `describe` chain and its own name, which is what the built-in runner reports too.
- The kinds stay as BI-060 and BI-061 define them, selected by file suffix.
- A unit or policy test is still stopped by the placement guard from starting a process, reaching a service or writing outside temporary storage.
- No test relies on another test's mocks or timers.
- The intake server's full PostgreSQL and process tiers are never run locally.

## Decisions and alternatives

### Assertions stay

`node:assert` works unchanged under Vitest and its failures print with a diff. Rewriting 518 files to `expect` would be a second, larger change with no effect on what is tested. Rejected for this change.

### The conversion table

| Built-in runner | Vitest |
| --- | --- |
| `import { describe, test, it } from 'node:test'`, or the default `test` | Named imports from `vitest` |
| `before`, `after` in a `describe` | `beforeAll`, `afterAll` |
| `t.after(fn)` | `testCleanup(t).after(fn)`, imported from `@invimport/test-kit`, which keeps the hooks in registration order |
| `t.mock.method(obj, name, impl)`, `mock.method` | `vi.spyOn(obj, name).mockImplementation(impl)` |
| `mock.method(obj, name, impl, { times: 1 })` | `vi.spyOn(obj, name).mockImplementationOnce(impl)` |
| `spy.mock.restore()` | `spy.mockRestore()` |
| `t.mock.timers.enable({ apis, now })` | `vi.useFakeTimers({ toFake, now })`, with each faked timer's clear function added to `toFake`: the built-in runner fakes it with its setter, and Vitest fakes only what is listed |
| `timers.tick(ms)`, `timers.setTime(ms)` | `vi.advanceTimersByTime(ms)`, `vi.setSystemTime(ms)` |
| `test(name, { timeout }, fn)`, `describe(name, { timeout }, fn)` | The same options argument on a `test`. On a `describe`, Vitest gives the timeout to each case, where the built-in runner bounds the suite as a whole (task 1.8's fixture: two cases that exceed it only in sum both pass). One suite sets one, `intake-server/src/processing/match/ui-events-channel.test.ts` (5 s); PR-C decides whether its cases need a shorter deadline of their own |
| `{ skip: 'reason' }` | `{ skip: true }`, with the reason as a comment on the line, since Vitest's option is a boolean; a reason the codemod can see in the options but cannot move, such as one chosen by a condition, is left and named. A reason held in a variable is not visible to it: Vitest's types refuse a string there, so typecheck names those files |
| `timers.reset()` | `vi.useRealTimers()` |
| `t.diagnostic(text)` | `process.stdout.write(text + '\n')`; by hand |
| `spy.mock.calls[i].arguments`, `spy.mock.callCount()` | `spy.mock.calls[i]`, `spy.mock.calls.length` |
| `{ concurrency }` on a suite or test | The shared runner refuses concurrent cases, so the option is removed; a file whose time depends on it is recorded with its timing in its PR |
| `await t.test(name, fn)` | A `describe` with one `test` per case, shared setup moved to `beforeAll`; by hand |

A codemod applies every row but the last two. Typecheck catches a mock or context API the table misses. It is kept under `tooling/` while the change is open and deleted by the last conversion PR. Each PR lists the files it edited by hand.

### Mocks and timers are undone after every test

The built-in runner undoes `t.mock` when its test ends. The Node packages get the same guarantee from the runner the frontend already uses (`frontend/scripts/vitest-runner.mjs`), which restores spies, stubbed globals and environment after each test's own teardown and refuses concurrent cases. It moves to `tooling/test-placement/` so both sides load one copy. In a Node package's project the runner also returns to real timers with that restoration, after the test's own teardown: a setup file's `afterEach` would run before a test's `onTestFinished` hooks, which may still need the fake clock. The project opts in through `test.env` (`TEST_RUNNER_NODE_PACKAGE`), so the frontend's timing is unchanged.

Rejected: `restoreMocks: true` alone. It restores before the next test rather than after this one's teardown, and does nothing for timers.

### One context adapter for helpers

`ownedResources` and the support helpers accept the small shape they use, `{ after(fn) }`, which is what `test-kit` already declares. A new `testCleanup(t)` in `test-kit` returns that shape from either runner's context. Under the built-in runner it calls `t.after`. Under Vitest it registers one `onTestFinished` hook per context and runs the helper's hooks from it in the order they were registered, so a helper that registers several keeps the built-in runner's order. Support modules import nothing from `vitest`, so the nine VM-mounted tests can keep loading them under the built-in runner.

The tier baseline's fast job keeps writing a JUnit file and a case list beside its `shard.json`. The workflow that runs it is always the current one, and the commit it measures may be older, so the job sets both pairs of names: `INTAKE_TEST_JUNIT` and `INTAKE_TEST_INVENTORY` for a commit whose fast suite is on the built-in runner, and `TEST_VITEST_JUNIT` and `TEST_INVENTORY`, with the same two paths, for one whose fast suite is on Vitest.

The built-in runner runs `after` hooks in registration order and Vitest runs `onTestFinished` hooks in reverse. `ownedResources` registers one hook and releases in reverse itself, so its order does not change. A test's own `t.after` hooks would reverse if they became `onTestFinished` hooks, and 57 intake test files register two or more, some beside a helper's. The codemod therefore sends them through `testCleanup` too, so a converted test and its helpers share one queue in the order the built-in runner gave. `contracts` has no such hook. Task 1 writes a characterisation test of the order the shared runner gives: a test's `onTestFinished` hooks, then the return to real timers, then a suite's `afterAll`.

`test-kit`'s own tests of `ownedResources` use subtests to show cleanup runs when a real test ends. Under Vitest they become a pair of consecutive cases, the first acquiring and the second asserting what the first's end released, so the real test boundary is still what is tested. The existing `node:test` file stays as well, in the allowed list, because the nine mounted tests use the helper under that runner.

### Projects by kind

Each package gets a `vitest.config.ts` with one project per kind it has, selected by suffix: `unit` (plain `.test.ts`), `policy`, `integration`, `functional` and `functional-serial`. All use `environment: 'node'`, `pool: 'forks'` and a 60-second test and hook timeout. The one exception is contracts' `deep` project, whose single comparison runs for minutes: it has a 15-minute deadline and keeps `--max-opt=1` on its worker. `integration` runs four files at a time, `functional` two and `functional-serial` one, as today. The deep workflow's intake unit run passes a five-minute case deadline, as its frontend run already passes a longer one: a seeded case does ten times its `ci` work there. The collection check reads that one argument in a workflow, for a script that is a single Vitest run. The package scripts keep their names (`test:unit`, `test:pg` and the rest) and call `vitest run --project …`.

`pool: 'forks'` is chosen over worker threads because these tests change the working directory, signal handlers and process-wide state, and start children.

The database sweep in `tests/support/global-setup.ts` becomes the `globalSetup` of the `integration`, `functional` and `functional-serial` projects. The project list leaves that setup out when `INTAKE_TEST_NO_SWEEP` is set, so the switch is read where a tooling test can hold it, with no database. The launcher sets it for `--no-sweep`, so `run-media-pg.cjs` still sweeps nothing on the shared development server, and for every step after the first that reaches the database, so a selection is swept once, a serial-only one included. A selection of unit and policy files reaches no database and is not swept, under either runner. `test:process:serial` sets it too, because the serial tier does not sweep today. The script parser that the collection check and the static placement check share learns to read that one assignment in the PR that adds it, so both still see the command.

### The placement guard and the one-suite rule

`vitest-guard.mjs` takes the package's policy as the built-in guard does, so intake files get `intake-guard.mjs`'s allowances. The collection check and the static placement checker, which read globs out of the package scripts today, move to reading the Vitest projects in the first PR that changes a script, which is PR-A. The trial showed the wiring loads; it applied the wrong policy. The intake guard covers every kind, including its rule that a functional file running a case starts a process or worker, so it loads in all five intake projects, not only `unit` and `policy`. The intake policy also wraps `process.execve`, and that wrapper is installed today only on the built-in runner's startup path, which excludes Vitest. The shared intake guard setup installs it under both runners, and a Vitest fixture with an inert original shows the call is refused and that catching the error still fails the file. That rule's verdict is given today from a `node:test` hook that counts cases and from the process's exit path, neither of which Vitest runs. The shared runner counts the file's completed cases that did not skip and asks the policy for its verdict before the file is deactivated. PR-E builds that count; until then the policy fails any functional file that runs a case under Vitest, so none can pass unchecked. A file whose cases all skip is outside the rule under both runners, so it passes. A forked Vitest worker also never runs `process.on('exit')` listeners, so a launch from one cannot happen there, and the runner keeps the guard on after a file's verdict so a launch from a callback that outlives the file is still refused. Three fixture files run through the real `functional` project prove it: a passing case that starts nothing fails, one that starts a process passes, and a file whose cases all skip passes.

The one-outer-`describe` rule is enforced today by an ESLint rule and by `suite-reporter.mjs` at run time. The ESLint rule covers both runners' imports while the change is open and the kept `node:test` files afterwards. The run-time check moves into the shared runner: a case whose suite is the file fails.

### The nine VM-mounted tests stay

The files `tests/placement.json` marks `vm-mounted` run inside app images, which have no dev dependencies. They stay on `node:test`, in a project-free script (`test:process:mounted`). `test:process:serial` itself runs the mounted script after the serial files, so the workflow's serial job keeps its one test step. The mounted script writes its case list and JUnit beside the job's own, and a step of the shard job joins them into the job's one report before the upload. The join is a step and not the script's last command because a script stops at the first command that fails, and a failed mounted run must still reach the report. That matters for replays: `pnpm tier:reports` can dispatch the current workflow against an older commit, whose `test:process:serial` has no mounted step and whose parallel shards still own those nine files. The Functional rollup, the baseline verifier and the tier report fetcher therefore still see four parallel reports and one serial report, and the merge's test shows each mounted case appears in the serial report exactly once. PR-E's gate replays a commit from before the conversion and the converted head through the baseline workflow and checks that each of the nine files appears exactly once in both. The collection check lists the nine files, with `test-kit`'s kept `ownedResources` file, as the only `node:test` files allowed in the four packages. The smoke scripts keep calling the built-in runner.

Alternative: install Vitest in app images. Rejected here because it grows every image for nine files; recorded as open for Mitch.

### Every file has one owner at every entry point

Each test file is run by exactly one leaf script, and each aggregate script and CI job reaches each of its files exactly once. The collection check enforces this for the scripts of the four packages from PR-A on: it expands every package script and every root script, aggregates included, into the files it runs and under which runner, and fails a file run twice, by neither runner, or by the wrong one. It reads each script and follows the scripts it calls, so a script that calls another twice is caught. It fails on a command or argument it cannot read, because an argument such as a shard or a file name narrows a run, and reading that run as complete would hide the files it leaves out. 

The check proves the scripts, not the workflows. A package or root script is read whole, an argument passed on to a package script from a root script is refused at every hop, and the root aggregates (`test`, `test:all`, `test:intake`) must reach every package. A workflow is only read for mistakes that are cheap to see: a call to a test script the package does not have, an argument after a script's name, and a shard list that is not every shard of one count. It does not model jobs, conditions or environment bindings, so it cannot show that CI ran every file. That proof comes from the runs. In the packages job, the speed report fails a file in the collection list that its runner's report leaves out. For the sharded tiers, from PR-D the shard summary fails when the files in the shards' case lists differ from the tier's files in the collection list.

Two consequences are fixed here rather than left to the check. `test:process` stays parallel then serial, and `test:process:serial` is the only caller of the mounted script. The `node:test` file kept in `test-kit` for `ownedResources` is run by `test-kit`'s `test` script through the built-in runner, beside the Vitest projects, and its JUnit report carries its cases to the speed report.

### One launcher for named files

Two review rounds each found callers that start the runner on named files outside the package scripts: `pnpm db:intake test:files`, `run-media-pg.cjs`, `deep.yml`, and the host-decoder contention check (`intake-server/tests/qualification/host-decoder-contention.ts`) that runs one named case in each of two checkouts and reads the built-in runner's `pass 1` line. While the change is open a selection can mix files owned by different runners, and afterwards the nine mounted files still differ from the rest. Fixing each caller alone leaves the next one to be found, so the rule is built once.

`intake-server/scripts/run-test-files.cjs` takes file paths, an optional case-name filter and options for concurrency and the database sweep. It reads which runner owns each file from the same list the collection check uses, runs each group with its runner (serial files last and one at a time), and prints one result line per file in a form of its own, so no caller parses a runner's output. Every caller above goes through it.

A run with a case-name filter is a different thing from a file's full run. The functional rule, that a file running a case starts a process or worker, is a verdict on the whole file; one selected case may rightly start nothing, as the media helper's `empty media handles reject rollback` selection does. So the launcher's filtered mode keeps the guard's capability checks, drops the whole-file verdict, and fails if the filter selected no case. The kind scripts and CI always run whole files and keep the verdict.

The contention check pairs two checkouts, and one may predate the launcher. The launcher run from the newer checkout drives both: for a checkout with no launcher of its own it uses the built-in runner's command and reads its result itself, which is the only place that output is parsed. PR-A qualifies one pairing against a commit from before the launcher. `run-media-pg.cjs` passes the no-sweep option, as its contract requires. In the contention check a built-in-runner checkout and a Vitest one can be paired.

A policy test fails any workflow, package script or script under `tooling/`, `.github/`, `intake-server/scripts/` or `intake-server/tests/qualification/` that starts a runner on the four packages' files, whether written as a command line (`tsx --test`, `node --test`, `vitest run`) or as an argument list containing `--test` or `vitest`. The launcher, the package scripts' own kind commands and the two VM smoke scripts are the listed exceptions; the workflow step that runs `tooling`'s own tests is outside its scope. A new caller therefore fails CI until it uses the launcher.

### CI, reports and budgets

- **Shards.** `INTAKE_TEST_SHARD=<i>/<n>` passes `--shard=<i>/<n>`. Vitest splits files differently from the built-in runner, so the shard a file lands in changes once.
- **Case lists.** The inventory reporter becomes a Vitest reporter writing the same JSON lines: file, full name, outcome. `shard_report.py`, `tier_reports.py` and the tier comparison read that file and need no change in shape.
- **JUnit.** Vitest's JUnit names suites by file and gives each case its file as `classname` and its `>`-joined path as `name`. The shard report already labels a case by those two attributes, so it reads both runners' files unchanged; a Vitest fixture in its tests holds that.
- **The tier's files.** Each shard job uploads the measured commit's collection list (`node-collection.cjs --list`) beside its case list. The rollup takes the tier's files from it by suffix and fails when a file of the tier is in no shard's case list, a file is in more than one, a file is not of the tier, or a shard has no readable list. Each shard records whether its checkout could write the list. Only a tier baseline measures a commit other than the workflow's own, so only there, and only when every shard says it could not, does the rollup skip the check and say so. While the tiers are on different runners, the shard step names each report for both.
- **Speed budgets.** `tooling/test-budgets/report.cjs` reads one Vitest report today and labels it `frontend`. PR-A extends it to take several Vitest reports, each labelled with its package, beside the `--junit` inputs, because one CI job will hold both kinds while the change is open. Each conversion PR moves its own package's workflow step and report input. Fixtures show that an over-budget file fails under its own package's gate and that a successful run with no report for a listed package fails. A package that keeps a `node:test` file supplies both reports, and the budget step reconciles the files in its inputs against the collection check's list for that package, so a file that ran but has no row fails; a fixture has the Vitest report present and the kept file's row absent. The shard summaries, which send every XML file through the `node:test` reader, are moved in the PR that converts their tier. Budgets are re-based from the first CI runs, since a Vitest file time is measured differently.
- **Other callers of the runner.** They go through the launcher above, added in PR-A while every intake file is still owned by the built-in runner, so the move changes no behaviour. The deep workflow's path filter lets a PR pass normal CI without running it, so PR-D and PR-E each dispatch it on their head as a gate, keeping the targeted selection and the deep timeouts. A green dispatch is not enough, because the deep summary accepts an empty log: each PR that converts a seeded harness compares the executed harnesses, profiles and tuple digests with the base's.
- **Checks that quote the old flags.** The coverage tooling test, the intake runner, placement and test-script tests under `tooling/tests/`, and `test_shard_rollups.py` and `test_ci_paths.py` under `.github/scripts/` assert literal `node:test` flags. Each is updated in the first PR that changes the script it reads.
- **Coverage.** The four packages use `@vitest/coverage-v8` 5.0.5, already the frontend's pinned provider, through `tooling/test-coverage/run.cjs`. Each conversion PR runs `pnpm coverage <suite>` for its package and compares the covered-file list with the base's.

### Proving nothing was lost

Before a package or tier switches, its PR records the case list from a complete run of the built-in runner on its base, under the same run profile. After conversion the Vitest list must equal it as a multiset of file, name path and outcome, skips included, keeping the inventory's existing fields. A file kept on the built-in runner never changes runner, so it is outside both lists. For intake integration and functional tiers the lists come from CI through `pnpm tier:reports`.

Subtests are the one place the lists differ, and they are not waved through. The built-in runner lists a parent case as well as its subtests, and a parent can do work of its own: the continuation-groups parent checks in `finally` how many seeded cases started. Each of the 11 subtest files gets a reviewed mapping in its PR: every old parent and subtest name, the new case that carries it, and where each assertion, cleanup and seeded-count check of the parent went. The comparator applies that mapping and is itself tested by deleting and by duplicating a mapped case.

Some subtests are started while their parent runs, one for each step until a scenario finishes, or at random depths in a seeded sequence. Vitest collects every case before any runs, so these cannot become cases. Each becomes a step of its parent case inside `cleanupScope` from `test-kit`, which runs the cleanup the step registered when the step ends, as the subtest's end did. So does a subtest that uses what its parent set up; `testStep` is the same scope with the step's name. Given the test's context, the scope also ends when the test does, which is what a timeout does to a step. Its rule: once it has ended, by its step settling or its test ending, every hook registered with it runs exactly once, one at a time, in the order registered. A seeded sequence test checks the rule. Its row is dropped in the mapping with that reason, and a failed step's error names the step and carries the assertion as its cause. A parent that asserted what its subtest's end put back becomes one case that makes the assertion in the last cleanup it registers: `testCleanup` runs cleanup in registration order, so that one follows the helpers' own, and the check stays in the case a name filter selects. Where several such rows share one name, one entry drops them all and states how many, and the comparator refuses any other number.

Each PR also mutates one converted mock and one converted fake-timer test to show the test still fails when its subject is wrong.

## State, authority and failure behavior

Nothing persisted changes.

## Verification strategy

| Claim | Evidence |
| --- | --- |
| No test lost or renamed | The case-list comparison above, per PR, with the comparator's own delete and duplicate tests |
| The functional rule still holds | The three fixture files through the `functional` project |
| Budgets still gate each package | The over-budget and missing-report fixtures |
| One owner per file in every script | The collection check over every package and root script, with its own fixtures for a file run twice, by neither runner and by the wrong one, and for an argument it cannot read |
| CI ran every file | The speed report against the collection list in the packages job; from PR-D, the shard summary against the collection list in the sharded tiers |
| Named-file callers route by owner | The launcher's tests: a mixed selection runs each file once under its owner, serial files last, with and without the sweep; a filtered case that starts no process passes and a filter matching nothing fails; a checkout without a launcher is driven by the built-in runner; the policy test fails a fixture script that calls a runner directly |
| Deep workflow still runs its files | A dispatched run on the head of PR-D and PR-E |
| Older commits still replay | PR-E's two baseline replays |
| Coverage still collected | `pnpm coverage <suite>` per package, covered-file list compared with the base |
| Mocks and timers do not leak | A test of the shared runner in the Node packages: a spy and fake timers set in one test are gone in the next |
| The guard still stops a unit test | The guard's own tests run against a Vitest-run fixture file in each package |
| The one-suite rule holds | A fixture with a top-level case fails the run |
| Shards cover every file once | The union of the shards' case lists equals the unsharded list |
| Speed | Each tier's CI time before and after, in the PR body; a slower tier is a recorded finding, not a blocker |
| Mounted tests unaffected | The nine files run under the built-in runner in CI, each once in the serial report, and the smoke scripts are unchanged |

## Migration, rollout and recovery

One package or tier per PR, each revertible. While the change is open the intake server runs both runners: converted kinds under Vitest and the rest under the built-in runner, selected by suffix, so no file runs twice or not at all. The collection check enforces that.

## Risks and open decisions

- **Other changes in the same files.** BI-052, BI-055 and BI-063 edit or move these tests. Prerequisites in `tasks.md` order the work; each conversion PR is announced to those sessions.
- **CI speed differs from the trial.** Task 1 measures a real CI run before the integration and functional tiers move. If a tier is much slower, it stays on the built-in runner and the plan says so.
- **Hook order.** Covered above; a test found to depend on registration order is rewritten in its PR.
- **Coverage of child processes.** Vitest's coverage does not follow a child process, so a source file only a child runs drops out of its package's figure. PR-A loses `media-decoder/src/decoder-main.ts` this way. Deferred: coverage has no threshold and is not a required check, and the other measured suites start no children.
- **Sharded tiers before PR-D.** Closed by task 4.3. Before it, nothing failed when a workflow edit made the intake shard jobs run the wrong files, such as a fixed shard number in place of the matrix value. The shard summary now fails unless the shards' case lists hold the tier's files once each, for both tiers.
- **Timing-sensitive tests.** Fork startup and transform time differ. A test that becomes flaky is fixed or recorded as a known issue, per the speed rule.
- **Open for Mitch, not blocking:** whether app images should carry Vitest so the nine mounted tests can move.
