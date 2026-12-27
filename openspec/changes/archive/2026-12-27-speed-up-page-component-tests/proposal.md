# Change proposal

## Problem and intended outcome

Frontend component tests of Settings › Agents, Review and Processing remount a large page tree on every case. On GitHub Actions run 50451256965 the component project took 305 s of a \~418 s frontend run. The slowest files were `AgentsSection.test.tsx` (55.4 s), `OperatorReview.test.tsx` (37.7 s) and `AgentsPageSave.test.tsx` (21.5 s). Known issue [#671](https://github.com/MitchReyno/InvenTree-Importer/issues/671) tracks frontend files over or near their time budgets.

The intended outcome is cheaper page-level component tests, and a CI layout that runs the component project in its own job beside the other frontend projects. Each case mounts the subject it asserts, oversized suites split by area, and rules a function already owns move to unit tests where that is cheaper than remounting the page. Application behaviour stays the same. The required check stays `Test / Frontend`.

## Change identity and linked items

- Canonical change name: `speed-up-page-component-tests` (used in the directory, all delivering branches and every commit/PR subject).
- Linked BI items: None. This is test-suite maintenance, not a Bench Intake functionality item.

## Current behavior and evidence

On run 50451256965, component Vitest reported 221 files and 2478 tests, Duration 305.11 s (tests 66%, environment 16%, import 10%, setup 4%). Feature tests added 62 s. Setup and fixtures are not the main cost.

`AgentsSection.test.tsx`, `AgentsPageSave.test.tsx`, `AgentsModels.test.tsx` and `AgentsStepInstructions.test.tsx` mount `Settings` with `section="agents"`. `Settings` adds the section nav, `useCachedBatchReads`, `useMediaQuery` and `useSubsectionInView`. `AgentsSectionVisibility.test.tsx` already mounts `AgentsSection` directly. The Agents tests query Agents controls, not Settings chrome. Five cases in `AgentsSection.test.tsx` click Leave Agents / Return to Agents, which unmounts and remounts the Agents page.

`OperatorReview.test.tsx` is 2148 lines and 56 tests. Most cases mount `ManualWorkspace` through `renderReview()`. Eight cases mount `Batch` because they assert Batch wiring (revision conflict, instruction drafts, region moves, Review banners). Processing workspace tests already mount `ProcessingWorkspace` and share `frontend/src/test/processing-workspace.tsx`. RecordsStage is already split by area.

`tooling/test-budgets/allow.json` currently exempts `OperatorReview.test.tsx`, `AgentsSection.test.tsx` and `AgentsPageSave.test.tsx` under #671, plus `scene.dom.test.ts`, `ProcessingProof.dom.test.ts`, `ProcessingShell.feature.test.tsx` (#774) and `useAgentsPage.dom.test.ts` (#970).

Local timings from the earlier diagnosis: `AgentsSection.test.tsx` 27.8 s locally versus 55 s on CI; `AgentsStepInstructions.test.tsx` 10.7 s without coverage and 17.7 s with coverage. Coverage, jsdom isolation and test bodies dominate. `userEvent` delay is already 0.

CI's `Test / Frontend` job currently runs all six Vitest projects one after another through `tooling/test-budgets/vitest-projects.cjs`. On that run the job spent about 306 s of 418 s in the component project. Repository ruleset 26298509 requires the check named `Test / Frontend`. A skipped required check counts as passed, so a rollup that reports the two jobs must use `always()` and fail unless both children succeeded, as the intake Integration and Functional rollups already do.

## Scope and non-goals

In scope:

- Mount `AgentsSection` instead of `Settings` in the four Agents suites that currently mount the Settings page, keeping Settings mounts in `Settings.test.tsx` and `useSubsectionInView` tests.
- Leave/Return cases remount `AgentsSection` the way leaving the section unmounts it.
- Split remaining oversized Settings and Review files by area, with shared support under `frontend/src/test/`.
- Cheapen OperatorReview and Processing mounts where a case does not need `Batch` or a wider tree.
- Move a rule a function already owns to a unit test when that is cheaper than remounting the page.
- Remove an `allow.json` entry only when that file is under its budget after the change.
- Run the component project in its own CI job, run the other five projects in a sibling job, and keep `Test / Frontend` as the required rollup of both.

Non-goals:

- Changing application behaviour, mocking children to skip the feature, or replacing component tests with mocks.
- Speeding `scene.dom.test.ts`, `ProcessingProof.dom.test.ts`, feature tests, or intake-server tiers.
- Changing Vitest isolation, coverage measurement, file budgets, or elapsed gates.
- Adding a new required check, or renaming `Test / Frontend`.
- Splitting feature tests into their own job.
- Changing `deep.yml`'s nightly Frontend job, which still runs the whole frontend suite.
- Closing #671 unless every file that issue still lists is under budget.

Compatibility: test files, support modules, CI workflow layout, and the frontend test runner's project subset flags. No persisted state, contract or UI change. Local `pnpm test:frontend` and `pnpm coverage frontend` still run every project.

## Reuse and dependency assessment

External test-runner packages would not make these cases cheaper. The existing Vitest projects, `src/test/` support modules, the RecordsStage split pattern, and the intake shard rollup pattern already own this work.

| Option and relevant version                                                                  | Goal fit and strengths                         | Limitations, risks and total adoption cost                       | Primary evidence and date checked                                                                  | Unknowns / proof of fit                                   |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Reuse existing Vitest projects, `src/test/` support and `<Component>.<area>.test.tsx` splits | Matches frontend TESTING.md; no new dependency | Mechanical file moves; split files must keep the same assertions | `frontend/TESTING.md`, RecordsStage splits, `AgentsSectionVisibility.test.tsx`; checked 2026-12-19 | Whether cheaper mounts alone bring each file under 15.9 s |
| Keep one Frontend job and only cheapen tests                                                 | No CI layout change                            | Component tests still serialize behind the other projects        | Run 50451256965: component 305 s of 418 s                                                          | Rejected after the later request to split the job         |
| Run component tests in their own job; keep `Test / Frontend` as a rollup                     | Parallel CI; required check name unchanged     | Coverage, speed artifacts and path tests must follow both jobs   | Intake Integration/Functional rollups; ruleset 26298509                                            | Rollup must fail when either child fails or is skipped    |
| Add a new required check named for the component job                                         | Direct merge protection for that job           | Ruleset 26298509 must change in the same merge                   | README required-check rule                                                                         | Rejected: the rollup keeps the existing required name     |
| Add a faster test runner or disable isolation/coverage                                       | Could cut wall time                            | Changes CI measurement, coverage and placement; out of scope     | `TESTING.md` speed budgets and coverage rules                                                      | Not evaluated; rejected as a different change             |
| Mock Settings children or Review panels                                                      | Would make mounts cheap                        | TESTING.md forbids replacing the feature with mocks              | `frontend/TESTING.md` Rules                                                                        | Rejected                                                  |

Recommended direction: mount the subject under test, split remaining oversized files, reuse `src/test/` for shared fixtures, and run component tests in their own CI job under the existing `Test / Frontend` rollup. No new package.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: this change preserves application behaviour and only cheapens tests and CI job layout.

## Impact and dependencies

Affects frontend component tests, `tooling/test-budgets/vitest-projects.cjs`, `.github/workflows/test.yml`, coverage and CI path tests, and the testing guides. No runtime, contract or intake-server change. Related to #671. Feature tests and the two unit-dom files on #671 stay out of this change. The Coverage job still reads one frontend result: the rollup's.

## Open decisions and assumptions

- Assumption: Leave/Return cases only need AgentsSection to unmount and remount, not the InvenTree section Settings would show.
- Assumption: Processing workspace files already mount their subject; further narrowing happens only if a file remains over budget after measurement.
- If a file is still over budget after cheaper mounts and splits, it keeps its `allow.json` entry and the PR says Related to #671.
- Assumption: typecheck, build and request-target checks stay on the remaining-projects job. The component job only runs component tests, their speed report and their coverage upload.
