# Design assessment

## Context and grounding

The [proposal](proposal.md) lists each file's parts. The rules the split keeps are in the [frontend architecture](../../../frontend/ARCHITECTURE.md): reads are observations and never command authority; drafts, pinned questions and payload-bound intents live outside the query cache; a refresh never resets a draft; the write gate fences writes at a history boundary or when the server requires an update. [Lifecycle handoff rules](../../../frontend/src/lifecycle/README.md) and [fresh reads](../../../frontend/src/queries/README.md) govern bootstrap, the restore boundary and command gates.

Nontrivial: each file mixes state owners whose timing (render order, Effect order, synchronous dirty reports) tests can observe.

## Goals and constraints

- Each of the three components keeps its props and the markup it renders, so every test that mounts them is unchanged.
- No behaviour change:
  - the same requests at the same moments, focus moves and dirty-guard reports;
  - the same hooks in the same order, so the same Effects run in the same order with the same dependencies.
- **A hook moves only as a contiguous run.** A custom hook may replace a run of hook calls only when nothing else sits between them, and it is called where the run was. Anything else that is extracted is a plain function.
- Every new file with logic ships a colocated test of the right project ([frontend testing](../../../frontend/TESTING.md#vitest-projects)): `unit` for plain functions, `unit-dom` for hooks.

## Decisions and alternatives

### ProcessingWorkspace

| New unit | Owns | From |
| --- | --- | --- |
| `processing/workspace-rules.ts` | Module-level plain functions `isAgentStage`, `lotStage`, `onStep`, `unreadAfterFailureMessage` and `commandFailureMessage`. The inner decisions `freshUnavailable`, `lastingRefusal` and `nextFocusAfter` also move here, each taking the values it reads as arguments | Lines 105–120, 1657–1712; 605–620, 699–711, 733–748 |
| `ProcessingWorkspace.tsx` | Everything else, including every hook | What remains |

Several helpers stay in the component:

- `answeredGroup`, `questionOutcome` and `closedQuestions` (653–698) return JSX, and their decisions are one-line lookups, so they stay.
- `sessionRecovery` builds a callback that calls `restart`, so it stays.
- `clearSessionLink` and `focusTarget` touch `location` and the DOM, so they stay in the TSX file.

**Dropped.**

- **`useSessionDrawer`.** The drawer's state is at 216–245 but its later state and Effect are at 901–998, after the scroll, answer-focus and chat-draft hooks (794–897).
- **`useAnswerFocus`.** The focus Effect (849) is one Effect beside a ref. A hook for it adds a file and a test without separating any state, and `nextFocusAfter` already moves as a plain function.
- **Queue and drawer components.** Not planned; any later split is its own change.

### Batch

| New unit | Owns | From |
| --- | --- | --- |
| `batches/useBatchStores.ts` | The four per-batch stores keyed by batch ID (`sharperRequests`, `drawerRestore`, `answerOutcomes`, `savedStatus`), returned as one object | The contiguous `useMemo` run at 143–149, called there |
| `batches/useSavedValuesRetry.ts` | The existing module-level hook, moved unchanged; its call at 589 does not move | Lines 859–886 |
| `batchState.tsx` (existing) | `manualStage` and `stageRoute`, moved unchanged | Lines 82–110 |

**Dropped.**

- **`useSavedBatch`.** The accepted and current snapshots and their counters (202–214) are separated from their adoption and retry Effects (275–302, 589) by the snapshot writer and the dirty-state refs.
- **The redirect hook.** The redirect Effect stays where it is. BI-011 PR-E touches the routing around it.

### App

| New unit | Owns | From |
| --- | --- | --- |
| `lifecycle/useBootstrapLifecycle.ts` | The contiguous run at 155–428. It owns `bootstrapSeq`, `prepared` and its setter, the bootstrap query, the layout Effect that sets `refetchBootstrapRef.current`, `adopted`, the two Effects, `readRestored`, `restored`, `adoptRestored`, `loadRestored`, `boundaryHandoff`, its Effect, `readHealth`, `refreshBootstrap`, and the derived `bootstrapUnavailable`, `bootstrap` and IDs. `TODO(#455)` moves with it | Called at 155 |
| `components/query/useFeatureClients.ts` | The contiguous `useMemo` run at 429–536: `scope`, `scopedFetch`, every feature client and `apiClients` | Called at 429 |
| `App.tsx` | The navigation guard, the write gate and its external-store reads, route chunks, providers and the shell render | What remains |

**The update-required rule in one place.**

- **Render-time comparisons.** Four sites (159, 276, 343 and 352) compare the render's snapshot `writesBlocked`. They become one `const updateRequired = writesBlocked === 'update_required'` at the top of `useBootstrapLifecycle`.
- **Live reads.** Three sites (262, 397 and 419) read `writeGate.blocked()` at call time. They become `writeGate.updateRequired()`, which exposes the gate's existing `isUpdateRequired` (`write-gate.ts:139`). That is the same value `blocked()` reports for this reason.
- **Latch calls.** The four latch calls stay where the refusal is detected.

### Moved-code contracts

These were traced from the code at `765e9c8a`; each PR re-traces them first.

**A. Inputs and shared state.**

- **`useBootstrapLifecycle`.**
  - It reads `writeGate`, `writesBlocked`, `history`, `historyBoundary`, `historyGeneration`, `pendingSendActive`, `unsavedDraftActive`, `hasUnsavedInput`, `onDirtyChange` and `refetchBootstrapRef`. App passes them as arguments; each is declared before line 155 and stays in App.
  - `refetchBootstrapRef` stays in App because `writeGate`'s constructor (145) uses it. The hook writes `.current` in its layout Effect, as today.
  - `prepared` has one owner, the hook. It is written by the query's success and failure paths, cleared by the handoff Effect and read for its generation, all inside the hook.
  - The hook returns `actorId`, `targetId`, `targetContextId`, `bootstrap`, `bootstrapUnavailable`, `boundaryHandoff`, `readHealth` and `refreshBootstrap`, which App uses after 428.
- **`useFeatureClients`.** It reads `writeGate`, `history`, `historyEpoch`, `bootstrap`, `actorId`, `targetId` and `targetContextId`. It returns `scope`, `client`, `agents`, `manual`, `header` and `apiClients`, which App uses later. Memo dependencies are unchanged, so identities change exactly when they do today.
- **`useBatchStores(id)`.** It reads only `id`.
- **Plain functions.** Each takes as arguments the values its body reads today; none calls a setter. For example, `freshUnavailable` reads `client.replaceSession`, `batch.archived`, `offline`, `runnerDisabled` and `waitReason`.

**B. Failure contract.** No moved code throws to a caller that acts on it. The bootstrap query keeps its error handling, latch calls and retry policy inside the hook. The two refetches keep their semantics: `readRestored` calls the query's ordinary `refetch()`, and `refreshBootstrap` passes `cancelRefetch: false`.

**C. Dependency direction.**

- `App.tsx` imports both hooks, and `useBootstrapLifecycle` imports `lifecycle/` modules only.
- `useFeatureClients` imports the feature client factories. Neither hook imports App.
- `workspace-rules.ts` and `batchState.tsx` import types and existing helpers (`startFreshReason`), never their components.

**D. Order.**

- Each hook is called at the line where its run started, and the run holds no other hook. React therefore sees the same hook list in the same order, and Effects keep their order relative to App's later Effect (546).
- Plain functions are called where the inner function was called.

**E. Registries.**

- `gaps.txt` keeps the `App.tsx` and `Batch.tsx` unit-test entries; the new files ship their own tests.
- No intake registry applies.

### Alternatives

- **A hook per stateful part, called at its first state.** Rejected in review round 1 (finding 9): it moves Effects across other hooks.
- **One reducer per file** (`useReducer` over all of a component's state). Rejected: it groups state by file rather than by owner.
- **Three separate changes.** Rejected (Mitch, 2026-12-22): one change keeps the ordering condition and verification in one place.

## State, authority and failure behavior

No server, contract or persisted state changes, so no persisted-field lifecycle table applies. Browser state keeps one owner each (A above).
Authority rules are unchanged:

- commands still check `commandsReady` or `settledAfterHint` immediately before dispatch;
- drafts and pinned questions stay out of the cache;
- the write gate's latch, epoch and boundary are read as today.

## Verification strategy

Existing tests pin behaviour and run unchanged:

- ProcessingWorkspace: the six `ProcessingWorkspace.*.test.tsx` suites, `ProcessingShell.feature.test.tsx`.
- Batch: `BatchHeader`, `BatchReload`, `BatchRestore`, `BatchRevision` and `batchState` tests, `App.capture-review.feature.test.tsx`.
- App: the nine `App.*.feature.test.tsx` suites (the bootstrap, restore-boundary and restore-handoff suites cover `prepared`, the refetches and the handoff) and `write-gate.dom.test.ts`.

New tests, colocated:

- **`processing/workspace-rules.test.ts`** (unit): each decision with hand-written inputs and expected outputs, the unavailable and refused cases beside their valid controls.
- **Hook tests** (unit-dom, `renderHook`):
  - `useBatchStores.dom.test.ts`: the same stores for the same ID, new ones for a new ID.
  - `useSavedValuesRetry.dom.test.ts`: its retry timing with fake timers.
  - `useFeatureClients.dom.test.ts`: client identity across rerenders.
  - `useBootstrapLifecycle.dom.test.ts`: the `prepared` generation check, and that a refresh does not cancel a running read while a restored read does, with `fakeIntake`.
- **`batchState.test.tsx` cases** for `manualStage` and `stageRoute`.
- **A `write-gate.dom.test.ts` case** for `updateRequired()`, next to `blocked()` at a boundary.

Regressions finding 9 asks for:

- **App.** The hook moves that remain are in App. `App.restore-handoff.feature.test.tsx` gains a case where an `update_required` latch arrives while a restored read is prepared. It checks that the handoff still clears `prepared` and that the gate stays latched.
- **Drawer and Batch.** The drawer and saved-values hooks were dropped, so their regressions are not needed.

Each PR runs:

- `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build` and `pnpm test:obligations`;
- `pnpm --filter @invimport/frontend check:request-targets`;
- the screenshot diff: `pnpm screenshots:frontend -- --update` on the base commit, then `pnpm screenshots:frontend`, which must report no changed shot.

The result goes on the PR as evidence. The e2e journey `e2e/journeys/routes.spec.ts` runs in CI.

Core flows touched: none in behaviour. Their flow tests are the evidence, unchanged:

- `batch-navigation`: `e2e/journeys/routes.spec.ts`, `frontend/src/App.navigation.feature.test.tsx`, `frontend/src/ProcessingShell.feature.test.tsx`.
- `access-bootstrap`: `frontend/src/App.bootstrap.feature.test.tsx`.
- `capture-edit-lots`: `frontend/src/App.capture-review.feature.test.tsx`.

## Migration, rollout and recovery

None: a frontend build with the same behaviour. Rollback is reverting the PR.

## Risks and open decisions

- **Ordering.**
  - BI-028's remaining client bundles change these files: PR-B3 (reconciliation and command cutoffs), PR-B4 (inbox sends name their attempt), PR-B5 (command and renderer qualification) and PR-C (the progress overlay in Processing). This change starts after they merge.
  - BI-011 PR-E touches the Processing › Inventory drawer and `Batch.tsx`'s routing. Whichever of it and PR-A or PR-B lands second rebases.
  - `load-inventory-details-on-demand` task 6 may split the Batch route chunk in App; whichever lands second rebases.
- **Hidden timing.** A test may pass while a render or Effect runs once more or less. The contiguous-run rule keeps the hook list identical. The screenshot diff, request-target check and the feature suites' request counts guard the rest.
- **Decided (Mitch, 2026-12-22):** priority Medium; one change.
