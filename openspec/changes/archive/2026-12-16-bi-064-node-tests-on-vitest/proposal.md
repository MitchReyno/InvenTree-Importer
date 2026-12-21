# Change proposal

## Problem and intended outcome

The repository has two test runners. The frontend uses Vitest; the intake server, contracts, media decoder and test kit use Node's built-in runner through `tsx`. Each has its own mocking and fake-timer API, its own placement guard wiring, its own report format and its own rules in the testing guides, and the CI report tooling reads both.

This change moves those four packages to Vitest. Assertions stay on `node:assert`. Every test keeps its name and outcome, and CI keeps the same check names.

## Change identity and linked items

- Change: `bi-064-node-tests-on-vitest`.
- Linked item: BI-064 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md), which owns its status, priority and size.
- Fixes no known issue.

## Current behavior and evidence

Test files on `main` at `8270c6df7`:

| Package         | Test files | Runner                                        |
| --------------- | ---------- | --------------------------------------------- |
| `frontend`      | 300        | Vitest 5.0.5                                  |
| `intake-server` | 381        | `node:test` through `tsx`                     |
| `contracts`     | 50         | `node:test`                                   |
| `media-decoder` | 8          | `node:test`                                   |
| `test-kit`      | 7          | `node:test`                                   |
| `tooling`       | 52         | `node:test` (`.cjs`, `.mjs`)                  |
| `e2e`           | 7          | Playwright, plus one `node:test` fixture test |

A trial on branch `spike/vitest-for-node-packages` (commit `5671b4515`, 2026-12-15) converted 153 files with a throwaway codemod and ran them under Vitest 5.0.5 with `pool: 'forks'`. Times are wall-clock on a laptop under heavy load from other work (load average about 20), each runner run alternately:

| Files                                                        | Tests                                                | Built-in runner | Vitest      |
| ------------------------------------------------------------ | ---------------------------------------------------- | --------------- | ----------- |
| `test-kit`, all 7                                            | 39 and 36 (three subtests folded into their parents) | 1.0–1.6 s       | 1.3–2.3 s   |
| `media-decoder`, all 8                                       | 114                                                  | 19.5–21.8 s     | 17.7–21.6 s |
| `intake-server` unit, 132 of 135                             | 1,024                                                | 48–65 s         | 31–39 s     |
| Three intake integration files on the test PostgreSQL server | 8                                                    | 7.9–12.5 s      | 5.8–9.2 s   |
| One intake functional file that starts a child process       | 1                                                    | 16–30 s         | 14–18 s     |

Every converted test passed. In one of three unit runs each runner failed a few timing-sensitive tests under that load. What the trial found beyond the mechanical import change:

- **Subtests.** `t.test()` has no Vitest equivalent. It is used at 24 sites in 11 files (10 intake-server, 1 test-kit).
- **Helpers typed on the old context.** `ownedResources` in `test-kit/src/owned.ts` and seven modules under `intake-server/tests/support` take the built-in runner's test context and call its `after`. 23 intake test files pass their context to `ownedResources`.
- **Automatic undo.** The built-in runner restores a test's mocks and fake timers when the test ends. Vitest does so only when configured.
- **The placement guard.** The frontend's Vitest guard loaded in the intake server but applied the frontend's stricter rules, refusing temporary-file writes the intake rules allow.
- **JUnit shape.** Vitest names a suite by file and a case as `suite > case`; the built-in runner names a suite by its `describe` and gives the file as an attribute.
- **App images.** `tooling/deployment/images/app.Dockerfile` installs with `--prod`, so Vitest is not in an app image. The VM smoke scripts run nine mounted test files inside those images with `node --import tsx --test`.

Not tried: sharded CI runs, the serial functional files, Docker decoder tests, coverage, and `contracts`.

## Scope and non-goals

In scope:

- `test-kit`, `media-decoder`, `contracts` and `intake-server` tests run by Vitest, with per-kind projects, the placement guard, the one-outer-`describe` rule and the 60-second default timeout kept.
- CI jobs, shard and tier reports, speed budgets, coverage and the single-file database command moved to Vitest's output.
- The testing guides and code guidelines.

Non-goals:

- Rewriting assertions to `expect`. `node:assert` stays.
- `tooling` tests and the `e2e` fixture test. They test standalone Node scripts and gain nothing from the move.
- The nine VM-mounted test files, which stay on the built-in runner because app images carry no dev dependencies. Adding Vitest to app images is out of scope.
- Changing what any test asserts, or its kind.
- `backend`.

## Reuse and dependency assessment

Vitest 5.0.5 is already a root dev dependency, with the frontend's projects, runner (`frontend/scripts/vitest-runner.mjs`), placement guard (`tooling/test-placement/vitest-guard.mjs`), collection check and budget tooling built on it. Extending that stack adds no dependency. Staying on the built-in runner costs nothing now but keeps two of everything. Jest or another runner would add a third stack and was not considered further.

Vitest behaviours the design relies on were each exercised in the trial on 5.0.5: `pool: 'forks'`, `vi.spyOn`, `vi.useFakeTimers` with `toFake` and `now`, `onTestFinished`, the JUnit reporter and positional file filters. `--shard`, `globalSetup`, `fileParallelism` and the JSON reporter are used by the frontend or documented but were not exercised for these packages; task 1 proves each before a tier depends on it.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`.

## Impact and dependencies

- Every test file in the four packages changes its runner import; about 60 also change mock, timer or cleanup calls.
- `bi-052-intake-services-and-repositories` (BI-052), `bi-055-inject-the-clock` (BI-055) and `bi-063-group-source-folders` (BI-063) are editing or moving the same test files. This change starts its intake-server PRs after BI-052 is archived and BI-063's intake moves have merged, and converts time mocking after BI-055's test changes land.
- CI check names and the required checks in the ruleset do not change.

## Open decisions and assumptions

- Assumed: CI speed follows the laptop trial. Task 1 measures it on a CI runner before the larger tiers move.
- Open for Mitch, not blocking: whether app images should later carry Vitest so the nine mounted tests can move too.
