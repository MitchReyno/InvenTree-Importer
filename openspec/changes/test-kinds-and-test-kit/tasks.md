# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md).
- Specs: none. The change declares `skip_specs: true` because it reorganises tests, test infrastructure, CI and documentation and changes no product behaviour.
- Change name: `test-kinds-and-test-kit`. Linked item: BI-041.
- Known issues fixed: #414, #418, #419, #425, #456, #484, #497, #522, #523, #557.
- Recommendations carried from the proposal:
  - Directories and Vitest projects by kind, enforced by ESLint and a placement check.
  - fast-check for sequence tests, subject to the proof of fit in task 4.
  - Contract-validated builders in `@invimport/contracts/testing` and a contract-checked fake transport, not MSW.
  - Playwright for the end-to-end layer.

## Completion and commit ordering

Check off an action only after it is done and verified, and stage that `tasks.md` update in the commit with the work. Review, publication, CI and merge actions stay unchecked until they happen. The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Taxonomy, placement rules, budget report and CI plumbing | Tooling and docs | None | Design: taxonomy, placement, budgets, testing documentation, CI and plumbing; verification rows 2, 4; fixes #414 |
| 2. Move intake-server, contracts and media-decoder tests by kind | Test-only | Task 1 | Design: intake-server layout, moving the files; verification rows 1, 3 |
| 3. Move frontend and tooling tests by kind | Test-only | Task 1 | Design: frontend projects, moving the files; verification rows 1, 3 |
| 4. Test-kit core and run profiles | Test infrastructure | Task 2 | Design: shared test kit, run profiles, fast-check proof; verification rows 4, 5, 8; fixes #425, #484 |
| 5. Contract builders, parity vectors and the fake transport | Test infrastructure | Tasks 3, 4 | Design: shared test kit (contracts and frontend parts); verification rows 6, 7; fixes #522, #523 |
| 6. Split the intake-server outliers | Test-only | Task 4 | Design: splitting the outliers; verification row 9 |
| 7. Split the frontend outliers | Test-only | Task 5 | Design: splitting the outliers; verification row 9; fixes #418, #419, #456, #557 |
| 8. End-to-end layer and screenshot proofs | Test infrastructure | Task 3 | Design: end-to-end layer; verification row 10; fixes #497 |
| 9. Sync specs and archive | Lifecycle | Tasks 1–8 merged | Final task |

Ordering and parallel work:

- **Tasks 2 and 3** run in parallel after task 1. They touch different packages.
- **Task 4** waits for task 2, so the kit is adopted at the new paths.
- **Task 5** needs task 3's frontend layout and task 4's kit.
- **Task 8** needs only task 3's Vitest projects, so it can run alongside tasks 4–7.

Verification rows are numbered in the order of the design's verification table.

## PR delivery map

| Bundle | Outcome and included work | Task coverage | Why this boundary | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| Plan | This plan and the BI-041 index entry | None | Planning is reviewed before implementation | None | `main`, `docs/test-kinds-and-test-kit`, `docs(test-kinds-and-test-kit): plan test kinds and a shared test kit` | Independent plan review; `pnpm lint:markdown`; `openspec validate test-kinds-and-test-kit --strict`; CI green |
| PR-A | Root and per-package `TESTING.md` files, placement lint and check (on the new paths, so nothing fails yet), budget report in report-only mode with the first CI measurement, Vitest projects, mock restoration, `test:policy`, `test:tooling`, typecheck dedupe | 1 | The rules and measurement must exist before files move into them; no test moves here, so review is about tooling only | Plan merged | `main`, `test/test-kinds-and-test-kit-foundations`, `test(test-kinds-and-test-kit): add test kinds, placement rules and budget report` | Independent exact-head review; `pnpm test`, `pnpm lint`, `pnpm typecheck`; tooling tests; CI green with the budget report on the summary |
| PR-B | Intake-server, contracts and media-decoder tests moved by kind, references rewritten, placement and unit budgets enforced for those packages | 2 | One rename-only PR per runner family keeps rename detection clean and the review mechanical | PR-A merged; merge on the day it is green | `main`, `test/test-kinds-and-test-kit-intake-moves`, `test(test-kinds-and-test-kit): move intake tests by kind` | Test-name multisets identical before and after for every tier (fast locally; PG and process from CI JUnit); review of `classification.json`; CI green |
| PR-C | Frontend and tooling tests moved by kind and project, placement and unit budgets enforced there | 3 | Independent of PR-B; a different runner and review surface | PR-A merged; independent of PR-B | `main`, `test/test-kinds-and-test-kit-frontend-moves`, `test(test-kinds-and-test-kit): move frontend tests by kind` | Vitest name multisets identical per project; CI green |
| PR-D | `@invimport/test-kit` with profiles, the sequence module (fast-check or fallback), helpers, `owned`, fake pool; duplicates migrated; deep tier and `deep.yml` | 4 | One reviewable package plus its first adopters; the fast-check decision is made and recorded here | PR-B merged | `main`, `test/test-kinds-and-test-kit-kit`, `test(test-kinds-and-test-kit): add the shared test kit` | Kit unit tests; fast-check proof recorded on the PR; `ci` profile seed counts equal to today's; name multisets unchanged for migrated files; CI and one `deep.yml` dispatch green |
| PR-E | `@invimport/contracts/testing` builders, parity vectors with the server test, the frontend fake transport and the fixtures behind #522 and #523 moved onto them | 5 | The contract-shaped test data and the fake that consumes it are reviewed together | PR-C and PR-D merged | `main`, `test/test-kinds-and-test-kit-builders`, `test(test-kinds-and-test-kit): build fixtures from the contracts` | Builder and vector tests with a mutation each; PG functional check of the revision-to-cursor rule; CI green |
| PR-F | `synthetic-lead.test.ts` and `pg/stage-outputs.test.ts` split by behaviour onto the kit | 6 | Server-side splits share the kit's sequence module and support | PR-D merged | `main`, `test/test-kinds-and-test-kit-intake-splits`, `test(test-kinds-and-test-kit): split the largest intake tests` | Name multisets preserved plus added unit cases; one mutation per split file; CI green |
| PR-G | `App.test.tsx`, `ProcessingWorkspace.test.tsx` and `RecordsStage.test.tsx` split onto the fake transport and builders | 7 | Frontend splits share the fake transport | PR-E merged | `main`, `test/test-kinds-and-test-kit-frontend-splits`, `test(test-kinds-and-test-kit): split the largest frontend tests` | As PR-F; each split file within its budget; CI green |
| PR-H | `e2e/` package with five journeys, screenshot proofs moved to Playwright, old DevTools scripts removed, `e2e` CI job and nightly run | 8 | A new runner and CI job, reviewed on its own | PR-C merged; independent of PR-D to PR-G | `main`, `test/test-kinds-and-test-kit-e2e`, `test(test-kinds-and-test-kit): add end-to-end journeys` | Journey 1 proven first; every journey green in CI; deliberate route break fails journey 1; CI green |
| PR-Z | Reconcile tasks, archive the change, update the index | 9 | Closes the change once its work has merged | PR-A to PR-H merged | `main`, `docs/test-kinds-and-test-kit-archive`, `docs(test-kinds-and-test-kit): sync specs and archive` | Overlap check; strict validation; no unchecked box; review; CI green |

## 1. Taxonomy, placement rules, budget report and CI plumbing

- PR delivery: PR-A.

- Outcome: The rules exist and CI measures every tier before any file moves.
  - The taxonomy is written down.
  - Lint and the placement check enforce it on the new paths.
  - Every tier's per-file durations are reported against budgets, without failing yet.
  - The CI plumbing is consolidated.

- Scope and approach:
  - Testing documentation, as the design's "Testing documentation" section sets out:
    - a new root `TESTING.md`: the taxonomy table, "where does my test go", the layouts, profiles and budgets;
    - new `frontend/TESTING.md`, `contracts/TESTING.md` and `media-decoder/TESTING.md`;
    - `intake-server/TESTING.md` rewritten onto the taxonomy, with its general rules moved to the root;
    - `AGENTS.md` (Testing and the guidelines-first list), the project map and the three `CODE_GUIDELINES.md` files linking to them instead of restating them.
  - Each package file describes the layout its package will have after task 2 or 3, marked as the target until those tasks land.
  - Placement:
    - an ESLint block for test files in `eslint.config.mjs`;
    - `tooling/test-placement/check.mjs`;
    - `pnpm lint:tests`, added to `pnpm lint` and the CI lint job.
    - Rules apply to the new directory names only, so the unmoved tree passes.
  - Budgets: `tooling/test-budgets/report.mjs` and `allow.json`. CI writes JUnit for the fast intake, contracts and media-decoder tiers and Vitest JSON for the frontend, and the report prints to the job summary.
  - Frontend:
    - Vitest `projects` as in the design. Before the rename, the unit project lists `*.test.ts` files that need the DOM explicitly under the jsdom project, so nothing fails.
    - `restoreMocks`, `unstubGlobals` and `unstubEnvs` set to true.
    - The three files that leave stubs in place fixed.
  - Scripts:
    - `test:policy` in each package and at the root, replacing the three-file list at `lint.yml:103`;
    - `test:tooling` by glob, with `test:dev` kept as an alias;
    - typecheck steps removed from `test.yml`.

- Prerequisites: None.

- Acceptance: design sections on taxonomy, placement, budgets, and CI and plumbing; verification rows 2 and 4.

- TDD approach: the placement rules and the report are new tooling.
  - RED: tests feed fixture files that each break one rule, and a valid control, before the rules exist, and fail.
  - GREEN: they pass once the rules land.
  - The report's tests use recorded JUnit and Vitest reports with known durations.

- Verification:
  - `node --test tooling/tests/test-placement.test.mjs tooling/tests/test-budgets.test.mjs`
  - `pnpm lint`
  - `pnpm test`
  - `pnpm typecheck`
  - CI green, with the budget report on the summary.

- Risks and decisions: turning on mock restoration may expose tests that relied on leaked stubs. Those are fixed in this PR, not allowed.

- [ ] 1.1 Record the baseline on the base commit: every tier's test-name multiset and pass/skip counts, and per-file durations. Fast tiers are taken locally; PG and process from CI JUnit artifacts.

- [ ] 1.2 RED: add `tooling/tests/test-placement.test.mjs` and `tooling/tests/test-budgets.test.mjs` with one fixture per rule and a valid control, and see them fail.

- [ ] 1.3 GREEN: placement and budgets.
  - [ ] 1.3.1 ESLint test block: forbidden imports, globals and support modules per kind.
  - [ ] 1.3.2 `tooling/test-placement/check.mjs`: approved locations, databases in `pg/` files, JSX in frontend `.test.ts`.
  - [ ] 1.3.3 `tooling/test-budgets/report.mjs` and the empty `allow.json`.

- [ ] 1.4 Frontend Vitest projects and mock restoration, with the three leaking files fixed. The test-name multiset is unchanged from 1.1.

- [ ] 1.5 Scripts and CI.
  - [ ] 1.5.1 `test:policy` in each package and at the root, used by the lint job instead of the three-file list.
  - [ ] 1.5.2 `test:tooling` by glob, with the named aliases kept.
  - [ ] 1.5.3 The typecheck steps removed from `test.yml`.
  - [ ] 1.5.4 JUnit and Vitest JSON written in CI, and the budget report added to the summary.

- [ ] 1.6 Testing documentation.
  - [ ] 1.6.1 Write the root `TESTING.md`.
  - [ ] 1.6.2 Write `frontend/TESTING.md`, `contracts/TESTING.md` and `media-decoder/TESTING.md`, and rewrite `intake-server/TESTING.md`, each linking to the root.
  - [ ] 1.6.3 Link them from `AGENTS.md` (Testing, the guidelines-first list, the project map) and the three `CODE_GUIDELINES.md` files, removing the restated rules.
  - [ ] 1.6.4 Check links and anchors with `pnpm lint:markdown`, and check that no rule is stated in two files.

- [ ] 1.7 Record the first CI measurement of every tier on one runner image in the PR body, and put `Fixes #414` there. Set the unit and component budgets at twice the 95th percentile in root `TESTING.md`.

- [ ] 1.8 Independent exact-head review; fix and re-review until clean.

- [ ] 1.9 CI green; merge.

## 2. Move intake-server, contracts and media-decoder tests by kind

- PR delivery: PR-B.

- Outcome: every test in these three packages sits under its kind, environment and area. Scripts and CI run the same tests as before, every reference to a moved path is updated, and placement and the unit budget are enforced.

- Scope and approach:
  - `tooling/test-placement/classification.json`, generated from import signals and corrected by hand.
  - `tooling/test-placement/move.mjs`, which runs `git mv` and rewrites support imports, `import.meta.url` paths and every non-archived reference listed in the design.
  - Package scripts rewritten to the design's globs. `run-media-pg.cjs` updated.
  - The ESLint and placement rules switched on for these packages, and the unit budget enforced.
  - The contracts equivalence test renamed `*.deep.test.ts` and run by the CI intake job. Task 4 adds the profile mechanics.

- Prerequisites: task 1.

- Acceptance: design sections on the intake-server layout and on moving the files; verification rows 1 and 3.

- TDD approach: behaviour-preserving moves. The check is the identical test-name multiset with identical pass/skip counts, before and after, per tier. RED here is the placement check failing on the pre-move tree once enforcement is switched on, before the moves are applied.

- Verification:
  - `pnpm test:intake` locally.
  - The individual PG and process files whose content changed beyond paths.
  - The full PG and process tiers through CI.
  - A diff of the name multisets from the CI JUnit reports of the base and the PR.

- Risks and decisions:
  - Other branches' new tests land in old directories; the placement check catches them.
  - A file classified as `local` that does need the database fails its tier and is reclassified.

- [ ] 2.1 Generate `classification.json` and review every row whose signals disagree, for example a fast-tier file that spawns processes, or a `pg/` file that spawns `src/main.ts`.

- [ ] 2.2 RED: switch on enforcement for the three packages and see the placement check fail on the unmoved tree.

- [ ] 2.3 GREEN: move the files.
  - [ ] 2.3.1 Run `move.mjs`; scripts, `global-setup` wiring and `run-media-pg.cjs` point at the new paths.
  - [ ] 2.3.2 Rewrite references in the active OpenSpec changes, `intake-server/TESTING.md`, `src/agents/ARCHITECTURE.md`, `docs/tech-debt.md`, `ci_paths.py` and `knip.json`.

- [ ] 2.4 Compare test-name multisets and pass/skip counts per tier with task 1's baseline; any difference is fixed, not explained away.

- [ ] 2.5 Mark the layouts in `intake-server/TESTING.md`, `contracts/TESTING.md` and `media-decoder/TESTING.md` as current. `pnpm lint`, `pnpm typecheck`, `pnpm lint:unused`, `pnpm lint:markdown`.

- [ ] 2.6 Independent exact-head review of the code and the classification; fix and re-review until clean.

- [ ] 2.7 CI green, including every PG and process shard; merge on the day it is green, with the old-to-new mapping in the PR body.

## 3. Move frontend and tooling tests by kind

- PR delivery: PR-C.

- Outcome:
  - Frontend unit tests run in the `node` environment.
  - Feature suites carry the `.feature.test.tsx` suffix and policy tests `.policy.test.ts`.
  - Script tests run in their own project.
  - Tooling tests run by glob.
  - Placement and the unit and component budgets are enforced.

- Scope and approach:
  - The 9 DOM-using `*.test.ts` files renamed to `.test.tsx`.
  - The feature files listed in the design renamed.
  - The policy tests renamed: the theme tests, `lifecycle/request-targets` and the policy part of `ProcessingProof`.
  - The temporary jsdom list from task 1 removed.
  - Tooling tests already sit together; enforcement covers their location.

- Prerequisites: task 1.

- Acceptance: design sections on the frontend projects and on moving the files; verification rows 1 and 3.

- TDD approach: behaviour-preserving renames. RED is the placement check failing on the unrenamed tree once enforcement is on. GREEN is the Vitest name multiset unchanged per test, with each file in its project.

- Verification:
  - `pnpm test:frontend`
  - `pnpm --filter @invimport/frontend test:unit`
  - `pnpm lint:frontend`
  - `pnpm typecheck`
  - `pnpm test:tooling`

- Risks and decisions: a unit file that touched the DOM indirectly, through a module side effect, fails in `node`. It moves to the component project, and its row in the PR notes says why.

- [ ] 3.1 RED: switch on frontend enforcement and see the placement check fail.

- [ ] 3.2 GREEN: rename the files, remove the temporary jsdom list, run every project.

- [ ] 3.3 Compare the Vitest name multisets with task 1's baseline.

- [ ] 3.4 Mark the layout in `frontend/TESTING.md` as current. Record `test:unit`'s wall-clock time and the slowest files in the PR body.

- [ ] 3.5 Independent exact-head review; fix and re-review until clean.

- [ ] 3.6 CI green; merge.

## 4. Test-kit core and run profiles

- PR delivery: PR-D.

- Outcome: one package holds the profiles, the sequence module, the common helpers, owned-resource disposal and the fake pool. Existing duplicates use it. The local default runs fewer seeds while CI keeps today's counts. A nightly deep run exists.

- Scope and approach:
  - New workspace package `test-kit/`, as in the design.
  - Duplicates migrated: `sha`, `freePort`, `until`, the hand-rolled pools.
  - The files listed in #425 moved onto `owned`.
  - The seed knobs of the seven sequence harnesses read the profile; `SEQUENCE_SEED` replays one seed.
  - `.github/workflows/deep.yml` added.

- Prerequisites: task 2.

- Acceptance: design sections on the shared test kit, run profiles and the fast-check proof of fit; verification rows 4, 5 and 8.

- TDD approach:
  - Kit modules are written test-first. RED cases:
    - `owned` with a failing and a waiting disposer, asserting reverse order and reporting both failures;
    - the fake pool refusing unknown SQL;
    - `until` reporting its named deadline.
  - For #425, a regression first shows a fixture disposed while a deferred user still holds it. It runs against `owned` and against the current `t.after` order: it fails on the latter and passes on the former.
  - The fast-check proof is its own RED: the ported harness has to find the reintroduced defect.

- Verification:
  - kit tests;
  - `pnpm test:intake`, plus the PG and process files using `owned`;
  - CI shows `ci`-profile seed counts equal to today's;
  - one manual `deep.yml` dispatch.

- Risks and decisions:
  - fast-check may not find the historical defect; the fallback is in the design.
  - Lower local seed counts could hide a defect until CI; the CI profile is unchanged, so CI still sees it.

- [ ] 4.1 Identify the defect `raw-output-property.test.ts` was written to catch, and its commit, from the file's history and its change's `notes.md`.

- [ ] 4.2 RED: kit tests for `profile`, `helpers`, `owned` and `fake-pool`, and the #425 ordering regression.

- [ ] 4.3 GREEN: the kit modules pass. Add `fast-check` pinned exactly, with the license and version recorded in the PR body.

- [ ] 4.4 fast-check proof of fit.
  - [ ] 4.4.1 Port `raw-output-property.test.ts` to the `sequence` module.
  - [ ] 4.4.2 Reintroduce the defect and confirm the `ci` profile finds it and the printed `{ seed, path }` replays it.
  - [ ] 4.4.3 Record the decision in `notes.md`. If the proof fails, swap the module to the mulberry32 fallback with the same interface and remove the dependency.

- [ ] 4.5 Migrate the duplicates and the #425 files, and put the other six harnesses' seed knobs on the profile. Name multisets are unchanged.

- [ ] 4.6 Add the profile mechanics for `*.deep.test.ts` and `deep.yml`, and confirm one dispatch is green.

- [ ] 4.7 Update the root `TESTING.md` and each package's `TESTING.md` with the kit and profiles, and write `test-kit/README.md`; `Fixes #425` and `Fixes #484` go in the PR body.

- [ ] 4.8 Independent exact-head review; fix and re-review until clean.

- [ ] 4.9 CI green; merge.

## 5. Contract builders, parity vectors and the fake transport

- PR delivery: PR-E.

- Outcome:
  - Tests build contract DTOs through validated builders that advance revisions and cursors as the server does.
  - Frontend fakes answer server rules from shared vectors that the server's own test checks.
  - App-level tests can use one contract-checked fake transport.

- Scope and approach:
  - `contracts/src/testing/` with a `./testing` subpath export in `contracts/package.json`.
  - Builders for bootstrap, Capture, Records (through `projectRecords`), Processing, session state and live envelopes.
  - `vectors/continuation.ts`, with a server unit test over `decideContinuation`.
  - `frontend/src/test/fake-intake.ts`.
  - `frontend/src/test/continuation.ts` and the mirrored helpers in `ProcessingWorkspace.test.tsx` replaced.
  - The fixtures behind #522 and #523 rebuilt on the builders.

- Prerequisites: tasks 3 and 4.

- Acceptance: design section on the shared test kit (the contracts and frontend parts); verification rows 6 and 7.

- TDD approach:
  - Builder tests first: invalid overrides throw, and a revision advance moves the cursor.
  - The vector test is checked by mutation: changing one expected continuation fails it.
  - The fake transport's tests: an unrouted request fails the test, an invalid reply fails validation, and the no-database phase answers 404 for unregistered routes.
  - #522 and #523 get regressions that fail on today's fixtures (a cursor that does not advance, `counts: []`) once their assertions are tightened, and pass on the builders.

- Verification:
  - `pnpm --filter @invimport/contracts test`
  - `pnpm test:frontend`
  - `pnpm test:intake`
  - one PG functional test that commits Capture edits and checks the head-to-revision rule the builders follow.

- Risks and decisions:
  - The vector table may not express every continuation case in DTO terms. Group cases stay hand-set in the frontend fake, as `continuation.ts` does today, and each is listed in the PR body.

- [ ] 5.1 RED: builder, vector and fake-transport tests, and the tightened #522 and #523 assertions.

- [ ] 5.2 GREEN: the builders and the subpath export.

- [ ] 5.3 GREEN: the vectors and the server test, including the mutation check.

- [ ] 5.4 GREEN: the fake transport, and the frontend continuation copy replaced.

- [ ] 5.5 Rebuild the #522 and #523 fixtures on the builders. `Fixes #522` and `Fixes #523` go in the PR body.

- [ ] 5.6 Update the root `TESTING.md`, `contracts/TESTING.md` (the builders and vectors) and `frontend/TESTING.md` (the fake transport).

- [ ] 5.7 Independent exact-head review; fix and re-review until clean.

- [ ] 5.8 CI green; merge.

## 6. Split the intake-server outliers

- PR delivery: PR-F.

- Outcome: `synthetic-lead.test.ts` and `pg/stage-outputs.test.ts` are split into behaviour files on the kit. Rule checks that a unit can observe move down.

- Scope and approach:
  - `synthetic-lead.test.ts`:
    - split by behaviour area (retries, stale proposals, counts, removal and Undo, notes, checkpoints, the sequence test), with the shared world in `tests/support/`;
    - the existing `support/synthetic-lead-batch.ts` exports reused instead of redefined;
    - its sequence harness moved onto the kit if task 4 adopted fast-check, keeping a fixed-seed replay of the old sequences until the new one has run in `deep`.
  - `pg/stage-outputs.test.ts`: split by stage, with the repeated "X stales what relied on it" variants as one table-driven test per stage.

- Prerequisites: task 4.

- Acceptance: design section on splitting the outliers; verification row 9.

- TDD approach:
  - Characterization: the name multisets are preserved, apart from tests merged into tables, which are listed with their cases.
  - For each split file, one mutation of a rule it covers must still fail a test.
  - Push-down cases are written as unit tests first, and the feature case is removed only when the unit test and the remaining wiring test fail under the same mutation.

- Verification:
  - `pnpm test:intake`
  - the split PG files individually
  - the full PG tier through CI

- Risks and decisions: none beyond keeping every case. Changing the sequence oracle is out of scope (#398–#401).

- [ ] 6.1 Split `synthetic-lead.test.ts`, and record its name-multiset diff and mutations in the PR body.

- [ ] 6.2 Split `pg/stage-outputs.test.ts`, and record the same evidence.

- [ ] 6.3 Push down the rule checks found while splitting, each with its paired mutation evidence.

- [ ] 6.4 Independent exact-head review; fix and re-review until clean.

- [ ] 6.5 CI green; merge.

## 7. Split the frontend outliers

- PR delivery: PR-G.

- Outcome: `App.test.tsx`, `ProcessingWorkspace.test.tsx` and `RecordsStage.test.tsx` are split into feature files that use the fake transport and builders. Each split file is within its budget.

- Scope and approach:
  - `App.test.tsx`:
    - split by area: bootstrap and no-database transitions, live updates, restore, media, navigation and dirty editors;
    - its 17 `fetch` stubs and two socket fakes replaced by the fake transport and one shared socket fake;
    - its real-time waits replaced by fake timers;
    - its shared Capture fixture rebuilt so revision and cursor agree (#557);
    - bootstrap and 404 bodies built by the builders (#418);
    - the no-database phase modelled with 404s (#456).
  - The other two files are split by section.

- Prerequisites: task 5.

- Acceptance: design section on splitting the outliers; verification row 9.

- TDD approach: as task 6. For #419, the regression is each split file's duration under its budget in CI, plus one local run under load (`pnpm test:frontend` while the intake fast suite runs), recorded in the PR body.

- Verification: `pnpm test:frontend`; `pnpm lint:frontend`; the budget report.

- Risks and decisions: none beyond keeping every case.

- [ ] 7.1 Split `App.test.tsx` onto the fake transport, with the #418, #456 and #557 fixes and the name-multiset and mutation evidence.

- [ ] 7.2 Split `ProcessingWorkspace.test.tsx` and `RecordsStage.test.tsx`, with the same evidence.

- [ ] 7.3 Record the per-file durations and the loaded run for #419. `Fixes #418`, `Fixes #419`, `Fixes #456` and `Fixes #557` go in the PR body.

- [ ] 7.4 Independent exact-head review; fix and re-review until clean.

- [ ] 7.5 CI green; merge.

## 8. End-to-end layer and screenshot proofs

- PR delivery: PR-H.

- Outcome: five Playwright journeys run the built UI against a real intake server and PostgreSQL in CI and nightly. The screenshot and masthead proofs run there with committed baselines. The request-target check loads every route against a real bootstrap. The DevTools scripts are removed.

- Scope and approach:
  - New `e2e/` workspace package with `@playwright/test` pinned exactly.
  - `webServer` entries for the intake server (built on `manualProcess` and the stand-in dispatcher) and `vite preview`.
  - The five journeys from the design.
  - Screenshot tests generated in the pinned Playwright container image.
  - An `e2e` job in `test.yml`, selected by `ci_paths.py`, and a step in `deep.yml`.
  - `check-screenshots.cjs`, `check-masthead-mask.cjs` and `chrome.cjs` removed, with the frontend scripts and docs updated.

- Prerequisites: task 3.

- Acceptance: design section on the end-to-end layer; verification row 10.

- TDD approach:
  - Journey 1 is written first and must fail with the intake server's batch route disabled locally, then pass.
  - The other journeys follow.
  - The request-target journey must fail when a Settings-only request to an unlisted target is added on purpose (#497).

- Verification:
  - `pnpm --filter @invimport/e2e test` locally against `bench-intake-test-pg`
  - the `e2e` job green in CI
  - a manual `deep.yml` dispatch

- Risks and decisions:
  - The stack may not start within CI limits. Journey 1 proves it first, and the finding is recorded in `notes.md` if not.
  - Whether `e2e` becomes a required check is Mitch's decision after two stable weeks.

- [ ] 8.1 Package scaffold, `webServer` and journey 1, with its RED and GREEN.

- [ ] 8.2 Journeys 2–5, with the #497 RED.

- [ ] 8.3 Screenshot and masthead proofs with committed baselines from the container; old scripts removed.

- [ ] 8.4 The `e2e` CI job, path selection in `ci_paths.py` with its unit tests, and the `deep.yml` step.

- [ ] 8.5 Write `e2e/README.md`, and update the root `TESTING.md`, `frontend/TESTING.md` and `frontend/README.md`. `Fixes #497` goes in the PR body.

- [ ] 8.6 Independent exact-head review; fix and re-review until clean.

- [ ] 8.7 CI green; merge.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/` with the index link updated. There are no delta specs to sync, because of `skip_specs`.

- Prerequisites: tasks 1–8 complete and PR-A to PR-H merged.

- Verification: `pnpm openspec:overlap --change test-kinds-and-test-kit`; `openspec validate --strict`; no unchecked box left in `tasks.md`.

- [ ] 9.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask.

- [ ] 9.2 Run `pnpm openspec:overlap --change test-kinds-and-test-kit`. The change declares `skip_specs: true`, so there is nothing to sync.

- [ ] 9.3 Delete `tooling/test-placement/move.mjs` and `classification.json`, which were only used for the moves.

- [ ] 9.4 Record the final open items in `notes.md`, archive the change, set BI-041 to Done with its evidence and update the index link to the archived path.

## Delivery evidence and lifecycle follow-up

Each PR records in its description:

- the reviewed exact-head SHA and the review rounds;
- the checks run and their results;
- the CI tier results.

Evidence (name-multiset diffs, budget reports, the fast-check proof, Playwright traces) is attached to the PR, never committed. BI-041 moves to In progress when PR-A starts and to Done only after PR-H has merged and its acceptance is evidenced. The fixed known issues close through each PR's `Fixes #n`. If the change stops before a PR merges, its issues go back to Backlog.
