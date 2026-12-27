# Design assessment

## Context and grounding

The [proposal](proposal.md) holds the evidence. The points that shape the design:

- Two runners: Vitest for the frontend, Node's test runner through `tsx` for the four Node packages. Each has a working V8 coverage path that writes lcov.
- Coverage makes the suites 30 to 50 percent slower, and time-sensitive tests then fail under load.
- The existing test jobs are required checks with enforced time gates and budgets.
- CI runs only the suites a pull request's paths select, and none of the heavy ones on a draft.

The change is small in code and adds no architecture: one runner script, script clauses, one workflow.

## Goals and constraints

- One command gives the same measurement locally and in CI.
- Measuring coverage never changes the result or the timing of a required check.
- A pull request shows project coverage even when its run covered only some suites.
- An outage or refusal at Coveralls never fails CI.

## Decisions and alternatives

### Coverage runs apart from the test jobs

**Superseded, 2026-12-17.** [bi-066-test-coverage-obligations](../../bi-066-test-coverage-obligations/design.md#coverage-in-the-test-jobs) task 11 reversed this decision at the owner's request: the test jobs measure as they run, `coverage.yml` and `coverage-main.yml` are deleted, and one `Coverage` job in `ci.yml` gathers the reports. [TESTING.md](../../../../TESTING.md#coverage) describes the workflow as it is. The text below is the first design, kept for its reasoning.

Coverage is measured by its own runs: locally by `pnpm coverage`, and in CI by jobs in a new `coverage.yml`. The existing jobs, scripts' default behavior, gates and budgets are untouched.

Rejected: switching coverage on inside the existing jobs. It saves runner time, but the measured slowdown would move every elapsed gate and file budget, and the timing failures seen locally would land on required checks.

Accepted cost: each covered suite runs twice in CI. The repository is public, so the runner minutes are free, and the jobs run in parallel with the others.

### A coverage run tolerates failing tests in CI

**Superseded, 2026-12-17.** CI no longer runs `pnpm coverage`, and the `--tolerate-test-failures` option is gone: the test job's own result says whether the tests passed, and the `Coverage` job marks a failed job's levels and uploads nothing for them ([bi-066-test-coverage-obligations](../../bi-066-test-coverage-obligations/design.md#coverage-in-the-test-jobs)). The text below is the first design.

`pnpm coverage` runs every selected suite even when one fails, writes whatever reports were produced, and exits non-zero if any suite failed. With `--tolerate-test-failures` it exits zero when every suite wrote a report, and names the failed suites in its output and summary. A suite that wrote no report, or an empty one, fails the command with or without the flag. CI passes that flag.

The required test jobs remain the judge of whether tests pass. A coverage job that went red on a timing failure would teach readers to ignore it. A suite that fails under coverage still reports what ran. Its figures are incomplete for that run, lower or higher than a passing run's, and the summary names the suite.

The frontend's coverage script raises the test timeout to 120 s, as `deep.yml` does, and the hook timeout to the same, so slower runs time out less often.

### Scripts opt in through `COVERAGE_DIR`

Each Node package's `test` script gains one optional clause, in the form the scripts already use for JUnit output:

```text
${COVERAGE_DIR:+--experimental-test-coverage '--test-coverage-include=src/**' '--test-coverage-exclude=**/*.test.ts' --test-reporter=lcov --test-reporter-destination=$COVERAGE_DIR/<package>/lcov.info}
```

Unset, the script runs exactly as before. `contracts`, `media-decoder` and `test-kit` name the `spec` reporter only when `TEST_JUNIT` is set; their `test` scripts now name it always, because naming any reporter replaces the default. Node's default is already `spec` when output is piped (checked 2026-12-15), so the output does not change.

The frontend gets a `test:coverage` script and a `coverage` block in `vite.config.ts`: the V8 provider, the include and exclude lists that [TESTING.md](../../../../TESTING.md#coverage) describes, `text-summary`, `lcovonly` and `html` reporters, a report even when tests fail, and the reports written under the root `coverage/frontend/`. Its `test` script is unchanged.

Rejected: passing the flags through `NODE_OPTIONS` from the runner, with no script change. Every Node process in the tree would inherit them, including children a test starts, and a child that ran tests would overwrite the report.

The placement check reads test scripts. It drops `${VAR:+…}` clauses and ignores tokens that start with `--`, so the new clause does not change which files a script owns (`tooling/test-placement/check.cjs`, `collectedPatterns` and `scriptRunnerArguments`). Each glob flag is quoted whole, because `tooling/tests/test-scripts.test.mjs` reads any quoted token that starts with `src/` or `tests/` as a test-file glob.

### One small runner owns orchestration

`tooling/test-coverage/run.cjs`, run as `pnpm coverage [suite…]`:

1. Takes suite names from a fixed table: `frontend`, `contracts`, `test-kit`, `media-decoder`, `intake-server`. No names means all.
2. Clears and creates `coverage/<suite>/` at the repository root, and sets `COVERAGE_DIR` to `../coverage`. Each script runs in its package directory, so the relative path reaches the root directory without the checkout path passing through the shell.
3. Runs each suite's script through pnpm, inheriting the terminal.
4. Reads each `lcov.info`, sums lines, functions and branches found and hit, and prints one table: a row per suite and a total.
5. With `--summary-file <path>`, appends the same table as Markdown. CI passes `$GITHUB_STEP_SUMMARY`.

It parses only lcov's `LF`, `LH`, `FNF`, `FNH`, `BRF` and `BRH` lines and its `end_of_record` markers, and adds a record's counts to the totals only when the record is complete. It does not merge reports: each suite's paths are relative to its own package, and Coveralls merges uploads on its side.

The pure parts (argument parsing, the lcov totals, the table) are separate functions with unit tests in `tooling/tests/coverage.test.cjs`. The file is `.cjs`, as the guidelines require for standalone tools.

### Coveralls gets one upload per suite and one closing call

**Superseded, 2026-12-17.** [bi-066-test-coverage-obligations](../../bi-066-test-coverage-obligations/design.md#coverage-in-the-test-jobs) task 11 reversed this decision at the owner's request: the test jobs measure as they run, `coverage.yml` and `coverage-main.yml` are deleted, and one `Coverage` job in `ci.yml` gathers the reports. [TESTING.md](../../../../TESTING.md#coverage) describes the workflow as it is. The text below is the first design, kept for its reasoning.

`coverage.yml` is a reusable workflow with the `frontend`, `intake` and `draft` inputs the other workflows take. `ci.yml` calls it for pull requests, with the groups the changed paths select. `coverage-main.yml` calls it for every push to `main` with both groups selected, with no concurrency group, so each push has its own run and none is cancelled. `ci.yml` cannot give `main` its builds: a later push cancels its run, and a push's changed paths can select no group. Coveralls needs a build on `main` to compare a pull request with.

| Job             | Runs when                                          | Suites                                                    | Flags uploaded                                                 |
| --------------- | -------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------- |
| Frontend        | `frontend` and not a draft                         | `frontend`                                                | `frontend`                                                     |
| Intake packages | `intake` and not a draft                           | `contracts`, `test-kit`, `media-decoder`, `intake-server` | `contracts`, `test-kit`, `media-decoder`, `intake-server-unit` |
| Report          | either job above was selected, whatever its result | –                                                         | closes the build                                               |

- Each upload step uses `coverallsapp/github-action@v2` with `parallel: true`, a unique `flag-name`, the suite's `lcov.info`, `base-path` set to the package directory, and `fail-on-error: false`. Every Coveralls step is also `continue-on-error`, because the action can fail while it installs its reporter, before `fail-on-error` applies.
- The Report job sends `parallel-finished: true` with `carryforward` listing every flag, so a suite the run skipped keeps its last figures.
- Each job appends the runner's table to its summary and keeps `coverage/` as an artifact for 14 days. The frontend's artifact includes the HTML report.
- The jobs need no new permission: the action uses the workflow's default token to name the repository. Coveralls posts the comment and the status itself.
- Coverage jobs are not required checks.

A test in `tooling/tests/coverage.test.cjs` reads `coverage.yml` and checks that the flags uploaded and the `carryforward` list are the same set, and that every suite in the runner's table is uploaded. A flag missing from the list would silently drop out of project coverage on any run that skipped its job.

`ci_paths.py` adds `tooling/test-coverage/` to the paths that select the intake checks, so a change to the runner runs its tests. A workflow change already selects every check.

### Integration and functional tiers follow as a second step

These tiers hold most of the intake server's route and database coverage, and they are the costliest and most load-sensitive runs. They are delivered after the first step, so its real run can settle the Coveralls unknowns cheaply.

**Superseded, 2026-12-17.** [bi-066-test-coverage-obligations](../../bi-066-test-coverage-obligations/design.md#coverage-in-the-test-jobs) task 11 moved coverage into the test jobs, so the second step adds no clause and no coverage shards: the existing shards set `TEST_COVERAGE_DIR` and the one `Coverage` job gathers their reports ([task 4](tasks.md)). The text below is the first plan, kept for its reasoning.

The second step adds the same `COVERAGE_DIR` clause to `test:pg`, `test:functional:parallel` and `test:functional:serial`, with a report name per script and shard, and coverage shards that upload one flag each. Two layouts are open:

- An input on `intake-tests.yml` that adds coverage shards beside the existing ones, reusing its service, environment and step anchors.
- The shards in `coverage.yml`, repeating that setup.

The step decides with the first step's evidence and records the choice in `notes.md`. Either way the rule above holds: the required shards do not change.

### A repository variable switches each kind on or off

Added 2026-12-18, at the owner's request. Measuring a tier inside its required shards means a test that fails only when measured blocks every merge, and taking the measurement out again should not need a pull request.

- **The switch.** The repository variable `TEST_COVERAGE_KINDS` lists the kinds of test that measure. A kind is a level of the table of runs: `unit`, `other`, `integration`, `functional`. Unset, the default is `unit`, `other` and `integration`. `none` by itself switches every kind off, since a variable cannot be empty; beside other words it adds nothing.
- **One reader.** `tooling/test-coverage/kinds.cjs` reads it in the `Changed paths` job and hands on two JSON lists: the kinds that are on, and the words that name no kind. The test workflows take the first as an input, and each measuring step names its report directory only when its kind is in the list. An empty name measures nothing, which is the rule the Vitest configs already had. The frontend's run script is given the list and applies it to each project's run.
- **The collector knows.** A level whose kind is off has the outcome `off`: it has no row, it is named under the table, it is never uploaded, and a report found for it fails the job as a report from a skipped job does. With `unit` off, the written-lines rule is told that no unit level was measured.
- **A mistyped word** switches nothing on and fails the `Coverage` job, which names it. Rejected: failing `Changed paths`, a required check, which would block every merge on a typing mistake; and ignoring the word, which would let a mistake pass for "off".
- **The tiers' parts.** `integration` has parts `shard-1` to `shard-4`, and `functional` has those and `serial`. The matrix rows of `intake-tests.yml` name each shard's level and part, and one shared step builds the directory from them. A tier baseline measures another commit and hands on no list, so it measures nothing.
- **The tier's result** is its matrix job's: a level is measured only when every shard passed and every part is whole.

Rejected:

- A checked-in setting. It has review and history, and it needs a pull request, which is what the owner wanted to avoid when a required shard starts failing.
- A switch read by the Vitest configs. Every config would need the kind of the run it is in, and the frontend's config cannot import the tooling.
- One variable for each kind. Four settings to keep in step, for the same information.

## State, authority and failure behavior

No persisted application state changes. The only new files are reports under the ignored `coverage/` directory, which the runner clears per suite before each run.

Failure behavior as first delivered. The tolerance option and the Report job are gone; [the runner guide](../../../../docs/test-runners.md#coverage) describes the `Coverage` job that replaced them:

- A suite that fails: the runner continues, reports it, and exits non-zero unless told to tolerate it.
- A suite that writes no report, or one with no complete source record: the runner removes an empty report, its row says so and the command fails even when test failures are tolerated, so the coverage job fails. That job is not a required check. The other suites' uploads still run, the missing suite's upload finds no file and does not fail its step, and the flag is carried forward.
- Coveralls unreachable or the repository not enabled there: uploads fail quietly. The job summary and the artifact still hold the figures.
- A failed coverage job: the Report job still closes the build, and the missing flags are carried forward.
- A run cancelled before its Report job starts makes no closing call. The run that replaced it decides by its own draft state and changed paths whether it measures and closes a build.

Authority: the workflow uses the default token with read permission. No secret is added.

## Verification strategy

| Outcome or risk                                                                                    | Check                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The lcov totals and the table are right                                                            | Unit tests on fixture lcov text with independently counted totals, including an empty report and a missing file                                                        |
| Argument handling: unknown suite, no suites, the tolerate and summary flags                        | Unit tests on the parser                                                                                                                                               |
| Flags and `carryforward` agree                                                                     | The workflow test described above                                                                                                                                      |
| Scripts still select the same test files                                                           | `pnpm lint:tests` and `pnpm test:tooling` (placement, scripts and suite inventory tests)                                                                               |
| Unset `COVERAGE_DIR` leaves each script's behavior as it was                                       | Run each package's `test` before and after and compare pass counts                                                                                                     |
| The command works end to end                                                                       | `pnpm coverage` locally for every suite; reports present and the table printed                                                                                         |
| The workflow is valid and the jobs run                                                             | The first pull request's CI run once it is marked ready                                                                                                                |
| Coveralls shows project coverage, the comparison and a comment, and carries a skipped flag forward | Read on the first real runs: the pull request's build and a later run that skips one job. This needs the repository enabled at Coveralls and cannot be checked locally |

The runner's unit tests are written first. The workflow and script changes have no test-first form beyond the checks above.

## Migration, rollout and recovery

No migration. Rollout was the merge of the first pull request, with uploads accepted by the workflow's own token. The repository has not been claimed at Coveralls, so pull requests get no status or comment. To withdraw coverage as it now stands: remove the `coverage` job from `ci.yml` and from `draft-check`'s `needs` there, which also ends the written-lines check that job runs; in `test.yml` and `intake-tests.yml`, remove the `TEST_COVERAGE_DIR` settings, the `coverage` argument the frontend step gives `vitest-projects.cjs`, and the `coverage-part-…` uploads; and update the workflow assertions in `tooling/tests/coverage.test.cjs` and `.github/scripts/test_ci_paths.py` that hold them. Nothing else depends on them. (`coverage-main.yml`, which the first design told a maintainer to delete, is already gone.)

## Risks and open decisions

- **Coveralls unknowns.** Its documentation does not say what the comment contains, how far back a carry-forward looks, or whether the free tier withholds a feature. The first real runs answer these. If project coverage or carry-forward does not work, the fallback is the in-repo script from the proposal, and the collection work stands.
- **Node packages report only files a test run loads.** Superseded: every package now counts its source files, loaded or not ([the runner guide](../../../../docs/test-runners.md#coverage)). As first delivered, a source file nothing loads, directly or through another module, is absent from the report, so a package's figure is higher than it would be with every file counted. The frontend counts files no test loads. [TESTING.md](../../../../TESTING.md#coverage) states exactly what each runner counts. The integration and functional tiers load most of the server, which narrows the gap for `intake-server`.
- **Killed children are not counted.** A process a test stops with `SIGKILL`, or with a `SIGTERM` it does not handle, writes no coverage. This affects the second step's functional tier and is recorded there.
- **No HTML report for the Node packages locally.** They write lcov, which editor coverage extensions read, and the terminal table lists uncovered lines. Coveralls gives the per-line view for CI runs.
- **Experimental flag.** `--experimental-test-coverage` may change in a later Node major. The pinned `.node-version` controls when that is met.
- **Coverage figures from a run with failed tests are incomplete.** The summary names the failed suites.
- **Decided, 2026-12-17:** there are no coverage shards. The existing integration and functional shards measure, one part each, as task 4 now says.
- **The switch has no review and no history.** Anyone who can change the repository's variables can turn a kind off, and with `unit` off the written-lines rule judges nothing. The `Coverage` job's summary names the kinds each run measured, and that is the only record.
- **A switched-off level's Coveralls figures go stale.** The closing call carries its flag forward from the last build that measured it.
- **A run that cannot read the variable gets the default.** That is the same as an unset variable, so such a run measures the integration tier.
- **The functional tier is off by default**, and unproved while measured: nothing has run its shards with measurement on. Switching it on is the test.
