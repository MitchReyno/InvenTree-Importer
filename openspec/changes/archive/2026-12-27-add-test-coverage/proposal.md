# Change proposal

## Problem and intended outcome

Nothing in the repository measures which code the tests run. A reviewer cannot see whether a pull request's new code is exercised, and nobody can see which modules have no tests at all.

The outcome sought, as requested:

- One command collects coverage for the TypeScript suites on a developer machine.
- CI collects the same coverage for the suites it runs.
- Each pull request shows a coverage report: the project's overall coverage, the change against the base, and a per-file view.

## Change identity and linked items

The change is `add-test-coverage`. Branches and commit and PR subjects carry that name.

Linked BI entries: None. The work was requested directly and is test tooling; it changes no product behavior and has no index item.

## Current behavior and evidence

Observed on `main` at `8285c97a8`, 2026-12-15:

- The frontend runs Vitest 5.0.5 in six projects (`frontend/vite.config.ts`). No coverage provider is installed.
- `contracts`, `media-decoder`, `test-kit` and `intake-server` run Node's test runner through `tsx` (`node --test`, pinned Node 24). No script passes a coverage flag.
- The backend runs pytest, and `e2e` runs Playwright. Neither measures coverage.
- No workflow writes to a pull request. Reports go to the job summary and to artifacts (`test.yml`, `intake-tests.yml`).
- CI is path-filtered (`.github/scripts/ci_paths.py`) and skips the heavy jobs on a draft, so one pull request's run covers only part of the code.
- Several runs are gated on time: each fast Vitest project and each package's `test:unit` run has an enforced elapsed gate, and unit and component files have enforced budgets ([TESTING.md](../../../../TESTING.md#speed-budgets)).

Measured in this worktree on 2026-12-15 (one run each, on a machine with other work running):

| Suite                      | Plain | With coverage | Result with coverage                                                                                   |
| -------------------------- | ----- | ------------- | ------------------------------------------------------------------------------------------------------ |
| `intake-server` unit files | 44 s  | 57 s          | 3 tests failed on real-time limits; the same two files passed three times when run alone with coverage |
| Frontend, all projects     | 122 s | 183 s         | 13 files failed, all on test or hook timeouts                                                          |
| `contracts` unit files     | –     | passed        | 61 `src` files reported, mapped to their `.ts` paths                                                   |

So coverage works through `tsx` and Vitest, costs 30 to 50 percent more time, and makes time-sensitive tests fail under load.

A small probe of Node's coverage with a spawned child showed that a child that exits is counted, and a child killed by `SIGKILL` or an unhandled `SIGTERM` writes nothing.

## Scope and non-goals

In scope:

- Coverage for the frontend, `contracts`, `test-kit`, `media-decoder` and the `intake-server` unit and policy tests, through one root command.
- CI jobs that run that command and upload the results to Coveralls, with a summary on the job page and the reports kept as an artifact.
- Coverage for the `intake-server` integration and functional tiers in CI, as a second step once the first has shown how Coveralls behaves.
- Documentation of the command, the CI jobs and the limits.

Non-goals:

- No coverage threshold and no new required check. The first aim is to see the numbers.
- No coverage inside the existing test jobs. The measurements above show it would put required checks and time gates at risk.
- The Python backend, which is to be decommissioned.
- The end-to-end journeys, the tooling tests under `tooling/tests/` and the nightly `deep.yml` run.
- Pull requests from forks. The repository is personal, and a fork's token cannot report to Coveralls.

## Reuse and dependency assessment

Collection:

| Option and relevant version                                  | Goal fit and strengths                                                                               | Limitations, risks and total adoption cost                                                                   | Primary evidence and date checked                                    | Unknowns / proof of fit                |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------- |
| `@vitest/coverage-v8` 5.0.5 for the frontend                 | Vitest's own provider, same version as the runner; reports files no test loads; writes lcov and HTML | One dev dependency; slower runs                                                                              | Run in this worktree, 2026-12-15: 618 files, lcov written            | None for collection                    |
| Node 24 `--experimental-test-coverage` for the Node packages | Built into the pinned runtime; no dependency; maps through `tsx` to `.ts` paths; writes lcov         | Experimental flag; reports only files a test loads; no HTML                                                  | Run in this worktree, 2026-12-15, on `contracts` and `intake-server` | Behaviour on a later Node major        |
| `c8` 10 for the Node packages                                | Reads the same V8 data without script changes; HTML; can count unloaded files                        | One more dependency; not tried here, since running it outside the lockfile was not permitted in this session | Not checked                                                          | Whether it maps `tsx` output correctly |
| Istanbul instrumentation                                     | Independent of V8                                                                                    | Needs a build step that neither runner has                                                                   | Not investigated further                                             | –                                      |

Reporting on pull requests:

| Option and relevant version                | Goal fit and strengths                                                                                                                                             | Limitations, risks and total adoption cost                                                                       | Primary evidence and date checked                                                                                                                                                      | Unknowns / proof of fit                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Coveralls, `coverallsapp/github-action@v2` | Free for public repositories; merges parallel uploads into one build; carries a missing flag forward from an earlier build; comment and status on the pull request | Outside service; the owner must enable the repository there                                                      | [Pricing](https://coveralls.io/pricing), [parallel builds](https://docs.coveralls.io/parallel-builds), [action README](https://github.com/coverallsapp/github-action), read 2026-12-15 | Comment contents; carry-forward rules; any free-tier limit. All three are checked on the first real run |
| Codecov                                    | Same features                                                                                                                                                      | Project coverage, flags and carry-forward are not in the free plan                                               | [Pricing](https://about.codecov.io/pricing/), read 2026-12-15                                                                                                                          | –                                                                                                       |
| A script in this repository                | No outside service; full control                                                                                                                                   | A merge, a carry-forward from `main` and a comment writer to build and own; one job needs `pull-requests: write` | `.github/scripts/shard_report.py` shows the existing pattern                                                                                                                           | –                                                                                                       |

Recommended: `@vitest/coverage-v8` and Node's built-in coverage for collection, and Coveralls for reporting. Both collectors are proved here and add one dependency between them. Coveralls supplies the shard merge and the carry-forward, which are the costly parts of an in-repo script. The owner chose Coveralls on 2026-12-15, with the in-repo script as the fallback if the first real run falls short. The collection work is the same for both.

Custom code is limited to a small runner that sets the output directory, runs each suite, sums the lcov totals and writes a summary. No package owns that orchestration across two runners.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`: it adds test tooling and CI jobs and changes no product behavior.

## Impact and dependencies

- Package manifests: one dev dependency in `frontend`, a coverage clause in four `test` scripts, a `test:coverage` script in `frontend`, and a root `coverage` script.
- `frontend/vite.config.ts` gains a `coverage` block.
- New `tooling/test-coverage/` runner with tests under `tooling/tests/`.
- New `.github/workflows/coverage.yml`, called from `ci.yml`. `ci_paths.py` learns the new tooling path.
- `.gitignore` ignores the `coverage/` output directory.
- [TESTING.md](../../../../TESTING.md) documents the command and the limits.
- External prerequisite: the owner signs in at coveralls.io and enables the repository. Until then uploads fail without failing CI.

## Open decisions and assumptions

- Assumption: coverage jobs skip on a draft, as the other heavy jobs do.
- Assumption: no threshold now. Adding one later is a small follow-up once the numbers are known.
- Open: how the integration and functional tiers run with coverage. The design records the options, and the second delivery step decides with the first step's CI evidence.
