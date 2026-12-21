# Design assessment

## Context and grounding

The [proposal](proposal.md) lists each file's parts. The rules the split keeps are in the [frontend architecture](../../../frontend/ARCHITECTURE.md): reads are observations and never command authority; drafts, pinned questions and payload-bound intents live outside the query cache; a refresh never resets a draft; the write gate fences writes at a history boundary or when the server requires an update. [Lifecycle handoff rules](../../../frontend/src/lifecycle/README.md) and [fresh reads](../../../frontend/src/queries/README.md) govern bootstrap, the restore boundary and command gates.

Nontrivial: each file mixes state owners whose timing (render order, Effect order, synchronous dirty reports) tests can observe.

## Goals and constraints

- Each of the three components keeps its props and the markup it renders, so `Batch`, the App shell and every test that mounts them are unchanged except for imports.
- No behaviour change: same requests at the same moments, same focus moves, same dirty-guard reports, same Effects in the same order with the same dependencies.
- Extract only where a part has its own state or rule (guidelines: "never to meet a line count"). Plain decisions become functions with explicit inputs; stateful parts become hooks or components named for what they own.
- Every new file with logic ships a colocated test of the right project ([frontend testing](../../../frontend/TESTING.md#vitest-projects)): `unit` for plain functions, `unit-dom` for hooks, `component` for components.

## Decisions and alternatives

### ProcessingWorkspace

| New unit                                                  | Owns                                                                                                                         | From                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `processing/workspace-rules.ts`                           | Plain decisions over the snapshot: `freshUnavailable`, `lastingRefusal`, `sessionRecovery`, `questionOutcome`, `closedQuestions`, `answeredGroup`, `commandFailureMessage`, `unreadAfterFailureMessage`, `isAgentStage`, `lotStage`, `onStep` | Inner functions that today read component state; each takes its inputs as arguments |
| `processing/useSessionDrawer.ts`                          | The drawer's open job and attempt, the last drawer job, the close block, the leave request and the effect clearing the session link, with `setSessionJobId` and `closeDrawer` | Lines 216–245, 901–998                                                   |
| `processing/useAnswerFocus.ts`                            | Focus after an answer folds: `nextFocusAfter`, `formAwaited`, `focusTarget` and the focus effect                             | Lines 674–733, 849–883, 1629                                            |
| `ProcessingWorkspace.tsx`                                 | The page: reads, commands (`perform`, `answer`, `start`, `restart`, `saveInstructions` and their `saving`, `busy`, `error`, `pinned` state) and the render | What remains                                                            |

The commands stay in the workspace: they share the busy and error state with the render and with each other, and moving them into one hook would hide a large workflow in it, which the [form editing rules](../../../frontend/CODE_GUIDELINES.md#form-editing) warn against. If the render's queue or drawer sections still read as separate panels after this, they become components in the same PR (`ProcessingQueue.tsx`, `ProcessingDrawerAnswers.tsx`), keeping their markup.

### Batch

| New unit                                    | Owns                                                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `batches/useBatchStores.ts`                 | The per-batch stores keyed by batch ID: sharper requests, drawer restore, answer outcomes, saved status                                     |
| `batches/useSavedBatch.ts`                  | The accepted and current Capture snapshots, `reset` and `discarded`, and `acceptSavedBatch`, `acceptNewerBatch`, the saved-values read, reload, retry and discard, with `useSavedValuesRetry` |
| `navigation/useLegacySubjectRedirect.ts`    | The old subject-link redirect, unchanged (BI-011 keeps it while its requirements stand)                                                     |
| `Batch.tsx`                                 | The operator read, `edit` and `observe`, derived lots and the tab render                                                                     |

`batchState.tsx` already holds batch state helpers with a test; plain decisions that `useSavedBatch` needs go there.

### App

| New unit                                  | Owns                                                                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lifecycle/useBootstrapRead.ts`           | The bootstrap query with header-history parsing and the `update_required` latch on a refused bootstrap; returns the read, its availability and `refresh`        |
| `lifecycle/useRestoredHandoff.ts`         | `adopted`, `readRestored`, `adoptRestored`, `loadRestored`, `boundaryHandoff` and the health read; `TODO(#455)` moves with the adoption                          |
| `components/query/useFeatureClients.ts`   | The scope and the feature clients built from it and the scoped fetch                                                                                         |
| `App.tsx`                                 | Navigation guard, the write gate and its external-store reads, route chunks, providers and the shell render                                                  |

**The update-required rule in one place.** `writeGate` gains `updateRequired()` (true when `blocked()` is `update_required`), and App derives one `updateRequired` value from the same external store. The seven comparisons become calls to those two. The latch calls (`writeGate.latch('update_required')`) stay where the refusal is detected. This is a new method on `lifecycle/write-gate.ts` with a `write-gate.dom.test.ts` case, not a behaviour change.

### Alternatives

- **One reducer per file** (`useReducer` over all of a component's state). Rejected: it groups state by file rather than by owner, and moves every update into one function, which is the problem being fixed.
- **Moving commands into a `useProcessingCommands` hook.** Rejected above (form-editing rule).
- **Three separate changes.** Possible; one change keeps the ordering condition and verification in one place. Mitch decides (proposal, open decisions).

## State, authority and failure behavior

No server, contract or persisted state changes, so no persisted-field lifecycle table applies. Browser state moves owner as the tables list; each hook is called from the component that owned the state, at the same place in its hook order, so React keeps the state across renders as before.
Authority rules are unchanged: commands still check `commandsReady` or `settledAfterHint` immediately before dispatch, drafts and pinned questions stay out of the cache, and the write gate's latch, epoch and boundary are read as today.

Risks to timing and how the design holds them:

- **Hook order.** Moving `useState` and `useEffect` calls into a custom hook keeps their relative order only if the hook is called where they were. The PR keeps each hook call at the position of the first state it replaced; Effects keep their dependency arrays.
- **Synchronous dirty reports.** `useDirtySources` and `onDirtyChange` calls stay in the input handlers that make them today.
- **Identity of callbacks.** Values memoised today stay memoised with the same dependencies, so children that compare props see the same identities.

## Verification strategy

Existing tests pin behaviour and run unchanged, apart from imports:

- ProcessingWorkspace: the six `ProcessingWorkspace.*.test.tsx` suites, `ProcessingStage.test.tsx`, `AnsweredQuestions.test.tsx`, `OperatorSurfaces.test.tsx`, `ProcessingSessionRows.test.tsx`, `ProcessingShell.feature.test.tsx`.
- Batch: `BatchHeader`, `BatchReload`, `BatchRestore`, `BatchRevision`, `BatchesProgressive` tests and `App.capture-review.feature.test.tsx`.
- App: the nine `App.*.feature.test.tsx` suites, `write-gate.dom.test.ts`.

New tests, colocated:

- `processing/workspace-rules.test.ts` (unit): each decision with hand-written inputs and expected outputs, including the unavailable and refused cases beside their valid controls.
- `useSessionDrawer.dom.test.ts`, `useAnswerFocus.dom.test.ts`, `useBatchStores.dom.test.ts`, `useSavedBatch.dom.test.ts`, `useLegacySubjectRedirect.dom.test.ts`, `useBootstrapRead.dom.test.ts`, `useRestoredHandoff.dom.test.ts`, `useFeatureClients.dom.test.ts` (unit-dom, `renderHook` with fake timers and `fakeIntake` where a hook reads the server): each hook's state transitions, cleanup on unmount and StrictMode double-mount.
- A `write-gate.dom.test.ts` case for `updateRequired()`.
- A `Batch` component test and an `App` component-level test where the gap rule needs one; together with the hook tests they fill `App.tsx`'s and `Batch.tsx`'s unit-test gaps.

Each PR runs `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, `pnpm test:obligations`, `pnpm --filter @invimport/frontend check:request-targets`, and the screenshot diff (`pnpm screenshots:frontend -- --update` on the base commit, then `pnpm screenshots:frontend`), which must report no changed shot; the result goes on the PR as evidence. The e2e journey `e2e/journeys/routes.spec.ts` runs in CI.

Core flows touched: none in behaviour; their flow tests are the evidence, unchanged:

- `batch-navigation`: `e2e/journeys/routes.spec.ts`, `frontend/src/App.navigation.feature.test.tsx`, `frontend/src/ProcessingShell.feature.test.tsx`.
- `access-bootstrap`: `frontend/src/App.bootstrap.feature.test.tsx`.
- `capture-edit-lots`: `frontend/src/App.capture-review.feature.test.tsx`.

## Migration, rollout and recovery

None: a frontend build with the same behaviour. Rollback is reverting the PR.

## Risks and open decisions

- **Ordering.** BI-028's remaining client bundles change these files: PR-B3 (reconciliation and command cutoffs), PR-B4 (inbox sends name their attempt, in the drawer's composer), PR-B5 (command and renderer qualification, including Start fresh and Capture's unused-file count) and PR-C (the progress overlay in Processing). This change starts after they merge; PR-B2 (history boundary) has already landed. `load-inventory-details-on-demand` task 6 may split the Batch route chunk in App; whichever lands second rebases.
- **Hidden timing.** A test may pass while a render or Effect runs once more or less. The screenshot diff, request-target check and the feature suites' request counts guard it; a hook's StrictMode test checks it runs safely twice.
- **Open (for Mitch):** priority (proposed Medium) and whether to keep this as one change.
