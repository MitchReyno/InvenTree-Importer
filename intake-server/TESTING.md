# Testing the intake server

**Purpose** — Select the right intake test tier and run affected files safely.

**Include** — Placement, clock control, realistic fixtures, resource ownership and adverse cases for retained workflows.

**Exclude** — Use [common obligations](../TESTING.md) for policy and [test infrastructure](test-infrastructure.md) for runner and database details.

Use pinned tools from the root. Before running a database test read [isolation and cleanup](test-infrastructure.md#the-test-server). Use only the disposable test server. The sweep deletes stale test databases.

## Layout and scripts

Choose the kind by what the file actually needs to run. Both `src/` and `tests/` are searched recursively. A source file with logic has a unit test beside it, unless it is a `*.repository.ts` file or a route module that exports only `register…` functions; [What a change ships](../TESTING.md#what-a-change-ships) says what counts: here, only a file the `unit` project runs.

| File ending                  | Script                       | What runs                                                                                                                                                                       |
| ---------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plain `.test.ts`             | `test:unit`                  | One module or a small group in the test process, with everything else faked. Stubs, owned temporary files and its own loopback listeners are fine. It does not assemble the app |
| `.policy.test.ts`            | `test:policy`                | Source and configuration audits                                                                                                                                                 |
| `.integration.test.ts`       | `test:integration`           | Isolated PostgreSQL, or the assembled app, with no child process or worker                                                                                                      |
| `.functional.test.ts`        | `test:functional` (parallel) | A child process or worker, including a decoder started during setup                                                                                                             |
| `.functional.serial.test.ts` | `test:functional` (serial)   | Functional tests needing exclusive use of host state or timing                                                                                                                  |

From the root use `pnpm test:intake:unit` or `pnpm test:intake:policy`. The server's `test` runs both. Every kind runs on Vitest, as the `unit`, `policy`, `integration`, `functional` and `functional-serial` projects of `vitest.config.ts`.
The `vm-mounted` functional files (see the placement reasons below) are the exception: a VM smoke script also runs them inside an app image, which carries no Vitest, so they stay on Node's built-in runner (`node:test`).
The [root guide](../TESTING.md#which-runner-a-package-uses) covers what differs between the two. Run one unit or policy file from `intake-server` with `pnpm exec vitest run <file>`, or any mix of kinds through the launcher below.
Set `TEST_PROFILE=deep` on a type command to expand seeded cases within the same files. For example, `TEST_PROFILE=deep pnpm test:intake:unit` runs only unit files.

Leave full `pnpm test:intake:integration` and `pnpm test:intake:functional` runs to CI. They require the isolated database setup below.
Integration uses `test:pg`. Functional uses `test:functional`, which runs `test:functional:parallel` then, on success, `test:functional:serial`.
The serial script runs the serial files one at a time and then `test:functional:mounted`, the built-in runner on the `vm-mounted` files.
Run only individual affected files locally, with `pnpm db:intake test:files <file>...`. It starts the test server if needed and runs the named integration and functional files against it, two at a time, then any serial files one at a time.
Paths are relative to `intake-server`, for example `pnpm db:intake test:files src/header/routes.integration.test.ts`. A route test is an integration test, so run it this way: it is not in `pnpm test`.
For several database-heavy integration files, [`--beside-pg`](test-infrastructure.md#running-beside-the-server) is faster.

Use the [named-file launcher](test-infrastructure.md#named-files) for filtered runs.

Group each file under one outer `describe()` named for the module or behaviour. Import unrenamed named exports from the file's runner: `vitest`, or `node:test` in a `vm-mounted` file.
Keep hooks, helpers and cases inside the callback. Vitest has no subtests, so group cases in a nested `describe()`. Where the steps of one case share what the case set up, run each in `testStep(t, name, work)` from the test kit: the case stops at the first step that fails, and the error names it.
ESLint checks the bindings. Every test script also reports and fails any top-level case, including one registered by an imported helper.
A name filter can match any ancestor, so avoid targeting a suite when you want one case.

**A test assembles the app** when it imports `src/api/server.ts`, or a function whose name starts with `register` from a route module (`routes.ts` or `*-routes.ts`), at run time.
That makes it an integration test whether or not it uses a database. Importing a pure helper from a route module, a type-only import, and Fastify on its own do not.
The placement check reports `unit-assembles-app` for a unit or policy file that does, directly or through a support module, and ESLint refuses the import in the editor.

**A test goes where its subject is.** The subject is the module whose exported behaviour the cases call and assert on. A module used only to build an input, stand in for a dependency or compare a result is not a subject.
An area is a top-level directory of `src`; the modules directly under `src` are one more area. Apply these in order:

1. **One subject.** Put the test beside it, named for it: `sessions.service.test.ts` beside `sessions.service.ts`. When several files cover one module, each adds a behaviour after the stem: `sessions.service.cursor.test.ts`. The kind suffix comes last: `routes.integration.test.ts`.
2. **Several subjects in one area.** Put the test in the closest directory that holds them all. It keeps its own name.
3. **Subjects in several areas.** Put the test directly in `src/<area>/`, in the area of its entry point.
4. **A subject outside `src`.** Put the test directly in the `src/<area>/` it serves: a migration's in the area that owns its tables, and a script's, fixture's or support module's in the area it is for. A test of another package's code goes in that package.

Only a functional test goes under `tests/`: where rule 3 or 4 applies, put it in `tests/<area>/` and list it in the register. The placement check reports any other kind there as `belongs-in-src`.

A test that drives one area's routes through the HTTP server has that area's route module as its subject, and sits beside `routes.ts`.

**The register**, `tests/placement.json`, has one entry for every test file under `tests/`: its `file`, a `reason`, and `why` in one line a reviewer can check against the file.

| Reason        | Also gives                                                                 | Meaning                                                                               |
| ------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `cross-area`  | `areas`: two or more, each a directory of `src` or `.`                     | The cases assert on modules in several areas                                          |
| `outside-src` | `subject`: a path from the repository root, not under `intake-server/src/` | What is tested is not server source                                                   |
| `vm-mounted`  | Nothing                                                                    | A VM smoke script names the file. The image mounts `tests/agents/`, so it stays there |

The placement check reports a test under `tests/` with no entry (`unlisted-tests-file`), an entry with no file (`stale-placement-entry`), an entry whose reason, areas or subject do not hold (`invalid-placement-entry`), and a `vm-mounted` entry no smoke script names (`unmounted-vm-entry`).
It cannot judge whether a reason is true; review does. Adding a functional test under `tests/` means adding its line.

Unit and policy tests may write and open SQLite under the OS temporary directory, start loopback TCP servers and temporary Unix sockets, and connect to their own listeners.
They may look up localhost and import a database driver to stub it. They cannot start processes or workers, reach another service, write outside temporary storage or assemble the app.
Integration tests may also write to locations they own. A functional file running a case must start a process or worker.
Files whose cases all skip are exempt. The guard applies to every kind's script and refuses intake allowance directives.

Import helpers and fixtures via `#test/support/` and `#test/fixtures/`. A media integration or functional test that needs an isolated database, a blob store and a capture binding starts from `mediaWorld` (`tests/support/media-world.ts`).
The caller ends pools it opened on a role, then `close()` drops those roles, the database and the directory. Support modules and VM smoke files keep relative imports for mounted checkouts.
Worker programs stay in `tests/support/workers/`. Opt-in checks stay in `tests/qualification/` without a test suffix.

Shared helpers that are not particular to this server come from [`@invimport/test-kit`](../test-kit/README.md): `sha256Hex`, `deferred`, `freePort`, `until`, `ownedResources` and the fake pool. The seeded harnesses (turn errors, child lifecycle, the child differential, raw-output redaction and storage, the synthetic lead and continuation) read their counts from the [run profile](../TESTING.md#run-profiles-and-the-test-kit). Outside CI the profile is `quick`: about a tenth of CI's counts, at least 5 but never more than CI's, so a harness CI runs fewer than 5 times runs its CI count. Set `TEST_PROFILE=ci` to run CI's. The synthetic lead's sequence runs as one top-level test per variant and chunk of 25 seeds, so each chunk has the runner's 60 s deadline to itself.

### Shared test helpers

**Each helper has one definition.** Before writing one, search `tests/support/` for the route, table or service it would use, not only its name. Import what you find, or widen it to take your fixture.

- **Never copy a helper**, even a short one or when splitting a test file. When a second file needs it, move it to the support module that owns its subject.
- **One name, one job.** Do not export a name another support module exports. If yours differs, name the difference: `processingOf` reads Processing, `snapshotOf` reads Capture.
  Some older exports still share a name but not a job, such as `observe`, and are listed in [#1555](https://github.com/MitchReyno/InvenTree-Importer/issues/1555). Check which module you import from.
- **A name clash is a reason to share or rename**, never to split a suite or keep a private copy.
- **Keep Vitest out of a module a `vm-mounted` test loads**, even indirectly: that image has none. Assert with `node:assert/strict`.

| For                                                             | Use                                |
| --------------------------------------------------------------- | ---------------------------------- |
| Reading, editing, observing, preparing or approving over HTTP   | `batch-routes.ts`                  |
| A session's turn, sealed input, MCP client or tool call         | `stage-sessions.ts`                |
| The session tools called in process, and what a stage publishes | `stage-outputs.ts`                 |
| The one photo of a batch, and its removal                       | `batch-photo.ts`                   |
| The Processing fixture; a formed batch, and both their types    | `processing.ts`; `lot-pipeline.ts` |
| The Review fixture and its type                                 | `manual.ts`                        |
| Part numbers and labels several fakes agree on                  | `known-parts.ts`                   |

`pnpm lint:tests` refuses a body that two files hold. Share the helper; never add it to `copied-helpers.json`, the list of older copies. Reviewers catch what the check misses: short, reworded and method copies.

### Time in tests

Code reads the process-wide `clock` (see the [code guidelines](CODE_GUIDELINES.md#time)), and no clock is installed until a test file installs one. A test that reaches a read without one fails with `clock_not_installed`. Install through `tests/support/clocks.ts`, never with `installClock`:

- **`useSystemClock()`**, called once below a file's imports, installs the real clock for that file. Each member reads its global when called, so fake timers (`vi.useFakeTimers`, or `t.mock.timers` in a `vm-mounted` file), or a mock of `Date.now` or `performance.now`, still control what the code reads.
  A file whose tests leave time alone uses this.
- **`useFastClock(speed, options?)`** installs a `fastClock` for the rest of the process. Used by test-only worker preloads so a spawned worker runs accelerated monotonic time and timers without modifying production clock installation.
- **`useClock(t, clock)`** installs `clock` until the test ends, then puts back the clock from before the test. Call it again in the same test to change the clock between steps.
- **`withClock(clock, work)`** installs `clock` for one awaited call. Use it where one step of a test runs at another time.

To accelerate a spawned worker process without adding a test mode to `src/time/install.ts`, pass `--import tsx --import <resolved tests/support/workers/fast-clock-preload.ts>` and set `INTAKE_TEST_FAST_CLOCK_SPEED=<speed>` in the child's environment.
The preload uses `node:module` `registerHooks` to intercept the resolved clock-install module URL before application imports load and invoke `useFastClock(speed, { scaleWall: false })`, so monotonic deadlines and clock timers run faster while wall timestamps stay aligned with PostgreSQL and the parent test process.
Keep cases that compare a real-time external timeout (such as DBOS's 10 s shutdown wait) against an application cutoff on `systemClock` without the preload.

The helpers nest: each puts back the clock from before it, and ending an outer one ends those started inside it. `src/time/clocks.test.ts` checks that rule over seeded random sequences of `useClock`, `withClock` (returning and throwing) and nested cleanup scopes, with each seed's end checked by the last cleanup the seed registers.

The clocks to install:

- **`manualClock()`** moves only when the test calls it: `advance` moves time and runs due timers, `stepNow` moves monotonic and wall readings without running due timers (modelling an event-loop stall where a deadline passes before its timer callback runs), and `stepWall` moves wall readings alone, as a clock change does.
  Prefer it in new tests.
- **`fastClock(speed, dropAfterMs?, { scaleWall })`** runs real time faster for a process under test. Pass `{ scaleWall: false }` to scale monotonic readings and timers while keeping wall readings aligned with real time across processes.
- **`capturedClock()`** stays on real time after a later mock.
- **`{ ...systemClock, wallNow: () => later }`** fakes one reading and leaves the others real.

Each test file runs in its own process, so a file's clock reaches no other file. Within a file the clock is shared: tests that install different clocks must not run concurrently, and work left running after a test ends reads the next clock.
A manual clock fires timers set through `clock.after` (including `sleep`, `every` and `timeoutSignal`), and does not fire platform timers, such as the native `setTimeout` a `realTimeTimers` entry keeps or one a dependency schedules; a test that must control those fakes them with `vi.useFakeTimers`, or `t.mock.timers` in a `vm-mounted` file.
The Match sweep's schedule is the only code that takes a `Clock` argument (`SweepOptions.clock`); a test that speeds the schedule passes `fastClock` there and leaves the installed clock real.
Give a value's producer and its readers the same clock.

## Which files owe an integration or functional test

The root guide's [trigger table](../TESTING.md#where-an-integration-or-functional-test-is-required) is the rule, and `pnpm test:obligations` checks it. In this package:

- A file that runs SQL owes an integration test: a `*.repository.ts` file, a file that calls `.query(`, and a file that imports `queryDatabase`, `executeDatabaseQuery`, `transaction` or a helper the register lists from `src/db/`. A service that takes a client and only calls repository functions does not; the repository does. A repository owes no unit test.
- A route module (`routes.ts`, `*-routes.ts`) owes an integration test that assembles the app. A file that imports the workflow SDK at run time owes an integration test.
- A file that imports `node:child_process` or `node:worker_threads` at run time owes a functional test.
- A process's main file (`main.ts`, `*-main.ts`) is an entry point once it is listed in `tooling/test-obligations/register.json` with the functional test that starts it by path. It then owes nothing else.

Put the test beside the file and name it for it, or add a `tested-by` entry naming the test that reaches it. A file with neither today is on the gap list; a change that writes ten or more lines in it adds the test.

A protocol client, filesystem behaviour and timers are not triggers. Test them in a unit test with the real thing: a loopback listener, temporary files and the installed clock.

## Distinct test tiers

CI owns full integration and functional tiers. See [timeouts and execution](test-infrastructure.md#distinct-test-tiers) before changing sharding or VM smoke tests.

### The test server

Run selected files only. Check [database selection and sweep exclusions](test-infrastructure.md#the-test-server) before using a direct runner.

### Which decoder a test uses

In integration tests use SQL seeding, `installInProcessDispatcher()` or `fakeImageOperations()`. For functional setup use the host child; for isolation, limits or dispatch exercise the container. Read [decoder prerequisites](test-infrastructure.md#which-decoder-a-test-uses) first.

### The fake's InvenTree 1.5.0 behaviour

Before simulating inventory responses, follow [fixture semantics and fault injection](tests/fixtures/README.md).

## Cases that discriminate between plausible implementations

- Exercise actual HTTP bytes for parsing and output serialization, not only `validate()` on an already-parsed object. Equal duplicate values, decoded/escaped duplicate keys, invalid UTF-8, oversized and over-deep bodies catch parser mistakes hidden by `JSON.parse` or injection-only tests.
  Keep nearby valid controls so rejecting everything cannot pass. Output validation must fail closed on extra private fields rather than silently strip them.
- Use distinct actor/target/context/observation IDs, differing digests and revisions above JavaScript's safe integer range.
  Wrong-model Part/location references and nested extra properties must fail. Test missing versus explicit clear versus inherit, duplicate selected IDs and contradictory worker discriminants.
  Boundary quantity controls include `0.000001`, `9999999999999.999999`, excess precision, zero and exponents; strings must survive HTTP and PG unchanged.
  Do not compute expected values by calling the serializer or arithmetic being tested.
- Retain independent exact expected UTF-8 hex/SHA-256 vectors, including asymmetric Unicode and ordered arrays. Check both bytes and digest after PG round-trip; JSONB or a recomputed hash alone is not original-byte authority.
  Sort schema-defined sets deliberately, never human text/ordered arrays indiscriminately.
- Test the repository's public transaction seam against real PG, including a domain row and dedup result committing/rolling back together, concurrent identical requests and changed-payload conflicts after restart/reconnection where implemented.
  A callback counter alone is not durable idempotency evidence. SQL fixtures for future composite/cyclic ownership must be labeled representative, not implemented catalogue tables.
- Verify lock ordering through a competing transaction and PG's lock timeout/error code, not an arbitrary sleep followed by a boolean.
  Verify rollback restores the stream head and event count. Retain transaction-boundary and privilege assertions, not private helper call order or generated SQL spelling.
- For protected-target refusal, assert both zero injected transport invocations and zero hits on a controlled endpoint configured as protected.
  Separately assert independent actual method/path/body and exact counts on an allowed disposable endpoint. Redirects must not reach their controlled sink.
  Never substitute the protected real URL, even to prove a guard works.
- Process tests must observe a durable checkpoint before killing, reap the child before recovery, and check retained workflow identity/full inputs and actual executing-handler version.
  Bound polling and clean up owned children in `finally`. An observed scheduler restart is not proof of physical writer ownership, lost remote ACK recovery, cross-host exclusion or all future interleavings.
  Test physical ownership and recovery at the actual apply seam.
- A test that starts a worker or other user of its fixture's database registers both with `ownedResources` (`@invimport/test-kit/owned`), which releases them in reverse order.
  Cleanup registered through `testCleanup` runs in registration order, so a fixture disposed by its own hook drops its database while a worker started after it may still be connected.
  A session turn, or any task using the fixture's pools, starts through `ownedTask(own, (signal) => …)`, so a test that fails or times out while the turn runs aborts and joins it before the fixture goes.
  Older files that start turns directly are tracked in #726.

Use distinct IDs to expose accidental joins, race stale revisions against confirmed commits and verify selected-only effects after interruption. A post-hint snapshot must come from a new read. Prove rollback and replay against durable state.
