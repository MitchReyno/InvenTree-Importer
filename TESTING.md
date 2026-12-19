# Testing

This file owns the rules that apply to every TypeScript package: the kinds of test, where a test goes, how placement and speed are checked, and the commands that cross packages. Each package's own file covers its layout, scripts and fixtures: [frontend](frontend/TESTING.md), [intake server](intake-server/TESTING.md), [contracts](contracts/TESTING.md), [media decoder](media-decoder/TESTING.md) and [test kit](test-kit/TESTING.md). The end-to-end journeys are in [`e2e`](e2e/README.md). The Python backend has its own conventions in [backend](backend/README.md).

Status: the taxonomy, the placement checks, the speed report, the shared test kit, the run profiles, the contract-checked builders, the frontend's fake transport and the end-to-end journeys are in place, and every TypeScript package's tests are in the layout below. The `End-to-end` CI job is not a required check yet.

## Kinds of test

**Node packages.** The intake server, contracts, the media decoder and the test kit name a test's kind in its file name and put the test beside its subject. `x.test.ts` is a unit test; `x.policy.test.ts`, `x.integration.test.ts` and `x.functional.test.ts` name the other kinds, and contracts also has `x.contract.test.ts`, with `x.deep.test.ts` for a slow contract test. [The intake placement rules](intake-server/TESTING.md#layout-and-scripts) say where the file goes, and all four packages follow them: beside its one subject and named for it, in the closest directory that holds its several subjects, or directly in `tests/<area>/` when its subjects span several areas or sit outside `src`. A test under `tests/` is listed in that package's `tests/placement.json` with its reason. Fixtures, support modules and compile-only cases stay under `tests/`.

**Intake server.** A unit or policy test may use temporary files and SQLite, look up localhost and talk to its own loopback servers and temporary Unix sockets. PostgreSQL makes a test integration, and so does assembling the app: importing the server or a route module's `register` function. Starting a worker or child makes it functional, including when setup starts it. The suffix selects the runner in both `src/` and `tests/`. Intake rejects placement allowances.

A test's **kind** says how much of the system it makes real. Its **tier** says what it needs to run (a database, real processes, a serial slot). The two are separate.

| Kind                                    | What is real                                                                                                                        | What may be faked                               | Typical size            |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------- |
| Unit                                    | One module or function, in memory; it may read fixture files and the package's own shipped data, such as fonts or a reference index | Everything it calls that does I/O               | Milliseconds            |
| Component (frontend)                    | One component or a small tree, rendered in jsdom                                                                                    | API clients, through injection                  | Tens of milliseconds    |
| Integration                             | One real seam: PostgreSQL, the filesystem, a loopback socket, a child process, Docker                                               | The other side of the seam, if it is external   | Up to seconds           |
| Functional (server), feature (frontend) | A public entry point: the HTTP app, a worker's `main`, a page with its providers                                                    | Only external edges: inventory, providers, VM   | Seconds                 |
| System                                  | Several real processes: workers, supervisors, DBOS recovery, VM smoke                                                               | Only what qualification forbids                 | Seconds to minutes      |
| End-to-end                              | The built UI in a real browser against a running intake server and PostgreSQL                                                       | Inventory (an owned fake); agent work is seeded | Seconds per journey     |
| Policy                                  | Source, configuration or generated files read as data                                                                               | –                                               | Milliseconds            |
| Contract                                | A contract schema, its generated files and its validators                                                                           | –                                               | Milliseconds to seconds |

## Where does my test go

Test a rule at the lowest kind that can observe it, then add one test at the boundary where its wiring could break. For example, a continuation decision is a unit test, and one functional test shows a stopped session's page gets it. Every seam that production crosses (a socket, a process boundary, a SQL statement) needs at least one integration test with the real seam.

1. Can the rule be checked by calling a function with values and fakes? Write a unit test.
2. Does it read source, configuration or generated files as text? Write a policy test.
3. Does it depend on one real seam behaving as production's does? Write an integration test for that seam.
4. Does it depend on a public entry point wiring several parts together? Write a functional test (server) or a feature test (frontend).
5. Does it need several real processes, or the built UI in a browser? Write a system or end-to-end test.

Each package file says how the kind shows in a path or a file name.

## What a change ships

Status: the **Lint / Test obligations** job checks the test-file rules and [the core flows](#core-flows), fails on a violation and is a required check. It runs `pnpm test:obligations` on every pull request, drafts included, whatever the change touches, and on every push to `main`. Its summary lists each violation with the file and what to add. Run `pnpm test:obligations` locally for the same result; `--report-only` prints it and exits 0. The **Coverage** job checks [the written-lines rule](#written-lines-are-covered) on a pull request and fails on a violation. It is not a required check.

**Every source file with logic has a unit test beside it.** A source file is a `.ts` or `.tsx` file under a package's `src`, other than tests, declaration files, the frontend's `src/test/`, `src/test-setup.ts` and generated code. Coverage counts the same files: `tooling/test-obligations/inventory.cjs` is the one list. The four Node packages' coverage configs import it. The frontend's config repeats its globs, because the image that builds the UI holds no `tooling/`, and a tooling test fails when the two differ, so change both together.

The check reads each file's top-level statements with the TypeScript parser:

| Class        | How it is recognised                                                                                                                                                                                                                 | Owes                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| Logic        | A function or class declaration; a `const` whose initializer is itself a function, arrow function or class; an `export default` of one; or a statement that is not an import, an export, a type declaration or a `const` declaration | A unit test beside it |
| Declarations | Everything else: imports, exports, types, enums, and a `const` whose initializer is not a function                                                                                                                                   | No test file          |

The rule is about syntax. A schema built by a call is declarations even when the call takes callbacks, and so is a `const` initialized by a call with a side effect.

A unit test is **beside** a source file when all of these hold:

- It is in the same directory.
- Its name is the source file's stem, then a dot, then anything, ending in `.test.ts` or `.test.tsx`. When two source files' stems match, the longer one owns the test, so `sessions.service.cursor.test.ts` belongs to `sessions.service.ts`.
- It counts towards its package's unit level, in the table below. A file that no project of its package collects, such as a `.test.tsx` file in a Node package, is no test at all. The level comes from the project that runs the file, not from words in its name: the intake server's `log.contract.test.ts` is a unit test, and a policy audit such as `logo-match.policy.test.ts` is not.
- Its run-time imports reach the source file, directly or through other files of the package. An `import type` does not count. The check reads the import, not its use, so a test that imports a file and never calls it still passes here; review catches that.

| Suite           | Unit level                      | Other level                    | Not measured                                                                                     |
| --------------- | ------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| `frontend`      | `unit`, `unit-dom`, `component` | `policy`, `feature`, `scripts` | End-to-end journeys                                                                              |
| `contracts`     | `unit`, `contract`              | `policy`, `integration`        | `deep`                                                                                           |
| `media-decoder` | `unit`                          | `policy`, `functional`         | –                                                                                                |
| `test-kit`      | `unit`                          | `integration`                  | `src/owned.test.ts`, on the built-in runner, which still counts as a unit test beside `owned.ts` |
| `intake-server` | `unit`                          | `policy`                       | `integration` and `functional` are levels of their own, which only CI measures                   |

**The gap list.** A file that owes a test it does not have today is on `tooling/test-obligations/gaps.txt`: one line per file and the kind it owes (`unit-test`, `integration-test` or `functional-test`), sorted, under a header that names every kind the checker knows. It also holds the [core flows](#core-flows) with a side no test proves, as `flows/<id>` with `server-flow-test` or `ui-flow-test`, and those entries follow their own rule. It holds no figures.

1. A file that owes a test and is not on the list has the test.
2. An entry for a file that is gone, or that no longer owes what the entry says, is stale and is a violation.
3. An entry may be new only when its file is new and every line of code in it moved out of files the list already held. A run of three or more lines counts as moved when the change removes the same run, compared with indentation stripped, and each removed line is matched once among all the new files, so a second copy of moved code gets its test. Only code is compared on both sides, token by token, so imports, re-exports of names, comments, blank lines and spacing neither count nor break a run. A new file whose code is all of a deleted listed file's is that file renamed: it is paired with it first and carries its gap whatever its length, and whatever happened to its imports. Otherwise a piece shorter than three lines does not count as moved, so a file made only of such a piece gets its test. Imports, re-exports of names (`export { … }`, `export … from`), comments and blank lines need not have moved. So a rename or a pure split of an untested file carries its gap, and a new file, or a split that also adds code, gets its test.
4. A change that writes ten or more lines of code in a file listed for `integration-test` or `functional-test` adds the test and removes the entry. Nine lines are allowed, so a small fix does not have to bring the test. Lines are counted as [written lines](#written-lines-are-covered) are: moved lines, imports, comments and blank lines do not count.
5. `pnpm test:obligations --update` removes stale entries and adds the entries rule 3 allows. Nothing else adds one. The change that teaches the checker a kind writes that kind's first entries.

**The comparison commit.** Rules 3 and 4 and the written-lines rule compare the tree with one commit. Locally it is the merge base with `origin/main`. In CI it is the first parent of the commit under test (`--comparison first-parent`): the base branch's tip for a pull request, and the tip before the push on `main`. A comparison commit that cannot be read is a violation.

### Where an integration or functional test is required

Some code cannot be shown to work by a unit test, because what it depends on is the other side of a seam. The checker reads these triggers from each file:

| Trigger                                        | Detected by                                                                                                                                                                                                                                         | Owes                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Runs SQL (intake server)                       | The file is named `*.repository.ts`; or it calls `.query(` on a client, a pool or a transaction; or it imports a query helper from `src/db/` at run time: `queryDatabase`, `executeDatabaseQuery`, `transaction`, and the others the register lists | An integration test                                              |
| Is a route module (intake server)              | The file is named `routes.ts` or `*-routes.ts`                                                                                                                                                                                                      | An integration test, which assembles the app                     |
| Defines durable workflow steps (intake server) | A run-time import of `@dbos-inc/dbos-sdk`                                                                                                                                                                                                           | An integration test                                              |
| Starts a process or a worker (intake server)   | A run-time import of `node:child_process` or `node:worker_threads`                                                                                                                                                                                  | A functional test                                                |
| Hand-written HTTP transport (`contracts`)      | The files the register lists: `client-runtime.ts` and `client-policy.ts`                                                                                                                                                                            | An integration test of that package, against a loopback listener |

A type-only import is not a trigger, and neither is the word `query` that is not a call on something. The query builder is reached only through `queryDatabase`, so that import covers it. A file with a trigger and logic owes both tests.

What falls under the SQL trigger, so you recognise it: row mapping for JSON columns, dates and 64-bit integers; idempotency keys; outbox and retry records; persisted queues and schedules; caches invalidated from the store; and permission checks written into a query. Migrations are not a per-file trigger: every integration test runs them when its database is made.

**An obligation is met** in one of two ways:

- A test of the right kind beside the file and named for it, by the rules for a unit test above: `things.repository.integration.test.ts`, `launcher.functional.test.ts`. A serial functional test counts as a functional test. The test must be one a project of its package runs: a `.functional.serial.test.ts` file in a package with no serial project proves nothing.
- A `tested-by` entry in the register naming a test of the right kind that reaches the file. Use it when the test that proves the file sits elsewhere, such as a repository proved through an assembled-app test under `tests/`. A `tested-by` entry may also name the unit test that reaches a logic file.

A test **reaches** a file when the file is among its run-time imports, followed through the package's own files, generated ones and test support included. A functional test also reaches a file that it, or a module it imports, names by path in a string other than an import, which is how a test starts a worker or a child: `new URL('./session-worker-main.ts', import.meta.url)`.

**The register**, `tooling/test-obligations/register.json`, holds what the checker cannot read from the code. Its lists are sorted, and it is kept by hand:

| List                                        | Holds                                                                                                                                                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entryPoints`                               | A process's main file (`main.ts` or `*-main.ts`) and the functional test that starts it by naming its path. An entry point owes that test and nothing else: no unit test, and no test for its triggers. An ordinary module cannot be one |
| `testedBy`                                  | A file, the kind it owes and the test that proves it                                                                                                                                                                                     |
| `queryHelpers`                              | Functions of the intake server's `src/db/` that run a statement, besides the three built in. Add a new one here, or the files that call it are not marked                                                                                |
| `transportFiles`                            | `contracts`' hand-written transport files. Only a source file of `contracts` may be listed                                                                                                                                               |
| `flows`, `retiredFlows`, `specsWithoutFlow` | The [core flows](#core-flows), below                                                                                                                                                                                                     |

The check fails on a register entry that does not hold: an entry point or a `tested-by` entry whose test is missing, of the wrong kind or does not reach the file; a `tested-by` entry for a file that does not owe that kind; and an obligation that is both on the gap list and in `testedBy`.

**Use the real seam in a unit test** for these. They are not triggers, because a unit test may use the real thing:

- A protocol client: give the test its own loopback listener.
- Filesystem behaviour such as atomic writes and renames: use temporary files.
- A clock or a timer: use the installed test clock ([time in tests](intake-server/TESTING.md#time-in-tests)).

Do not fake the seam in those tests. A fake of the filesystem or of a socket proves the fake.

### Core flows

A core flow is a path a person or an operator takes through a public entry point that ends in a durable result: a row, a file, a write to the inventory, or a state another process acts on. Creating a batch is one. So is applying an approved plan. A rule of one screen or one function is not: unit and component tests own those.

Each flow is an entry in the register's `flows` list:

```json
{
  "id": "capture-archive-resume",
  "name": "Archive a batch and resume it",
  "specs": ["capture-records"],
  "process": false,
  "server": [
    "intake-server/src/capture/capture.integration.test.ts",
    "intake-server/src/inbox/inbox.functional.test.ts"
  ],
  "ui": ["frontend/src/App.capture-review.feature.test.tsx"]
}
```

A flow has a `server` list, a `ui` list or both: the sides it has. Each list names the **flow tests** that prove that side, and a flow test is a test at the entry point:

| Side     | Proved by                                                                                                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server` | An intake-server integration test that assembles the app and goes through its routes, an intake-server functional test, or an end-to-end journey (a `.spec.ts` or `.test.ts` file under `e2e/journeys/`) |
| `ui`     | A frontend feature test (`*.feature.test.tsx`) or an end-to-end journey                                                                                                                                  |

`process: true` marks a flow that crosses a process: a worker, the decoder, the agent VM, a child. Such a flow has a server side, and that side needs a functional test among those it names, because an integration test starts no process. A flow that comes to cross a process names its functional test in that change, even when its server side was on the gap list.

The check holds that:

- every named test exists and is of a kind that can prove its side;
- a side that names no test is on the gap list, as `flows/<id> server-flow-test` or `flows/<id> ui-flow-test`. The change that added the register wrote those entries, and none is added afterwards: a new flow, or a new side of one, arrives with its test. `pnpm test:obligations --update` removes an entry once the side names a test;
- every directory under `openspec/specs/` is named by a flow's `specs`, or by `specsWithoutFlow` with the reason it holds no flow. So a new spec fails the check until someone decides which it is;
- against [the comparison commit](#what-a-change-ships), no flow, no side of a flow and no `process` mark has gone. One that is really retired or merged goes in `retiredFlows`, with a `reason` and the flow that `replacedBy` it, and with a `side` (`server`, `ui` or `process`) when only that went. The reviewer reads the reason, which may not be blank. A comparison register that cannot be read is a violation, since nothing can be held against it.

The check cannot tell whether a test exercises its flow, or whether an integration test assembles the app. Review does. A test may be named although it proves only part of its flow; say which part is unproved in the pull request that names it.

**When you add or change a flow:**

1. A change that makes a new flow adds its entry and its flow test in the same pull request. Keep `flows` sorted by `id`, and each list of tests sorted.
2. A change to a flow's behaviour extends one of its flow tests, or names in its plan the flow test that already exercises the changed behaviour.
3. A new spec directory gets a flow, joins an existing flow's `specs`, or goes in `specsWithoutFlow` with a reason.

A plan's design names each flow it touches and the evidence for it; [the planning guide](openspec/schemas/bench-intake/guides/planning.md#proportional-design-assessment) has the rule. Implementation may add a functional test the plan did not name, and needs no plan update for it.

### Written lines are covered

Of the lines a pull request writes in source files, at least 80 percent are run by the unit level of each file's package. The rule is applied twice: over the whole pull request, and over each file it adds. So a pull request with 7 of 10 written lines run in one package and 10 of 10 in another is judged on 17 of 20, and a new helper that only a feature test runs does not pass.

- **Written** means code that is added or changed, and not moved. The checker compares each file's lines of code before and after, so imports, re-exports of names, comments and blank lines are neither written nor moved: an edit to a comment writes nothing, wherever the comment sits, and code taken out of a comment is written. A run of three or more added lines is a move when the same change removes the same run from a source file, compared with indentation stripped. Each removed line is matched once. A file Git pairs with a deleted source file is that file renamed: it is compared with it and is not a new file. Code that comes out of a test or a support file is written, and a source file made from one is new. So a rename with no edit writes nothing, a function moved to another file or into a deeper scope writes nothing, copied code is written code, and one removed `return null` exempts none of ten added ones.
- Only lines the coverage report has a record for count, in both halves of the fraction. A line with no statement has none.
- Where fewer than ten such lines are written, in the pull request or in one new file, up to two may be uncovered.
- Left out: test files, entry points, and every file with a SQL, route or workflow trigger, whatever else it does. Only a database or an assembled app runs most of their lines, and the rule reads the unit level alone. A file whose only trigger is starting a process counts, and so do `contracts`' transport files.
- A suite whose unit level was not measured is left out and named. The rule still applies to the others.

The Coverage job runs it on a pull request, over the reports the test jobs published, and names the uncovered lines by file on its summary. A violation in a measured unit level fails the job. When a unit level was not measured, the summary opens by naming it and why: its job failed or was cancelled, the changed paths did not select it, its job has no result, it left no report, the reports were not all downloaded, or [its measurement is switched off](#switching-a-kind-on-or-off). The rule then judges the levels that were measured, and has nothing to fail on when none was. The job can still fail for [its other reasons](#coverage). It does not run on a push to `main`. To run it locally after `pnpm coverage`, with the change committed or not: `node tooling/test-obligations/written-lines.cjs --coverage coverage`. A local run takes a suite as measured when its report exists, and `pnpm coverage` leaves a report after a failed run too, so read the result only after a run that passed.

**The report of under-covered files.** After `pnpm coverage`, or with a CI run's `coverage-report` artifact unpacked into `coverage/`, `pnpm test:obligations --coverage coverage` lists, for each suite and level, the files under 80 percent of lines or 70 percent of branches. Nothing fails on it.

## Which runner a package uses

The frontend, the test kit, the media decoder, contracts and the intake server run their tests on Vitest. A few files stay on Node's built-in runner (`node:test`): the nine intake functional tests that the VM smoke scripts also run inside an app image, which carries no Vitest, and the test kit's `src/owned.test.ts`, which tests `ownedResources` against that runner's own context. `tooling/test-placement/node-projects.cjs` is the one list of who owns what: each Node package's Vitest projects with their file globs, and each file kept on the built-in runner.

- A Vitest package's `vitest.config.ts` takes its projects and reporters from that list. Every project, the frontend's included, uses one runner, `tooling/test-placement/vitest-runner.mjs`. It gives the guard's verdict for the file, restores spies, stubbed globals and stubbed environment variables after each test's own teardown, and fails a file with a case Vitest would run concurrently. In a Node package it also puts real timers back with that restoration.
- `node tooling/test-placement/node-collection.cjs` follows every `test` script of each package and every root script that calls one, checks that `test`, `test:all` and `test:intake` reach every package, and reads the workflows for a call to a missing script, an argument after a script's name and an incomplete shard list. It fails when a file is run twice, by no script or by the runner that does not own it, when a workflow leaves out a shard, and when Vitest collects a different set from the list. A script argument it does not know could narrow a run, so it fails on that too: add the argument to the check's list once it is shown to leave the file selection alone. The one argument it reads in a workflow is a case deadline (`--testTimeout`) after a script that is a single Vitest run. The check proves the scripts, not the workflows. That CI ran every file is shown by the runs: the packages job hands the check's list to the speed report, which fails a file missing from its runner's report.
- In a Vitest file, import `describe`, `test`, `expect` and `vi` from `vitest`, and register cleanup with `onTestFinished`. Vitest runs those hooks last-registered first. A test whose cleanup must run in the order it was registered uses `testCleanup(t).after(...)` instead.
- A helper that takes the test context registers cleanup through `testCleanup(t).after(...)` from [`@invimport/test-kit`](test-kit/README.md). It accepts either runner's context and runs the hooks in the order they were registered, as the built-in runner's `t.after` does.
- A timeout on a Vitest `describe` is each case's deadline, not the suite's.
- Vitest cannot start a test from a running one, so there are no subtests. A group of cases is a nested `describe`. A step of one case that owns resources of its own runs in `cleanupScope` from the test kit, which releases them when the step ends. `testStep(t, name, work)` does the same for a named step and puts the name in the error of a step that fails; the case stops at its first failed step. Given the test's context, either also runs the step's cleanup when the test ends without the step returning, as a timeout does, and runs at once whatever the step registers after that.
- A Vitest worker ends without running `process.on('exit')` listeners, so a test file cannot rely on one for cleanup or a verdict.

## Placement is checked

**A runtime guard** decides what a unit or policy test may do. `tooling/test-placement/guard.mjs` acts on a Node package's unit and policy files, which it knows by their suffix. For a file kept on the built-in runner, the script that runs the file loads it. Under Vitest it runs in the guarded projects: the frontend's `unit`, `unit-dom` and `policy`, so it covers every `*.test.ts` file there, and the Node packages' `unit` and `policy`. There its patches are preloaded into each worker (`install.mjs`, through `execArgv`), before jsdom saves references to the functions it watches. In a guarded file it blocks every call that starts a process or a worker, opens a socket, or writes to the filesystem, whichever module makes the call. Reads stay allowed, so a test can read its fixtures and a policy test can read source.

- What it covers is a table in `guard.mjs`: every function that `child_process`, `cluster`, `worker_threads`, `net`, `dgram`, `dns`, `dns/promises`, `fs`, `fs/promises` and `sqlite` export, and the methods of a file handle, each marked as blocked, blocked when its flags would write, or reviewed as read-only. A SQLite database is allowed only in memory or read-only, and Sharp's `toFile` is blocked where the package under test has Sharp. The table lives in `tooling/test-placement/coverage.cjs`, and the static check takes its list of filesystem writes from it. A test fails when Node gains an export the table does not list. The guard places ordinary tests; it is not a sandbox, and Node's internal bindings are out of its reach.
- A blocked call is recorded before it throws. The file fails at the end of its run even when the code under test catches the error: in Vitest the verdict comes from a runner hook after all of the file's teardown.
- The message names the capability, the file and the call: `test_placement_guard: fs-write in src/x.test.ts (fs.writeFileSync)`.
- The fix is to fake the seam, or to move the test to an integration tier.
- Outside the intake server, a real exception is written in the file's leading comments as `// test-placement-allow: <process|network|fs-write> <reason>`, with the reason on the same line. The directive anywhere else grants nothing, and a malformed one fails the file. The static check lists every exception, so review sees each one.

**A static check** decides tiers, before a file runs. `pnpm lint:tests` runs `tooling/test-placement/check.cjs` and an ESLint rule:

- A test's suffix names a kind its package has, and the file sits under `src` beside source, or directly in an area of `tests`. The kind gives the tier: every kind is `local` in contracts, the media decoder and the test kit, and the intake server's integration and functional kinds need PostgreSQL and real processes. A test under a retired directory such as `tests/unit/local/` is reported as `legacy-location`.
- Each test file has one owning CI script. For the intake server, plain unit files belong to `test:unit`, policy files to `test:policy`, integration files to `test:pg` and functional files to `test:functional:parallel` or `test:functional:serial` according to suffix. The files kept on the built-in runner belong to `test:functional:serial`, which runs them through `test:functional:mounted` after its own files. The aggregate `test` remains a convenience for unit and policy. Other Node packages use `test` for local files including policy, with `test:deep` the sole owner of contracts' `*.deep.test.ts` files. CI runs those packages a [level](#what-a-change-ships) at a time, `test:unit` and then `test:other`, which together run what `test` runs. The check reads a `vitest run` script's files from its projects in `node-projects.cjs`, and reads `scripts/run-duration-shard.cjs` as the whole integration or functional project. CI times `test:unit` for each package. The intake server has independent unit and policy jobs and times the unit job’s single test invocation.
- A `local` file reaches no database support. A `pg` file does. An intake integration file reaches database support or assembles the app.
- Unit and policy files cannot import database or process support. Outside intake, they also cannot import support that writes files or uses the network. The guard decides; this only catches a misplaced file early. It sees imports, re-exports, literal `require` calls and the names destructured from `fs`, `fs.promises` or a `promises` binding; other forms are left to the guard.
- A frontend `*.test.ts` file contains no JSX.
- ESLint flags a runtime import of `node:child_process`, `pg` or `@dbos-inc/dbos-sdk` in a unit or policy file, including a frontend `*.test.ts` file, so the editor shows it at once. Type-only imports are allowed. Intake also permits runtime `pg` imports for stubs.

**Real waits** are not blocked, because the runners use timers themselves. Use fake timers in unit tests: `vi.useFakeTimers()`, or `t.mock.timers` in a file kept on the built-in runner. A real wait shows up in the speed report.

## Speed budgets

`tooling/test-budgets/report.cjs` puts each file's time against its kind's budget, and each run's elapsed time against its gate, on the CI job summary.

- A `node:test` file's time is the sum of its cases' times, from JUnit. A Vitest file's time spans its first case's start to its last case's end, from Vitest's JSON report. Neither includes import or setup time. Vitest reports no start time for a case that skips itself while it runs, so that case's time is left out of its file's span.
- Import and setup cost shows in the **elapsed gates**: CI times each Vitest run whole. Each frontend project runs on its own. CI also times each Node package's `test:unit` run whole. These runs measure [coverage](#coverage), and their gates were measured with it on. Each gate is twice the run's time measured on CI, and at least 10 s where it is enforced. The `test:unit` runs and the unit, unit-dom and policy projects fail CI over their gates; the scripts, component and feature runs report only, since their time depends on the machine.
- The job summary shows each kind's spread and the slowest files. Every file's and test's time is kept in the job's `test-speed-*` artifact, including the PostgreSQL and functional tiers'.
- Budgets live in `tooling/test-budgets/budgets.json`, at twice the 95th percentile of a CI measurement of each kind: 2.6 s for a unit file and 15.9 s for a component file, before the frontend's run-speed scaling below. Both are enforced in every package that has the kind, where a file over its budget fails CI. Other kinds report only.
- A feature test has a budget of its own: 9.2 s per test, twice the 95th percentile of the feature tests' times in a CI run with coverage on. It is enforced and does not scale with the run's speed, so a feature test that waits on real time fails CI rather than slowing the suite. An `allow.json` entry exempts every test in its file, as it does a file budget.
- A slow runner raises every file's time together, so the frontend's file budgets scale with the run's speed: the median time of its files that take at least 50 ms, over that median in a reference CI run (`runSpeed` in `budgets.json`), never below 1, and only with at least 20 such files. The Node packages' budgets do not scale. Elapsed gates do not scale either, so a slowdown across an enforced run still fails its gate; the component and feature gates report only.
- A known slow file goes in `tooling/test-budgets/allow.json` with the issue that tracks it, so it stays visible.

## Run profiles and the test kit

[`@invimport/test-kit`](test-kit/README.md) holds what several packages used to copy: run profiles, the fast-check sequence check, `sha256Hex` and `deferred`, `freePort` and `until`, owned-resource disposal and a fake pool that refuses SQL it does not know. Its I/O helpers are a separate export (`@invimport/test-kit/io`), so a unit test cannot import them.

The seeded harnesses registered in `CI_COUNTS` (`test-kit/src/profile.ts`) read their counts from a run profile, which `TEST_PROFILE` selects. Other seeded tests, such as those added after the profiles' plan, keep fixed counts until they are registered. Unset, it is `ci` when `CI` is set and `quick` otherwise; any other value fails the run.

| Profile | When                                                                                                                                                      | Counts                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `quick` | Local default                                                                                                                                             | A tenth of `ci`, at least 5 and never more than `ci`                                        |
| `ci`    | `test.yml`'s Frontend other, Frontend component and Packages and tooling jobs, and `intake-tests.yml`; `deep.yml` uses `deep`                             | The pinned table in `test-kit/src/profile.ts`: each harness's count before profiles existed |
| `deep`  | `deep.yml`: nightly, on demand, and on a ready pull request that changes the kit or the workflow. A draft skips it until the pull request is marked ready | Ten times `ci`                                                                              |

- Only the count a harness scales (seeds, steps or cases) changes; step bounds, variants and pinned seeds stay fixed, and a `deep` run extends a pinned seed list with derived seeds.
- A seeded case does ten times its `ci` work in a `deep` run, so `deep.yml` gives the frontend and the intake unit run a longer case deadline than their projects set.
- Checks that a run reached every case (the `saw…` flags, a required-reach set) run only outside `quick`, which has too few seeds to reach them all.
- Each harness prints one `test-kit executed {…}` line per variant: its profile and the (seed, steps) tuples it ran. A harness prints it even when it fails, naming exactly the tuples whose run started. CI logs carry these lines, and each `deep.yml` job tables them in its summary with a SHA-256 of each tuple list and keeps them whole as an `executed-…` artifact, so a run's corpus can be compared with an earlier one.
- A harness's own environment knobs still override the profile, for a wider search. `SEQUENCE_SEED` replays one seed of the synthetic lead's sequence in every variant.
- A fast-check failure prints `replay: SEQUENCE_REPLAY='{"harness":…,"variant":…,"seed":…,"path":"…"}'`; set it to rerun only that case. Other checks in the run ignore it. Shrinking stops starting new attempts after 20 s, waits for the one in flight, and reports the smallest case found.

## Contract-shaped fixtures

Build fixture data for a contract through [`@invimport/contracts/testing`](contracts/TESTING.md#builders-and-vectors) rather than by hand. Each builder checks its result against the contract and throws, naming each refused field. A step builder (`nextCapture`, `nextProcessing`) takes the events a step commits and the revisions it raises separately, as the server moves them, so a "later" fixture has a later cursor as well as a later revision. Records fixtures come from `projectRecords`.

A rule the frontend copies from the server, such as how a session continues, is a table of vectors in `@invimport/contracts/testing`. The server's own unit test runs every row through the real function, so a fixture that reads a row cannot drift from the server.

## Good tests anywhere

- **Keep a valid control next to each refusal.** A test that only checks rejections passes when everything is rejected.
- **Compute expected values independently.** Do not call the serializer, hash or arithmetic under test to produce the expected value.
- **Prove a regression test detects its regression.** Reintroduce the defect once, see the test fail, and restore the code from a copy made beforehand.
- **A skip is not a pass.** Report skipped and opt-in tests as skipped, and say what they leave unqualified.
- **Use controlled clocks, data and owned resources.** Temporary files, ports, databases and children belong to the test that made them, and it releases them. An intake-server test installs the clock the code under test reads; see [time in tests](intake-server/TESTING.md#time-in-tests).
- **Randomised sequence tests** print their seed and the event sequence on failure, so a failure replays.

## Coverage

Coverage is which source lines the tests run. It is measured for the frontend, contracts, the test kit, the media decoder and the intake server, at each level in [the table of levels](#what-a-change-ships): the unit level and the other level. CI also measures the intake server's integration and functional tiers, each as a level of its own.

**A test run measures coverage when `TEST_COVERAGE_DIR` names a directory for its report.** Every package's Vitest config reads it. Unset, a run is unchanged: nothing is measured or written. Set, the run writes `lcov.info` there, and never empties the directory first. `tooling/test-coverage/config.cjs` holds the settings for the four Node packages. The frontend's config repeats them, for the reason [its globs are repeated](#what-a-change-ships). The variable does not choose the tests: a run given it measures whatever it runs, so a report belongs to a level only when the run is one of those in the table below. `pnpm coverage` and CI set it only on those. Vitest's own `--coverage` flag still works on any run, and writes to the package's `coverage/`.

A run is one level's tests, so that its report belongs to that level. `tooling/test-coverage/runs.cjs` lists the runs:

| Suite                                    | Unit level                                          | Other level                                        |
| ---------------------------------------- | --------------------------------------------------- | -------------------------------------------------- |
| `frontend`                               | One run for each of `unit`, `unit-dom`, `component` | One run for each of `policy`, `feature`, `scripts` |
| `contracts`, `test-kit`, `media-decoder` | `test:unit`                                         | `test:other`                                       |
| `intake-server`                          | `test:unit`                                         | `test:policy`                                      |

The intake server has two more levels, which only CI runs: `integration`, one run for each of the four `test:pg` shards, and `functional`, one for each of the four `test:functional:parallel` shards and one for `test:functional:serial`.

Each run writes to its own part, `coverage/<suite>/<level>/<part>/lcov.info`, where the part is `tests` for a script, the project's name for a frontend run, and `shard-1` to `shard-4` or `serial` for a tier's shard. A level's parts are then merged into `coverage/<suite>/<level>/lcov.info`, which editor coverage extensions read. A level missing a part gets no merged report, and a part that is empty or ends inside a record counts as missing.

**Locally**, `pnpm coverage` makes those runs and prints one table of lines, functions and branches: a row for each level, and a row for each suite over both, where a line counts once and is covered when either level ran it. Name suites to run only those: `pnpm coverage frontend contracts`. The suite names are `frontend`, `contracts`, `test-kit`, `media-decoder` and `intake-server`. Every run happens even when an earlier one fails. The command fails when a test failed or a level has no report. It leaves out the integration and functional levels, since those tiers run whole only in CI.

**In CI, the test jobs measure coverage as they run.** No job runs the tests a second time.

- `Test / Frontend other`, `Test / Frontend component`, `Test / Packages and tooling`, `Intake Tests / Unit` and `Intake Tests / Policy` set `TEST_COVERAGE_DIR` on the runs in the table and keep what they wrote as a `coverage-part-…` artifact. The frontend's two jobs keep `coverage-part-frontend` and `coverage-part-frontend-component`. The Coverage job reads the `Test / Frontend` rollup's result, so a failure in either frontend job marks both frontend levels incomplete. Each `Intake Tests / Integration` and `Intake Tests / Functional` shard does the same for its own part of its tier's level. A run sets the variable only when [its kind is switched on](#switching-a-kind-on-or-off). That upload is best effort: when it fails, the test job keeps its own result and the Coverage job reports the level as missing.
- One job, **Coverage** in `ci.yml`, runs after them. It runs no tests. It downloads the parts, merges each level (`tooling/test-coverage/collect.cjs`), puts the table on its summary and keeps the merged reports as the `coverage-report` artifact for 14 days. On a pull request it then checks [the written-lines rule](#written-lines-are-covered) over the measured unit levels.
- It runs on a ready pull request and on a push to `main`, when the changed paths select the frontend's or the intake packages' tests. A level whose job the paths did not select is listed as not run.
- It is not a required check. It runs whatever the test jobs' results were. A test job that failed has already failed the run; the table marks its levels, whose figures are incomplete: they count what ran, which can be lower or higher than a passing run's. The Coverage job itself fails when the written-lines rule is broken on a pull request, when its checker could not run, and when the reports and the results disagree: a test job that passed left a level without a report, a job the changed paths selected has no result, or a job said not to have run, or a kind that is switched off, left a report. A word in `TEST_COVERAGE_KINDS` that names no kind fails it too. It also fails when the parts could not all be downloaded: no level is uploaded to Coveralls and no merged report is written, though the `coverage-report` artifact may still hold the parts that arrived.
- A level is measured when its kind is switched on, its tests passed and its report is whole. A tier's level needs every shard to pass. Each measured level is uploaded to [Coveralls](https://coveralls.io/github/MitchReyno/InvenTree-Importer) under its own flag, such as `contracts-unit`, `contracts-other` and `intake-server-integration`, and the job then closes the build. Coveralls then holds the project's coverage for that commit. It reports on the pull request, with the change against the base, only once an admin has signed in to Coveralls and claimed the repository, and only when it has a build for the pull request's base commit. A level that was not measured, because its paths did not change, its tests failed, its job left no report or its kind is switched off, uploads nothing and keeps its figures from an earlier build. A Coveralls step that fails, because Coveralls refuses the upload or the action cannot install its reporter, does not fail the job. A green Coverage job therefore does not prove that Coveralls has the build: before relying on a comparison, check that Coveralls shows a finished build for the base commit.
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

Words are split at commas and spaces, and case does not matter. `none` beside a kind adds nothing: `none, unit` measures the unit kind. Set it in the repository's settings under Secrets and variables, Actions, Variables, or with `gh variable set TEST_COVERAGE_KINDS --body "unit, other, integration"`. `gh variable delete TEST_COVERAGE_KINDS` goes back to the default.

- `tooling/test-coverage/kinds.cjs` reads the variable once, in the `Changed paths` job, and every test job and the Coverage job get its answer. A rerun of failed jobs keeps the answer the run began with.
- A run whose kind is off is given no report directory, so it runs as it would with no measurement at all. The Coverage job's summary names the kinds that are on and each level that is switched off.
- A word that names no kind switches nothing on and fails the Coverage job, which names the word. A typing mistake is therefore reported, not taken for "off".
- With `unit` off, [the written-lines rule](#written-lines-are-covered) has no unit level to read and judges nothing. The summary says so.
- Coveralls keeps a switched-off level's figures from the last build that measured it, so they go stale and do not disappear.
- The functional tier is off by default. Its tests start real processes and several are sensitive to load, and its shards are required checks; switch it on to see whether they pass while measured.

**Measuring makes a run slower**, by 30 to 50 percent when measured locally, so the elapsed gates and the feature tests' budget were measured on CI with coverage on. The unit and component file budgets are kept from before it: every file outside `allow.json` passed them with coverage on. A test that depends on real time can fail under it: give it a controlled clock ([good tests anywhere](#good-tests-anywhere)). A measured frontend run also gets two-minute case and hook deadlines.

What the figures leave out:

- Every package counts [its source files](#what-a-change-ships), loaded or not, so a file no test loads counts with no line run. Fixture modules under `src`, other than the frontend's `src/test/`, are counted. Only the package's Vitest runs are measured, not a file kept on the built-in runner such as the test kit's `src/owned.test.ts`, and not code a test runs in a child process, such as the media decoder's `src/decoder-main.ts`.
- Contracts' `deep` test, the Python backend, the end-to-end journeys and the tooling tests are not measured. The intake server's functional tier is measured only when its kind is switched on, and then leaves out what its child processes run: a worker, a decoder or an agent child writes no report, and neither do the nine files kept on the built-in runner.
- The integration and functional levels are read only by the Coverage job's table and Coveralls. The written-lines rule and the report of under-covered files read the unit and other levels.
- No coverage figure fails a check. [The written-lines rule](#written-lines-are-covered) fails the Coverage job on a pull request.

## Commands

Run from the repository root.

| Command                        | Runs                                                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm test`                    | The frontend, the local intake checks and the backend's normal suite                                                                                                           |
| `pnpm test:frontend`           | Every frontend Vitest project                                                                                                                                                  |
| `pnpm test:intake`             | Contracts, the test kit, media decoder and the intake server's unit and policy tests                                                                                           |
| `pnpm test:intake:unit`        | Intake server unit files only                                                                                                                                                  |
| `pnpm test:intake:policy`      | Intake server source and configuration audits                                                                                                                                  |
| `pnpm test:intake:integration` | Intake tests of PostgreSQL or the assembled app (full run in CI only)                                                                                                          |
| `pnpm test:intake:functional`  | Intake functional tests, parallel then serial (full run in CI only)                                                                                                            |
| `pnpm test:policy`             | Every package's policy tests, including the intake server's source audits                                                                                                      |
| `pnpm coverage`                | The frontend and the local intake checks with coverage on ([Coverage](#coverage))                                                                                              |
| `pnpm test:obligations`        | Which source files owe a unit, integration or functional test and whether the gap list and the register are what the rules allow ([What a change ships](#what-a-change-ships)) |
| `pnpm test:tooling`            | Every tooling test except those CI runs in a step of its own. A file still running after five minutes is killed and named, and the run fails                                   |
| `pnpm lint:tests`              | The static placement check and its ESLint rule                                                                                                                                 |
| `pnpm test:formatting`         | The formatting and pre-commit hook tests; needs the backend environment (`uv sync --project backend --locked`)                                                                 |
| `pnpm test:deployment:smoke`   | Syntax of the manual VM smoke scripts                                                                                                                                          |
| `pnpm db:intake e2e`           | Builds the UI and runs the end-to-end journeys and their fixture's teardown test against `bench-intake-test-pg`; not part of `pnpm test` ([e2e](e2e/README.md))                |

The full intake PostgreSQL and functional tiers run in CI, not locally ([AGENTS.md](AGENTS.md#testing)); locally, run only the individual files a change touches. A change that must show the tiers run the same tests before and after compares each shard's case list at two commits. `pnpm tier:reports <sha>` fetches those reports into `.temp/tier-reports/`. It reuses a CI run of the commit when one has every shard's report, including a run that failed a case, and waits for one still running. Only when there is none does it start `tier-baseline.yml`, which runs both tiers at that commit. A push to `main` tests the pushed commit, so a base on `main` is usually reused. A pull request's own run tests its merge with `main`, so a head commit is measured by a baseline run. That run uses a pushed workflow whose shard scripts the measured checkout can run, looked up on GitHub rather than from local tracking refs. The default branch is used when it can. Otherwise a branch GitHub names for that commit is used. If none can run those scripts, the command stops before it starts a baseline. `--workflow-ref <branch>` names the workflow to check. It has no effect when reports are reused, so try a change to the workflow with a commit that has none.
