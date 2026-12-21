# Implementation and delivery tasks

## Plan context

- [Proposal](proposal.md) and [design assessment](design.md). No new dependency: Vitest 5.0.5 is already in the workspace.
- No delta specs: the change declares `skip_specs: true`, because it changes the test runner and no product behaviour.
- Change name: `bi-064-node-tests-on-vitest`. Every branch and commit or PR subject includes it.
- Linked item: BI-064 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md), which owns its status.
- Fixes no known issue.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work, and stage the `tasks.md` update in the same commit. Leave incomplete actions unchecked. Review, publication, CI and merge actions stay pending until they happen.

## Task map and dependencies

| Task                                    | Type               | Prerequisites                                                                              | Acceptance                                                                                                  |
| --------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| 1. Shared pieces and the small packages | Tooling, test-only | None                                                                                       | Design: undo, adapter, projects, guard, one-suite rule. Verification: leak, guard, suite and case-list rows |
| 2. Contracts                            | Test-only          | Task 1 merged                                                                              | Case-list and speed rows                                                                                    |
| 3. Intake unit and policy               | Test-only, CI      | Task 1 merged; BI-052 archived; BI-063's intake moves merged; BI-055's test changes merged | Case-list, guard, speed rows                                                                                |
| 4. Intake integration                   | Test-only, CI      | Task 3 merged                                                                              | Case-list, shard and speed rows                                                                             |
| 5. Intake functional                    | Test-only, CI      | Task 4 merged                                                                              | Case-list, shard, mounted and speed rows                                                                    |
| 6. Clean up and guides                  | Tooling, docs      | Tasks 2 and 5 merged                                                                       | No `node:test` import outside the allowed list                                                              |
| 7. Sync and archive                     | Docs               | Tasks 1 to 6 merged                                                                        | No unchecked box; overlap check                                                                             |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                     | Tasks | Why this boundary                                                   | Prerequisites and merge order                          | Base, branch and subject                                                                                                     | Gates                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| PR-A   | Shared runner, setup, guard policy, context adapter, lint rule, codemod and the named-file launcher; `test-kit` and `media-decoder` on Vitest | 1     | The pieces every later PR uses, proved on the two smallest packages | None                                                   | `main`, `test/node-tests-on-vitest-shared`, `test(node-tests-on-vitest): shared runner pieces and the small packages (PR-A)` | Review clean on the exact head; CI green                            |
| PR-B   | `contracts` on Vitest                                                                                                                         | 2     | One package, no database                                            | PR-A                                                   | `main`, `test/node-tests-on-vitest-contracts`, `test(node-tests-on-vitest): contracts (PR-B)`                                | As PR-A                                                             |
| PR-C   | Intake unit and policy on Vitest, with their CI jobs, budgets and coverage                                                                    | 3     | The fast tiers, runnable locally in full                            | PR-A and the three other changes' work named in task 3 | `main`, `test/node-tests-on-vitest-intake-fast`, `test(node-tests-on-vitest): intake unit and policy (PR-C)`                 | As PR-A                                                             |
| PR-D   | Intake integration on Vitest, with shards, reports and its deep-workflow entries                                                              | 4     | First tier that needs the database and CI shards                    | PR-C                                                   | `main`, `test/node-tests-on-vitest-intake-integration`, `test(node-tests-on-vitest): intake integration (PR-D)`              | As PR-A, plus the CI case-list comparison and a dispatched deep run |
| PR-E   | Intake functional on Vitest; the nine mounted files in their own script                                                                       | 5     | Child processes and the serial group                                | PR-D                                                   | `main`, `test/node-tests-on-vitest-intake-functional`, `test(node-tests-on-vitest): intake functional (PR-E)`                | As PR-D                                                             |
| PR-F   | Old reporters, flags and codemod removed; guides updated                                                                                      | 6     | Removal after nothing uses them                                     | PR-B and PR-E                                          | `main`, `chore/node-tests-on-vitest-cleanup`, `chore(node-tests-on-vitest): remove the built-in runner's tooling (PR-F)`     | As PR-A                                                             |
| PR-Z   | Archive                                                                                                                                       | 7     | Final step                                                          | PR-A to PR-F merged                                    | `main`, `docs/node-tests-on-vitest-archive`, `docs(node-tests-on-vitest): sync specs and archive`                            | Review clean on the exact head; CI green                            |

## 1. Shared pieces and the small packages

- PR delivery: PR-A.

- Outcome: The shared runner and setup load in Node packages, the guard applies each package's own policy, helpers take either context, and `test-kit` and `media-decoder` run under Vitest.

- TDD: write the leak, guard and top-level-case fixtures first and see each fail under a bare Vitest config, then add the shared pieces.

- Verification: `pnpm --filter @invimport/test-kit test`, `pnpm --filter @invimport/media-decoder test`, `pnpm test:tooling`, `pnpm lint`, `pnpm lint:tests`, `pnpm typecheck`, `pnpm test:frontend` (the runner moved), `pnpm test:intake` and `pnpm db:intake test:files` on two files (the launcher).

- [x] 1.1 Move the Vitest runner to `tooling/test-placement/` and point the frontend at it, with the frontend suite unchanged.

- [x] 1.2 Make the shared runner return to real timers in a Node package's project, and add the leak test.

- [x] 1.3 Make `vitest-guard.mjs` take the package's policy, installing the intake `process.execve` wrapper under both runners, with a guarded fixture per package, the `execve` fixture the exit-listener fixture as a characterisation (a Vitest worker never runs the listener) with a fixture for a launch after the file ends (refused), and move the collection check and the static placement checker to read Vitest projects. Extend the collection check to every script, aggregate and CI entry point, with its fixtures.

- [x] 1.4 Add the top-level-case check to the runner and extend the ESLint rule to both runners.

- [x] 1.5 Write the characterisation test of teardown order. Add `testCleanup` to `test-kit` and use it in `ownedResources` and the seven support modules, importing nothing from `vitest`. Search for tests that register several cleanup hooks and depend on order.

- [x] 1.6 Bring the codemod from the trial branch under `tooling/`, with tests for each row of the conversion table.

- [x] 1.7 Extend the budget report to take several package-labelled Vitest reports beside JUnit, with the over-budget, missing-report and missing-row fixtures and the reconciliation against the collection check, and write the case-list comparator with its mapping input and its delete and duplicate tests.

- [x] 1.9 Convert `test-kit` and `media-decoder`, their scripts, workflow steps, budgets and coverage, updating the tooling tests that quote the old flags. Keep `test-kit`'s `node:test` file for `ownedResources`, run by the package's `test` script, and add the Vitest pair. Run the comparison, the two mutations and `pnpm coverage`.

- [x] 1.10 Add `run-test-files.cjs` with its tests, move `test:files`, `run-media-pg.cjs`, `deep.yml` and the host-decoder contention check onto it, and add the policy test against direct runner calls. Give the launcher its filtered mode and its path for a checkout without a launcher, and qualify the contention check against a commit from before the launcher. Update the fake `pnpm` expectations in `tooling.functional.test.ts`. Dispatch the deep workflow on the PR's head.

- [x] 1.8 Prove `--shard`, `globalSetup`, `fileParallelism: false` and the case-list reporter on these packages, characterise a suite-level timeout, and record a CI timing.

## 2. Contracts

- PR delivery: PR-B.

- Outcome: All 50 files, including the deep ones, run under Vitest with `--max-opt=1` kept if its timing still needs it.

- Verification: `pnpm --filter @invimport/contracts test`, `test:deep`, `pnpm contracts:check`, lint and typecheck.

- [x] 2.1 Record the base case list, convert, and compare.

- [x] 2.2 Move the scripts, budgets and coverage, and record the timing.

## 3. Intake unit and policy

- PR delivery: PR-C.

- Outcome: The unit files (143 when the work was done) and the policy files run under Vitest; the integration and functional files still run under the built-in runner.

- Prerequisites: PR-A merged; BI-052 archived; BI-063's intake moves merged; BI-055's test changes merged.

- Verification: `pnpm test:intake`, `pnpm lint`, `pnpm lint:tests`, `pnpm typecheck:intake`, `pnpm test:tooling`.

- [x] 3.1 Confirm the prerequisites and tell the three other changes' sessions the PR is opening.

- [x] 3.2 Record the base case lists, run the codemod, and convert the subtest files by hand, each with its reviewed mapping. Give `ui-events-channel.test.ts`'s cases their own deadline if its 5-second suite timeout was relied on.

- [x] 3.3 Add the `unit` and `policy` projects and the scripts, and extend the collection check so no intake file runs under both runners or neither at any CI entry point. Show through the launcher that a Vitest file a name filter leaves with no case still gets its result line.

- [x] 3.4 Move the Unit and Policy CI jobs, their budgets and coverage, keeping the check names. Run the aggregate `test` script with the fast baseline's report destinations and show both suites in the artifacts.

- [x] 3.5 Compare the case lists, run the two mutations, and record the CI timing.

## 4. Intake integration

- PR delivery: PR-D.

- Outcome: The integration files run under Vitest in CI's four shards and through `pnpm db:intake test:files`.

- Verification: the fast suite; `pnpm db:intake test:files` on the files converted by hand and a sample of the rest; the full tier in CI only.

- [x] 4.1 Fetch the base's tier reports with `pnpm tier:reports`.

- [x] 4.2 Convert the files, add the `integration` project with its `globalSetup`, which skips the sweep when `INTAKE_TEST_NO_SWEEP` is set, and move `test:pg` and `test:files`.

- [x] 4.3 Move the shard jobs, the inventory reporter, the shard summaries' budget input and `shard_report.py`, with their tests. Make the shard summary fail when the files in the shards' case lists differ from the tier's files in the collection list, for the integration and functional tiers, with fixtures for a shard run twice and a shard left out.

- [x] 4.5 Run mixed integration and functional selections through `test:files` and `run-media-pg.cjs`, and dispatch the deep workflow on the PR's head.

- [x] 4.4 Compare the tier's case lists from CI and record the timing.

## 5. Intake functional

- PR delivery: PR-E.

- Outcome: The functional and serial files run under Vitest; the nine mounted files run under the built-in runner from `test:process:mounted`.

- Verification: as task 4, with the smoke scripts unchanged.

- [x] 5.1 Fetch the base's tier reports.

- [x] 5.2 Convert the files except the nine mounted ones, add the `functional` and `functional-serial` projects, both with the sweep as `globalSetup`, and move the scripts; `test:process:serial` sets `INTAKE_TEST_NO_SWEEP`, which the script parser shared by the collection check and the static placement check learns to read, with a fixture in each check for a converted serial file. Show through the launcher that a serial-only selection is swept once. Make the runner give the functional rule's verdict, with its three fixtures.

- [x] 5.3 Add `test:process:mounted`, called only from `test:process:serial`, with the merge and its test, and list the nine files in the collection check. Teach the static placement check (`check.cjs`) the new owner: add the script to its owner list, expect it for the nine files in place of the suffix's script, and take the kept files out of the Vitest globs it reads, with an exactly-once fixture.

- [x] 5.5 Dispatch the deep workflow on the PR's head, run the contention check with one checkout on each runner, and replay a pre-conversion commit and the head through the baseline workflow.

- [x] 5.4 Move the functional shard jobs, compare the case lists from CI and record the timing. Fetch the head's reports with `--workflow-ref <branch>`: until the PR merges, `main`'s workflow names the functional reports for the built-in runner only. `tier_baseline.py` decides whether a measured commit writes a case list by finding `INTAKE_TEST_INVENTORY` in `intake-server/package.json`. Once no script carries that name, make it recognise a commit whose tiers run on Vitest, with its test.

## 6. Clean up and guides

- PR delivery: PR-F.

- Outcome: The built-in runner's reporters and flags remain only where the nine mounted files and `tooling` need them; the codemod is gone; the guides describe one runner.

- Verification: `pnpm test:tooling`, `pnpm lint:markdown`, a search for `node:test` in the four packages.

- [x] 6.1 Remove what nothing uses, and the codemod.

- [x] 6.2 Update `TESTING.md`, the packages' testing guides and the code guidelines.

## 7. Sync and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every box is checked, the final open items are in `notes.md`, the change is archived and BI-064 points to the archive.

- Verification: `pnpm openspec:overlap --change bi-064-node-tests-on-vitest` and no unchecked box.

- [x] 7.1 Reconcile `tasks.md` so every box outside this task is checked. Do not check work that has not been done.

- [x] 7.2 Run `pnpm openspec:overlap --change bi-064-node-tests-on-vitest`. There is nothing to sync.

- [x] 7.3 Record the final open items in `notes.md`, archive the change, and update BI-064's status and links. Post-merge cleanup follows `openspec/schemas/bench-intake/guides/archive.md`.

## Delivery evidence and lifecycle follow-up

Each PR body records the case-list comparison, the timings, the files converted by hand, the reviewed commit and the merge. BI-064 becomes Done only after PR-A to PR-F have merged with their comparisons shown.
