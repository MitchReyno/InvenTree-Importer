# Test runners and reporting

**Purpose** — Diagnose failures in test collection, isolation, speed and coverage reporting.

**Include** — Runner ownership, guard behaviour, seeded profiles and CI report configuration.

**Exclude** — Start with [test selection](../TESTING.md) for authoring and [obligation rules](test-obligations.md) for gaps and changed lines.

## Which runner a package uses

The frontend, the test kit, the media decoder, contracts and the intake server run their tests on Vitest. A few files stay on Node's built-in runner (`node:test`): the intake functional tests that the VM smoke scripts also run inside an app image, which carries no Vitest, and the test kit's `src/owned.test.ts`, which tests `ownedResources` against that runner's own context.
`tooling/test-placement/node-projects.cjs` is the one list of who owns what: each Node package's Vitest projects with their file globs, and each file kept on the built-in runner.

- A Vitest package's `vitest.config.ts` takes its projects and reporters from that list. Every project, the frontend's included, uses one runner, `tooling/test-placement/vitest-runner.mjs`.
  It gives the guard's verdict for the file, restores spies, stubbed globals and stubbed environment variables after each test's own teardown, and fails a file with a case Vitest would run concurrently.
  In a Node package it also puts real timers back with that restoration. In every project it ends a fake clock a file left on, once the file has finished.
- `node tooling/test-placement/node-collection.cjs` follows every `test` script of each package and every root script that calls one, checks that `test`, `test:all` and `test:intake` reach every package, and reads the workflows for a call to a missing script, an argument after a script's name and an incomplete shard list.
  It fails when a file is run twice, by no script or by the runner that does not own it, when a workflow leaves out a shard, and when Vitest collects a different set from the list.
  A script argument it does not know could narrow a run, so it fails on that too: add the argument to the check's list once it is shown to leave the file selection alone.
  The only arguments it reads in a workflow are a case deadline (`--testTimeout`) and the matrix's shard (`--shard=$SHARD`), after a script that is a single Vitest run.
  The check proves the scripts, not the workflows. That CI ran every file is shown by the runs: the packages job hands the check's list to its timings step, which fails a file missing from its runner's report.
- In a Vitest file, import `describe`, `test`, `expect` and `vi` from `vitest`, and register cleanup with `onTestFinished`. Vitest runs those hooks last-registered first. A test whose cleanup must run in the order it was registered uses `testCleanup(t).after(...)` instead.
- A helper that takes the test context registers cleanup through `testCleanup(t).after(...)` from [`@invimport/test-kit`](../test-kit/README.md). It accepts either runner's context and runs the hooks in the order they were registered, as the built-in runner's `t.after` does.
- A timeout on a Vitest `describe` is each case's deadline, not the suite's.
- Vitest cannot start a test from a running one, so there are no subtests. A group of cases is a nested `describe`. A step of one case that owns resources of its own runs in `cleanupScope` from the test kit, which releases them when the step ends.
  `testStep(t, name, work)` does the same for a named step and puts the name in the error of a step that fails; the case stops at its first failed step.
  Given the test's context, either also runs the step's cleanup when the test ends without the step returning, as a timeout does, and runs at once whatever the step registers after that.
- A Vitest worker ends without running `process.on('exit')` listeners, so a test file cannot rely on one for cleanup or a verdict.

## Placement is checked

**A runtime guard** decides what a unit or policy test may do. `tooling/test-placement/guard.mjs` acts on a Node package's unit and policy files, which it knows by their suffix.
For a file kept on the built-in runner, the script that runs the file loads it. Under Vitest it runs in the guarded projects: the frontend's `unit`, `unit-dom` and `policy`, so it covers every `*.test.ts` file there, and the Node packages' `unit` and `policy`.
There its patches are preloaded into each worker (`install.mjs`, through `execArgv`), before jsdom saves references to the functions it watches.
In a guarded file it blocks every call that starts a process or a worker, opens a socket, or writes to the filesystem, whichever module makes the call.
Reads stay allowed, so a test can read its fixtures and a policy test can read source.

- What it covers is a table in `guard.mjs`: every function that `child_process`, `cluster`, `worker_threads`, `net`, `dgram`, `dns`, `dns/promises`, `fs`, `fs/promises` and `sqlite` export, and the methods of a file handle, each marked as blocked, blocked when its flags would write, or reviewed as read-only.
  A SQLite database is allowed only in memory or read-only, and Sharp's `toFile` is blocked where the package under test has Sharp.
  The table lives in `tooling/test-placement/coverage.cjs`, and the static check takes its list of filesystem writes from it.
  A test fails when Node gains an export the table does not list. The guard places ordinary tests; it is not a sandbox, and Node's internal bindings are out of its reach.
- A blocked call is recorded before it throws. The file fails at the end of its run even when the code under test catches the error: in Vitest the verdict comes from a runner hook after all of the file's teardown.
- The message names the capability, the file and the call: `test_placement_guard: fs-write in src/x.test.ts (fs.writeFileSync)`.
- The fix is to fake the seam, or to move the test to an integration tier.
- Outside the intake server, a real exception is written in the file's leading comments as `// test-placement-allow: <process|network|fs-write> <reason>`, with the reason on the same line.
  The directive anywhere else grants nothing, and a malformed one fails the file. The static check lists every exception, so review sees each one.

**A static check** decides tiers, before a file runs. `pnpm lint:tests` runs `tooling/test-placement/check.cjs` and an ESLint rule, and a [check for copied intake-server helpers](../intake-server/TESTING.md#shared-test-helpers):

- A test's suffix names a kind its package has, and the file sits under `src` beside source, or directly in an area of `tests`. In the intake server only functional tests may sit under `tests` (`belongs-in-src`).
  The kind gives the tier: every kind is `local` in contracts, the media decoder and the test kit, and the intake server's integration and functional kinds need PostgreSQL and real processes.
  A test under a retired directory such as `tests/unit/local/` is reported as `legacy-location`.
- Each test file has one owning CI script. For the intake server, plain unit files belong to `test:unit`, policy files to `test:policy`, integration files to `test:pg` and functional files to `test:functional:parallel` or `test:functional:serial` according to suffix.
  The files kept on the built-in runner belong to `test:functional:serial`, which runs them through `test:functional:mounted` after its own files.
  The aggregate `test` remains a convenience for unit and policy. Other Node packages use `test` for local files including policy, with `test:deep` the sole owner of contracts' `*.deep.test.ts` files.
  CI runs those packages a [level](test-obligations.md#what-a-change-ships) at a time, `test:unit` and then `test:other`, which together run what `test` runs.
  The check reads a `vitest run` script's files from its projects in `node-projects.cjs`, and reads `scripts/run-duration-shard.cjs` as the whole integration or functional project.
  CI times `test:unit` for each package. The intake server has independent unit and policy jobs and times the unit job’s single test invocation.
- A `local` file reaches no database support. A `pg` file does. An intake integration file reaches database support or assembles the app.
- Unit and policy files cannot import database or process support. Outside intake, they also cannot import support that writes files or uses the network.
  The guard decides; this only catches a misplaced file early. It sees imports, re-exports, literal `require` calls and the names destructured from `fs`, `fs.promises` or a `promises` binding; other forms are left to the guard.
- A frontend `*.test.ts` file contains no JSX.
- ESLint flags a runtime import of `node:child_process`, `pg` or `@dbos-inc/dbos-sdk` in a unit or policy file, including a frontend `*.test.ts` file, so the editor shows it at once. Type-only imports are allowed. Intake also permits runtime `pg` imports for stubs.

**Real waits** are not blocked, because the runners use timers themselves. Use fake timers in unit tests: `vi.useFakeTimers()`, or `t.mock.timers` in a file kept on the built-in runner. A real wait shows up in the speed report.

## Speed budgets

No test job fails for being slow. Each one measures: `tooling/test-budgets/timings.cjs` writes its files' and runs' times to `speed.json` in the job's `test-speed-*` artifact.
When they have all finished, passed or not, the **Test speed** job runs `tooling/test-budgets/report.cjs` over those artifacts. It puts each file's time against its kind's budget and each run's elapsed time against its gate, in one report on its job summary.
Then it fails if an enforced budget was exceeded, or if a selected job left no timings. It is not a required check.

- A `node:test` file's time is the sum of its cases' times, from JUnit. A Vitest file's time spans its first case's start to its last case's end, from Vitest's JSON report.
  Neither includes imports or setup before the first case; a Vitest file's includes its `beforeEach` and `afterEach` hooks. Vitest reports no start time for a case that skips itself while it runs, so that case cannot start or end its file's span.
- Import and setup cost shows in the **elapsed gates**: CI times each frontend project in a run of its own, and each Node package's `test:unit` run.
  Each is timed whole, except that the component project and the intake server's `test:unit` are timed by shard. By default these runs measure [coverage](#coverage), and their gates were measured with it on.
  They all fail Test speed over their gates, except the scripts project, which reports only.
- A gate in `budgets.json` is one of two kinds:
  - **A number** is the limit on any runner, about twice the run's time when it was measured, and at least 10 s where it is enforced. The media decoder, the test kit and the frontend's scripts use one.
  - **`atReferenceSpeed` and `ceiling`** scale. The limit is `atReferenceSpeed` times the speed factor of the run's own job, below, and never more than `ceiling`. Every other gate uses this.
    `atReferenceSpeed` leaves room above what the run takes divided by its factor. When the factor is unknown only the ceiling applies, and the summary says so.
- The report shows each job's spread by kind and its slowest files. Every file's and test's time is kept in the job's `test-speed-*` artifact, including the PostgreSQL and functional tiers' except in their deep jobs.
- Budgets live in `tooling/test-budgets/budgets.json`, at twice the 95th percentile of a CI measurement of each kind: 2.6 s for a unit file and 15.9 s for a component file, before the run-speed scaling below.
  Both are enforced in every package that has the kind, where a file over its budget fails Test speed. Other kinds report only.
- A feature test has a budget of its own: 15 s per test. Passing tests took up to 9.8 s on CI runners nearly three times slower than the reference, with coverage on.
  It is enforced and does not scale with the run's speed, so a feature test that waits on real time shows rather than slowing the suite unseen.
  An `allow.json` entry exempts every test in its file, as it does a file budget.
- A slow runner raises every file's time together, so the frontend's, contracts' and the intake server's file budgets and enforced elapsed gates scale with their own job's speed. A fast runner shortens the gates, but never a file budget.
- **The speed factor** is worked out per job from the package's groups in `runSpeed.groups` in `budgets.json`, and is the lowest of them. A group is one of:
  - **A package's files of one kind or project.** Its speed is the median, over its files named in `tooling/test-budgets/reference.json`, of each file's time against its own time there. New files do not count, and a few that change speed or are removed move it little. A group with fewer than five of them is not used.
  - **A whole run**, `frontend scripts` or `test-kit test:unit`, against its elapsed time in the reference. Both run a few quick tests, so they are mostly start-up.
- Only finished work counts, because a run or file that stops early has a short time. A file that failed or skipped every case is left out, and so is a whole run whose command failed.
- Taking the lowest limits what a change that slows some groups can loosen: the factor rises no further than the lowest group it left alone. A slow runner slows them all. Contracts is judged beside the media decoder and the test kit, which share its runner, so slower validators do not pass as a slow one.
  **The intake server's unit shards and the component shards run one group each.** Each shard has a runner and a speed of its own, so its files and its elapsed time are judged by themselves, and the gate is for one shard. There, a change that slows most files' cases raises the factor as a slow runner does, and can pass until the gate's ceiling (#689). Slower imports or file-level setup do not, because no file's time includes them.
- Refresh the reference when a tooling test says too few files are left, or when a change makes one of several groups quicker, which can lower the factor for its job. The summary shows each group's speed.
  Download several CI runs' `test-speed-*` artifacts, from jobs whose tests passed, slow and fast, but never from a nightly or manual run, of every job that runs the package's groups, and run `node tooling/test-budgets/update-reference.cjs <package> <speed.json>...`. It keeps the reference at about the same scale: one changed group takes its new times, and the others move only by the usual variation between groups.
  After renaming test files, rename them in `reference.json` as well. A refresh needs five matching files in each group.
  In a job that runs one group, making all of it quicker also shortens its gate. A refresh cannot tell that from a quicker runner, so it changes nothing.
- A known slow file goes in `tooling/test-budgets/allow.json` with the issue that tracks it, so it stays visible.

## Hang limits

The time limits inside the test jobs only stop a run that is stuck. These defaults are the same for every kind of test, and `tooling/tests/ci-time-limits.test.mjs` holds them equal.

| Limit                  | Value      | Set in                                                                                                                         |
| ---------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| One case or hook       | 2 minutes  | `tooling/test-placement/node-projects.cjs`, `frontend/vite.config.ts`, `e2e/playwright.config.ts`, `--test-timeout` in scripts |
| A step that runs tests | 20 minutes | The workflow. The job goes on to upload its reports                                                                            |
| A job that runs tests  | 30 minutes | The workflow. GitHub cancels the job, so no report is kept                                                                     |

- A case that needs longer than two minutes, such as a long seeded sequence, sets its own `timeout`. Do not set a shorter one to keep a test fast: that is a budget's work, and a slow runner would fail a required check. Some intake tests still set a shorter one from before this rule.
- Contracts' deep project has 18 minutes a case, since one large contract's case can run for minutes in the `deep` profile. The step's limit covers every case together, so it can stop the run first.
- `pytest` has no limit for one case, and the end-to-end fixture's own tests have five minutes. `pnpm test:tooling` stops a file after five minutes.
- In a [deep run](#deep-runs-in-ci) a Node package's or frontend case has 5 minutes, a usual job's deep step 30 and that job 60. The Contracts deep step has 40. An integration or functional group has 50, and no limit for a case.

## Run profiles and the test kit

[`@invimport/test-kit`](../test-kit/README.md) holds what several packages used to copy: run profiles, the fast-check sequence check, `sha256Hex` and `deferred`, `freePort` and `until`, owned-resource disposal and a fake pool that refuses SQL it does not know. Its I/O helpers are a separate export (`@invimport/test-kit/io`), so a unit test outside the intake server cannot import them.

The seeded harnesses registered in `CI_COUNTS` (`test-kit/src/profile.ts`) read their counts from a run profile, which `TEST_PROFILE` selects.
Other seeded tests keep fixed counts until they are registered. Unset, it is `ci` when `CI` is set and `quick` otherwise; any other value fails the run.

| Profile | When                               | Counts                                                                               |
| ------- | ---------------------------------- | ------------------------------------------------------------------------------------ |
| `quick` | Local default                      | A tenth of `ci`, at least 5 and never more than `ci`                                 |
| `ci`    | CI's test jobs                     | The pinned table in `test-kit/src/profile.ts`                                        |
| `deep`  | CI's [deep runs](#deep-runs-in-ci) | Ten times `ci`, or the harness's `DEEP_COUNTS` entry when its `ci` count was lowered |

- Only the count a harness scales (seeds, steps or cases) changes; step bounds, variants and pinned seeds stay fixed, and a `deep` run extends a pinned seed list with derived seeds.
- Checks that a run reached every case (the `saw…` flags, a required-reach set) run only outside `quick`, which has too few seeds to reach them all.
- Each harness prints one `test-kit executed {…}` line per variant: its profile and the (seed, steps) tuples it ran. A harness prints it even when it fails, naming exactly the tuples whose run started.
  Each job of a deep run tables them in its summary with a SHA-256 of each tuple list, and keeps them as an `executed-…` artifact for comparing runs.
- A harness's own environment knobs still override the profile, for a wider search. `SEQUENCE_SEED` replays one seed of the synthetic lead's sequence in every variant.
- A fast-check search runs the same cases every time. CI's nightly and manual runs search new ones, as does `SEQUENCE_NEW_SEEDS=1`.
- A fast-check failure prints `replay: SEQUENCE_REPLAY='{"harness":…,"variant":…,"seed":…,"path":"…"}'`; set it to rerun only that case. Other checks ignore it. Shrinking stops after 20 s, once the attempt in flight ends, and reports the smallest case.

### Deep runs in CI

`ci.yml` decides with two flags from `.github/scripts/ci_paths.py`. A flag moves a test to a job of its own, or repeats it at the `deep` profile after its job's usual pass.

| Flag             | Set by a ready pull request that changes                                                                      | Effect                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deep`           | `test-kit/`, `intake-server/tests/deep-files.json`, `deep-unit.cjs`, `ci.yml`, `test.yml`, `intake-tests.yml` | The frontend jobs, **Intake Tests / Unit** and **Packages and tooling** repeat their seeded files at the `deep` profile. Each file in `deep-files.json` leaves its shard for an **Integration deep** or **Functional deep** job |
| `deep-contracts` | The contracts' schema rewriter, its corpus or comparison, their `package.json`, `ci.yml`, `test.yml`          | **Test / Contracts deep** compares the whole corpus, and **Packages and tooling** leaves out its sample                                                                                                                         |

- A nightly run, and a manual one (`gh workflow run ci.yml --ref <branch>`), set both flags and run every suite. They skip Lint, Coverage and **Test speed**, which that commit's push already ran. A failed nightly run opens nothing; read its summary.
- A push to `main` never runs deep, and neither does a draft.
- The required checks still cover every test that moved. **Integration** and **Functional** fail unless their deep jobs passed, and **Packages and tooling** fails unless **Contracts deep** did.
- A deep run does not measure coverage for the integration and functional tiers, since its deep jobs take some of their files.
- Times and coverage come from the usual pass, so **Test speed** judges a new seeded test although its test-kit row sets `deep`.
- `tooling/test-placement/deep-unit.cjs` finds the files to repeat from their imports: those that read the run profile, directly or through support. Its `list` command prints them.
  A tooling test fails when it misses a file that names a registered harness, and a deep run when a harness ran only in the usual pass.
- To add a tier file, list it in `deep-files.json` and in a group of its tier's deep job in `intake-tests.yml`. A test holds the two equal, and refuses a group that mixes kinds.
  A group shares one job, which runs two of its files at a time. Put a quick file in an existing group, and give one that runs for more than about five minutes its own.

## Coverage

Coverage is which source lines the tests run. It is measured for the frontend, contracts, the test kit, the media decoder and the intake server, at each level in [the table of levels](test-obligations.md#what-a-change-ships): the unit level and the other level.
CI also measures the intake server's integration and functional tiers, each as a level of its own.

**A test run measures coverage when `TEST_COVERAGE_DIR` names a directory for its report.** Every package's Vitest config reads it.
Unset, a run is unchanged: nothing is measured or written. Set, the run writes `lcov.info` there, and never empties the directory first.
`tooling/test-coverage/config.cjs` holds the settings for the four Node packages. The frontend's config repeats them, for the reason [its globs are repeated](test-obligations.md#what-a-change-ships).
The variable does not choose the tests: a run given it measures whatever it runs, so a report belongs to a level only when the run is one of those in the table below.
`pnpm coverage` and CI set it only on those. Vitest's own `--coverage` flag still works on any run, and writes to the package's `coverage/`.

A run is one level's tests, so that its report belongs to that level. `tooling/test-coverage/runs.cjs` lists the runs:

| Suite                                    | Unit level                                          | Other level                                        |
| ---------------------------------------- | --------------------------------------------------- | -------------------------------------------------- |
| `frontend`                               | One run for each of `unit`, `unit-dom`, `component` | One run for each of `policy`, `feature`, `scripts` |
| `contracts`, `test-kit`, `media-decoder` | `test:unit`                                         | `test:other`                                       |
| `intake-server`                          | `test:unit`                                         | `test:policy`                                      |

The `component` project and the intake server's `test:unit` are one run for each of their two shards.
The intake server has two more levels, which only CI runs: `integration`, one run for each of the five `test:pg` shards, and `functional`, one for each of the three `test:functional:parallel` shards and one for `test:functional:serial`.

Each run writes to its own part, `coverage/<suite>/<level>/<part>/lcov.info`, where the part is `tests` for a script, the project's name for a frontend run, and `shard-1` onwards or `serial` for a shard. The `component` project's two shards are `component-1` and `component-2`.
A level's parts are then merged into `coverage/<suite>/<level>/lcov.info`, which editor coverage extensions read. A level missing a part gets no merged report, and a part that is empty or ends inside a record counts as missing.

**Locally**, `pnpm coverage` makes those runs and prints one table of lines, functions and branches: a row for each level, and a row for each suite over both, where a line counts once and is covered when either level ran it.
Name suites to run only those: `pnpm coverage frontend contracts`. The suite names are `frontend`, `contracts`, `test-kit`, `media-decoder` and `intake-server`.
Every run happens even when an earlier one fails. The command fails when a test failed or a level has no report. It leaves out the integration and functional levels, since those tiers run whole only in CI.

**In CI, the test jobs measure coverage as they run.** A deep run's repeat is not measured.

- `Test / Frontend other`, `Test / Packages and tooling`, `Intake Tests / Policy`, and each shard of `Test / Frontend component` and `Intake Tests / Unit` set `TEST_COVERAGE_DIR` on the runs in the table and keep what they wrote as a `coverage-part-…` artifact.
  Each `Intake Tests / Integration` and `Intake Tests / Functional` shard does the same for its own part of its tier's level.
  A run sets the variable only when [its kind is switched on](#switching-a-kind-on-or-off). That upload is best effort: when it fails, the test job keeps its own result and the Coverage job reports the level as missing.
- One job, **Coverage** in `ci.yml`, runs after them. It runs no tests. It downloads the parts, merges each level (`tooling/test-coverage/collect.cjs`), puts the table on its summary and keeps the merged reports as the `coverage-report` artifact for 14 days.
  On a pull request it then checks [the written-lines rule](test-obligations.md#written-lines-are-covered) over the measured unit levels.
- It runs on a ready pull request and on a push to `main`, when the changed paths select the frontend's or the intake packages' tests. A level whose job the paths did not select is listed as not run.
- It is not a required check. It runs whatever the test jobs' results were. A test job that failed has already failed the run; the table marks its levels, whose figures are incomplete: they count what ran, which can be lower or higher than a passing run's.
  The Coverage job itself fails when the written-lines rule is broken on a pull request, when its checker could not run, and when the reports and the results disagree: a test job that passed left a level without a report, a job the changed paths selected has no result, or a job said not to have run, or a kind that is switched off, left a report.
  A word in `TEST_COVERAGE_KINDS` that names no kind fails it too. It also fails when the parts could not all be downloaded: no level is uploaded to Coveralls and no merged report is written, though the `coverage-report` artifact may still hold the parts that arrived.
- A level is measured when its kind is switched on, its tests passed and its report is whole. A tier's level needs every shard to pass.
  Each measured level is uploaded to [Coveralls](https://coveralls.io/github/MitchReyno/InvenTree-Importer) under its own flag, such as `contracts-unit`, `contracts-other` and `intake-server-integration`, and the job then closes the build.
  Coveralls then holds the project's coverage for that commit. It reports on the pull request, with the change against the base, only once an admin has signed in to Coveralls and claimed the repository, and only when it has a build for the pull request's base commit.
  A level that was not measured, because its paths did not change, its tests failed, its job left no report or its kind is switched off, uploads nothing and keeps its figures from an earlier build.
  A Coveralls step that fails, because Coveralls refuses the upload or the action cannot install its reporter, does not fail the job.
  A green Coverage job therefore does not prove that Coveralls has the build: before relying on a comparison, check that Coveralls shows a finished build for the base commit.
- A push to `main` that selects neither suite's tests makes no Coveralls build, and neither does a run that a later push cancelled. A pull request based on such a commit has no base build to compare with.
- A test in `tooling/tests/coverage.test.cjs` holds the table of runs, the package scripts, the workflow steps, the uploaded flags and the carried-forward list to one another.

### Switching a kind on or off

The repository variable `TEST_COVERAGE_KINDS` names the kinds of test that measure coverage in CI. Changing it needs no pull request, and the next CI run follows it. A kind is a level: `unit`, `other`, `integration` or `functional`, for every suite that has the level.

| Value                                  | Measures                                                           |
| -------------------------------------- | ------------------------------------------------------------------ |
| Not set                                | `unit`, `other` and `integration`, the default in `kinds.cjs`      |
| `unit, other, integration`             | The same, said outright                                            |
| `unit, other`                          | No tier: the integration shards run as they did before measurement |
| `unit, other, integration, functional` | Everything                                                         |
| `none`                                 | Nothing                                                            |

Words are split at commas and spaces, and case does not matter. `none` beside a kind adds nothing: `none, unit` measures the unit kind.
Set it in the repository's settings under Secrets and variables, Actions, Variables, or with `gh variable set TEST_COVERAGE_KINDS --body "unit, other, integration"`.
`gh variable delete TEST_COVERAGE_KINDS` goes back to the default.

- `tooling/test-coverage/kinds.cjs` reads the variable once, in the `Changed paths` job, and every test job and the Coverage job get its answer. A rerun of failed jobs keeps the answer the run began with.
- A run whose kind is off is given no report directory, so it runs as it would with no measurement at all. The Coverage job's summary names the kinds that are on and each level that is switched off.
- A word that names no kind switches nothing on and fails the Coverage job, which names the word. A typing mistake is therefore reported, not taken for "off".
- With `unit` off, [the written-lines rule](test-obligations.md#written-lines-are-covered) has no unit level to read and judges nothing. The summary says so.
- Coveralls keeps a switched-off level's figures from the last build that measured it, so they go stale and do not disappear.
- The functional tier is off by default. Its tests start real processes and several are sensitive to load, and its shards are required checks; switch it on to see whether they pass while measured.

**Measuring makes a run slower**, by 30 to 50 percent when measured locally, so the elapsed gates and the feature tests' budget were measured on CI with coverage on.
The unit and component file budgets are kept from before it: every file outside `allow.json` passed them with coverage on.
A test that depends on real time can fail under it: give it a controlled clock ([good tests anywhere](../TESTING.md#good-tests-anywhere)).

What the figures leave out:

- Every package counts [its source files](test-obligations.md#what-a-change-ships), loaded or not, so a file no test loads counts with no line run.
  Fixture modules under `src`, other than the frontend's `src/test/`, are counted. Only the package's Vitest runs are measured, not a file kept on the built-in runner such as the test kit's `src/owned.test.ts`, and not code a test runs in a child process, such as the media decoder's `src/decoder-main.ts`.
- Contracts' `deep` test, the Python backend, the end-to-end journeys and the tooling tests are not measured. The intake server's functional tier is measured only when its kind is switched on, and then leaves out what its child processes run: a worker, a decoder or an agent child writes no report, and neither do the nine files kept on the built-in runner.
- The integration and functional levels are read only by the Coverage job's table and Coveralls. The written-lines rule and the report of under-covered files read the unit and other levels.
- No coverage figure fails a CI job, but a Coveralls status can fail when a figure drops: see [how to judge one](workspace-checks.md#before-merging). [The written-lines rule](test-obligations.md#written-lines-are-covered) fails the Coverage job on a pull request.
