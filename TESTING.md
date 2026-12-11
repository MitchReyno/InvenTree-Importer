# Testing

This file owns the rules that apply to every TypeScript package: the kinds of test, where a test goes, how placement and speed are checked, and the commands that cross packages. Each package's own file covers its layout, scripts and fixtures: [frontend](frontend/TESTING.md), [intake server](intake-server/TESTING.md), [contracts](contracts/TESTING.md) and [media decoder](media-decoder/TESTING.md). The Python backend has its own conventions in [backend](backend/README.md).

Status: the taxonomy, the placement checks and the speed report are in place, and every TypeScript package's tests are in the layout below. The shared test kit and the run profiles arrive in later pull requests of the OpenSpec change [`test-kinds-and-test-kit`](openspec/changes/test-kinds-and-test-kit/).

## Kinds of test

A test's **kind** says how much of the system it makes real. Its **tier** says what it needs to run (a database, real processes, a serial slot). The two are separate.

| Kind | What is real | What may be faked | Typical size |
| --- | --- | --- | --- |
| Unit | One module or function, in memory; it may read fixture files and the package's own shipped data, such as fonts or a reference index | Everything it calls that does I/O | Milliseconds |
| Component (frontend) | One component or a small tree, rendered in jsdom | API clients, through injection | Tens of milliseconds |
| Integration | One real seam: PostgreSQL, the filesystem, a loopback socket, a child process, Docker | The other side of the seam, if it is external | Up to seconds |
| Functional (server), feature (frontend) | A public entry point: the HTTP app, a worker's `main`, a page with its providers | Only external edges: inventory, providers, VM | Seconds |
| System | Several real processes: workers, supervisors, DBOS recovery, VM smoke | Only what qualification forbids | Seconds to minutes |
| End-to-end | The built UI in a real browser against a running intake server and PostgreSQL | Inventory (an owned fake); agent work is seeded | Seconds per journey |
| Policy | Source, configuration or generated files read as data | – | Milliseconds |
| Contract | A contract schema, its generated files and its validators | – | Milliseconds to seconds |

## Where does my test go

Test a rule at the lowest kind that can observe it, then add one test at the boundary where its wiring could break. For example, a continuation decision is a unit test, and one functional test shows a stopped session's page gets it. Every seam that production crosses (a socket, a process boundary, a SQL statement) needs at least one integration test with the real seam.

1. Can the rule be checked by calling a function with values and fakes? Write a unit test.
2. Does it read source, configuration or generated files as text? Write a policy test.
3. Does it depend on one real seam behaving as production's does? Write an integration test for that seam.
4. Does it depend on a public entry point wiring several parts together? Write a functional test (server) or a feature test (frontend).
5. Does it need several real processes, or the built UI in a browser? Write a system or end-to-end test.

Each package file says how the kind shows in a path or a file name.

## Placement is checked

**A runtime guard** decides what a unit or policy test may do. `tooling/test-placement/guard.mjs` loads with each Node package's `test` and `test:policy` scripts and acts on files under `tests/unit/` and `tests/policy/`. In the frontend it runs in the Vitest `unit`, `unit-dom` and `policy` projects, so it covers every `*.test.ts` file now. There its patches are preloaded into each worker (`install.mjs`, through `execArgv`), before jsdom saves references to the functions it watches. In a guarded file it blocks every call that starts a process or a worker, opens a socket, or writes to the filesystem, whichever module makes the call. Reads stay allowed, so a test can read its fixtures and a policy test can read source.

- What it covers is a table in `guard.mjs`: every function that `child_process`, `cluster`, `worker_threads`, `net`, `dgram`, `dns`, `dns/promises`, `fs`, `fs/promises` and `sqlite` export, and the methods of a file handle, each marked as blocked, blocked when its flags would write, or reviewed as read-only. A SQLite database is allowed only in memory or read-only, and Sharp's `toFile` is blocked where the package under test has Sharp. The table lives in `tooling/test-placement/coverage.cjs`, and the static check takes its list of filesystem writes from it. A test fails when Node gains an export the table does not list. The guard places ordinary tests; it is not a sandbox, and Node's internal bindings are out of its reach.
- A blocked call is recorded before it throws. The file fails at the end of its run even when the code under test catches the error: in Vitest the verdict comes from a runner hook after all of the file's teardown.
- The message names the capability, the file and the call: `test_placement_guard: fs-write in tests/unit/local/x.test.ts (fs.writeFileSync)`.
- The fix is to fake the seam, or to move the test to an integration tier.
- A real exception is written in the file's leading comments as `// test-placement-allow: <process|network|fs-write> <reason>`, with the reason on the same line. The directive anywhere else grants nothing, and a malformed one fails the file. The static check lists every exception, so review sees each one.

**A static check** decides tiers, before a file runs. `pnpm lint:tests` runs `tooling/test-placement/check.cjs` and an ESLint rule:

- A test sits in a known kind and tier for its package. Unit, policy and contract tests are only in `local`.
- Every file named like a test is run by a script CI runs: `test` in the fast job, which includes `tests/policy/`, `test:deep` in the contracts job, and `test:pg`, `test:process:parallel` or `test:process:serial` in the Intake database jobs. A file only `test:policy` would run is reported. A placed file must be run by its own tier's script and no other: `local` by `test`, `pg` by `test:pg`, `process` by `test:process:parallel` and `serial` by `test:process:serial`. The one exception is a `*.deep.test.ts` file, too slow for the local loop: `test:deep` is its one collector, `test` must leave it out, and CI runs both scripts. This checks which tier's script owns a file, not how often CI runs it: CI's timing step also reruns each `node:test` package's unit and policy files, and contracts' contract files except the deep one, through `test:unit`, to time them for its elapsed gate.
- A `local` file reaches no database support. A `pg` file does.
- A unit or policy file imports no support module that reaches a database, process, network or file write. The guard decides; this only catches a misplaced file early. It sees imports, re-exports, literal `require` calls and the names destructured from `fs`, `fs.promises` or a `promises` binding; other forms are left to the guard.
- A frontend `*.test.ts` file contains no JSX.
- ESLint flags a runtime import of `node:child_process`, `pg` or `@dbos-inc/dbos-sdk` in a unit or policy file, including a frontend `*.test.ts` file, so the editor shows it at once. Type-only imports are allowed.

**Real waits** are not blocked, because the runners use timers themselves. Use fake timers in unit tests: `t.mock.timers` in `node:test` and `vi.useFakeTimers()` in Vitest. A real wait shows up in the speed report.

## Speed budgets

`tooling/test-budgets/report.cjs` puts each file's time against its kind's budget, and each run's elapsed time against its gate, on the CI job summary.

- A `node:test` file's time is the sum of its cases' times, from JUnit. A Vitest file's time spans its first case's start to its last case's end. Neither includes import or setup time. Vitest reports no start time for a case that skips itself while it runs, so that case's time is left out of its file's span.
- Import and setup cost shows in the **elapsed gates**: CI times each Vitest run whole. The unit, unit-dom, policy and scripts projects each run on their own; component and feature share one run. CI also times each `node:test` package's `test:unit` run whole. Each gate is twice the run's time measured on CI, and at least 10 s where it is enforced. The `test:unit` runs and the unit, unit-dom and policy projects fail CI over their gates; the scripts and component-and-feature runs report only, since their time depends on the machine.
- The job summary shows each kind's spread and the slowest files. Every file's and test's time is kept in the job's `test-speed-*` artifact, including the PostgreSQL and process tiers'.
- Budgets live in `tooling/test-budgets/budgets.json`, at twice the 95th percentile of a CI measurement of each kind: 2.6 s for a unit file and 15.9 s for a component file, before the frontend's run-speed scaling below. Both are enforced in every package that has the kind, where a file over its budget fails CI. Other kinds report only.
- A slow runner raises every file's time together, so the frontend's file budgets scale with the run's speed: the median time of its files that take at least 50 ms, over that median in a reference CI run (`runSpeed` in `budgets.json`), never below 1, and only with at least 20 such files. The `node:test` packages' budgets do not scale. Elapsed gates do not scale either, so a slowdown across an enforced run still fails its gate; the component-and-feature gate reports only.
- A known slow file goes in `tooling/test-budgets/allow.json` with the issue that tracks it, so it stays visible.

## Run profiles and the test kit

The shared test kit arrives in a later pull request of the change. It holds the seeded sequence harness, contract-validated builders and owned-resource disposal that several packages now copy. Sequence and property tests will then read their counts from a run profile, which `TEST_PROFILE` selects:

| Profile | When | Counts |
| --- | --- | --- |
| `quick` | Local default | About a tenth of `ci` |
| `ci` | Every CI job that runs tests | Today's counts, unchanged |
| `deep` | Nightly and on demand | Ten times `ci` |

Until then, every harness runs its full count everywhere.

## Good tests anywhere

- **Keep a valid control next to each refusal.** A test that only checks rejections passes when everything is rejected.
- **Compute expected values independently.** Do not call the serializer, hash or arithmetic under test to produce the expected value.
- **Prove a regression test detects its regression.** Reintroduce the defect once, see the test fail, and restore the code from a copy made beforehand.
- **A skip is not a pass.** Report skipped and opt-in tests as skipped, and say what they leave unqualified.
- **Use controlled clocks, data and owned resources.** Temporary files, ports, databases and children belong to the test that made them, and it releases them.
- **Randomised sequence tests** print their seed and the event sequence on failure, so a failure replays.

## Commands

Run from the repository root.

| Command | Runs |
| --- | --- |
| `pnpm test` | The frontend, the fast intake tiers and the backend's normal suite |
| `pnpm test:frontend` | Every frontend Vitest project |
| `pnpm test:intake` | Contracts, media decoder and the intake server's fast tier |
| `pnpm test:policy` | Every package's policy tests, including the intake server's source audits |
| `pnpm test:tooling` | Every tooling test except those CI runs in a step of its own |
| `pnpm lint:tests` | The static placement check and its ESLint rule |
| `pnpm test:formatting` | The formatting and pre-commit hook tests; needs the backend environment (`uv sync --project backend --locked`) |
| `pnpm test:deployment:smoke` | Syntax of the manual VM smoke scripts |

The full intake PostgreSQL and process tiers run in CI, not locally ([AGENTS.md](AGENTS.md#testing)); locally, run only the individual files a change touches. `tier-baseline.yml` runs both tiers at a pull request's base, for a change that must show the tiers run the same tests before and after.
