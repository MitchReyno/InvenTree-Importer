# Design

## Flags

`.github/scripts/ci_paths.py` sets both flags. They are separate from the list of checks, because "run every check" must not mean "run it ten times over".

| Event                 | `deep`                                                     | `deep-contracts`                           |
| --------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| Pull request          | Test kit, `deep-files.json` or the workflows that run deep | The comparison's inputs or those workflows |
| Pull request, no diff | On                                                         | On                                         |
| Push to `main`        | Off                                                        | Off                                        |
| Nightly or manual     | On                                                         | On                                         |

One flag was rejected: each change to the contracts' rewriter would then run every deep test, when one job covers it.

## Where each deep test runs

- **Unit suites** switch profile in the job that always runs them. In one job each, on slower runners, the intake unit step took 16 minutes and the frontend component step 18 or more, so each runs as two shards. A deep run gives every shard 30 minutes instead of 20.
- **Tier files** run for up to 12 minutes each on top of shards that take 15, so they run in their own jobs, **Integration deep** or **Functional deep**. Each of the slowest has a job, and quick files of one kind share one. The shards leave those files out (`INTAKE_TEST_DEEP_ELSEWHERE`), and the rollup fails if a shard runs one or misses any other.
- **The contracts comparison** takes up to 20 minutes, as long as a step may in Packages and tooling, so it has a job. The sample is then left out there, and the collected-files check is told so (`--elsewhere`).

The required checks keep covering what moved: **Integration** and **Functional** require their tier's deep jobs, and **Packages and tooling** is now a rollup of its tests and the comparison. A separate rollup for the deep jobs was rejected, because a required check would pass while a test it used to run failed.

Separate jobs for every deep suite were rejected, since they would repeat the unit suites.

## Consequences

- A deep run does not measure the integration and functional tiers' coverage. Coveralls carries the last figure forward.
- Test speed does not judge a run with `deep` set.
- Nightly and manual runs now include every suite, not only the deep tests. GitHub counts a skipped check as passed, so a manual run that skipped one would hide its failure on a pull request's commit. They skip Lint and Coverage: a skipped caller reports no `Lint / …` check at all.
- The concurrency group names the event, so a push to `main` does not cancel the nightly run.

## Persisted state

None.

## Verification strategy

Core flows: none, since no application behaviour changes.

- Python and Node tests resolve the workflows' conditions, and hold the matrix equal to `deep-files.json`.
- This pull request changes the workflows, so its own CI run sets both flags and runs every new job.
- After merge, a manual run checks the nightly path, which a pull request cannot reach.
