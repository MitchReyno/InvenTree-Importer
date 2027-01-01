# Tasks

## PR delivery map

| PR   | Scope                           | Tasks         | Branch                                    | Gate                                   |
| ---- | ------------------------------- | ------------- | ----------------------------------------- | -------------------------------------- |
| PR-A | The flags, jobs, tests and docs | Tasks 1.1–1.5 | `ci/run-deep-tests-in-ci`                 | After #1737; clean review and green CI |
| PR-B | Frontend limits in a deep run   | Task 1.6      | `ci/run-deep-tests-in-ci-frontend-limits` | After PR-A                             |
| PR-Z | Archive                         | Task 2        | `docs/run-deep-tests-in-ci-archive`       | After PR-B and a passing manual run    |

## 1. Run the deep tests from ci.yml

- PR delivery: PR-A, and PR-B for 1.6.

- Outcome: one workflow, in which no test runs twice for a commit.

- Verification: `python3 -m unittest discover -s .github/scripts`, `pnpm test:tooling`, and this pull request's own deep run.

- [x] 1.1 Add the two flags and the nightly and manual triggers.

- [x] 1.2 Switch the unit suites' profile, and move the tier files and the contracts comparison into their own jobs.

- [x] 1.3 Keep the shard, collected-files, coverage and speed checks right in a deep run.

- [x] 1.4 Delete `deep.yml` and update the docs and the plan that names it.

- [x] 1.5 Confirm on this pull request's run that each new job passed and no test ran twice.

- [x] 1.6 Give the frontend component suite the time it needs at the deep profile.

## 2. Check the nightly path and archive

- PR delivery: PR-Z.
- [x] 2.1 Start a manual run on `main` and confirm that it passes.
- [x] 2.2 Archive the change, following `openspec/schemas/bench-intake/guides/archive.md`.
