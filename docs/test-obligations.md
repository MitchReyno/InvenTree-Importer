# Interpreting test obligations

**Purpose** — Determine exactly what a source or flow change owes before editing the gap list.

**Include** — Classification, trigger detection, register entries, comparison revisions and written-line accounting.

**Exclude** — See [test selection](../TESTING.md) for general policy and [coverage collection](test-runners.md#coverage) for reporting.

## What a change ships

Status: the **Lint / Test obligations** job checks the test-file rules and [the core flows](#core-flows), fails on a violation and is a required check.
It runs `pnpm test:obligations` on every pull request, drafts included, whatever the change touches, and on every push to `main`.
Its summary lists each violation with the file and what to add. Run `pnpm test:obligations` locally for the same result; `--report-only` prints it and exits 0.
The **Coverage** job checks [the written-lines rule](#written-lines-are-covered) on a pull request and fails on a violation.
It is not a required check, and [its failure is advisory](workspace-checks.md#before-merging).

**Every source file with logic has a unit test beside it, except an intake-server repository or a route module that only registers routes.** A source file is a `.ts` or `.tsx` file under a package's `src`, other than tests, declaration files, the frontend's `src/test/`, `fixtures/` directories and `src/test-setup.ts`, and generated code.
Coverage counts the same files: `tooling/test-obligations/inventory.cjs` is the one list. The four Node packages' coverage configs import it.
The frontend's config repeats its globs, because the image that builds the UI holds no `tooling/`, and a tooling test fails when the two differ, so change both together.

A `fixtures/` directory holds the proof pages and the made-up data they show. Lint refuses an import from one in code the app runs, so nothing that needs a test can move there.

The check reads each file's top-level statements with the TypeScript parser:

| Class        | How it is recognised                                                                                                                                                                                                                                                                      | Owes                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Logic        | A function or class declaration; a `const` whose initializer is itself a function, arrow function or class; an `export default` of one; or a statement that is not an import, an export, a type declaration or a `const` declaration                                                      | A unit test beside it |
| Forwarding   | Its functions each make one call to an import, passing only their own parameters and literals. Besides them it has only imports, types, literal constants, and React contexts it makes with hooks that only read them                                                                     | No unit test          |
| Markup       | Its components take no props and always return the same JSX, such as a loading skeleton. Besides them it has only imports, types, constants and fixed styles. A hook, a condition, an event handler or a style that reads props makes it logic. An imported value it passes on is trusted | No unit test          |
| Declarations | Everything else: imports, exports, types, enums, and a `const` whose initializer is not a function                                                                                                                                                                                        | No test file          |

An intake-server `*.repository.ts` file owes no unit test: its logic is its SQL, which only a real database can prove, so its integration test covers it. A unit test for one is optional.

Neither does an intake-server route module whose only exports, types aside, are `export function register…` declarations. A unit test may not import those, so its integration test covers it. With any other export, even of a constant, such a module owes the unit test unless it only forwards. Move logic worth a unit test into a file of its own.

The rule is about syntax. A schema built by a call is declarations even when the call takes callbacks, and so is a `const` initialized by a call with a side effect.

A unit test is **beside** a source file when all of these hold:

- It is in the same directory.
- Its name is the source file's stem, then a dot, then anything, ending in `.test.ts` or `.test.tsx`. When two source files' stems match, the longer one owns the test, so `sessions.service.cursor.test.ts` belongs to `sessions.service.ts`.
- It counts towards its package's unit level, in the table below. A file that no project of its package collects, such as a `.test.tsx` file in a Node package, is no test at all.
  The level comes from the project that runs the file, not from words in its name: the intake server's `log.contract.test.ts` is a unit test, and a policy audit such as `logo-match.policy.test.ts` is not.
- Its run-time imports reach the source file, directly or through other files of the package. An `import type` does not count. The check reads the import, not its use, so a test that imports a file and never calls it still passes here; review catches that.

| Suite           | Unit level                      | Other level                    | Not measured                                                                                     |
| --------------- | ------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| `frontend`      | `unit`, `unit-dom`, `component` | `policy`, `feature`, `scripts` | End-to-end journeys                                                                              |
| `contracts`     | `unit`, `contract`              | `policy`, `integration`        | `deep`                                                                                           |
| `media-decoder` | `unit`                          | `policy`, `functional`         | –                                                                                                |
| `test-kit`      | `unit`                          | `integration`                  | `src/owned.test.ts`, on the built-in runner, which still counts as a unit test beside `owned.ts` |
| `intake-server` | `unit`                          | `policy`                       | `integration` and `functional` are levels of their own, which only CI measures                   |

**The gap list.** A file that owes a test it does not have today is on `tooling/test-obligations/gaps.txt`: one line per file and the kind it owes (`unit-test`, `integration-test` or `functional-test`), sorted, under a header that names every kind the checker knows.
It also holds the [core flows](#core-flows) with a side no test proves, as `flows/<id>` with `server-flow-test` or `ui-flow-test`, and those entries follow their own rule.
It holds no figures.

1. A file that owes a test and is not on the list has the test.
2. An entry for a file that is gone, or that no longer owes what the entry says, is stale and is a violation.
3. An entry may be new only when its file is new and every line of code in it moved out of files the list already held.
   A run of three or more lines counts as moved when the change removes the same run, compared with indentation stripped, and each removed line is matched once among all the new files, so a second copy of moved code gets its test.
   Only code is compared on both sides, token by token, so imports, re-exports of names, comments, blank lines and spacing neither count nor break a run.
   A new file whose code is all of a deleted listed file's is that file renamed: it is paired with it first and carries its gap whatever its length, and whatever happened to its imports.
   Otherwise a piece shorter than three lines does not count as moved, so a file made only of such a piece gets its test. Imports, re-exports of names (`export { … }`, `export … from`), comments and blank lines need not have moved.
   So a rename or a pure split of an untested file carries its gap, and a new file, or a split that also adds code, gets its test.
4. A change that writes ten or more lines of code in a file listed for `integration-test` or `functional-test` adds the test and removes the entry.
   Nine lines are allowed, so a small fix does not have to bring the test. Lines are counted as [written lines](#written-lines-are-covered) are: moved lines, imports, comments and blank lines do not count.
5. `pnpm test:obligations --update` removes stale entries and adds the entries rule 3 allows. Nothing else adds one. The change that teaches the checker a kind writes that kind's first entries.

**The comparison commit.** Rules 3 and 4 and the written-lines rule compare the tree with one commit. Locally it is the merge base with `origin/main`.
In CI it is the first parent of the commit under test (`--comparison first-parent`): the base branch's tip for a pull request, and the tip before the push on `main`.
Because each push is compared only with the commit before it, `main-obligations.yml` checks every push to `main` in a run that a later push does not cancel. `ci.yml`'s own run can be cancelled.
A comparison commit that cannot be read is a violation.

### Where an integration or functional test is required

Some code cannot be shown to work by a unit test, because what it depends on is the other side of a seam. The checker reads these triggers from each file:

| Trigger                                        | Detected by                                                                                                                                                                                                                                         | Owes                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Runs SQL (intake server)                       | The file is named `*.repository.ts`; or it calls `.query(` on a client, a pool or a transaction; or it imports a query helper from `src/db/` at run time: `queryDatabase`, `executeDatabaseQuery`, `transaction`, and the others the register lists | An integration test                                              |
| Is a route module (intake server)              | The file is named `routes.ts` or `*-routes.ts`                                                                                                                                                                                                      | An integration test, which assembles the app                     |
| Defines durable workflow steps (intake server) | A run-time import of `@dbos-inc/dbos-sdk`                                                                                                                                                                                                           | An integration test                                              |
| Starts a process or a worker (intake server)   | A run-time import of `node:child_process` or `node:worker_threads`                                                                                                                                                                                  | A functional test                                                |
| Hand-written HTTP transport (`contracts`)      | The files the register lists: `client-runtime.ts` and `client-policy.ts`                                                                                                                                                                            | An integration test of that package, against a loopback listener |

A type-only import is not a trigger, and neither is the word `query` that is not a call on something. The query builder is reached only through `queryDatabase`, so that import covers it. A file with a trigger and logic owes both tests. A file that only forwards or holds fixed markup, an intake-server `*.repository.ts` file and a route module that exports only `register…` functions owe no unit test, and still owe what their triggers ask for.

What falls under the SQL trigger, so you recognise it: row mapping for JSON columns, dates and 64-bit integers; idempotency keys; outbox and retry records; persisted queues and schedules; caches invalidated from the store; and permission checks written into a query.
Migrations are not a per-file trigger: every integration test runs them when its database is made.

**An obligation is met** in one of two ways:

- A test of the right kind beside the file and named for it, by the rules for a unit test above: `things.repository.integration.test.ts`, `launcher.functional.test.ts`.
  A serial functional test counts as a functional test. The test must be one a project of its package runs: a `.functional.serial.test.ts` file in a package with no serial project proves nothing.
- A `tested-by` entry in the register naming a test of the right kind that reaches the file. Use it when the test that proves the file sits elsewhere, such as a repository proved through an assembled-app test.
  A `tested-by` entry may also name the unit test that reaches a logic file.

A test **reaches** a file when the file is among its run-time imports, followed through the package's own files, generated ones and test support included.
A functional test also reaches a file that it, or a module it imports, names by path in a string other than an import, which is how a test starts a worker or a child: `new URL('./session-worker-main.ts', import.meta.url)`.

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
- A clock or a timer: use the installed test clock ([time in tests](../intake-server/TESTING.md#time-in-tests)).

Do not fake the seam in those tests. A fake of the filesystem or of a socket proves the fake.

### Core flows

A core flow is a path a person or an operator takes through a public entry point that ends in a durable result: a row, a file, a write to the inventory, or a state another process acts on.
Creating a batch is one. So is applying an approved plan. A rule of one screen or one function is not: unit and component tests own those.

Each flow is an entry in the register's `flows` list:

```json
{
  "id": "capture-archive-resume",
  "name": "Archive a batch and resume it",
  "specs": ["capture-records"],
  "process": false,
  "server": [
    "intake-server/src/capture/capture.integration.test.ts",
    "intake-server/src/inbox/inbox.integration.test.ts"
  ],
  "ui": ["frontend/src/App.capture-review.feature.test.tsx"]
}
```

A flow has a `server` list, a `ui` list or both: the sides it has. Each list names the **flow tests** that prove that side, and a flow test is a test at the entry point:

| Side     | Proved by                                                                                                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server` | An intake-server integration test that assembles the app and goes through its routes, an intake-server functional test, or an end-to-end journey (a `.spec.ts` or `.test.ts` file under `e2e/journeys/`) |
| `ui`     | A frontend feature test (`*.feature.test.tsx`) or an end-to-end journey                                                                                                                                  |

`process: true` marks a flow that crosses a process: a worker, the decoder, the agent VM, a child. Such a flow has a server side, and that side needs a functional test among those it names, because an integration test starts no process.
A flow that comes to cross a process names its functional test in that change, even when its server side was on the gap list.

The check holds that:

- every named test exists and is of a kind that can prove its side;
- a side that names no test is on the gap list, as `flows/<id> server-flow-test` or `flows/<id> ui-flow-test`. The change that added the register wrote those entries, and none is added afterwards: a new flow, or a new side of one, arrives with its test.
  `pnpm test:obligations --update` removes an entry once the side names a test;
- every directory under `openspec/specs/` is named by a flow's `specs`, or by `specsWithoutFlow` with the reason it holds no flow. So a new spec fails the check until someone decides which it is;
- against [the comparison commit](#what-a-change-ships), no flow, no side of a flow and no `process` mark has gone. One that is really retired or merged goes in `retiredFlows`, with a `reason` and the flow that `replacedBy` it, and with a `side` (`server`, `ui` or `process`) when only that went.
  The reviewer reads the reason, which may not be blank. A comparison register that cannot be read is a violation, since nothing can be held against it.

The check cannot tell whether a test exercises its flow, or whether an integration test assembles the app. Review does. A test may be named although it proves only part of its flow; say which part is unproved in the pull request that names it.

**When you add or change a flow:**

1. A change that makes a new flow adds its entry and its flow test in the same pull request. Keep `flows` sorted by `id`, and each list of tests sorted.
2. A change to a flow's behaviour extends one of its flow tests, or names in its plan the flow test that already exercises the changed behaviour.
3. A new spec directory gets a flow, joins an existing flow's `specs`, or goes in `specsWithoutFlow` with a reason.

A plan's design names each flow it touches and the evidence for it; [the planning guide](../openspec/schemas/bench-intake/guides/planning.md#proportional-design-assessment) has the rule. Implementation may add a functional test the plan did not name, and needs no plan update for it.

### Written lines are covered

Of the lines a pull request writes in source files, at least 80 percent are run by the unit level of each file's package.
The rule is applied twice: over the whole pull request, and over each file it adds. So a pull request with 7 of 10 written lines run in one package and 10 of 10 in another is judged on 17 of 20, and a new helper that only a feature test runs does not pass.

- **Written** means code that is added or changed, and not moved. The checker compares each file's lines of code before and after, so imports, re-exports of names, comments and blank lines are neither written nor moved: an edit to a comment writes nothing, wherever the comment sits, and code taken out of a comment is written.
  A run of three or more added lines is a move when the same change removes the same run from a source file, compared with indentation stripped.
  Each removed line is matched once. A file Git pairs with a deleted source file is that file renamed: it is compared with it and is not a new file.
  Code that comes out of a test or a support file is written, and a source file made from one is new. So a rename with no edit writes nothing, a function moved to another file or into a deeper scope writes nothing, copied code is written code, and one removed `return null` exempts none of ten added ones.
- Only lines the coverage report has a record for count, in both halves of the fraction. A line with no statement has none.
- Where fewer than ten such lines are written, in the pull request or in one new file, up to two may be uncovered.
- Left out: test files, entry points, files that only forward or hold fixed markup, and every file with a SQL, route or workflow trigger, whatever else it does. Only a database or an assembled app runs most of their lines, and the rule reads the unit level alone.
  Unless it is one of those, a file whose only trigger is starting a process counts, and so does a transport file of `contracts`.
- A suite whose unit level was not measured is left out and named. The rule still applies to the others.

The Coverage job runs it on a pull request, over the reports the test jobs published, and names the uncovered lines by file on its summary.
A violation in a measured unit level fails the job. When a unit level was not measured, the summary opens by naming it and why: its job failed or was cancelled, the changed paths did not select it, its job has no result, it left no report, the reports were not all downloaded, or [its measurement is switched off](test-runners.md#switching-a-kind-on-or-off).
The rule then judges the levels that were measured, and has nothing to fail on when none was. The job can still fail for [its other reasons](test-runners.md#coverage).
It does not run on a push to `main`. To run it locally after `pnpm coverage`, with the change committed or not: `node tooling/test-obligations/written-lines.cjs --coverage coverage`.
A local run takes a suite as measured when its report exists, and `pnpm coverage` leaves a report after a failed run too, so read the result only after a run that passed.

**The report of under-covered files.** After `pnpm coverage`, or with a CI run's `coverage-report` artifact unpacked into `coverage/`, `pnpm test:obligations --coverage coverage` lists, for each suite and level, the files under 80 percent of lines or 70 percent of branches. Nothing fails on it.
