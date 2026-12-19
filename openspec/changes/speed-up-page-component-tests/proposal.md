# Change proposal

## Problem and intended outcome

Frontend component tests of Settings › Agents, Review and Processing remount a large page tree on every case. On GitHub Actions run 50451256965 the component project took 305 s of a \~418 s frontend run. The slowest files were `AgentsSection.test.tsx` (55.4 s), `OperatorReview.test.tsx` (37.7 s) and `AgentsPageSave.test.tsx` (21.5 s). Known issue [#671](https://github.com/MitchReyno/InvenTree-Importer/issues/671) tracks frontend files over or near their time budgets.

The intended outcome is cheaper page-level component tests: each case mounts the subject it asserts, oversized suites split by area, and rules a function already owns move to unit tests where that is cheaper than remounting the page. Application behaviour stays the same.

## Change identity and linked items

- Canonical change name: `speed-up-page-component-tests` (used in the directory, all delivering branches and every commit/PR subject).
- Linked BI items: None. This is test-suite maintenance, not a Bench Intake functionality item.

## Current behavior and evidence

On run 50451256965, component Vitest reported 221 files and 2478 tests, Duration 305.11 s (tests 66%, environment 16%, import 10%, setup 4%). Feature tests added 62 s. Setup and fixtures are not the main cost.

`AgentsSection.test.tsx`, `AgentsPageSave.test.tsx`, `AgentsModels.test.tsx` and `AgentsStepInstructions.test.tsx` mount `Settings` with `section="agents"`. `Settings` adds the section nav, `useCachedBatchReads`, `useMediaQuery` and `useSubsectionInView`. `AgentsSectionVisibility.test.tsx` already mounts `AgentsSection` directly. The Agents tests query Agents controls, not Settings chrome. Five cases in `AgentsSection.test.tsx` click Leave Agents / Return to Agents, which unmounts and remounts the Agents page.

`OperatorReview.test.tsx` is 2148 lines and 56 tests. Most cases mount `ManualWorkspace` through `renderReview()`. Eight cases mount `Batch` because they assert Batch wiring (revision conflict, instruction drafts, region moves, Review banners). Processing workspace tests already mount `ProcessingWorkspace` and share `frontend/src/test/processing-workspace.tsx`. RecordsStage is already split by area.

`tooling/test-budgets/allow.json` currently exempts `OperatorReview.test.tsx`, `AgentsSection.test.tsx` and `AgentsPageSave.test.tsx` under #671, plus `scene.dom.test.ts`, `ProcessingProof.dom.test.ts`, `ProcessingShell.feature.test.tsx` (#774) and `useAgentsPage.dom.test.ts` (#970).

Local timings from the earlier diagnosis: `AgentsSection.test.tsx` 27.8 s locally versus 55 s on CI; `AgentsStepInstructions.test.tsx` 10.7 s without coverage and 17.7 s with coverage. Coverage, jsdom isolation and test bodies dominate. `userEvent` delay is already 0.

## Scope and non-goals

In scope:

- Mount `AgentsSection` instead of `Settings` in the four Agents suites that currently mount the Settings page, keeping Settings mounts in `Settings.test.tsx` and `useSubsectionInView` tests.
- Leave/Return cases remount `AgentsSection` the way leaving the section unmounts it.
- Split remaining oversized Settings and Review files by area, with shared support under `frontend/src/test/`.
- Cheapen OperatorReview and Processing mounts where a case does not need `Batch` or a wider tree.
- Move a rule a function already owns to a unit test when that is cheaper than remounting the page.
- Remove an `allow.json` entry only when that file is under its budget after the change.

Non-goals:

- Changing application behaviour, mocking children to skip the feature, or replacing component tests with mocks.
- Speeding `scene.dom.test.ts`, `ProcessingProof.dom.test.ts`, feature tests, or intake-server tiers.
- Changing Vitest isolation, coverage, or CI budgets.
- Closing #671 unless every file that issue still lists is under budget.

Compatibility: test files and support modules only. No persisted state, contract or UI change.

## Reuse and dependency assessment

External test-runner packages would not make these cases cheaper. The existing Vitest projects, `src/test/` support modules, and the RecordsStage split pattern already own this work.

| Option and relevant version                                                                  | Goal fit and strengths                         | Limitations, risks and total adoption cost                       | Primary evidence and date checked                                                                  | Unknowns / proof of fit                                   |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Reuse existing Vitest projects, `src/test/` support and `<Component>.<area>.test.tsx` splits | Matches frontend TESTING.md; no new dependency | Mechanical file moves; split files must keep the same assertions | `frontend/TESTING.md`, RecordsStage splits, `AgentsSectionVisibility.test.tsx`; checked 2026-12-19 | Whether cheaper mounts alone bring each file under 15.9 s |
| Add a faster test runner or disable isolation/coverage                                       | Could cut wall time                            | Changes CI measurement, coverage and placement; out of scope     | `TESTING.md` speed budgets and coverage rules                                                      | Not evaluated; rejected as a different change             |
| Mock Settings children or Review panels                                                      | Would make mounts cheap                        | TESTING.md forbids replacing the feature with mocks              | `frontend/TESTING.md` Rules                                                                        | Rejected                                                  |

Recommended direction: mount the subject under test, split remaining oversized files, and reuse `src/test/` for shared fixtures. No new package.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: this change preserves application behaviour and only cheapens tests.

## Impact and dependencies

Affects frontend component tests and `tooling/test-budgets/allow.json`. No runtime, contract or intake-server change. Related to #671. Feature tests and the two unit-dom files on #671 stay out of this change.

## Open decisions and assumptions

- Assumption: Leave/Return cases only need AgentsSection to unmount and remount, not the InvenTree section Settings would show.
- Assumption: Processing workspace files already mount their subject; further narrowing happens only if a file remains over budget after measurement.
- If a file is still over budget after cheaper mounts and splits, it keeps its `allow.json` entry and the PR says Related to #671.
