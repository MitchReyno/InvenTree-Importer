# Implementation and delivery tasks

## Plan context

- [Proposal](proposal.md) and [design assessment](design.md). The reuse recommendation is a register of the tests under `tests/`, checked by the existing static check, with no new dependency.
- No delta specs: the change declares `skip_specs: true`, because it changes test layout and tooling, not product behaviour.
- Change name: `bi-061-intake-tests-by-subject`. Every branch and commit or PR subject includes it.
- Linked item: BI-061 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md), which owns its status.
- Fixes no known issue. Every PR writes `Related: #634, #635, #643` and uses no closing keyword.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work, and stage the `tasks.md` update in the same commit. Leave incomplete actions, and parents with unfinished subtasks, unchecked. Review, publication, CI and merge actions stay pending until they happen. The one later correction allowed is in the PR-Z sync-and-archive PR, which checks lines whose actions were done but left unticked.

## Task map and dependencies

| Task                               | Type               | Prerequisites                          | Acceptance                                                                                                 |
| ---------------------------------- | ------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1. Register and app-assembly rules | Tooling            | None                                   | Design: the register; integration includes the assembled app. Verification: register and app-assembly rows |
| 2. Subject table and move tooling  | Tooling, test-only | Task 1 for the rules the table follows | Design: placed by subject; the subject table; moving the files. Verification: table and reader rows        |
| 3. The move                        | Test-only, docs    | Tasks 1 and 2 merged                   | Design: moving the files; every reader. Verification: case, script, kind, harness and reference rows       |
| 4. The splits                      | Test-only          | Task 3 merged                          | Design: splitting files. Verification: case row, keyed without file                                        |
| 6. Intake checks named by kind     | CI                 | None                                   | Design: CI checks named by kind. Verification: the workflow tests; CI green with the new names required    |
| 5. Sync and archive                | Docs               | Tasks 1–4 and 6 merged                 | No unchecked box; overlap check; strict validation                                                         |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                      | Task/checklist coverage | Why this boundary is sensible                                                                             | Prerequisites and merge order                                | Base, branch and subject                                                                                               | Verification and merge gates                                                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The register findings and the app-assembly rule exist, switched off for the real tree; the reviewed subject table, its consistency test, the move script and its rehearsal. No test file moves | 1, 2                    | Everything the move relies on is reviewed as tooling and as a table before any rename                     | None                                                         | `main`, `test/intake-tests-by-subject-rules`, `test(intake-tests-by-subject): add subject placement rules and table`   | Tooling tests with RED evidence; the rehearsal's checks; `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm test:tooling`; independent review; CI green        |
| PR-A2  | The intake server's CI jobs are one group, Intake Tests, with a check per kind; functional runs in four parallel shards; the required-check ruleset follows the names                          | 6                       | A CI-only change that renames required checks merges alone, so the ruleset changes with exactly one merge | None; before PR-B, so the move's CI runs under the new names | `main`, `ci/intake-tests-by-subject-ci-jobs`, `ci(intake-tests-by-subject): group intake checks by kind`               | `.github/scripts` tests; `pnpm test:tooling`; independent review; CI green on the new names; ruleset updated at merge                                         |
| PR-B   | Every row of the table applied: files renamed and moved, readers rewritten, the register written, both checks switched on, the guides rewritten                                                | 3                       | A rename-only diff keeps Git's rename detection and a mechanical review                                   | PR-A merged; merge on the day it is green                    | `main`, `test/intake-tests-by-subject-move`, `test(intake-tests-by-subject): place intake tests by subject`            | Case rows equal between the exact base and head through `tier-baseline.yml`; no old path outside the table; independent review; CI green, every tier included |
| PR-C   | The marked files split and each part placed; the table and one-off scripts deleted                                                                                                             | 4                       | Splits change file contents, so they stay out of the rename-only PR                                       | PR-B merged                                                  | `main`, `test/intake-tests-by-subject-split`, `test(intake-tests-by-subject): split tests that cover several subjects` | Case rows equal keyed without file and outer `describe()`; independent review; CI green                                                                       |
| PR-Z   | Reconcile tasks, record final open items, archive, update the index                                                                                                                            | 5                       | Closes the change once its work has merged                                                                | PR-A, PR-B and PR-C merged                                   | `main`, `docs/intake-tests-by-subject-archive`, `docs(intake-tests-by-subject): sync specs and archive`                | Overlap check; strict validation; no unchecked box in the archived `tasks.md`; review; CI green                                                               |

## 1. Register and app-assembly rules

- PR delivery: PR-A.

- Outcome: The static check knows the register's four findings and `unit-assembles-app`, and ESLint refuses the server and route modules in intake unit and policy files. Both are switched off for the real tree by one per-package option until PR-B.

- Scope and approach:
  - `tooling/test-placement/check.cjs`: read `tests/placement.json`; the findings `unlisted-tests-file`, `stale-placement-entry`, `invalid-placement-entry` and `unmounted-vm-entry`; `unit-assembles-app` for a run-time import of `src/api/server.ts` or a route module, directly or through a named list of support modules.
  - `tooling/test-placement/eslint.mjs`: the same specifiers in the intake unit ban, type-only imports allowed.
  - `tooling/tests/intake-placement.test.mjs`: fixture cases.

- Prerequisites: None.

- Acceptance: [The register](design.md#the-register-of-tests-under-tests), [integration includes the assembled app](design.md#integration-includes-the-assembled-app).

- TDD approach: each finding is tooling behaviour. A fixture case is written first and seen failing against the current check (RED), then implemented (GREEN). Each refusal has a valid control beside it.

- Verification: `pnpm test:tooling`, `pnpm lint:tests` and `pnpm test` on the unchanged real tree.

- Risks and decisions: The option that switches the rules off must not be reachable from a fixture by accident; a test asserts the real intake package has it off in PR-A and on after PR-B.

- [x] 1.1 RED then GREEN: the four register findings, each with a valid control. The cases are: an unlisted file; an entry with no file; one area; the modules directly under `src` with one directory, which passes; an area that is not a directory of `src`; a subject under `intake-server/src/`; a missing subject; an unknown reason; a `vm-mounted` entry no smoke script names.

- [x] 1.2 RED then GREEN: `unit-assembles-app`. The cases are: a direct import of the server; a `register` name from `routes.ts`; one from `credential-routes.ts`; a namespace import of a route module; an import through a listed support module; a type-only import, which passes; a destructured literal `import()` of a pure helper from a route module, which passes; Fastify alone, which passes; an integration file with the same imports, which passes.

- [x] 1.6 RED then GREEN: `pg-without-db` passes an integration file that assembles the app with no database capability, and still fails one that has neither. A file with only a direct database import still passes. It still refuses process support.

- [x] 1.3 RED then GREEN: the ESLint specifiers, with the same passing and failing cases for a `src/` unit file and a `tests/` policy file.

- [x] 1.7 RED then GREEN: `intake-runners.test.mjs` asserts that every file Deep's matrix names exists.

- [x] 1.4 Add the per-package option, off for the intake server, with the test that reads the real package's setting.

- [x] 1.5 Run `pnpm test:tooling`, `pnpm lint:tests`, `pnpm test` and `pnpm typecheck`; record the results in the PR body.

## 2. Subject table and move tooling

- PR delivery: PR-A.

- Outcome: A reviewed row for every intake test in both roots, a consistency test over the table, and a move script rehearsed on a copy of the real tree.

- Scope and approach:
  - `tooling/test-placement/intake-subjects.cjs`: the proposal script, using the TypeScript compiler already in the workspace.
  - `tooling/test-placement/intake-subjects.json`: the table, reviewed by hand.
  - `tooling/test-placement/intake-move.cjs`: restored from `de8f5e6ee^` and reduced.
  - The support list for `unit-assembles-app`, filled from the support modules that import the server or a route module.

- Prerequisites: Task 1.

- Acceptance: [Placed by subject](design.md#a-test-is-placed-by-its-subject), [the subject table](design.md#the-subject-table), [moving the files](design.md#moving-the-files).

- TDD approach: the consistency test and the move script are written against scratch trees, failing first. The table is data and is reviewed, not tested for judgement.

- Verification: the consistency test; the rehearsal's checks; a second reading of every row marked as needing a look.

- Risks and decisions: Reading 363 files is the bulk of the work. The reviewer reads the cases, not the imports. Where a file's subject is unclear after reading, it is placed by rule 2 or 3 and the row's `why` says what was unclear.

- [x] 2.1 Write the proposal script with tests on a scratch tree: run-time imports counted, type-only imports ignored, a file with no `src` import reported as such.

- [x] 2.2 Generate the table on the current `main` and review every row against the file's cases. Record each rule 3 row's reason and each `drives`.

- [x] 2.3 Mark the files to split by the design's three conditions, with each part's cases, subject, kind and destination.

- [x] 2.4 Find every unit or policy file that reaches the server or a route module's `register` function, directly or through support, set its new kind in the table and fill the check's support list. Check each against the guard's integration limits by reading what it starts and connects to. Record whether each reads the run profile; none does on `7472713c8`.

- [x] 2.5 RED then GREEN: the table consistency test, with one failing fixture per rule in the design's list, and the pinned-file rules: a pinned file renamed without a reader edit fails, and a pinned file marked to split fails. Exercise both modes on the scratch tree: before the move, after it, after a split, and a half-moved tree and a half-split file that each fail. Include a file that stays under `tests/` and changes suffix, and a subject reached through a re-export, in both modes. Run the test on the real table. Where a rule rejects a row whose reading is right, change the rule, add the shape as a fixture and record it in `notes.md`.

- [x] 2.6 Restore and reduce the move script, with tests on a scratch tree: a rename with a kind change; a literal relative import recomputed; a non-literal one listed; a duplicate destination refused; an existing destination refused for a moving row; a `vm-mounted` row with `from` equal to `to` kept and listed beside a real move; a `vm-mounted` row that would move refused; each reader rewritten, including both copies of the `formerPg` set; the register written.

- [x] 2.7 Rehearse on a scratch copy of the real tree: run the move script, switch both checks on, then run `pnpm test`, `pnpm test:tooling`, `pnpm test:deployment`, `pnpm lint`, `pnpm typecheck`, `pnpm test:openspec` and `python3 -m unittest discover -s .github/scripts -p 'test_*.py'`. Fix what fails in the script or the table, and record the results. The other dedicated CI checks and the database and process tiers run in PR-B's CI.

- [x] 2.8 Record the table's summary in the PR body: files per rule, files that stay with each reason, files that change kind and files to split.

## 3. The move

- PR delivery: PR-B.

- Outcome: Every test sits where the table puts it, `tests/placement.json` lists what remains under `tests/`, and both checks are on.

- Scope and approach: run the move script; switch the option on; rewrite the guides. No case changes.

- Prerequisites: PR-A merged.

- Acceptance: [Moving the files](design.md#moving-the-files), [every reader of test paths](design.md#every-reader-of-test-paths), and the [verification strategy](design.md#verification-strategy).

- TDD approach: none new; the tooling was tested in PR-A. The gates are the case comparison and CI.

- Verification: the case comparison through `tier-baseline.yml`; `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm test:tooling`, `pnpm test:policy`; every tier in CI.

- Risks and decisions: Merge on the day it is green, to keep the window for conflicting branches short.

- [x] 3.1 Regenerate the table if `main` gained or lost test files since PR-A, review the difference, and run the move script.

- [x] 3.2 Fix by hand every non-literal relative path the script listed, and record each in the PR body. The rehearsal found two edits the script does not make: the hand-written glob in `.github/scripts/test_ci_paths.py` (`tests/live/*.policy.test.ts` becomes `src/live/*.policy.test.ts`), and this change's test that the rules are off, which now expects them on. Two comments name a renamed test by its bare file name and are updated by hand: `intake-server/src/agents/child-lifecycle.test.ts` (names `agent-child-lifecycle.functional.test.ts`) and `header-match-work.integration.test.ts` (names `header-routes.test.ts`).

- [x] 3.3 Switch the per-package option on, so the register findings and `unit-assembles-app` apply to the real tree.

- [x] 3.4 Rewrite the placement and kind rules in `intake-server/TESTING.md` and the intake paragraph of the root `TESTING.md`: the subject rules, the register, and integration including the assembled app. Add the command that runs one integration file against the test server, and run it on one route test to show it works.

- [x] 3.5 Confirm from the regenerated table that no file changing kind reads the run profile. If one does, add it to `deep.yml`'s named list with the 60 s deadline, update `intake-runners.test.mjs` to expect each named harness with its deadline choice, and show from one dispatched Deep run that it reports its tuples under `TEST_PROFILE=deep`.

- [x] 3.6 Compare the case rows: dispatch `tier-baseline.yml` with `fast` set, twice at the exact base to find unstable names, then once at the exact head. Check that all eight report manifests of each run name its SHA. With each file mapped through the table, the rows of type `case` are equal as a multiset over all scripts together. Record the comparison and any excluded name in the PR body.

- [x] 3.7 Search for the `from` path of every row whose path changed, outside archives and the table, and record that none remain. One path is both left and taken (`src/agents/shared-vm-raw-output.functional.test.ts`): search for the `from` paths no row takes, and check that path's readers by hand against the file each one means.

- [x] 3.8 List in the PR body the old and new path of every moved file, and each file that changed kind.

## 4. The splits

- PR delivery: PR-C.

- Outcome: Each file the table marked is split by subject and each part placed; the one-off table and scripts are gone.

- Scope and approach: by hand, one file at a time, following the table's `split` rows. Each part gets an outer `describe()` named for its subject.

- Prerequisites: PR-B merged.

- Acceptance: [Splitting files with several subjects](design.md#splitting-files-with-several-subjects).

- TDD approach: none new. The gate is that no case is lost or renamed.

- Verification: the case comparison keyed without the file and the outer `describe()`; the register and consistency checks; every tier in CI.

- Risks and decisions: A file that turns out not to split cleanly stays whole, and the PR body says why.

- [x] 4.1 Split each marked file, giving each part the kind its row names, move shared helpers to `tests/support/`, and update the register: remove the entry of a file whose parts all left `tests/`, and list any part that stays. No pinned file is among them; the consistency test enforces that.

- [x] 4.2 Save the split map from the table in the PR body, then delete `intake-subjects.json`, `intake-subjects.cjs`, `intake-move.cjs` and their tests, and confirm nothing else reads them.

- [x] 4.3 On the PR's final head, after the deletion, compare the rows of type `case` with the exact base through `tier-baseline.yml` with `fast` set. The saved split map gives each part's original file, and the key leaves out only the outer suite name. Record the comparison in the PR body.

## 6. Intake checks named by kind

- PR delivery: PR-A2. Added on 2026-12-14 at Mitch's request, after PR-A.

- Outcome: Every intake-server test job is a check named `Intake Tests / <kind>`. Unit and Policy are one job each. Integration and Functional are shards named `<kind> (n/m)` under a rollup named for the kind. No job stands in for several kinds.

- Scope and approach:
  - `.github/workflows/intake-database.yml` becomes `intake-tests.yml`, and takes the unit and policy jobs from `test.yml`. Those two do not run in a tier baseline.
  - `test.yml` loses the summary job that required unit, policy and packages together. Its packages job is named Packages and tooling and is required by name.
  - The parallel functional files run in four shards, not two: each of the two took about 15 minutes of a 20-minute limit.
  - Unit, Policy and Packages and tooling get a time limit, so a test that leaves a child behind cannot hold a job for hours.
  - Readers: `ci.yml`, `tier-baseline.yml`, `tier_baseline.py`, the `.github/scripts` tests, `tooling/tests/test-placement.test.mjs`, and the CI paragraphs of `README.md`, `TESTING.md`, `intake-server/TESTING.md`, `contracts/TESTING.md`, `docs/tech-debt.md` and `AGENTS.md`.

- Prerequisites: None.

- Acceptance: [CI checks named by kind](design.md#ci-checks-named-by-kind).

- TDD approach: the `.github/scripts` tests are changed first and seen failing against the old workflows, then the workflows are changed.

- Verification: `python3 -m unittest discover -s .github/scripts -p 'test_*.py'`, `pnpm test:tooling`, `pnpm format:check`, `pnpm lint:markdown`, and CI on the PR, where every new check name reports.

- Risks and decisions: Ruleset 26298509 names the required checks. It changes in the same merge, or `main` accepts nothing. Every pull request open at that moment must merge `main` before its checks match.

- [x] 6.1 RED then GREEN: the workflow tests expect `intake-tests.yml` with jobs `unit`, `policy`, `integration` and `functional`, the shard names, no summary job in `test.yml`, and four parallel functional shards in the tier baseline.

- [x] 6.2 Move and rename the jobs, shard functional in four, add the time limits, and update every reader and guide.

- [x] 6.4 RED then GREEN, from review: a rollup fails when a shard uploaded no report, whatever the combined job result says; each rollup is told its matrix's row count, and a test ties the two. Unit and Policy get a read-only token.

- [x] 6.5 RED then GREEN, from review: a rollup skips only on the condition that skips its shards and otherwise always runs, with its report step always run and deciding the result. The test reads each rollup job on its own.

- [x] 6.3 CI on the ready PR reports every new check name. Then replace the three old required names in the ruleset with `Test / Packages and tooling` and `Intake Tests / Unit`, `Policy`, `Integration` and `Functional`, and merge.

## 5. Sync and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked, the final open items are in `notes.md`, the change is archived, and BI-061's index entry points to the archive.

- Prerequisites: PR-A, PR-A2, PR-B and PR-C merged.

- Verification: `pnpm openspec:overlap --change bi-061-intake-tests-by-subject`, strict validation, and no unchecked box in `tasks.md`.

- [x] 5.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask Mitch.

- [x] 5.2 Run `pnpm openspec:overlap --change bi-061-intake-tests-by-subject`. The change declares `skip_specs: true`, so there is nothing to sync.

- [x] 5.3 Record the final open items in `notes.md`, archive the change, and update BI-061's status and links in the functionality index.

## Delivery evidence and lifecycle follow-up

For each bundle, the PR body records the reviewed commit, the check results and the merge. Evidence (case comparisons, the table summary, the move mapping) goes in the PR body, not the repository. Each PR is reviewed on its exact head until a round finds nothing blocking, then marked ready and merged once CI is green. BI-061 becomes Done only after PR-C merges and its acceptance is shown.
