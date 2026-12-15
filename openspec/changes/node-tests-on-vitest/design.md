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
| `t.after(fn)` | `t.onTestFinished(fn)` |
| `t.mock.method(obj, name, impl)`, `mock.method` | `vi.spyOn(obj, name).mockImplementation(impl)` |
| `spy.mock.restore()` | `spy.mockRestore()` |
| `t.mock.timers.enable({ apis, now })` | `vi.useFakeTimers({ toFake, now })` |
| `timers.tick(ms)`, `timers.setTime(ms)` | `vi.advanceTimersByTime(ms)`, `vi.setSystemTime(ms)` |
| `test(name, { timeout }, fn)`, `{ skip }` | The same options argument |
| `{ concurrency }` on a suite | The shared runner refuses concurrent cases, so the option is removed; a file whose time depends on it is recorded with its timing in its PR |
| `await t.test(name, fn)` | A `describe` with one `test` per case, shared setup moved to `beforeAll`; by hand |

A codemod applies every row but the last two. It is kept under `tooling/` while the change is open and deleted by the last conversion PR. Each PR lists the files it edited by hand.

### Mocks and timers are undone after every test

The built-in runner undoes `t.mock` when its test ends. The Node packages get the same guarantee from the runner the frontend already uses (`frontend/scripts/vitest-runner.mjs`), which restores spies, stubbed globals and environment after each test's own teardown and refuses concurrent cases. It moves to `tooling/test-placement/` so both sides load one copy. A shared setup file also returns to real timers after each test.

Rejected: `restoreMocks: true` alone. It restores before the next test rather than after this one's teardown, and does nothing for timers.

### One context adapter for helpers

`ownedResources` and the support helpers accept the small shape they use, `{ after(fn) }`, which is what `test-kit` already declares. A new `testCleanup(t)` in `test-kit` returns that shape from either runner's context: it calls `t.onTestFinished` when present and `t.after` otherwise. Support modules import nothing from `vitest`, so the nine VM-mounted tests can keep loading them under the built-in runner.

The built-in runner runs `after` hooks in registration order and Vitest runs `onTestFinished` hooks in reverse. `ownedResources` registers one hook and releases in reverse itself, so its order does not change. Task 1 searches for tests that register several cleanup hooks and depend on their order.

### Projects by kind

Each package gets a `vitest.config.ts` with one project per kind it has, selected by suffix: `unit` (plain `.test.ts`), `policy`, `integration`, `functional` and `functional-serial`. All use `environment: 'node'`, `pool: 'forks'` and a 60-second test and hook timeout. `integration` runs four files at a time, `functional` two and `functional-serial` one, as today. The package scripts keep their names (`test:unit`, `test:pg` and the rest) and call `vitest run --project …`.

`pool: 'forks'` is chosen over worker threads because these tests change the working directory, signal handlers and process-wide state, and start children.

The database sweep in `tests/support/global-setup.ts` becomes the `integration` and `functional` projects' `globalSetup`, and stays out of `functional-serial`.

### The placement guard and the one-suite rule

`vitest-guard.mjs` takes the package's policy as the built-in guard does, so intake files get `intake-guard.mjs`'s allowances. The trial showed the wiring loads; it applied the wrong policy. The intake guard covers every kind, including its rule that a functional file running a case starts a process or worker, so it loads in all five intake projects, not only `unit` and `policy`.

The one-outer-`describe` rule is enforced today by an ESLint rule and by `suite-reporter.mjs` at run time. The ESLint rule is re-pointed at `vitest` imports. The run-time check moves into the shared runner: a case whose suite is the file fails.

### The nine VM-mounted tests stay

The files `tests/placement.json` marks `vm-mounted` run inside app images, which have no dev dependencies. They stay on `node:test`, in a project-free script (`test:process:mounted`) that CI's functional job runs with the built-in runner as it does now. The collection check lists them as the only `node:test` files allowed in the four packages.

Alternative: install Vitest in app images. Rejected here because it grows every image for nine files; recorded as open for Mitch.

### CI, reports and budgets

- **Shards.** `INTAKE_TEST_SHARD=<i>/<n>` passes `--shard=<i>/<n>`. Vitest splits files differently from the built-in runner, so the shard a file lands in changes once.
- **Case lists.** The inventory reporter becomes a Vitest reporter writing the same JSON lines: file, full name, outcome. `shard_report.py`, `tier_reports.py` and the tier comparison read that file and need no change in shape.
- **JUnit.** Vitest's JUnit names suites by file. The shard report reads suite and case names for its summary; it is changed to take the file from the suite name and the case from the `>`-joined name, with its tests updated.
- **Speed budgets.** `tooling/test-budgets/report.cjs` already reads Vitest's JSON for the frontend. The four packages switch from its `--junit` input to its `--vitest` input, and their budgets are re-based from the first CI runs, since a Vitest file time is measured differently.
- **Coverage.** The four packages use `@vitest/coverage-v8`, as the frontend does, through `tooling/test-coverage/run.cjs`.

### Proving nothing was lost

Before a package or tier switches, its PR records the case list from the built-in runner on its base. After conversion the Vitest case list must equal it as a multiset of file and full name, with these exceptions listed in the PR: subtests folded into cases, and nothing else. Outcomes must match, skips included. For intake integration and functional tiers the lists come from CI through `pnpm tier:reports`.

Each PR also mutates one converted mock and one converted fake-timer test to show the test still fails when its subject is wrong.

## State, authority and failure behavior

Nothing persisted changes.

## Verification strategy

| Claim | Evidence |
| --- | --- |
| No test lost or renamed | The case-list comparison above, per PR |
| Mocks and timers do not leak | A test of the shared runner in the Node packages: a spy and fake timers set in one test are gone in the next |
| The guard still stops a unit test | The guard's own tests run against a Vitest-run fixture file in each package |
| The one-suite rule holds | A fixture with a top-level case fails the run |
| Shards cover every file once | The union of the shards' case lists equals the unsharded list |
| Speed | Each tier's CI time before and after, in the PR body; a slower tier is a recorded finding, not a blocker |
| Mounted tests unaffected | The nine files run under the built-in runner in CI, and the smoke scripts are unchanged |

## Migration, rollout and recovery

One package or tier per PR, each revertible. While the change is open the intake server runs both runners: converted kinds under Vitest and the rest under the built-in runner, selected by suffix, so no file runs twice or not at all. The collection check enforces that.

## Risks and open decisions

- **Other changes in the same files.** BI-052, BI-055 and BI-063 edit or move these tests. Prerequisites in `tasks.md` order the work; each conversion PR is announced to those sessions.
- **CI speed differs from the trial.** Task 1 measures a real CI run before the integration and functional tiers move. If a tier is much slower, it stays on the built-in runner and the plan says so.
- **Hook order.** Covered above; a test found to depend on registration order is rewritten in its PR.
- **Timing-sensitive tests.** Fork startup and transform time differ. A test that becomes flaky is fixed or recorded as a known issue, per the speed rule.
- **Open for Mitch, not blocking:** whether app images should carry Vitest so the nine mounted tests can move.
