# Implementation notes

## Open items

- Open for Mitch, not blocking: whether app images should carry Vitest so the nine VM-mounted tests can move off the built-in runner.
- The trial did not run sharded CI, the serial functional files, Docker decoder tests, coverage or `contracts`. Task 1.8 and each tier's PR cover them.

## Plan review

### Adversarial pass before round 1 (2026-12-15)

Tried the plan against the tree at `8270c6df7` and the trial branch:

- The guard. `intake-server/TESTING.md` applies it to all six scripts, including the functional rule; the first draft wired it for unit and policy only. Fixed in the design.
- Concurrency. The shared runner fails a file with a concurrent case, and 27 files set `concurrency`. The conversion table now removes the option instead of leaving it open.
- App images. The image installs with `--prod`, so the nine mounted tests cannot run Vitest; they stay, and support modules import nothing from `vitest`.
- A mixed-runner period. Kinds are selected by suffix in both runners, so task 3.3's collection check can show each file runs once.
- Other changes in flight. Prerequisites name BI-052, BI-055 and BI-063.

Nothing else found.

### Round 1 (commit 47f0844ff, 2026-12-15)

Five blocking findings, fixed in the plan:

1. `deep.yml` and `run-media-pg.cjs` call the built-in runner on named files and had no owner. PR-D and PR-E now move their entries and dispatch the deep workflow.
2. The functional rule's verdict comes from a `node:test` hook and the exit path, so loading the policy under Vitest would not enforce it. The shared runner now gives the verdict, with three fixtures.
3. The budget report takes one Vitest report and labels it `frontend`. PR-A extends it to several labelled reports beside JUnit, with fixtures for an over-budget file and a missing report.
4. The mounted script added a sixth functional report that the rollup and verifier do not expect. It now runs inside the serial job and merges into that job's report.
5. Folding subtests could lose a parent's own assertions. Each subtest file gets a reviewed mapping, the comparison is structured, and the comparator is tested. `test-kit`'s cleanup tests keep a real test boundary.

Non-blocking, fixed: the collection check and checks that quote old flags move with the first script change; the conversion table gains skip reasons, timer reset, mock call APIs and suite timeouts; teardown order is characterised; the coverage provider is named and verified.

These findings share one cause: consumers of the built-in runner outside the package scripts. Search used to list them: `git grep -lE "tsx --test|--test-reporter|--test-shard|--test-name-pattern|node:test" -- .github tooling intake-server/scripts '*/package.json'`. Every match is now named in the design or is one of the kept `node:test` users (`tooling` tests, `e2e`, and the smoke scripts `smoke.sh` and `live-tools.sh`, which run mounted files).

### Adversarial pass before round 2

Tried each fix: the merge into the serial report against a serial job that fails before the mounted step (the job fails, so the rollup fails, as now); the functional verdict against a file whose only case skips at run time (counts as skipped, passes); the labelled budget inputs against a package with both runners in one job during the change (intake has, by kind: its JUnit and Vitest inputs carry different files, checked by the collection check); the kept `test-kit` `node:test` file against the collection check's allowed list (listed). Nothing new found.

### Round 2 (commit a43f47e13, 2026-12-15)

Three blocking findings: `test:files` and `run-media-pg.cjs` can select files owned by different runners; the host-decoder contention check runs named cases with the built-in runner and reads its output; and a baseline replay of an older commit would call a script that commit lacks.

All three, and round 1's first finding, are one class: callers that start a runner on named files outside the package scripts. Patching each was not converging, so the design changed instead. One launcher routes each named file to its owning runner and every such caller uses it; a policy test refuses a direct runner call anywhere else; and the mounted run and merge sit inside `test:process:serial`, so the workflow's shape does not depend on the commit it measures.

Searches for the class: `git grep -lE "tsx --test|node --test|--import tsx --test|vitest run"` and, for calls written as argument lists, `git grep -lE "'--test'|ℹ pass"`, both over `.github`, `tooling`, `intake-server/scripts`, `intake-server/tests/support` and `intake-server/tests/qualification`. Matches outside the package scripts and tooling tests: `deep.yml`, `ci.yml` (only `tooling`'s own tests, out of scope), `run-media-pg.cjs`, `dev-services.cjs` (`test:files`), `tests/qualification/host-decoder-contention.ts`, and the smoke scripts `smoke.sh` and `live-tools.sh`. The first four move to the launcher; the smoke scripts are the named exception.

### Adversarial pass before round 3

Tried the launcher against each caller's contract: `test:files` with a serial file (one at a time, last), `run-media-pg.cjs` (no sweep), the contention check (a name filter, one case per side, either runner), the deep workflow (timeouts passed through), and a replay of an old commit (its own scripts run; no launcher is required of it, because the workflow calls only package scripts). Tried the policy test against the kind commands in package scripts and the smoke scripts (allowed) and a new helper script (refused). Nothing new found.

### Round 3 (commit 06593984e, 2026-12-15)

The reviewer confirmed the launcher accounts for the existing named-file callers and that the serial-job merge keeps the five-report shape. Four blocking findings in the fixes themselves:

1. The mounted script was called from both `test:process` and `test:process:serial`, so the aggregate ran nine files twice.
2. A filtered media run selects a case that starts no process and would fail the whole-file functional verdict.
3. The contention check can pair with a checkout from before the launcher.
4. The kept `node:test` file in `test-kit` had no script running it.

Findings 1 and 4 share a rule, now stated in the design and enforced by the collection check from PR-A: one owning script per file, each reached once from every aggregate and CI entry point. Findings 2 and 3 are fixed in the launcher's design: a filtered mode without the whole-file verdict, and a path for a checkout with no launcher.

Three rounds have each found new blocking points (5, 3, 4). The later ones are narrower and sit in the fixes rather than the original plan, but the count is not falling. One more round is run on this commit's successor. If it again finds only defects in new fix text, the remaining ones are recorded under the design's risks for the PR that builds the piece, since each of the seven PRs is reviewed on its own.

### Adversarial pass before round 4

Tried the one-owner rule on each package's aggregate (`test`, `test:process`, root `test:intake`) and on the kept `test-kit` file; tried the filtered mode with a filter matching nothing (fails), one case that starts nothing (passes) and a whole-file run through the kind script (verdict kept); tried the contention pairing with an older checkout on either side. Nothing new found.

### Round 4 (commit 3412a4c1e, 2026-12-15)

Two blocking findings, both fixed in the plan:

1. `test-kit`'s kept `node:test` file could run with no row in the budget inputs. The budget step now reconciles its inputs against the collection check's file list.
2. The intake `process.execve` wrapper is installed only on the built-in runner's startup path. The shared guard setup installs it under both runners, with a fixture.

Notes for the delivery PRs, folded in: the ESLint rule covers both runners; the suite-timeout proof uses two short cases that exceed it in sum; deep runs compare executed tuples, not just a green dispatch; the stale sentence about the mounted run's order is gone.

Blocking counts by round: 5, 3, 4, 2.

### Adversarial pass before round 5

Tried the reconciliation against a package with one runner (one report, every file has a row) and with both (the kept file's row required); tried the `execve` wrapper's install on a Vitest fork and on the built-in runner (installed once in each, not twice). Searched `tooling/test-placement/guard.mjs` and `intake-guard.mjs` for other set-up done only on the built-in runner's path: the case counter and the exit verdict (both already in the design) and the `execve` wrapper. Nothing else found.

### Round 5 (commit a9842034b, 2026-12-15)

No blocking finding. Three notes for delivery PRs, folded into the plan: keep the exit-listener guard fixture on the Vitest path (PR-A), map a one-shot mock to `mockImplementationOnce` (conversion table), and show the fast baseline's aggregate run keeps both suites' reports (PR-C).
