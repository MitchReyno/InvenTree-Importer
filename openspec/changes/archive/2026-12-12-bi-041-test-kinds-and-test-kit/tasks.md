# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md).
- Specs: none. The change declares `skip_specs: true` because it reorganises tests, test infrastructure, CI and documentation and changes no product behaviour.
- Change name: `bi-041-test-kinds-and-test-kit`. Linked item: BI-041.
- Known issues fixed: #418, #425, #456, #484, #497, #522, #523, #557. #419 is reduced but stays open (task 7).
- Recommendations carried from the proposal:
  - Paths and Vitest projects by kind, with each file kept in its current CI tier, enforced by a capability check.
  - fast-check for sequence tests, subject to the proof of fit in task 4.
  - Contract-validated builders in `@invimport/contracts/testing` and a contract-checked fake transport, not MSW.
  - Playwright for the end-to-end layer, against the intake server serving the built UI.

## Completion and commit ordering

Check off an action only after it is done and verified, and stage that `tasks.md` update in the commit with the work. Review, publication, CI and merge actions stay unchecked until they happen. The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task                                                             | Type                | Prerequisites    | Acceptance                                                                                                                                     |
| ---------------------------------------------------------------- | ------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Taxonomy, placement check, budget report and CI plumbing      | Tooling and docs    | None             | Design: taxonomy; placement; budgets; frontend projects (the configuration); testing documentation; CI and plumbing. Verification rows 2 and 4 |
| 2. Move intake-server, contracts and media-decoder tests by kind | Test-only           | Task 1           | Design: intake-server layout; moving the files; the contracts equivalence test. Verification rows 1 and 3                                      |
| 3. Move frontend tests by kind                                   | Test-only           | Task 1           | Design: frontend projects; moving the files. Verification rows 1 and 3                                                                         |
| 4. Test-kit core and run profiles                                | Test infrastructure | Task 2           | Design: shared test kit; run profiles; fast-check proof. Verification rows 4, 5 and 8. Fixes #425 and #484                                     |
| 5. Contract builders, parity vectors and the fake transport      | Test infrastructure | Tasks 3 and 4    | Design: shared test kit (the contracts and frontend parts). Verification rows 6 and 7. Fixes #522 and #523                                     |
| 6. Split the intake-server outliers                              | Test-only           | Task 4           | Design: splitting the outliers. Verification row 9                                                                                             |
| 7. Split the frontend outliers                                   | Test-only           | Task 5           | Design: splitting the outliers; feature budget. Verification row 9. Fixes #418, #456 and #557; related to #419                                 |
| 8. End-to-end layer and request targets                          | Test infrastructure | Tasks 3 and 4    | Design: end-to-end layer. Verification row 10. Fixes #497                                                                                      |
| 9. Sync specs and archive                                        | Lifecycle           | Tasks 1–8 merged | Final task                                                                                                                                     |

Ordering and parallel work:

- **Tasks 2 and 3** run in parallel after task 1. They touch different packages.
- **Task 4** waits for task 2, so the kit is adopted at the new paths.
- **Task 5** needs task 3's frontend layout and task 4's kit.
- **Task 8** needs task 3's projects and task 4's `deep.yml`. It can run alongside tasks 5–7.

Verification rows are numbered in the order of the design's verification table.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                                                                                                                                                                                                                    | Task coverage | Why this boundary                                                                                                     | Prerequisites and merge order                     | Base, branch and subject                                                                                                               | Verification and merge gates                                                                                                                                                                                                                                                 |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan   | This plan and the BI-041 index entry                                                                                                                                                                                                                                                                                                                                                         | None          | Planning is reviewed before implementation                                                                            | None                                              | `main`, `docs/test-kinds-and-test-kit`, `docs(test-kinds-and-test-kit): plan test kinds and a shared test kit`                         | Independent plan review; `pnpm lint:markdown`; `openspec validate bi-041-test-kinds-and-test-kit --strict`; CI green                                                                                                                                                         |
| PR-A   | <ul><li>root and per-package `TESTING.md` files</li><li>capability map and placement check, applied to the new paths only</li><li>budget report, report-only, with the first CI measurement</li><li>exclusive Vitest projects and mock restoration</li><li>`test:policy` and `test:tooling`</li><li>path-selection rules for the tooling</li><li>the deployment smoke script entry</li></ul> | 1             | The rules and measurement must exist before files move into them; no test moves here, so review is about tooling only | Plan merged                                       | `main`, `test/test-kinds-and-test-kit-foundations`, `test(test-kinds-and-test-kit): add test kinds, placement check and budget report` | Independent exact-head review; `pnpm test`, `pnpm lint`, `pnpm typecheck`; tooling and `ci_paths` tests; each frontend file collected once; CI green with the budget report on the summary                                                                                   |
| PR-B   | Intake-server, contracts and media-decoder tests moved by kind with tiers kept, references rewritten, the check and unit budgets enforced there                                                                                                                                                                                                                                              | 2             | Rename-only for one runner family keeps rename detection clean and the review mechanical                              | PR-A merged; merge on the day it is green         | `main`, `test/test-kinds-and-test-kit-intake-moves`, `test(test-kinds-and-test-kit): move intake tests by kind`                        | Per-tier test-name multisets identical before and after (fast locally; PG and process summed across CI shards); `classification.json` reviewed; CI green                                                                                                                     |
| PR-C   | Frontend tests renamed by kind and project, the check and unit and component budgets enforced there                                                                                                                                                                                                                                                                                          | 3             | Independent of PR-B; a different runner and review surface                                                            | PR-A merged; independent of PR-B                  | `main`, `test/test-kinds-and-test-kit-frontend-moves`, `test(test-kinds-and-test-kit): move frontend tests by kind`                    | Vitest name multisets identical; each file in exactly one project; CI green                                                                                                                                                                                                  |
| PR-D   | <ul><li>`@invimport/test-kit` with pinned profiles, the sequence module (fast-check or fallback), helpers, `owned` and the fake pool</li><li>duplicates migrated</li><li>`TEST_PROFILE=ci` in `test.yml` and `intake-database.yml`</li><li>#484 chunking</li><li>`deep.yml`</li><li>path selection for `test-kit/`</li></ul>                                                                 | 4             | One reviewable package plus its first adopters; the fast-check decision is made and recorded here                     | PR-B merged                                       | `main`, `test/test-kinds-and-test-kit-kit`, `test(test-kinds-and-test-kit): add the shared test kit`                                   | Kit tests; fast-check proof on the PR; every harness's executed `ci` tuples equal the baseline; name multisets unchanged except the #484 chunk tests, which are compared by tuples; loaded #484 runs; CI green, including the `deep.yml` run that PR-D's own changes trigger |
| PR-E   | `@invimport/contracts/testing` builders, parity vectors with the server test, the frontend fake transport and the #522 and #523 fixtures rebuilt on them                                                                                                                                                                                                                                     | 5             | The contract-shaped test data and the fake that consumes it are reviewed together                                     | PR-C and PR-D merged                              | `main`, `test/test-kinds-and-test-kit-builders`, `test(test-kinds-and-test-kit): build fixtures from the contracts`                    | Builder and vector tests with a mutation each; PG functional check of the revision-to-cursor rule; CI green                                                                                                                                                                  |
| PR-F   | `synthetic-lead.test.ts` and the PG stage-outputs test split by behaviour onto the kit                                                                                                                                                                                                                                                                                                       | 6             | Server-side splits share the kit's sequence module and support                                                        | PR-D merged                                       | `main`, `test/test-kinds-and-test-kit-intake-splits`, `test(test-kinds-and-test-kit): split the largest intake tests`                  | Name multisets preserved plus added unit cases; one mutation per split file; CI green                                                                                                                                                                                        |
| PR-G   | `App.feature.test.tsx`, `ProcessingWorkspace.test.tsx` and `RecordsStage.test.tsx` split onto the fake transport and builders; feature budget enforced                                                                                                                                                                                                                                       | 7             | Frontend splits share the fake transport                                                                              | PR-E merged                                       | `main`, `test/test-kinds-and-test-kit-frontend-splits`, `test(test-kinds-and-test-kit): split the largest frontend tests`              | As PR-F; every feature file within its budget; loaded runs for #419; the #456 assertions; CI green                                                                                                                                                                           |
| PR-H   | <ul><li>`e2e/` package with five journeys against the intake server serving the built UI</li><li>`check-request-targets.cjs` fixed in place (#497)</li><li>`e2e` CI job, nightly step and path selection</li></ul>                                                                                                                                                                           | 8             | A new runner and CI job, reviewed on its own                                                                          | PR-C and PR-D merged; independent of PR-E to PR-G | `main`, `test/test-kinds-and-test-kit-e2e`, `test(test-kinds-and-test-kit): add end-to-end journeys`                                   | Journey 1 proven first; every journey green in CI; deliberate route break fails journey 1; the Settings-only request RED; CI green                                                                                                                                           |
| PR-Z   | Reconcile tasks, archive the change, update the index                                                                                                                                                                                                                                                                                                                                        | 9             | Closes the change once its work has merged                                                                            | PR-A to PR-H merged                               | `main`, `docs/test-kinds-and-test-kit-archive`, `docs(test-kinds-and-test-kit): sync specs and archive`                                | Overlap check; strict validation; no unchecked box; review; CI green                                                                                                                                                                                                         |

## 1. Taxonomy, placement check, budget report and CI plumbing

- PR delivery: PR-A.

- Outcome: before any file moves:
  - the taxonomy is written down;
  - the capability check enforces it on the new paths;
  - every tier's per-file durations are reported against budgets, without failing yet;
  - each frontend file runs in exactly one Vitest project;
  - the CI plumbing is consolidated.

- Scope and approach:
  - Testing documentation, as the design's "Testing documentation" section sets out:
    - a new root `TESTING.md`;
    - new `frontend/TESTING.md`, `contracts/TESTING.md` and `media-decoder/TESTING.md`;
    - `intake-server/TESTING.md` rewritten onto the taxonomy;
    - `AGENTS.md` (Testing, the guidelines-first list, the project map) and the three `CODE_GUIDELINES.md` files linking to them.
    - Each package file describes the layout its package will have after task 2 or 3, marked as the target until those tasks land.
  - Placement:
    - the runtime guard `tooling/test-placement/guard.mjs` and the static `check.cjs` (with its support-code capability map), plus the small ESLint block, as the design describes;
    - `pnpm lint:tests` in `pnpm lint` and the CI lint job;
    - rules apply only to the new path names, so the unmoved tree passes.
  - Budgets:
    - `tooling/test-budgets/report.cjs` and an empty `allow.json`;
    - CI writes JUnit for the fast intake, contracts and media-decoder tiers and Vitest JSON for the frontend, and the report prints to the job summary.
  - Frontend:
    - the exclusive inline Vitest projects from the design, with the 10 DOM-using `*.test.ts` files listed explicitly in `unit-dom` until task 3 renames them;
    - Restoration for every project, with the three leaking files fixed. PR-A delivered it as the custom runner `frontend/scripts/vitest-runner.mjs` rather than the `restoreMocks`, `unstubGlobals` and `unstubEnvs` options.
  - Scripts and CI:
    - `test:policy` in each package and at the root; the static-only source-audit step uses it instead of its three-file list;
    - `test:tooling` by glob, excluding the listed tests that need a missing toolchain, a later-installed tool or already have their own CI step (`formatting`, `openspec-overlap`, `readability`, `unused-code`, `known-issues`), with `test:formatting` given its own step in `Lint / Formatting` after `uv` and the backend environment are provisioned, with a coverage test that every tooling test runs exactly once; `test:dev` and the named scripts kept as local aliases;
    - `ci_paths.py` rules for `tooling/test-placement/` and `tooling/test-budgets/`;
    - `test:deployment:smoke` and its README section.
    - The typecheck jobs stay as they are.

- Prerequisites: None.

- Acceptance: design sections on the taxonomy, placement, budgets, frontend projects, testing documentation, and CI and plumbing; verification rows 2 and 4.

- TDD approach:
  - The check is new tooling. RED: its tests, written from cases cut from real files (the design lists them), fail before the check exists. GREEN: they pass once it lands.
  - The report's tests use recorded JUnit and Vitest reports with known durations.
  - The Vitest project change is behaviour-preserving. It is checked by the collected-file comparison, and by an identical test-name multiset against the baseline.

- Verification:
  - `node --test tooling/tests/test-placement.test.mjs tooling/tests/test-budgets.test.mjs`
  - `python3 -m unittest discover -s .github/scripts -p 'test_*.py'`
  - `pnpm lint`
  - `pnpm test`
  - `pnpm typecheck`
  - `pnpm test:tooling`
  - CI green with the report on the summary.

- Risks and decisions: turning on mock restoration may expose tests that relied on leaked stubs. Those are fixed in this PR, not allowed.

- [x] 1.1 Record the baseline on the base commit.
  - [x] 1.1.1 Every tier's test-name multiset and pass/skip counts. Fast tiers are taken locally; PG and process from CI JUnit artifacts, summed across shards.
  - [x] 1.1.2 Per-file durations for every tier.
  - [x] 1.1.3 Each frontend file's path.
  - [x] 1.1.4 For each of the seven seeded harnesses and the other loops with counts (child-differential, raw-output property and storage, turn-error, synthetic lead, continuation), the effective seeds, steps, cases and modes in a CI run. This becomes the `ci` table in task 4.

- [x] 1.2 RED: add `tooling/tests/test-placement.test.mjs` and `tooling/tests/test-budgets.test.mjs`, and see them fail.

- [x] 1.3 GREEN: placement and budgets.
  - [x] 1.3.1 The runtime guard (`guard.mjs`): its path-based activation, `syncBuiltinESMExports`, and the allow-comment reader, wired as `--import` on every Node package script that can collect guarded files (the mixed `test` scripts included) and as a `setupFiles` entry for the Vitest `unit`, `unit-dom` and `policy` projects. It records each violation and fails the file at a runner-owned boundary: the exit code for `node:test`, `afterEach` and `afterAll` for Vitest. In PR-A, the controls run against a disposable package fixture in the new layout, with the real scripts' runner arguments and preload. Tasks 2 and 3 rerun them through the real package commands. Each negative control must be collected and fail with the guard diagnostic. Its RED cases are the `BlobStore`, the default-transport `probeWith` and the caught-probe (`probeResult` returning `unavailable`) controls, which must fail. The probe with a fake injected through `inventoryTransport` must pass. The static capability map covers support code only, with type-only imports excluded, covering package support, `frontend/src/test/` and (from task 4) the kit's exports separately. Tests include a unit test importing the kit's pure export, which must pass, and one importing its I/O export, which must fail. Task 4 adds those two cases once the kit exists.
  - [x] 1.3.2 The rules per location, the allow comments and their listing, and the ESLint fast-feedback block.
  - [x] 1.3.3 `tooling/test-budgets/report.cjs` and `allow.json`.

- [x] 1.4 Frontend Vitest projects and mock restoration.
  - [x] 1.4.1 The inline projects with `extends: true`, the temporary `unit-dom` and `feature` lists, and setup scoped to jsdom. Per-project timing checks collection first and fails on an unexpected empty project.
  - [x] 1.4.2 The permanent collection check against the current checkout's test inventory, run in CI, plus the one-time comparison with the 1.1.3 baseline.
  - [x] 1.4.3 The three leaking files fixed; the name multiset matches 1.1.1.

- [x] 1.5 Scripts and CI.
  - [x] 1.5.1 `test:policy`, used by the static-only source-audit step. `.github/scripts/test_ci_paths.py` asserts that step's command and derives its audit list by slicing the command, so with `test:policy` it would check nothing. It is changed to resolve the audit inventory from the policy test files themselves, to assert that all three current audits are in it, and to fail a negative control with one audit missing.
  - [x] 1.5.2 `test:tooling` by glob with its exclusion list and coverage test, used by the Intake job's supervisor-policy step instead of `test:dev`.
  - [x] 1.5.3 `ci_paths.py` rules and test cases for the placement and budget tooling: a change there selects lint, tooling tests, `Test / Frontend` and the intake job. Route assertions cover a guard-only and a budget-only change.
  - [x] 1.5.4 JUnit and Vitest JSON written in CI, and the report added to the summary.
  - [x] 1.5.5 `test:deployment:smoke` and the `tooling/deployment/README.md` section.
  - [x] 1.5.6 `tier-baseline.yml`, plus the optional `ref` input threaded through every checkout in `intake-database.yml`, with the tested SHA recorded per report. Its `pull_request` trigger proves it on PR-A with all seven reports naming the tested SHA. The first manual dispatch follows PR-A's merge, before PR-B starts. On PR-A the trigger passes `github.event.pull_request.base.sha`, and its seven reports, each naming that SHA, are PR-A's base baseline for 1.1.1.
  - [x] 1.5.7 `test-placement-allow` added to `SCRIPT_PRAGMA` in `.github/scripts/comment_changes.py`, with path-selection tests for adding and removing it.
  - [x] 1.5.8 Repair `formatting.test.mjs`'s fixture: copy `tooling/eslint/typed-rules.mjs` and the TypeScript project inputs. Prove `pnpm test:formatting` passes locally, then add its `Lint / Formatting` step.

- [x] 1.6 Testing documentation.
  - [x] 1.6.1 Write the root `TESTING.md`.
  - [x] 1.6.2 Write `frontend/TESTING.md`, `contracts/TESTING.md` and `media-decoder/TESTING.md`, and rewrite `intake-server/TESTING.md`, each linking to the root.
  - [x] 1.6.3 Link them from `AGENTS.md` (Testing, the guidelines-first list, the project map) and the three `CODE_GUIDELINES.md` files, removing the restated rules.
  - [x] 1.6.4 Check links and anchors with `pnpm lint:markdown`, and check that no rule is stated in two files.

- [x] 1.7 Record the first CI measurement of every tier on one runner image in the PR body. Set the unit and component budgets at twice the 95th percentile in the root `TESTING.md`.

- [x] 1.8 Independent exact-head review; fix and re-review until clean.

- [x] 1.9 CI green; merge.

## 2. Move intake-server, contracts and media-decoder tests by kind

- PR delivery: PR-B.

- Outcome: every test in these three packages sits under its kind, its unchanged tier and its area. Each script and CI tier runs exactly the tests it ran before, with the same runner arguments. Every reference to a moved path is updated, and the check and the unit budget are enforced.

- Scope and approach:
  - `tooling/test-placement/classification.json`:
    - one row per file with kind, tier and area;
    - the tier copied from the current directory;
    - generated from the capability map and import signals, then corrected by hand;
    - files whose tier looks wrong are listed in its notes, not moved between tiers.
  - `tooling/test-placement/move.cjs`. It runs `git mv` and rewrites support imports, `import.meta.url` paths and every non-archived reference listed in the design.
  - Package scripts rewritten to the design's quoted `*.test.ts` globs, with a tooling test of each script's collected files, and with every runner argument kept: timeout, global setup, concurrency, shard and JUnit.
  - `run-media-pg.cjs` updated, with its `all-*` commands discovering files recursively and serial files still last.
  - The contracts equivalence case extracted on its own into `validation-equivalence.deep.test.ts`. In the same PR, the `Test / Intake contracts and HTTP` job runs it with the other contracts tests, and the local `test` script leaves it out.
  - The check and the unit budget switched on for these packages.

- Prerequisites: task 1.

- Acceptance: design sections on the intake-server layout, moving the files and the contracts equivalence test; verification rows 1 and 3.

- TDD approach: behaviour-preserving moves.
  - RED: switching enforcement on before the moves makes the check fail on the unmoved tree.
  - GREEN: the per-tier test-name multisets and pass/skip counts at the PR's head equal those at the PR's exact base, through the old-to-new path map. PG and process counts are summed across shards. Task 1's measurements set the budgets; they are not the migration inventory, because other changes add tests between PRs.

- Verification:
  - `pnpm test:intake` locally;
  - the individual PG and process files whose content changed beyond paths;
  - the files that `run-media-pg.cjs`'s `all-pg` and `all-process` commands select, compared with the old lists. The script gains a listing mode for this, with a tooling test.
  - the full PG and process tiers through CI, with the multiset diff from the base and PR JUnit reports.

- Risks and decisions: other branches' new tests land in old directories; the check catches them.

- [x] 2.1 Generate `classification.json` and review every row whose kind is not obvious from its capabilities. Record the files whose tier looks wrong.

- [x] 2.2 RED: switch on enforcement for the three packages and see the check fail on the unmoved tree.

- [x] 2.3 GREEN: move the files.
  - [x] 2.3.1 Run `move.cjs`; scripts and `run-media-pg.cjs` point at the new paths with unchanged runner arguments.
  - [x] 2.3.2 Extract the contracts equivalence case and wire it into the required contracts job. Compare the base's full contracts result with the union of the head's normal and deep commands. The local delta is exactly that case, CI runs it once, and `--max-opt=1` stays on both commands. Make contracts' knip test entry recursive. `pnpm lint:unused` passes without growing its baseline. Teach the placement check (`tooling/test-placement/check.cjs`) that the deep command is the one required CI collector for `tests/contract/local/*.deep.test.ts`, and that `test` must not collect it. Add a regression that accepts exactly that collector and rejects an uncollected deep file and one both commands collect. State the exception in `TESTING.md`'s placement rules.
  - [x] 2.3.3 Move the five process worker entry points to `tests/support/workers/` and update the support code that spawns them.
  - [x] 2.3.4 Inventory location-relative reads (the design lists the patterns) and rewrite them for the new depth. Each source-scanning policy test asserts that its scan found files. Run the relocated `test:policy` from the package root.
  - [x] 2.3.5 Rewrite every reference the old-path search finds, in code and docs (the design lists the known ones), and list every match in the PR body. A second search after the rewrite finds none outside archives.

- [x] 2.4 Dispatch `tier-baseline.yml` for the PR's exact base SHA and wait for all seven reports. Record per-tier name multisets and counts at that base, then compare the head with them through the path map. Any difference is fixed, not explained away. Re-record if the base moves.

- [x] 2.5 Rerun the guard's controls through the real intake-server, contracts and media-decoder commands. Mark the layouts in `intake-server/TESTING.md`, `contracts/TESTING.md` and `media-decoder/TESTING.md` as current. Run `pnpm lint`, `pnpm typecheck`, `pnpm lint:unused` and `pnpm lint:markdown`.

- [x] 2.6 Independent exact-head review of the code and the classification; fix and re-review until clean.

- [x] 2.7 CI green, including every PG and process shard; merge on the day it is green, with the old-to-new mapping in the PR body. Merged as `c4ba787f`.

## 3. Move frontend tests by kind

- PR delivery: PR-C.

- Outcome: feature, policy and DOM-unit files carry their suffixes, each file is in exactly one project without the temporary list, and the check and the unit and component budgets are enforced.

- Scope and approach:
  - The 10 DOM-using `*.test.ts` files reviewed one by one: each becomes `*.dom.test.ts`, or `.test.tsx` if it renders a component.
  - The feature files listed in the design renamed `*.feature.test.tsx`.
  - Policy tests: `lifecycle/request-targets` renamed `*.policy.test.ts`. `ProcessingProof` moves whole to `*.dom.test.ts`: both of its cases drive `window.history`, so it has no source-only part to split. The theme and masthead tests become `*.dom.test.ts`, because they use `renderHook` or build a root with `document`, and only cases that read text alone are split into policy. Each split compares case names and outcomes before and after.
  - The temporary `unit-dom` and `feature` lists removed.
  - The elapsed-time gate on each `node:test` package's `test:unit` run, deferred from PR-B (3.5).

- Prerequisites: task 1.

- Acceptance: design sections on the frontend projects and on moving the files; verification rows 1 and 3.

- TDD approach: behaviour-preserving renames.
  - RED: switching enforcement on makes the check fail on the unrenamed tree.
  - GREEN: the Vitest name multiset at the head equals the exact base's, through the path map, and the collected-file check passes.

- Verification:
  - `pnpm test:frontend`
  - `pnpm --filter @invimport/frontend test:unit`
  - `pnpm lint:frontend`
  - `pnpm typecheck`

- Risks and decisions: a `unit` file that touches the DOM indirectly, through a module side effect, fails in `node`. It becomes `*.dom.test.ts`, and the PR notes say why.

- [x] 3.1 RED: switch on frontend enforcement and see the check fail. Search `frontend/src` for `mkdtemp` and `writeFile`. Any `unit` file that writes files moves to a project that allows it, with the reason in the PR notes.

- [x] 3.2 GREEN: rename the files, remove the temporary list, run every project.

- [x] 3.3 Record the Vitest name multisets and collected files at the PR's exact base, then compare the head with them through the old-to-new path map. Re-record if the base moves. The permanent collection check passes.

- [x] 3.4 Rerun the guard's controls through the real frontend Vitest projects. Mark the layout in `frontend/TESTING.md` as current. Record `test:unit`'s wall-clock time and the slowest files in the PR body.

- [x] 3.5 Add the elapsed-time gate on each `node:test` package's `test:unit` run that the design's speed budgets describe, deferred from PR-B: time a separate run in each package's CI job and fail it over the gate.

- [x] 3.6 Independent exact-head review; fix and re-review until clean.

- [x] 3.7 CI green; merge. Merged as `74ca5c06`.

## 4. Test-kit core and run profiles

- PR delivery: PR-D.

- Outcome:
  - One package holds the profiles, the sequence module, the common helpers, owned-resource disposal and the fake pool, and existing duplicates use it.
  - The profiled CI jobs (`test.yml`'s Frontend and Intake jobs, `intake-database.yml`) run today's counts, pinned per harness, while the local default runs fewer.
  - The synthetic lead's sequence test no longer runs its whole loop inside one 60 s test.
  - A nightly deep run exists, with time budgets.

- Scope and approach:
  - New workspace package `test-kit/`, as in the design, with the `ci` count table copied from task 1.1.4.
  - `TEST_PROFILE=ci` set in `test.yml`'s Frontend and Intake contracts and HTTP jobs and in every `intake-database.yml` shard. `deep.yml` sets `deep`.
  - Each harness logs the (variant ID, seed, steps) tuples it executed; the variant ID covers every scenario-changing input, such as `labelOnly`.
  - Duplicates migrated: `sha`, `freePort`, `until` and the hand-rolled pools.
  - The existing `ownedResources` helper moved into the kit unchanged. Its regression file stays in the intake fast tier with its import redirected, and the kit's own tests become a step in `Test / Intake contracts and HTTP`. The files listed in #425 move onto the kit's helper.
  - The seven harnesses' knobs read the profile; `SEQUENCE_SEED` replays one seed.
  - The synthetic lead's sequence test split into one top-level test per mode and seed chunk, keeping every mode, seed and order.
  - `.github/workflows/deep.yml` with `timeout-minutes` per job.
  - `ci_paths.py` selects every TypeScript test job for `test-kit/`.

- Prerequisites: task 2.

- Acceptance: design sections on the shared test kit, run profiles and the fast-check proof; verification rows 4, 5 and 8.

- TDD approach:
  - Kit modules are written test-first. RED cases:
    - `owned`, covered by the existing `owned-resources.test.ts` regressions, which stay in the intake fast tier and still run once, including the real-child cases; the PR body compares their case names with the base;
    - the fake pool refusing unknown SQL;
    - `until` reporting its named deadline;
    - `profile` rejecting unknown values and choosing `ci` under `CI`.
  - For #425, a regression shows a fixture disposed while a deferred user still holds it. It fails with the current `t.after` order and passes with `owned`.
  - For #484, the sequence test becomes top-level chunk tests. Their executed tuples equal the baseline's. They pass five loaded runs, each with `TEST_PROFILE=ci`, no seed overrides, and the fast suite and individual PG files running alongside, and each run's tuples are compared with the baseline.
  - The fast-check proof is its own RED: the ported harness has to find the reintroduced defect.

- Verification:
  - kit tests;
  - `pnpm test:intake`, plus the PG and process files using `owned`;
  - a CI run whose logged counts equal the baseline table for every harness;
  - the `deep.yml` run on PR-D within its budgets.

- Risks and decisions:
  - fast-check may not find the historical defect; the fallback is in the design.
  - Lower local counts could hide a defect until CI. CI runs the pinned `ci` counts, so it still sees it.

- [x] 4.1 Identify the defect `raw-output-property.test.ts` was written to catch, and its commit, from the file's history and its change's `notes.md`. List each harness's seeds that ever caught a defect, from the same sources.

- [x] 4.2 RED: kit tests for `profile`, `helpers`, `owned` and `fake-pool`, and the #425 ordering regression.

- [x] 4.3 GREEN: the kit modules pass, with pure and I/O helpers as separate exports. Add the two capability-check cases for the kit (pure export passes, `/io` export fails under `unit`). Register the `test-kit` workspace (`pnpm-workspace.yaml`, lockfile, knip entry) with `pnpm lint:unused` passing. Add `fast-check` pinned exactly, with its license and version in the PR body.

- [x] 4.4 fast-check proof of fit.
  - [x] 4.4.1 Write a fast-check version of `raw-output-property.test.ts` beside its legacy loops, which keep running in `ci`.
  - [x] 4.4.2 Reintroduce the defect and confirm that the `ci` profile finds it and that the printed `{ seed, path }` replays it.
  - [x] 4.4.3 Record the decision in `notes.md`. If the proof fails, swap the module to the mulberry32 fallback with the same interface and remove the dependency.

- [x] 4.5 Profiles in place.
  - [x] 4.5.1 The pinned `ci` table, logged counts, and `TEST_PROFILE=ci` in `test.yml` and every `intake-database.yml` shard.
  - [x] 4.5.2 The other harnesses' knobs on the profile, and the `SEQUENCE_SEED` fix.
  - [x] 4.5.3 Compare the executed tuples from a CI run with the baseline, every harness.

- [x] 4.6 #484: split the synthetic lead's sequence test into top-level chunk tests. Run the loaded runs with `TEST_PROFILE=ci` and no seed overrides, and compare each run's tuples with the baseline; compare the executed tuples, including variant IDs, with the baseline, run the variant-swap negative control, and record the five loaded runs.

- [x] 4.7 Migrate the duplicates and the #425 files; name multisets are unchanged, apart from the #484 chunk tests renamed in 4.6.

- [x] 4.8 `deep.yml` with job budgets and its path-filtered `pull_request` trigger, which runs on PR-D itself with every job reaching its summary and failing only on the known defects `notes.md` lists (#664, #721, #722, #735), and `ci_paths.py` rules and tests for `test-kit/`. The first manual dispatch after merge is a post-merge check, not a gate. Add `test-kit` to the deployment Dockerfile stages and `.dockerignore` that install or typecheck its consumers, and build the UI and decoder images.

- [x] 4.9 Update the root `TESTING.md` and each package's `TESTING.md` with the kit and profiles, and write `test-kit/README.md`. `Fixes #425` and `Fixes #484` go in the PR body.

- [x] 4.10 Independent exact-head review; fix and re-review until clean.

- [x] 4.11 CI green; merge.

## 5. Contract builders, parity vectors and the fake transport

- PR delivery: PR-E.

- Outcome:
  - Tests build contract DTOs through validated builders that advance revisions and cursors as the server does.
  - Frontend fakes answer server rules from shared vectors that the server's own test checks.
  - App-level tests can use one contract-checked fake transport.

- Scope and approach:
  - `contracts/src/testing/` with a `./testing` subpath export in `contracts/package.json`.
  - Builders for bootstrap, Capture, Records (through `projectRecords`), Processing, session state and live envelopes.
  - `vectors/continuation.ts` with a server unit test over `decideContinuation`.
  - `frontend/src/test/fake-intake.ts`.
  - `frontend/src/test/continuation.ts` and the mirrored helpers in `ProcessingWorkspace.test.tsx` replaced.
  - The fixtures behind #522 and #523 rebuilt on the builders.

- Prerequisites: tasks 3 and 4.

- Acceptance: design section on the shared test kit (the contracts and frontend parts); verification rows 6 and 7.

- TDD approach:
  - Builder tests come first: invalid overrides throw, events advance the cursor, and revisions advance independently of it.
  - The vector test is checked by mutation: changing one expected continuation fails it.
  - Fake transport tests:
    - an unrouted request fails the test;
    - an invalid reply fails validation;
    - a `raw(...)` reply reaches the client boundary unvalidated, and is listed in the failure output;
    - the no-database phase answers 404 for unregistered routes.
  - \#522 and #523 get regressions that fail on the old fixtures once their assertions are tightened, and pass on the builders. The old #522 fixtures kept the cursor while revisions advanced, and the old #523 fixtures returned `counts: []`. The rebuilt #522 poll asserts the job revision and cursor Start fresh reaches; the rebuilt #523 poll asserts two distinct projected Records reads, before and after.

- Verification:
  - `pnpm --filter @invimport/contracts test`
  - `pnpm test:frontend`
  - `pnpm test:intake`
  - the PostgreSQL integration parity test (`intake-server/tests/integration/pg/capture/builder-parity.test.ts`): the builder's default against a new batch's read, an ordinary edit, several revisions with one event, a Part edit, and an event with no Capture revision change.

- Risks and decisions: the vector table may not express every continuation case in DTO terms. Group cases stay hand-set in the frontend fake, as `continuation.ts` does today, and each is listed in the PR body.

- [x] 5.1 RED: builder, vector and fake-transport tests, and the tightened #522 and #523 assertions.

- [x] 5.2 GREEN: the builders and the subpath export.

- [x] 5.3 GREEN: the vectors and the server test, including the mutation check.

- [x] 5.4 GREEN: the fake transport, and the frontend continuation copy replaced.

- [x] 5.5 Rebuild the #522 and #523 fixtures on the builders. `Fixes #522` and `Fixes #523` go in the PR body.

- [x] 5.6 Update the root `TESTING.md`, `contracts/TESTING.md` (the builders and vectors) and `frontend/TESTING.md` (the fake transport).

- [x] 5.7 Independent exact-head review; fix and re-review until clean.

- [x] 5.8 CI green; merge.

## 6. Split the intake-server outliers

- PR delivery: PR-F.

- Outcome: `synthetic-lead.test.ts` and the PG stage-outputs test are split into behaviour files on the kit, and rule checks that a unit can observe move down.

- Scope and approach:
  - `synthetic-lead.test.ts`:
    - split by behaviour area (retries, stale proposals, counts, removal and Undo, notes, checkpoints, the sequence test), with the shared world in `tests/support/`;
    - the `support/synthetic-lead-batch.ts` exports reused instead of redefined;
    - if task 4 adopted fast-check, a fast-check sequence test added beside the legacy harness, with `sequence` wrappers over `fc.commands` and `fc.scheduler` if the port needs them (task 4 deferred them); if it chose the fallback, the harness moves onto the kit's `sequence` module with the same generator. Either way, the legacy corpus keeps running in `ci` and its executed tuples equal the baseline. Removing the legacy corpus is out of scope for this change.
  - The stage-outputs test: split by stage, with the repeated "X stales what relied on it" variants as one table-driven test per stage.

- Prerequisites: task 4.

- Acceptance: design section on splitting the outliers; verification row 9.

- TDD approach:
  - Characterization: the name multisets are preserved, apart from tests merged into tables, which are listed with their cases.
  - For each split file, one mutation of a rule it covers must still fail a test.
  - Push-down cases are written as unit tests first. The feature case is removed only when the unit test and the remaining wiring test fail under the same mutation.

- Verification:
  - `pnpm test:intake`
  - the split PG files individually
  - the full PG tier through CI

- Risks and decisions: none beyond keeping every case. Changing the sequence oracle is out of scope (#398–#401).

- [x] 6.1 Split `synthetic-lead.test.ts`, and record its name-multiset diff and mutations in the PR body.

- [x] 6.2 Split the stage-outputs test, and record the same evidence.

- [x] 6.3 Push down the rule checks found while splitting, each with its paired mutation evidence.

- [x] 6.4 Independent exact-head review; fix and re-review until clean.

- [x] 6.5 CI green; merge.

## 7. Split the frontend outliers

- PR delivery: PR-G.

- Outcome: `App.feature.test.tsx` is split into feature files on the fake transport and builders, and `ProcessingWorkspace.test.tsx` and `RecordsStage.test.tsx` are split by section into component files. Every feature test meets the feature budget, which is enforced from this PR, except the tests in `ProcessingShell.feature.test.tsx`: that file is exempt under #774.

- Scope and approach:
  - `App.feature.test.tsx`:
    - split by area: bootstrap and no-database transitions, live updates, restore, media, navigation and dirty editors;
    - its 17 `fetch` stubs and two socket fakes replaced by the fake transport and one shared socket fake that records when each socket opened;
    - its real-time waits replaced by fake timers;
    - its shared Capture fixture rebuilt so revision and cursor agree (#557);
    - bootstrap and 404 bodies built by the builders (#418);
    - the no-database transition tests rebuilt as the design describes (#456).
  - The other two files are split by section.
  - The fixed per-test feature budget, from task 1's measurement, is added to the budget report as enforced. The report's tests include a feature test that Vitest passes but the budget fails.

- Prerequisites: task 5.

- Acceptance: design sections on splitting the outliers and on budgets; verification row 9.

- TDD approach:
  - As task 6.
  - \#456: both histories from the design keep separate tests: the dirty handoff and the clean cold boot. In the cold boot, the attempted live upgrade is refused, as the configured no-database server does, and the test asserts that no offline subscription succeeded. The new assertions are written first against the old fixture and must fail there. For the dirty handoff: a draft made online, and a socket opened after adoption. For the cold boot: a fresh socket, token rotation and zero writes.
  - \#419: the tests it names are run five times under load (`pnpm test:frontend` with the intake fast suite running alongside) with no timeout, and each split file meets the feature budget in CI. Not met: runs 3 to 5 timed out the named test at load averages of 36 to 47 on 10 cores, so #419 stays open with the measurements (notes.md, "PR-G review round 4").

- Verification:
  - `pnpm test:frontend`
  - `pnpm lint:frontend`
  - the budget report

- Risks and decisions: none beyond keeping every case.

- [x] 7.1 Split `App.feature.test.tsx` onto the fake transport, with the #418, #456 and #557 fixes and the name-multiset and mutation evidence.

- [x] 7.2 Split `ProcessingWorkspace.test.tsx` and `RecordsStage.test.tsx`, with the same evidence.

- [x] 7.3 Enforce the feature budget. Record the per-file durations and the five loaded runs for #419. `Fixes #418`, `Fixes #456` and `Fixes #557` go in the PR body, with `Related: #419`.

- [x] 7.4 Update `frontend/TESTING.md` with the split layout and the feature budget.

- [x] 7.5 Independent exact-head review; fix and re-review until clean.

- [x] 7.6 CI green; merge.

## 8. End-to-end layer and request targets

- PR delivery: PR-H.

- Outcome:
  - Five Playwright journeys run the built UI, served by a real intake server with PostgreSQL, in CI and nightly.
  - The required request-target check mounts Settings and Agents before it audits.

- Scope and approach:
  - New `e2e/` workspace package with `@playwright/test` pinned exactly.
  - The `e2e-server.ts` fixture from the design, with its graceful `SIGTERM` teardown, and its asynchronous `pnpm db:intake e2e` route. The `e2e` workspace is registered (`pnpm-workspace.yaml`, lockfile, knip entry) and `pnpm lint:unused` passes. The UI is built into `frontend/dist` first. One `webServer` starts the fixture fresh on a reserved port, with `reuseExistingServer` off, and waits for the fixture's own `ready at` line on stdout; the fixture serves the seeds on its readiness port once ready.
  - The five journeys from the design.
  - `check-request-targets.cjs` serves a synthetic bootstrap, so every route mounts, and asserts that Settings and Agents mounted before auditing. It keeps its dev-client, CSS and modulepreload checks, and `chrome.cjs` stays.
  - The screenshot scripts stay unchanged (deferred; see the design's risks). Build the UI image if the new package changed any image input.
  - CI:
    - an `e2e` job in `test.yml`;
    - `ci_paths.py` rules and tests selecting it for frontend, intake and `e2e/` changes;
    - a step in `deep.yml`.

- Prerequisites: tasks 3 and 4.

- Acceptance: design section on the end-to-end layer; verification row 10.

- TDD approach:
  - Journey 1 is written first. It must fail with the intake server's batch route disabled locally, then pass.
  - For #497, a Settings-only request to an unlisted target is added on purpose. The fixed `check-request-targets.cjs` and journey 5 must both fail on it, while the old check passed.

- Verification:
  - `pnpm --filter @invimport/e2e test` locally against `bench-intake-test-pg`
  - `pnpm --filter @invimport/frontend check:request-targets`
  - the `e2e` job and `Test / Frontend` green in CI
  - a manual `deep.yml` dispatch

- Risks and decisions:
  - The stack may not start within CI limits. Journey 1 proves it first, and the finding is recorded in `notes.md` if not.
  - Whether `e2e` becomes a required check is Mitch's decision after two stable weeks.

- [x] 8.1 Package scaffold, `webServer` and journey 1, with its RED and GREEN. `manualFixture()` and `manualProcess()` take the optional `own` registry, and their existing callers are unchanged. The fixture has one lifecycle owner that blocks new acquisitions on a signal and settles the one in flight before draining. The teardown test covers a passing run, a failed journey, a setup failure after database allocation inside `manualFixture()`, a signal during a pending acquisition, and an interrupted startup: no process left, database dropped.

- [x] 8.2 #497: the synthetic bootstrap and mount assertions in `check-request-targets.cjs`, with the Settings-only RED.

- [x] 8.3 Journeys 2–5. Journey 5 leaves out Processing's Match step, which needs a batch on the `/7` pipeline (#790).

- [x] 8.4 The `e2e` CI job, `ci_paths.py` rules and tests, and the `deep.yml` step.

- [x] 8.5 Write `e2e/README.md`, and update the root `TESTING.md`, `frontend/TESTING.md` and `frontend/README.md`. `Fixes #497` goes in the PR body.

- [x] 8.6 Independent exact-head review; fix and re-review until clean.

- [x] 8.7 CI green; merge.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/` with the index link updated. There are no delta specs to sync, because of `skip_specs`.

- Prerequisites: tasks 1–8 complete and PR-A to PR-H merged.

- Verification: `pnpm openspec:overlap --change bi-041-test-kinds-and-test-kit`; `openspec validate --strict`; no unchecked box left in `tasks.md`.

- [x] 9.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask.

- [x] 9.2 Run `pnpm openspec:overlap --change bi-041-test-kinds-and-test-kit`. The change declares `skip_specs: true`, so there is nothing to sync.

- [x] 9.3 Delete `tooling/test-placement/move.cjs` and `classification.json`, which were only used for the moves. The tier notes from 2.1 move to `notes.md`.

- [x] 9.4 Record the final open items in `notes.md`, archive the change, set BI-041 to Done with its evidence and update the index link to the archived path.

## Delivery evidence and lifecycle follow-up

Each PR records in its description:

- the reviewed exact-head SHA and the review rounds;
- the checks run and their results;
- the CI tier results.

Evidence (name-multiset diffs, budget reports, the fast-check proof, loaded runs, Playwright traces) is attached to the PR, never committed. BI-041 moves to In progress when PR-A starts and to Done only after PR-H has merged and its acceptance is evidenced. The fixed known issues close through each PR's `Fixes #n`. If the change stops before a PR merges, its issues go back to Backlog.
