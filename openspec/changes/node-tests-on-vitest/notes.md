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
