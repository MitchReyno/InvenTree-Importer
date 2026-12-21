# Design assessment

## Context and grounding

This change spans every TypeScript test tier and CI. It moves about 600 files, adds two dev dependencies and a test-kit package, and changes no product code. The proposal's evidence section has the measurements; this design covers the decisions.

Repository facts the design relies on:

- **intake-server** runs `node:test` through `tsx` (Node 24.22.2). Each tier is a package script over a directory glob: `test`, `test:pg`, `test:process:parallel` and `test:process:serial`.
  - CI calls those scripts by name (`.github/workflows/intake-database.yml`, matrix `tier.script`). Sharding (`INTAKE_TEST_SHARD`) and JUnit (`INTAKE_TEST_JUNIT`) are script arguments.
  - Tests import source through `#/` and support relatively. Fixture files are resolved through `import.meta.url` (51 uses).
  - `tests/support/global-setup.ts` runs before `test:pg` and `test:process:parallel`.
  - `scripts/run-media-pg.cjs` names individual PG and process files.
- **frontend** uses Vitest 5.0.5 with one jsdom configuration (`vite.config.ts`, `test: { environment: 'jsdom', setupFiles: ['./src/test-setup.ts'] }`).
  - It has 205 `*.test.tsx` and 57 `*.test.ts` files; 9 of the `.ts` files touch the DOM.
  - Vitest's default include also picks up `scripts/*.test.mjs`.
- **contracts** runs `node --max-opt=1 --import tsx --test tests/*.test.ts`. **media-decoder** runs `tsx --test tests/*.test.ts`.
- **ESLint** (`eslint.config.mjs`) lints `src` in every package plus tooling; it does not lint test directories today.
- **CI** (`ci.yml`) selects the `test`, `intake-database` and `lint` jobs with `.github/scripts/ci_paths.py`.
  - The Test jobs typecheck and run the fast tests.
  - `lint.yml`'s `typecheck` job does the same checks only for static-only changes, where the Test jobs are skipped. It also runs three policy tests (`event-kinds`, `session-failures`, `capture-boundaries`).
- **The intake server** serves the built UI from `FRONTEND_ASSETS` (`src/main.ts:289`, `src/api/frontend-assets.ts`).
- **knip** (`knip.json`) declares test entries per package. intake-server and media-decoder use recursive `tests/**/*.ts` entries. contracts uses `tests/*.ts`, which misses nested files, so PR-B makes it recursive. Each new workspace is registered in one PR: `pnpm-workspace.yaml`, the lockfile and its knip entry, for `test-kit` in PR-D and for `e2e` in PR-H, with `lint:unused` passing in both.

## Goals and constraints

- **Goals:**
  - A test's kind is visible from its path and enforced by lint.
  - A unit run for the inner loop that finishes in seconds.
  - CI keeps at least today's coverage and seed counts.
  - One shared kit for sequence tests, builders and common helpers.
  - A thin end-to-end layer.
- **Constraints:**
  - No assertion is weakened or removed. The move PRs change paths and imports only.
  - CI job names stay the same, so branch protection is unaffected.
  - Active changes keep landing tests during the migration.
  - The full PostgreSQL and process tiers run in CI, not locally (`AGENTS.md`, Testing).

## Decisions and alternatives

### One taxonomy: kind by what is real, environment as a tag

A test's **kind** says how much of the system it makes real. Its **environment** says what it needs to run. The two are separate, because today's directories conflate them.

| Kind                                     | What is real                                                                                 | What may be faked                                     | Typical size            | Example before the move                                                  |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------ |
| Unit                                     | One module or function, in memory; may read fixture files and the package's own shipped data | Everything it calls that does I/O                     | Milliseconds            | `tests/projection-gate.test.ts` (a fake pool)                            |
| Component (frontend)                     | One component or a small tree, rendered in jsdom                                             | API clients, through injection                        | Tens of ms              | `components/ui/Dialog.test.tsx`                                          |
| Integration                              | One real seam: PostgreSQL, the filesystem, a loopback socket, a child process, Docker        | The other side of the seam, if it is external         | Up to seconds           | `pg/` repository tests; `agent-child.test.ts`                            |
| Functional (server) / feature (frontend) | A public entry point: the HTTP app, a worker's `main`, a rendered page with its providers    | Only external edges: inventory, providers, VM         | Seconds                 | `pg/` route tests through `manualFixture().http`; `App.feature.test.tsx` |
| System                                   | Several real processes: workers, supervisors, DBOS recovery, VM smoke                        | Only what qualification forbids                       | Seconds to minutes      | `process/`                                                               |
| End-to-end                               | Built UI in a real browser against a running intake server and PostgreSQL                    | Inventory (owned fake); agent work is seeded, not run | Seconds per journey     | None yet                                                                 |
| Policy                                   | Source, configuration or generated artifacts read as data                                    | –                                                     | Milliseconds            | `event-kinds.test.ts`, `theme/theme.policy.test.ts`                      |
| Contract                                 | A contract schema, its generated artifacts and its validators                                | –                                                     | Milliseconds to seconds | `contracts/tests`                                                        |

The rule for choosing a kind is: **test a rule at the lowest kind that can observe it.** Then add one test at the boundary where the rule's wiring could break. For example, the continuation decision is a unit test; one functional test shows a stopped session's page gets it. Every seam that production crosses (a socket, a process boundary, a SQL statement) has at least one integration test with the real seam. Many of the missing real-boundary issues (#468, #509, #524, #537) are gaps in that rule.

Two tags cut across kinds:

- **deep:** a test or seed profile too slow for the inner loop. It runs in PR CI when its package is selected, and nightly at higher counts.
- **opt-in:** VM and real-inventory qualification. It is skipped unless its environment variable is set, as today.

Rejected:

- **Environment-first directories with a kind suffix** (`pg/foo.functional.test.ts`). CI globs stay simpler, but the kind becomes a naming convention that nothing checks.
- **Test-runner tags.** `node:test` has no tag filter, only name patterns. Vitest has `--project` but no tags for `node:test` packages.

### intake-server layout: kind, then tier, then source area

A file's kind and the CI tier it runs in are separate facts:

- **Kind** says how much is real.
- **Tier** says which runner configuration the file needs: timeout, global setup, concurrency, sharding, JUnit, and serial or parallel.

Today's directories are the tiers. The path keeps both:

```
intake-server/tests/
  <kind>/<tier>/<area>/...
    kind: unit | integration | functional | system | policy
    tier: local | pg | process | serial
  qualification/                  unchanged: opt-in measurement scripts
  support/  fixtures/             unchanged
```

**The move keeps every file in its current tier.** The tier segment is copied from the file's current directory:

| Current directory       | Tier      |
| ----------------------- | --------- |
| `tests/`                | `local`   |
| `tests/pg/`             | `pg`      |
| `tests/process/`        | `process` |
| `tests/process/serial/` | `serial`  |

Only the kind is decided anew. For example:

- `pg/capture-process.test.ts` becomes `functional/pg/capture/`: it needs a database and drives `src/main.ts`, and it stays in the four-shard PG tier.
- A fast-tier file that starts child processes becomes `integration/local/...` and stays in the fast tier.
- Unit and policy files exist only in `local`; the placement check enforces that.

A file whose tier itself looks wrong is recorded in the classification's notes and moved between tiers only in a later, reviewed change, not in the move PR.

- **Areas** are the top-level `src` directories: `agents`, `capture`, `processing`, `media`, `live`, `inventory`, `review`, `operations`, `db`, `http` and so on.
  - A unit test is named after the module it covers. `src/agents/session/continuation.ts` is covered by `tests/unit/local/agents/session-continuation.test.ts`, so its tests can be found from the source path.
  - Integration, functional and system tests are named after the seam or feature, under the owning area.

- **Scripts.** Node 24's test runner expands the globs itself. The globs are quoted, so the shell does not expand them, and end in `*.test.ts`: a pattern ending in `/**` also matches directories on Node 24.22.2. A tooling test runs each script's exact arguments against a fixture tier holding a directly nested test, a deeper test and a non-test file, and asserts the collected file list. Each script keeps today's runner arguments unchanged: the fast tier's 60 s timeout; `test:pg`'s global setup, concurrency, shard and JUnit arguments; the same for `test:process:parallel`; and `test:process:serial` unsharded, at concurrency 1, without global setup, and only after the parallel files pass.

  | Script                  | Files                                                         |
  | ----------------------- | ------------------------------------------------------------- |
  | `test:unit`             | `'tests/unit/**/*.test.ts'` and `'tests/policy/**/*.test.ts'` |
  | `test`                  | `'tests/*/local/**/*.test.ts'` (same membership as today)     |
  | `test:pg`               | `'tests/*/pg/**/*.test.ts'`                                   |
  | `test:process:parallel` | `'tests/*/process/**/*.test.ts'`                              |
  | `test:process:serial`   | `'tests/*/serial/**/*.test.ts'`                               |

- **CI** keeps calling the same script names with the same shard arguments. The verification compares aggregate results per tier, summed across shards, because a file's shard can change when paths change.

- **Baselines for the database tiers.** A docs-only commit on `main` runs no database shards, and shard reports expire after 14 days. So PR-A adds `tier-baseline.yml`:
  - It is a `workflow_dispatch` workflow with a `sha` input.
  - It calls the existing `intake-database.yml` with the same shard matrix.
  - That reusable workflow gains an optional `ref` input, which every checkout in it uses. Without the input, every checkout uses the triggering ref, as today. Each shard records the SHA it actually tested in its report artifact.
  - It uploads all seven JUnit reports (four PG, two parallel process, one serial process).
  - It also has a `pull_request` trigger filtered to its own file and `intake-database.yml`, so PR-A proves it before merge: a dispatch-only workflow cannot run until it is on `main`. The first manual dispatch is made after PR-A merges and before PR-B starts.
  - On PR-A, that trigger passes `github.event.pull_request.base.sha` as the `ref`, so its seven reports are PR-A's exact-base baseline, and each must name that SHA. PR-A's own head is measured by its ordinary PR CI.
  - PR-B dispatches it for its exact base and compares only when all seven reports exist and each names that SHA. The full tiers stay off local machines.

- **`run-media-pg.cjs`:** its named files point at the new paths. Its `all-pg` and `all-process` commands discover files recursively under `*/pg/` and `*/process/`, and keep running serial files last.

The same rule applies to `contracts` and `media-decoder`. Each has only the `local` tier and no area folders.

- **contracts:** `tests/contract/local/`, `tests/unit/local/`, `tests/policy/local/` and `tests/integration/local/`. The last holds the client tests that bind real loopback HTTP listeners: `client.test.ts`, `client-effects.test.ts`, `client-media.test.ts` and `client-processing.test.ts`. They stay in the normal contracts command, keeping their real wire coverage. `test:unit` leaves them out.
- **media-decoder:** `tests/unit/local/`, `tests/integration/local/` and `tests/functional/local/`, the last for the test of its own entry point.

Rejected:

- **Environment first** (`tests/pg/functional/...`): it keeps the kind second-class.
- **Moving files between tiers during the move:** it changes what each CI tier runs in a PR meant to change nothing.
- **A flat kind directory without areas:** it leaves the 30-file spread of `capture/repository.ts` tests unfindable.

### frontend: Vitest projects by kind, tests stay next to their code

Tests stay colocated, because the frontend guidelines and existing structure put a component's tests next to it. The kind comes from the file name, and each file belongs to exactly one project. The projects are inline entries with `extends: true`, so they keep the Vite aliases, plugins and transforms in `vite.config.ts`.

| Project     | Include                     | Exclude                             | Environment | Setup                                               |
| ----------- | --------------------------- | ----------------------------------- | ----------- | --------------------------------------------------- |
| `unit`      | `src/**/*.test.ts`          | `*.dom.test.ts`, `*.policy.test.ts` | `node`      | the placement guard                                 |
| `unit-dom`  | `src/**/*.dom.test.ts`      | –                                   | `jsdom`     | `src/test-setup.ts` and the placement guard         |
| `component` | `src/**/*.test.tsx`         | `*.feature.test.tsx`                | `jsdom`     | `src/test-setup.ts`                                 |
| `feature`   | `src/**/*.feature.test.tsx` | –                                   | `jsdom`     | `src/test-setup.ts`                                 |
| `policy`    | `src/**/*.policy.test.ts`   | –                                   | `node`      | the placement guard                                 |
| `scripts`   | `scripts/**/*.test.mjs`     | –                                   | `node`      | none; before PR-A these ran under jsdom by accident |

- **The kind follows behaviour, not the file extension.**
  - A unit test of a hook or a DOM helper that needs a document but renders no component is `*.dom.test.ts`: still a unit test, run in jsdom.
  - The 10 `.test.ts` files that touch the DOM are reviewed one by one. Each becomes `*.dom.test.ts`, or `.test.tsx` if it renders a component. The theme tests (`theme.test.ts`, `masthead-style.test.ts`, `masthead-motion.test.ts`) are among them: `theme` and `masthead-style` use `renderHook` and `document`, even where they run `index.html`'s inline script, and `masthead-motion` passes a `document.createElement` root to its controller. They become `*.dom.test.ts`, not policy tests. Only checks that read text and nothing else are split out as `*.policy.test.ts`, and the split compares case names and outcomes. `theme` and `masthead-motion` each have one such case.
  - Before task 3 renamed them, task 1 listed them explicitly in `unit-dom` and excluded them from `unit`. The feature files got the same treatment: until task 3 added the suffix, task 1 listed them explicitly in `feature` and excluded them from `component`, so `unit-dom` and `feature` had files in PR-A. `policy` was declared empty until task 3 added its first files.
  - Each per-project timing step first checks collection. A project declared empty is skipped with a note; a project that unexpectedly collects nothing fails the step.
- **Commands:** `pnpm --filter @invimport/frontend test:unit` runs `unit`, `unit-dom` and `policy`. `test` runs every project.
- **Each file runs once.** A permanent CI check, `tooling/test-placement/vitest-collection.cjs`, runs `vitest list --filesOnly --json` once and groups the collected files by project. It compares them with the **current checkout's** test files: every test file is collected by exactly one project, and no project collects a file outside that inventory.
  - The one-time migration comparisons are separate checks:
    - task 1 compares with the base commit's list;
    - task 3 compares with the base list through its old-to-new path map;
    - task 7 compares its splits through a split map.
  - So later additions and splits pass the permanent gate.
- **Restoration:** every project runs through the custom runner `frontend/scripts/vitest-runner.mjs`, which restores spies, stubbed globals and stubbed environment variables before each test and after its teardown, as [`frontend/TESTING.md`](../../../../frontend/TESTING.md#rules) describes. It replaced the planned `restoreMocks`, `unstubGlobals` and `unstubEnvs` options, which would undo a stub an `aroundEach` hook sets before the test runs. The three files that left stubs in place were fixed in PR-A.

### Placement is enforced at runtime for unit and policy tests, and statically for tiers

Three review rounds (1, 7 and 8) found tests reaching I/O through one more layer each time: a support wrapper, then an application class (`BlobStore`), then a returned method whose default transport is real HTTP (`inventory/read-target.ts:48–60`). No static analysis can follow every wrapper, closure or returned function. So placement is decided where the effect happens, not where it is imported.

**1. A runtime guard, the authority for unit and policy tests.** `tooling/test-placement/guard.mjs` is a preload: `--import` for `node:test`, and a `setupFiles` entry for Vitest's `unit`, `unit-dom` and `policy` projects.

- **Activation.** It activates only when the running test file is under `tests/unit/` or `tests/policy/`, or is a frontend `*.test.ts`, `*.dom.test.ts` or `*.policy.test.ts` file. So one package script can run unit and integration files together.
- **Wiring.** The preload is on every Node entry point that can collect a guarded file, not only `test:unit`:

  - the mixed `test` scripts of intake-server, contracts and media-decoder, which the required CI jobs call;
  - their `test:unit` and `test:policy` scripts;
  - every Vitest project config that includes unit, DOM-unit or policy files.

  Qualification is split by what exists in each PR:

  - **PR-A,** before the moves, has no guarded path that a real command collects. Its tooling test therefore builds a disposable package fixture with the new layout (`tests/unit/`, `tests/integration/local/`). It runs that fixture with the same runner arguments and preload as the real scripts.
  - **PR-B and PR-C** run the same controls through the actual package commands, once guarded paths exist.
  - Each negative control must be collected and fail with the guard's diagnostic; the permitted integration control must pass.
- **What it blocks.** It replaces the Node built-ins that start effects, then calls `module.syncBuiltinESMExports()` so ES module imports see the replacements as well:
  - `child_process` (every spawn, exec and fork form, sync included);
  - `worker_threads.Worker`;
  - socket connect and listen in `net`, which also covers `http`, `https`, `http2` and `pg`;
  - `dgram.createSocket`;
  - every filesystem write form (callback, sync and promise): writes, appends, `mkdir`, `mkdtemp`, `rm`, `rename`, `copyFile`, `symlink`, `truncate` and `open` with a write flag.
- **Failures.** A blocked call records the violation first, then throws `test_placement_guard: <capability> in <file>`.
  - Throwing alone is not enough: application code can catch the error and carry on. For example, `header/connection.ts:53–87` turns a failed probe into `unavailable`, which a test might expect.
  - So the file also fails at a boundary the runner owns, whatever the code under test did with the error:
    - **`node:test`:** the guard reports every recorded violation on stderr and sets `process.exitCode = 1` at exit, which fails the file's subprocess.
    - **Vitest:** the guard's `afterEach` and `afterAll` hooks fail the test and the file when any violation was recorded.
  - The file fails wherever the call came from: directly, through support code, through the kit or through `src`.
- **Reads stay allowed,** so unit tests read fixtures and policy tests read source.
- **Exceptions.** A file may name an exception in a `test-placement-allow: <capability> <reason>` header comment. Because tools act on it, `.github/scripts/comment_changes.py` adds it to `SCRIPT_PRAGMA`, so a change to that comment alone still selects the test jobs. Path-selection tests cover adding and removing one. The guard reads it at activation, and the placement check lists every exception, so review sees each one.
- **Real waits** cannot be blocked without breaking the runners' own timers. They show up instead as time, which the unit budgets and the elapsed-time gates measure. Fake timers (`t.mock.timers`, Vitest's) are the rule, stated in the root `TESTING.md`.

**2. A static check, for tiers and fast feedback.** `tooling/test-placement/check.cjs` keeps a capability map of support code: `tests/support/` and `tests/fixtures/` in each package, `frontend/src/test/`, and the `test-kit` workspace through its separate exports. It ignores type-only imports. It enforces what the guard does not:

| Location              | Rule                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| any test              | sits in an approved location and name for its package                                                                                                |
| `*/local/`            | reaches no `db` support (`isolatedDatabase` and the modules that call it)                                                                            |
| `*/pg/`               | reaches `db` support                                                                                                                                 |
| unit and policy files | import no support module tagged `db`, `process`, `network` or `fs-write`. This catches a misplaced file before its first run, but the guard decides. |
| frontend `*.test.ts`  | contains no JSX                                                                                                                                      |

`support/lot-pipeline.ts` is tagged `db` because `formedBatch()` reaches PostgreSQL through `database.ts`. `support/capture-process.ts` is tagged `db` and `process`. The check runs in `pnpm lint` and the CI lint job.

**ESLint** flags direct runtime imports of `node:child_process`, `pg` and `@dbos-inc/dbos-sdk` in unit and policy files, using `@typescript-eslint/no-restricted-imports` with `allowTypeImports: true`, so editors show the error immediately.

**Tests.** `tooling/tests/test-placement.test.mjs` covers the guard and the check with cases cut from real files:

- **Must fail under the guard:**
  - a unit file calling the real `BlobStore` (`fs-write` through `src`);
  - a unit file calling `configureReadTarget(...).probeWith` with its default transport (`network` through a returned method);
  - a unit file that passes the real probe through `probeResult` and asserts `unavailable`: the application catches the guard's error, and the file must still fail;
  - `synthetic-lead.test.ts`'s checkpoint writes (`fs-write`);
  - `owned-resources.test.ts`'s real-child cases (`process`).
- **Must pass under the guard:**
  - the probe with a fake transport injected through `inventoryTransport`'s injection seam, or through an explicit module mock, since `probeWith` itself hardcodes the default transport (`read-target.ts:56–60`);
  - the fake-pool unit test with a type-only `pg` import;
  - a policy test that reads source.
- **Static-check cases:**
  - a `local` file importing `support/lot-pipeline.ts` must fail;
  - a `pg` file with no `db` support must fail;
  - a valid control for each location.
- **Guard activation:** the guard is inactive for an `integration/local` file run by the same command.

Rejected:

- **Declared effect summaries for `src` exports**, tried in round 7: a completeness rule over modules that use effects directly still misses wrappers and returned methods (round 8). The guard sees the effect itself.
- **Node's permission model** (`--permission`): Node 24.22.2 has no network permission, `tsx` writes its own cache, and the permission set is per process, not per test file.
- **ESLint rules alone, or a custom plugin:** both see imports, not effects.

### Speed budgets and run profiles

**Budgets** are set from measurement, not guessed:

- The first PR adds `tooling/test-budgets/report.cjs`. It puts each kind's spread, its budget and the slowest files on the job summary, and keeps every file's and test's time in a `test-speed-*` artifact for each job, the PostgreSQL and process tiers included.
  - **Vitest:** the JSON report's per-file `startTime` and `endTime` span from the first test case's start to the last case's end, in the locked Vitest 5.0.5. They exclude import, collection and setup time. The per-file budget is therefore defined as test execution time, as for `node:test`.
  - **Collection and setup** are covered by a separate elapsed-time gate per Vitest run, timed from start to finish in CI. `unit`, `unit-dom`, `policy` and `scripts` each run alone; `component` and `feature` share one run, since apart they lose the overlap that keeps the job near its old length. A project declared empty would be skipped with a note; since task 3, none is.
  - The report's tests include a slow-setup control: a file whose import is slow but whose cases are fast passes its per-file budget but fails its project's elapsed gate.
  - **`node:test`:** JUnit times individual cases only, so a file's import and startup cost is invisible there (`.github/scripts/shard_report.py` sums case times). Per-file budgets for `node:test` are therefore defined as summed case time.
  - **Elapsed time:** a separate gate times the whole `test:unit` run, start to finish, in each `node:test` package, and each Vitest project as above. Import or startup cost spread across files shows up there.
- The first PR records the CI measurements for every tier on one runner image.
- Budgets are then set at twice the measured 95th percentile per kind. From the move PRs onward, unit and component files over budget fail CI.
- From task 7 onward, feature tests are also held to a fixed budget in seconds per test. It is set from task 1's measurement and written in `frontend/TESTING.md`, independent of each test's own timeout, because Vitest's JSON report gives durations but not effective timeouts. The report fails a feature test over budget even when Vitest passed it.
- Other kinds report only, because their duration depends on the machine and on shared services.
- The frontend's file budgets scale with the run's speed: the median of its files over 50 ms against a reference run's, never below 1, and only with at least 20 such files. PR-C found that CI runners differ by about 1.5× across every file, which a fixed budget cannot absorb. The `node:test` packages keep fixed budgets: their reports mix unit timings with integration and functional ones, which must not loosen the unit budget. Elapsed gates stay fixed, so a slowdown across the unit, unit-dom and policy runs still fails its gate. A slowdown across every component file is not caught, because the component-and-feature gate reports only (#689).
- Known exceptions sit in `tooling/test-budgets/allow.json`, each with an issue number, so slow tests are visible instead of silent.

**Run profiles.** Sequence and property tests read counts from the kit, keyed by test and profile:

| Profile | When                                                             | Counts                                                                       |
| ------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `quick` | Local default                                                    | About a tenth of `ci`, at least a handful of seeds                           |
| `ci`    | `test.yml`'s Frontend and Intake jobs, and `intake-database.yml` | Exactly today's counts, per test and per loop: seeds, steps, cases and modes |
| `deep`  | `deep.yml`, nightly and on demand                                | Ten times `ci`, with an explicit time budget per job                         |

- **Selection.**
  - `TEST_PROFILE` selects the profile.
  - When it is unset, the profile is `ci` if `CI` is set and `quick` otherwise.
  - An unknown value fails the run.
  - `TEST_PROFILE=ci` is also set explicitly in `test.yml`'s Frontend and Intake contracts and HTTP jobs and in every `intake-database.yml` shard. `deep.yml` sets `TEST_PROFILE=deep`.
- **Pinned counts.** The `ci` counts are written as a table in the kit, one row per harness, copied from task 1's baseline. They are not derived from a formula.
- **Logged counts.** Each harness logs the tuples it actually executed: a stable variant ID, seed and step count. The variant ID names every input that changes the generated scenario, so the synthetic lead's `[6, false]` and `[6, true]` (`labelOnly`, `SEQUENCE_VARIANTS` in `synthetic-lead-sequence.test.ts`) are different variants. Task 4 compares the executed tuples from a CI run with the baseline's tuples for every harness, not only totals or test names.
- **Explicit seed overrides still win.** `SEQUENCE_SEED` replays one seed and no longer overrides the count (the quirk at `synthetic-lead.test.ts:5118`).
- **The legacy corpus stays in required CI.**
  - A seed only means something with the generator that consumed it. So porting a harness to fast-check reuses no seed numbers.
  - The old generator and its seed loops keep running in the `ci` profile; for `raw-output-property.test.ts` that is all five loops (four of 400 seeds, one of 8,000).
  - fast-check runs alongside, additively.
  - The legacy corpus is removed only by a later, separately reviewed change, which shows that the replacement finds the same recorded defects and mutations. A nightly pass alone is never enough.
- **#484.** The synthetic lead's sequence test today runs every mode and seed inside one test with the fast tier's 60 s timeout.
  - It becomes one **top-level** test per variant and chunk of seeds, so each chunk gets its own 60 s deadline. Subtests under one parent would still share the parent's deadline, which `intake-server/TESTING.md` describes.
  - Every variant, seed and step count of the `ci` profile still runs, in the same order. Chunk test names carry the variant ID, and the executed tuples are compared with the baseline's. A negative control swaps the two `/6` variants and must fail the comparison.
  - Task 4 verifies it under load: the fast suite runs while PG test files run alongside, repeated five times with no timeout. Each loaded run sets `TEST_PROFILE=ci` and clears every seed override, so it runs the full corpus rather than the `quick` default. Each run's executed tuples are compared with the baseline.
- **The contracts equivalence test.** Only its slow case, `validate and validationIssues behave exactly as validators compiled from the inlined schemas` (first in `contracts/tests/validation-schemas.test.ts`), moves to its own file, `contracts/tests/contract/local/validation-equivalence.deep.test.ts`. The other tests stay in that file, now `contracts/tests/contract/local/validation-schemas.test.ts`. The required `Test / Intake contracts and HTTP` job runs the deep file whenever it runs the contracts tests, from the same PR that moves it. The local `test` and `test:unit` scripts leave it out.
  - **Comparing the contracts move.** The base's full contracts result, from its single `test` command, is compared with the union of the head's normal and deep commands.
  - The local delta must be exactly the named equivalence case.
  - Required CI must run that case once, with `--max-opt=1` kept on both commands.

**Deep workflow.** A new `.github/workflows/deep.yml` runs nightly and on `workflow_dispatch`, and on pull requests that change `deep.yml` or `test-kit/` (a path-filtered `pull_request` trigger). The PR trigger is how PR-D proves the workflow before merge, since a dispatch-only workflow cannot run until it is on `main`. Each job has a `timeout-minutes` budget: 30 minutes for the intake local tiers and for the frontend, and 60 minutes for each seeded PostgreSQL file, which runs as its own matrix job. Each job writes its executed lines to the workflow summary and keeps them whole as an artifact. A nightly failure opens no issue by itself; the owner reads the summary. It covers:

- the `deep` profile across packages;
- the contracts deep test;
- from task 8, the end-to-end journeys.

### The shared test kit

New private workspace package `test-kit/` (`@invimport/test-kit`). It is a dev dependency of intake-server, media-decoder and frontend. contracts uses none of its helpers, so it has no dependency on it; its exports are plain ESM usable by both runners. Pure helpers and I/O helpers are separate exports, so importing a hash never gives a unit test the capabilities of a socket or a polling loop. The capability map follows each export separately.

**Image builds.** The deployment images install filtered workspaces from copied manifests, and the UI stage typechecks all of `frontend/src`, tests included (`tooling/deployment/images/app.Dockerfile:4–16`, its `.dockerignore`, `frontend/tsconfig.json`).

- The PR that adds a workspace package a built package depends on also adds that package's manifest and sources to every affected Dockerfile stage and `.dockerignore`. That is `test-kit` in task 4, and `e2e` in task 8 if anything built depends on it.
- The same PR builds the UI and decoder images as qualification.

| Module                                           | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Replaces                                                                       |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `profile`                                        | `TEST_PROFILE` resolution and per-profile counts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Per-file seed knobs                                                            |
| `sequence`                                       | `check`: a fast-check property run at the profile's count, which prints the executed line and, on failure, the shrunk counterexample and a `SEQUENCE_REPLAY` that reruns that one case. It re-exports `fc`, so a test builds events between a turn's calls with `fc.commands` and `fc.scheduler` directly. Wrappers over those two are deferred to task 6, the first harness to port a turn onto fast-check, which writes them if that port needs them                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 7 mulberry32 copies and their loops                                            |
| `helpers` (main export, pure)                    | `sha256Hex`, `deferred`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 8 `sha` copies                                                                 |
| `io` (`@invimport/test-kit/io`, separate export) | `freePort`, `until` (bounded polling with a named deadline)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 4 `freePort`, 5 `until` copies                                                 |
| `owned`                                          | The existing `ownedResources` helper (`intake-server/tests/support/owned-resources.ts`), moved into the kit unchanged, plus `ownedTask`, which owns a task such as a session turn from its start: its release aborts the task and joins it within a deadline. It runs disposers in reverse order from one `t.after`. By default, a failed release keeps everything acquired before it, such as the database a worker might still use. `continuePastFailure` is the opt-in for independent resources. Its regression file, `tests/integration/local/support/owned-resources.test.ts`, stays in the intake-server fast tier as `integration/local`, with its import redirected to the kit, because it starts real children. So every original case still runs once in `Test / Intake contracts and HTTP`. The kit's own unit tests run in that job as a new step, `pnpm --filter @invimport/test-kit test`. | #425's call sites, which still register their own `t.after` hooks out of order |
| `fake-pool`                                      | A typed fake `pg` `Pool` and `PoolClient` that records queries and fails unknown SQL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 8 hand-rolled `as unknown as Pool` fakes                                       |

Contract-shaped data lives with the contracts, not in the kit:

- **`@invimport/contracts/testing`** is a new subpath export, built only from test-safe modules. It holds builders for the DTOs tests build most often: bootstrap, Capture batch and lot, Records projection, Processing state, session state and live envelopes.
- **Every builder validates its result** with the contract's own validator, so a fixture cannot exceed a real limit.
- **Revisions and cursors are separate counters**, as on the server:
  - The stream cursor advances once per **emitted event** (`intake-server/src/db/authority.ts`).
  - Each revision (batch, lot, job) advances on its own rule.
  - One transaction can raise several revisions and emit one `capture_changed` event (`capture/repository.ts:1246–1275`).
  - An event can also be emitted with no Capture revision change (`processing/runner.ts:122–136`).
  - The builders take explicit events and revision steps and never derive one from the other.
  - This addresses #522 and #557.
- **Records payloads** come from `projectRecords` itself (#523).

The frontend's fake server stays at the injection seam:

- **`frontend/src/test/fake-intake.ts`** is a fake transport, a function with the same shape as `fetch`. It routes requests by method and path and validates every request body and reply with the contracts validators. It fails the test on any unrouted request.
- **The no-database phase** answers with the real bootstrap and health replies and 404 for routes the server does not register, as `intake-server/src/main.ts` does (#456).
- **Adverse wire cases.** Validation is on by default. A test that deliberately sends a reply the contract forbids, to exercise the app's own validation, uses a narrowly scoped `raw(...)` reply on one route. For example, `App.feature.test.tsx` ("a superseded malformed bootstrap landing after a newer generation does not latch update-required") returns HTTP 200 with an invalid history UUID, and defers the `.json()` read of the first clone (the app's own inspection) while the client's decoder reads a second, untouched clone. On the fake transport, task 7 keeps that race with a `raw(...)` reply. Such a test asserts that the malformed body reached the real client boundary, and the fake lists every raw reply in its failure output.
- **App-level tests** install it in place of `globalThis.fetch`; component tests pass it to `ApiClientsProvider` clients.

**Parity vectors** replace hand-copied server rules:

- A rule the frontend fake needs, such as continuation, becomes a table of DTO-level cases in `@invimport/contracts/testing/vectors/`.
- A server unit test runs each case through the real function (`decideContinuation`) and asserts the expected continuation.
- The frontend fake reads its answer from the same table instead of reimplementing the rule.
- If the table and the server disagree, the server test fails. `frontend/src/test/continuation.ts` and the mirrored helpers in `ProcessingWorkspace.test.tsx` are replaced.

Rejected:

- **Moving `decideContinuation` into contracts so the frontend can run it.** It sits beside database code (`continuation.ts` imports `pg` and repository modules), and moving it would change production ownership in a test-only change.
- **MSW.** See the proposal: the clients already take a transport.

**fast-check proof of fit, part of task 4.** Write a fast-check version of `raw-output-property.test.ts`, alongside the legacy loops, which stay. Then reintroduce the defect the legacy test was written to catch. The candidate defect and its commit are identified from that file's history before porting. The port is accepted if the `ci` profile finds the defect and the failure output replays it with one command. If not, the `sequence` module wraps the existing mulberry32 loop instead, with the same profile and output contract, and fast-check is not added.

### Moving the files

A one-off script, `tooling/test-placement/move.cjs`, is committed with the move PRs and deleted in the final PR:

1. It takes a reviewed classification table: `tooling/test-placement/classification.json`, one row per file with its kind, environment and area. The table is generated from the import signals the analysis used, then corrected by hand.
2. It runs `git mv` for each row.
3. It rewrites relative `../support/` and `./support/` imports, and `new URL('…', import.meta.url)` fixture paths, for the new depth. `#/` imports need no change.
4. It moves the five worker entry points that live among the process tests into `tests/support/workers/`: `dbos-worker.ts`, `executor-supervisor.ts`, `executor-worker.ts`, `processing-worker.ts` and `queue-owner-worker.ts`. They are not tests; test support spawns them by path (`support/processing-process.ts:46`). The capability map treats them as support.
5. It rewrites location-relative reads in moved test files for their new depth. Before the move, a search inventories every such read: `import.meta.dirname`, `import.meta.url` with `..`, `../src` and `../../src`, `cwd:` and `process.cwd()` joins, and migration and fixture directory lookups. Today these include the source scans in `event-kinds.test.ts:9` and `session-failures.test.ts:53`.
   - Each policy test that scans source must assert that its scan found files.
   - A scan that reads an empty directory after a move would otherwise pass vacuously.
   - The relocated `test:policy` runs from the package root before the static-only CI step switches to it.
6. It rewrites every reference to a moved path in any non-archived file, code and docs alike. The references are found by a search for the old paths (`tests/pg/`, `tests/process/` and `tests/<name>.test.ts`) outside `node_modules` and archives, and the move PR lists every match. Known today:

   - **Code and configuration:** `support/processing-process.ts`, `qualification/host-decoder-contention.ts`, `run-media-pg.cjs`, `lint.yml`, `.github/scripts/test_ci_paths.py`, `ci_paths.py`, `knip.json` and the package scripts.
   - **Comments:** `event-kinds.test.ts`.
   - **Docs:** the twelve active OpenSpec changes, `intake-server/TESTING.md`, `src/agents/ARCHITECTURE.md` and `docs/tech-debt.md`.

   Archived changes keep their historical paths.

A rename-only commit lets Git's rename detection carry edits from other branches onto the moved file. A test that another branch adds in an old directory after the move fails the placement check, and its author moves it.

### Splitting the outliers

Tasks 6 and 7 split five files by behaviour onto the kit:

- `intake-server/tests/integration/local/agents/synthetic-lead.test.ts`
- `App.feature.test.tsx`
- `intake-server/tests/functional/pg/processing/stage-outputs.test.ts`
- `ProcessingWorkspace.test.tsx`
- `RecordsStage.test.tsx`

Each resulting file covers one behaviour area, and the shared helpers move into support. The guideline is a file a reviewer can read in one sitting, about 1,500 lines; it is not enforced.

Where a feature test only checks a rule that a pure function or repository owns, the case moves down to a unit or integration test of that function. One feature test of the wiring stays.

For `App.feature.test.tsx` specifically:

- the 17 `fetch` stubs become the fake transport, which closes #418 and #557;
- the no-database transition tests (#456) cover two distinct histories, as today, with the fake answering 404 for Capture and live routes while offline, as the real no-database server does:
  - **Dirty handoff.** A dirty Capture draft is made while the database is online. The fake goes offline and comes back. The tests assert:
    - the draft survives;
    - the Capture read after adoption is a fresh read;
    - the live socket in use was opened after adoption.
  - **Clean cold boot** (`App.feature.test.tsx`, "bringing the database online under no-database allows same-history CSRF refresh on restart while keeping writes latched"). This is the normal configured no-database path:
    - The app starts with no database and no Capture. The server still issues a CSRF token for the configured bootstrap, but registers no live route (`api/server.ts:97–104,183–185`, `main.ts:168–182`).
    - The frontend still attempts the live socket from the bootstrap's scope (`App.tsx:423–440`, `LiveUpdates.tsx:42–65`), so the fake refuses that upgrade, as the server does.
    - The database then comes online and the app adopts it automatically.
    - The tests assert:
      - no offline subscription succeeded;
      - a distinct socket is opened after adoption;
      - the CSRF token rotates within the same history;
      - no write is sent while the write latch stays closed;
- the real-time waits become fake timers;
- the full-`App` tests that time out under load (#419) are split so every feature test meets the feature budget. The tests named in #419 are repeated five times under load with no timeout. PR-G did not meet this, so #419 stays open.

### End-to-end layer

New private workspace package `e2e/` (`@invimport/e2e`) with `@playwright/test`, pinned exactly.

- **One server, same origin.** `src/main.ts:59,288–290` serves `frontend/dist` whenever it exists, so the browser's same-origin bootstrap, API and live WebSocket reach the server as in production, with no proxy. The package's `test` script builds the UI into `frontend/dist` first.
- **The fixture.** A new entry point, `intake-server/tests/fixtures/e2e-server.ts`, is modelled on `manual-browser.ts`. It:
  - allocates its database through the same isolated-database configuration the test tiers use;
  - starts the web server and runner through `manualProcess`, with the owned inventory fake;
  - starts the host test decoder's per-run dispatcher (`tests/support/host-decoder.ts`) and a bounded media consumer, with the start, wait and stop lifecycle of the worker in `tests/fixtures/media-browser.ts:54–64`;
  - seeds the data the journeys need. No agent runs; agent output such as Records is seeded.
  - **Readiness:** it reports ready only after the runner, the consumer and the seeds are ready, by printing a `ready at` line that Playwright's `webServer.wait.stdout` waits on. It holds its readiness port from its first step, answering 503 until ready and the seeds after, so no run trusts another run's answer on a port.
  - **Startup ownership.**
    - The fixture installs its `SIGTERM` and `SIGINT` handling before it allocates anything.
    - One lifecycle owner runs startup and shutdown. On a signal it stops further acquisitions, waits for any acquisition in flight to finish or roll back, and only then drains the registry. Database provisioning, listener start and role creation (`tests/support/database.ts:387–420`, `manual.ts:104–212`) are each one acquisition. The wait is bounded by its own deadline, inside Playwright's shutdown timeout.
    - It registers each disposer through `owned` as soon as that resource exists. `manualFixture()` and `manualProcess()` allocate the database, temporary directory, fake listener and children internally before returning a disposer (`tests/support/manual.ts:104–156`, `manual-process.ts:36–45`). They gain an optional `own` parameter and register each allocation through it as they make it, so a failure partway through their setup is still cleaned up. Their existing callers, which pass no `own`, keep today's behaviour.
    - It reaps each child with a deadline shorter than Playwright's shutdown timeout, so an interrupted startup is cleaned up as fully as a finished run. `manualProcess`'s unbounded wait for child exit is bounded for this use.
- **Starting it.**
  - **CI:** the job's PostgreSQL service is configured as the test tiers' is.
  - **Locally:** `pnpm db:intake e2e` gains a route in `scripts/dev-services.cjs`. Like `test` and `test:process`, it ensures `bench-intake-test-pg` with `ensureTestPg` and passes its admin configuration on, but it starts the fixture instead of running a tier.
  - `stand-in-dispatcher.ts` is a Docker decoder stand-in and is not used.
- **Teardown.**
  - Playwright's `webServer` uses `gracefulShutdown` with `SIGTERM` and a bounded timeout.
  - The fixture handles `SIGTERM` by stopping the consumer, runner and web child, confirming each has exited, and then disposing the decoder dispatcher and dropping the database, in reverse order, through the kit's `owned`.
  - The `pnpm db:intake e2e` route spawns the fixture asynchronously and forwards signals; it does not use `spawnSync`.
  - A test in the package covers five cases: a passing run, a deliberately failed journey, a setup failure inside `manualFixture()` after the database is allocated, a signal arriving while an acquisition is still pending, and a startup interrupted after the first child exists but before readiness. In each, afterwards no fixture process remains and the database is gone.
- **Ownership.** The fixture is always started fresh, locally and in CI, on a port it reserves; `reuseExistingServer` is off. If the port is taken, the run fails before any journey starts. A test in the package checks that a server already listening on the port receives no journey request.
- **Journeys:**
  1. Bootstrap, then create a batch and capture a line.
  2. Upload a photo and see its thumbnail, using the host test decoder.
  3. Save agent settings.
  4. Review Records, then apply them to the owned inventory fake.
  5. Visit every route against the real bootstrap, except Processing's Match step, which shows only for a batch on the `/7` pipeline (#790). Assert that each route's own content has mounted, including the Settings and Agents sections, and record every request the page makes.
- **Request targets (#497).** The required `check-request-targets.cjs` stays in `Test / Frontend` with its dev-mode checks: dev client, CSS and modulepreload. It is fixed in place by serving the synthetic bootstrap that #497 asks for, so Settings and Agents mount, and it asserts that they mounted before auditing requests. `chrome.cjs` stays because that check uses it. Journey 5 adds the same audit against the production build and the real server.
- **Screenshot proofs stay as they are.** `check-screenshots.cjs`, its Vitest test (which the required frontend job runs) and `check-masthead-mask.cjs` are unchanged. Moving them to Playwright would need equivalent assertions in a required job before anything is removed, and the `e2e` job is not required yet. This is a deferred limit; see risks.
- **CI:**
  - A new `e2e` job in `test.yml` runs when `ci_paths.py` selects frontend, intake or `e2e/`.
  - `deep.yml` (from task 4) gains the journeys nightly.
  - `e2e` is a new job name, so nothing existing in branch protection changes. Mitch decides whether to make it required.

The proof of fit comes first: journey 1 alone, in CI. If the server cannot start within the job's limits, the layer stops at that journey and the finding is recorded.

### Testing documentation: one root file and one per package

| File                                   | Owns                                                                                                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root `TESTING.md`                      | The taxonomy, "where does my test go", the run profiles, the budgets, the kit's purpose and the cross-package commands. It is linked from `AGENTS.md` (Testing), the project map and the root `CODE_GUIDELINES.md`. |
| `intake-server/TESTING.md` (rewritten) | Its layout, scripts and tiers, the test server, the decoder choice and its discriminating-case rules. The material from today's file that applies to every package moves to the root.                               |
| `frontend/TESTING.md` (new)            | Its Vitest projects, render helpers, the fake transport and builders, and its timer and restoration rules. These move out of `frontend/CODE_GUIDELINES.md` "Tooling and tests", which links to it.                  |
| `contracts/TESTING.md` (new)           | Contract, unit and deep tests, the builders it exports and how they validate.                                                                                                                                       |
| `media-decoder/TESTING.md` (new)       | Unit and local integration tests and the decoder fixtures.                                                                                                                                                          |

- **Each package file links to the root** and does not restate it. Rules that apply everywhere live only in the root.
- **`AGENTS.md`'s "read the code guidelines first" list** gains the testing files: the root file, plus the file of each package the work touches. Guidelines files keep coding rules and link to testing files for test rules.
- **The two new packages** document their use in their README, because testing is their whole purpose. Those are `test-kit` (its modules) and `e2e` (its journeys and how to run them locally).
- The Python backend is out of scope and gets no file here.

### CI and plumbing

- **Typecheck is not duplicated, and stays as it is.**
  - The Test jobs typecheck when they run.
  - `lint.yml`'s `typecheck` job runs for a package group whose change is static only, where that group's Test job is skipped (`lint.yml:74–105`). Selection is per group: one change can select the Frontend Test job and the Intake typecheck at once.
  - Together they typecheck every selected change once. The change keeps both.
- **Policy tests:** the source-audit step in that `typecheck` job replaces its three-file list with `pnpm --filter @invimport/intake-server test:policy`. The Test jobs run policy tests as part of `test`. From PR-C, the Intake job's timing step runs the intake server's local unit and policy files a second time, through `test:unit`, to time them for its elapsed gate. So the intake server's policy tests run once when the Intake group's change is static only, twice when the Intake Test job runs, and not at all when the Intake group is not selected.
- **Formatting test repair.** `tooling/tests/formatting.test.mjs` builds a disposable fixture. Before PR-A, the fixture copied `eslint.config.mjs` without its `tooling/eslint/typed-rules.mjs` import or the TypeScript project inputs the typed rules need, so the test failed and ran nowhere in CI. PR-A repaired the fixture, which now copies those inputs, and added its CI step in `Lint / Formatting`.
- **Tooling tests:** `test:tooling` runs `tooling/tests/*.test.{cjs,mjs}` by glob, and replaces the hand-kept `test:dev` list in the Intake job's "development supervisor policies" step.
  - Tests that need a tool installed later in that job are excluded from the glob by an explicit list in the script, and keep their own steps. Tests that CI already runs in their own step are excluded the same way, so nothing runs twice. Today the list is:
    - `formatting`, which needs `uv` and the locked backend environment. It gets its own step in `Lint / Formatting`, after `setup-uv` and `uv sync --locked`, as `Lint / Backend` does;
    - `openspec-overlap` (`test:openspec`, after the CLI install);
    - `readability` and `unused-code` (lint job);
    - `known-issues` (Changed paths).
  - A tooling test checks that every file in `tooling/tests/` is run by exactly one of `test:tooling` or a listed script.
  - This put `test:formatting`, which had run nowhere in CI, into CI in PR-A.
  - `test:dev` and the other named scripts stay as local aliases.
- **Path selection.** `ci_paths.py` gains rules, each with cases in its unit tests (`.github/scripts/test_*.py`), and the rules feed the reusable workflows' inputs as the existing ones do:
  - `test-kit/` selects every TypeScript test job;
  - `tooling/test-placement/` and `tooling/test-budgets/` select the lint job, the tooling tests and every consumer: the frontend and intake test jobs, because the guard is loaded by both runners and the budget gate reads both reports. Route assertions cover a guard-only change and a budget-only change;
  - `e2e/` selects the `e2e` job.
- **Required checks.** The "Require CI checks to pass" ruleset names jobs, not steps: `Changed paths`, `Test / Backend`, `Test / Frontend`, `Test / Intake contracts and HTTP`, `Test / Shared workflow sync`, `Lint / Backend`, `Lint / Formatting`, `Lint / Markdown`, `Lint / TypeScript`, `Intake database / Intake PostgreSQL` and `Intake database / Intake process` (read 2026-12-11). Every job keeps its name.
- **Deployment smoke scripts:** the shell smoke scripts get a `test:deployment:smoke` script and a section in `tooling/deployment/README.md` stating that they are manual qualification (task 1). They stay out of CI because they need a paired VM or Docker Compose.

## State, authority and failure behavior

None of this applies: the change adds no persisted state, checkpoint, `memory` field or outbox record, so the design has no state table.

- **Authority:** the end-to-end layer and fakes use owned fakes, the host test decoder and seeded data only. Nothing contacts a real inventory or provider (`intake-server/TESTING.md`).
- **Failure behavior that matters:**

  - A move must not drop or skip a test.
  - A placement rule must not let an expensive test into the unit run.
  - Profiles must not lower CI seed counts.

  The verification below covers each of these.

## Verification strategy

| Claim                                 | Check                                                                                                                                                                                                                                                                                                      | Boundary it establishes                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A move keeps every test in its tier   | Before and after each move PR, collect test names and pass/skip/todo counts per tier from the JUnit and Vitest JSON reports, summing PG and process shards, then diff them. The multisets must be identical per tier, and each project's collected files must equal its baseline with no file twice.       | Fast tiers locally; PG and process tiers through CI's JUnit artifacts on the base and the PR |
| Placement rules catch what they claim | `tooling/tests/test-placement.test.mjs` runs the guard and the check against cases cut from real files, including effects reached through `src` wrappers and returned methods, plus valid controls                                                                                                         | The guard covers effects through any call path; the static check covers tier rules           |
| The classification is right           | The check passes on the moved tree; a reviewer reads `classification.json`                                                                                                                                                                                                                                 | Grep-based and reviewed, so not proof that every file's kind is ideal                        |
| Budgets and profiles                  | Unit tests of `report.cjs` and `profile` over recorded reports. Every harness's logged counts from a CI run equal task 1's baseline table.                                                                                                                                                                 | CI measurement on one runner image                                                           |
| Kit helpers                           | Their own unit tests. `owned` is tested with disposers that fail and that wait. The fake pool is tested with unknown SQL.                                                                                                                                                                                  | In-memory behaviour                                                                          |
| Builders produce real states          | Each builder's output validates. A PostgreSQL integration parity test checks the builders against the server: the default Capture read against a new batch's, an ordinary Capture edit, a transaction raising several revisions with one event, a Part edit, and an event with no Capture revision change. | Server behaviour cited and checked once at the real seam                                     |
| Parity vectors                        | The server unit test over the vectors fails when one expected value is changed (mutation)                                                                                                                                                                                                                  | Server rule against the shared table                                                         |
| fast-check fit                        | The ported harness finds the reintroduced historical defect in the `ci` profile and replays it from the printed `{ seed, path }`                                                                                                                                                                           | One harness; others are proven as each is ported                                             |
| Splits keep coverage                  | Name multisets as for moves, plus the added unit cases; spot mutations of one rule per split file still fail a test                                                                                                                                                                                        | Per split file                                                                               |
| End-to-end                            | Each journey passes in CI, and journey 1 fails when its API route is broken on purpose                                                                                                                                                                                                                     | Real browser, server and database; inventory and agents are owned fakes                      |

Commands per PR:

- the owning package checks (`pnpm test`, `pnpm typecheck`, `pnpm lint`);
- `pnpm test:frontend`;
- `pnpm test:intake`;
- only the PG and process files a PR changes beyond renames;
- the full PG and process tiers through CI.

## Migration, rollout and recovery

No runtime effects. Each PR can be reverted on its own until its dependants merge.

- **Rollout order:**
  1. Taxonomy, lint rules and the report-only budget report.
  2. Moves, which also switch on the capability check and unit budget enforcement.
  3. The kit.
  4. The splits.
  5. End-to-end.
- **Coordination with in-flight work:**
  - Each move PR is rename-only plus path rewrites. It should merge on the day it is green, to keep the window for conflicts short.
  - The PR body lists the old-to-new directory mapping, so authors of other open branches know where their new tests go.
- **Retained effects:** archived OpenSpec changes keep their historical test paths on purpose.

## Risks and open decisions

- **Builders model only the server rules they cite (deferred limit, owned by task 7).** The builders and the fake model the server rules they cite, and no others. Server derivations they do not model are left to the test that builds the read. These include:
  - per-attempt currency other than archiving (stale inputs, media availability, dependency readiness);
  - question and proposal projection;
  - the eligibility rules for Start fresh;
  - the receipt-replay exemption on the operator inbox, beyond letting it past the no-database level guard;
  - the online write guards (CSRF, client level and history) and Origin and Host checks;
  - the creation note the repository writes for every batch, even with empty text (`capture/repository.ts`), which `captureSnapshot({ notes: [] })` can still omit.

Task 7 owns this limit. Its migrations meet these reads first. Where a migrated fixture needs one of these rules, task 7 either adds it to the builders, with a citation and a parity or unit test, or sets the field by hand with a citation.

- **Classification errors.** Some files will land in the wrong kind. The runtime guard catches every process, socket or file write in a unit or policy file, the budgets catch real waits, and the static check catches a database in a local file. Cheaper mistakes are fixed when found. A tier that looks wrong is recorded, not changed, during the move.
- **Budget flakiness.** CI machines vary, which could make budgets flaky. The mitigations are twice the 95th percentile, enforcement only for unit and component files, and an allow list with issue references.
- **fast-check fit is unproven.** The custom harness is the fallback, decided in task 4.
- **End-to-end stack startup in CI is unproven.** Journey 1 proves it first.
- **Deferred limit, delivered by task 3.5: no elapsed-time gate on the `node:test` packages' `test:unit` in PR-B.**
  - PR-B enforces their per-file unit budget, as summed case time, but no CI step times a whole `test:unit` run. Import or startup cost spread across files is therefore unchecked for the intake server, contracts and media decoder.
  - CI runs `test`, not `test:unit`, so the gate needs a separate timed run of `test:unit` in each package's job. That is out of proportion for a pull request that moves files and changes no test's speed.
  - Deferring it adds no new gap: these packages had no elapsed gate before.
  - Task 3 builds it beside the frontend's enforced budgets (3.5).
- **Deferred limit: the screenshot proofs stay outside CI.**
  - Their baseline stays gitignored, which the proposal lists as a problem.
  - Fixing it means Playwright screenshot assertions in a required job, which depends on Mitch's decision to make `e2e` required.
  - Deferring it adds no new gap: nothing is removed from CI.
  - It is recorded in the plan PR's body and in BI-041's follow-up note. When `e2e` becomes required, a follow-up change moves the proofs and retires the old scripts with a mapped assertion list.
- **Open (Mitch):** whether the new `e2e` job becomes a required check once it is stable. The recommendation is yes, after two weeks without a flaky failure.
- **Open (Mitch):** when the move PRs merge relative to other in-flight changes. The recommendation is the day each is green.
