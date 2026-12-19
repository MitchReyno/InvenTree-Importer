# Design assessment

## Context and grounding

This is a test-only change. Frontend component tests live beside their subjects. `frontend/TESTING.md` says a large suite splits by area as `<Component>.<area>.test.tsx`, with shared support under `src/test/`. Component tests render one component or a small tree and mock API clients, not the feature.

`Settings` renders nav, cached batch reads, media-query layout and subsection-in-view, then `AgentsSection` for `section="agents"`. The Agents suites assert Agents controls. `AgentsSectionVisibility.test.tsx` already mounts `AgentsSection`. `OperatorReview.test.tsx` already mounts `ManualWorkspace` for Review rules and `Batch` only where Batch wiring is the subject. Processing tests already mount `ProcessingWorkspace`.

Complexity is mechanical: change mounts, extract shared fixtures, split files, keep assertions.

## Goals and constraints

Cheapen the Settings, Review and Processing page-level component tests named in the proposal. Keep every current assertion. Do not mock children. Do not change application code unless a test currently depends on Settings chrome that the case does not assert.

## Decisions and alternatives

### Mount AgentsSection in the Agents suites

Choice: `AgentsSection.test.tsx`, `AgentsPageSave.test.tsx`, `AgentsModels.test.tsx` and `AgentsStepInstructions.test.tsx` render `AgentsSection` with the same client and `onDirtyChange` they pass through Settings today. Leave/Return keeps the harness buttons and unmounts or remounts `AgentsSection`. `Settings.test.tsx` and `useSubsectionInView` tests keep mounting `Settings`.

Rationale: those suites never query Settings nav or other sections. Mounting Settings pays for nav, batch-title reads, media query and IntersectionObserver on every case.

Rejected: keep mounting Settings and only split files. Splitting helps the per-file budget and parallelism; it does not reduce total CPU. Rejected: mock Settings children. That would stop exercising AgentsSection.

Trade-off: a Settings wiring regression would no longer fail these suites. `Settings.test.tsx` remains the Settings wiring coverage.

### Split remaining oversized files

Choice: after cheaper mounts, split any of these files that remain over the 15.9 s component budget, following the RecordsStage pattern. Shared fixtures move to `frontend/src/test/`. Planned splits if still needed:

- `AgentsSection.test.tsx` by its existing describes: status, sign-in method, credential draft, design, web research.
- `OperatorReview.test.tsx` into queue/table, drafts and warnings, lot details, and Batch wiring.

Rationale: #671's own fix text is split by area or move rules to unit tests. A 55 s file cannot meet a 15.9 s budget by splitting alone if each case stays expensive, so mounts change first.

Rejected: split without narrowing mounts. That leaves the same total work.

### OperatorReview and Processing

Choice: keep `ManualWorkspace` for Review rules. Keep `Batch` where the case asserts Batch wiring. Move a Batch case to `ManualWorkspace` only when it does not need Batch. Processing keeps `ProcessingWorkspace` unless a file is over budget and a narrower page is the actual subject.

Rationale: most Review cases already use the narrower mount. Batch cases are the slowest (\~4.7 s) because they need Batch.

Rejected: mount Review children in isolation for every case. Many cases assert workspace selection, URL and dirty drafts together.

### Unit moves

Choice: move a case to a unit test only when a function already owns the rule and the component test adds no wiring check. Do not invent unit tests for UI behaviour.

## State, authority and failure behavior

No persisted state, command authority or failure-path change. Tests keep injecting fake clients. Leave/Return still unmounts the Agents page so an in-flight save that answers after remount is still observed.

## Verification strategy

Existing component tests are the characterization suite. After each slice, run the affected files with the component project and confirm they still pass. Measure file times with coverage off locally, then with the same files CI times. Run `pnpm typecheck`, `pnpm lint:frontend` and `pnpm lint:tests`. Remove an `allow.json` entry only when the file is under budget.

Core flows touched: None. This change does not alter a user journey or a flow test.

## Migration, rollout and recovery

No migration, deployment or retained effects. Rollback is reverting the test files.

## Risks and open decisions

- Risk: Leave/Return cases depend on Settings remaining mounted around the Agents page. Mitigation: inspect those five cases; if one asserts InvenTree chrome, keep Settings for that case only.
- Risk: cheaper mounts are not enough to drop `allow.json` entries. Mitigation: split remaining oversized files; leave the entry if still over budget.
- Deferred: `scene.dom.test.ts` and `ProcessingProof.dom.test.ts` stay on #671.
