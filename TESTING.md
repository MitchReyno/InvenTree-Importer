# Testing

**Purpose** — Choose the smallest test that proves the behaviour and know what must ship with it.

**Include** — Test kinds, placement, fixture fidelity, coverage obligations and commands shared across packages.

**Exclude** — Read [obligation details](docs/test-obligations.md) for exceptions and [runner checks](docs/test-runners.md) when changing CI.

## Kinds of test

**Node packages.** The intake server, contracts, the media decoder and the test kit name a test's kind in its file name and put the test beside its subject.
`x.test.ts` is a unit test; `x.policy.test.ts`, `x.integration.test.ts` and `x.functional.test.ts` name the other kinds, and contracts also has `x.contract.test.ts`, with `x.deep.test.ts` for a slow contract test.
[The intake placement rules](intake-server/TESTING.md#layout-and-scripts) say where the file goes: beside its one subject and named for it, or in the closest directory that holds its several subjects. In the intake server only a functional test may sit under `tests/`. In the other packages a test whose subject is outside `src` sits in `tests/<area>/`.
A test under `tests/` is listed in that package's `tests/placement.json` with its reason. Fixtures, support modules and compile-only cases stay under `tests/`.

**Intake server.** A unit or policy test may use temporary files and SQLite, look up localhost and talk to its own loopback servers and temporary Unix sockets.
PostgreSQL makes a test integration, and so does assembling the app: importing the server or a route module's `register` function.
Starting a worker or child makes it functional, including when setup starts it. The suffix selects the runner in both `src/` and `tests/`.
Intake rejects placement allowances.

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

Test a rule at the lowest kind that can observe it, then add one test at the boundary where its wiring could break. For example, a continuation decision is a unit test, and one functional test shows a stopped session's page gets it.
Every seam that production crosses (a socket, a process boundary, a SQL statement) needs at least one integration test with the real seam.

1. Can the rule be checked by calling a function with values and fakes? Write a unit test.
2. Does it read source, configuration or generated files as text? Write a policy test.
3. Does it depend on one real seam behaving as production's does? Write an integration test for that seam.
4. Does it depend on a public entry point wiring several parts together? Write a functional test (server) or a feature test (frontend).
5. Does it need several real processes, or the built UI in a browser? Write a system or end-to-end test.

Each package file says how the kind shows in a path or a file name.

## What a change ships

Every TypeScript source file with logic of its own ships with a colocated unit test, except an intake-server `*.repository.ts` file or a route module that only registers routes, which their integration tests cover. Check [what counts](docs/test-obligations.md#what-a-change-ships) before classifying declarations, renaming files or splitting logic.
Run `pnpm test:obligations`. Only its `--update` option may add eligible gaps for moved code. Remove stale gaps. Writing ten or more code lines in a file with an integration or functional gap requires filling it.

**The comparison commit.** Gap and written-line checks compare the tree with one commit. Locally it is the merge base with `origin/main`.
In CI it is the first parent of the commit under test (`--comparison first-parent`): the base branch's tip for a pull request, and the tip before the push on `main`.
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

Cover the real boundary. Use a matching test beside the source or register a test that reaches it, following the [obligation rules](docs/test-obligations.md#where-an-integration-or-functional-test-is-required).

**Use the real seam in a unit test** for these. They are not triggers, because a unit test may use the real thing:

- A protocol client: give the test its own loopback listener.
- Filesystem behaviour such as atomic writes and renames: use temporary files.
- A clock or a timer: use the installed test clock ([time in tests](intake-server/TESTING.md#time-in-tests)).

Do not fake the seam in those tests. A fake of the filesystem or of a socket proves the fake.

### Core flows

A core flow is a path a person or an operator takes through a public entry point that ends in a durable result: a row, a file, a write to the inventory, or a state another process acts on.
Creating a batch is one. So is applying an approved plan. A rule of one screen or one function is not: unit and component tests own those.

**When you add or change a flow:**

1. A change that makes a new flow adds its entry and its flow test in the same pull request. Keep `flows` sorted by `id`, and each list of tests sorted.
2. A change to a flow's behaviour extends one of its flow tests, or names in its plan the flow test that already exercises the changed behaviour.
3. A new spec directory gets a flow, joins an existing flow's `specs`, or goes in `specsWithoutFlow` with a reason.

A plan's design names each flow it touches and the evidence for it; [the planning guide](openspec/schemas/bench-intake/guides/planning.md#proportional-design-assessment) has the rule. Implementation may add a functional test the plan did not name, and needs no plan update for it.

### Written lines are covered

Of the lines a pull request writes in source files, at least 80 percent are run by the unit level of each file's package.
The rule is applied twice: over the whole pull request, and over each file it adds. So a pull request with 7 of 10 written lines run in one package and 10 of 10 in another is judged on 17 of 20, and a new helper that only a feature test runs does not pass.

Check [written line accounting](docs/test-obligations.md#written-lines-are-covered) for moves and exclusions.

## Which runner a package uses

Use [project ownership](tooling/test-placement/node-projects.cjs) to distinguish Vitest projects and files kept on the built-in runner. Do not run cases concurrently. Follow the [runner guide](docs/test-runners.md) for cleanup order and deadlines.

## Placement is checked

Run `pnpm lint:tests`. Static checks enforce placement and runtime guards check resources. Move tests that assemble the application, use PostgreSQL or spawn workers into the appropriate tier. See [placement](docs/test-runners.md#placement-is-checked) before making exceptions.

## Speed budgets

The **Test speed** job compares every test job's timings with the [current budgets](tooling/test-budgets/budgets.json) for cases, files and whole runs, once they have all finished. It does not block a merge: see [what to do when it fails](docs/workspace-checks.md#before-merging).
Track any slow-file exception with an issue. See [timing](docs/test-runners.md#speed-budgets) to distinguish setup from test cost, and [hang limits](docs/test-runners.md#hang-limits) for the time limits that can fail a test job.

The frontend's, contracts' and the intake server's file budgets and enforced elapsed gates allow for a slow runner, by comparing the run's own files with a reference. The feature limit per test is fixed.
**In the intake unit and component jobs, they cannot tell a slow runner from a change that slows most of those files at once**, such as every case taking 1.5 times as long. That can pass until the run reaches its gate's fixed ceiling.
The other jobs compare several groups of tests, and the one that slowed least sets the limits there.
Check the run speed factor in the Test speed report after changing something most cases run, such as a shared `beforeEach`.

## Run profiles and the test kit

Use [shared helpers](test-kit/README.md) for owned resources, cleanup and seeded tests. Run `TEST_PROFILE=deep` on the selected suite to extend local cases. Preserve seeds and replay failures using the printed command. See [profiles](docs/test-runners.md#run-profiles-and-the-test-kit).

## Contract-shaped fixtures

Build fixture data for a contract through [`@invimport/contracts/testing`](contracts/TESTING.md#builders-and-vectors) rather than by hand. Each builder checks its result against the contract and throws, naming each refused field. A step builder (`nextCapture`, `nextProcessing`) takes the events a step commits and the revisions it raises separately, as the server moves them, so a "later" fixture has a later cursor as well as a later revision. Records fixtures come from `projectRecords`.

A rule the frontend copies from the server, such as how a session continues, is a table of vectors in `@invimport/contracts/testing`. The server's own unit test runs every row through the real function, so a fixture that reads a row cannot drift from the server.

## Good tests anywhere

- **Share a helper instead of copying it.** Search the package's support modules before writing one, and move it there when a second file needs it. See the [intake-server rule and its owners](intake-server/TESTING.md#shared-test-helpers).
- **Keep a valid control next to each refusal.** A test that only checks rejections passes when everything is rejected.
- **Compute expected values independently.** Do not call the serializer, hash or arithmetic under test to produce the expected value.
- **Prove a regression test detects its regression.** Reintroduce the defect once, see the test fail, and restore the code from a copy made beforehand.
- **A skip is not a pass.** Report skipped and opt-in tests as skipped, and say what they leave unqualified.
- **Use controlled clocks, data and owned resources.** Temporary files, ports, databases and children belong to the test that made them, and it releases them. An intake-server test installs the clock the code under test reads; see [time in tests](intake-server/TESTING.md#time-in-tests).
- **Randomised sequence tests** print their seed and the event sequence on failure, so a failure replays.

## Coverage

Run `pnpm coverage` for local reports. CI combines reports from selected jobs. Only unit coverage counts towards [written lines](#written-lines-are-covered).
A failed **Coverage** job or Coveralls status does not block a merge by itself: see [how to judge one](docs/workspace-checks.md#before-merging). See [coverage collection](docs/test-runners.md#coverage) before changing reporting or selection.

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
| `pnpm lint:tests`              | The static placement and copied-helper checks, and the placement ESLint rule                                                                                                   |
| `pnpm test:formatting`         | The formatting and commit hook tests; needs the backend environment (`uv sync --project backend --locked`)                                                                     |
| `pnpm test:deployment:smoke`   | Syntax of the manual VM smoke scripts                                                                                                                                          |
| `pnpm db:intake e2e`           | Builds the UI and runs the end-to-end journeys and their fixture's teardown test against `bench-intake-test-pg`; not part of `pnpm test` ([e2e](e2e/README.md))                |

The full intake PostgreSQL and functional tiers run in CI, not locally ([AGENTS.md](AGENTS.md#testing)); locally, run only the individual files a change touches.
A change that must show the tiers run the same tests before and after compares each shard's case list at two commits. `pnpm tier:reports <sha>` fetches those reports into `.temp/tier-reports/`.
It reuses a CI run of the commit when one has every shard's report, including a run that failed a case, and waits for one still running.
Only when there is none does it start `tier-baseline.yml`, which runs both tiers at that commit. A push to `main` tests the pushed commit, so a base on `main` is usually reused.
A pull request's own run tests its merge with `main`, so a head commit is measured by a baseline run. That run uses a pushed workflow whose shard scripts the measured checkout can run, looked up on GitHub rather than from local tracking refs.
The default branch is used when it can. Otherwise a branch GitHub names for that commit is used. If none can run those scripts, the command stops before it starts a baseline.
`--workflow-ref <branch>` names the workflow to check. It has no effect when reports are reused, so try a change to the workflow with a commit that has none.
