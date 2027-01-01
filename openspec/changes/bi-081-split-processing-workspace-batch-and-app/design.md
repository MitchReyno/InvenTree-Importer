# Design assessment

## Context and grounding

The [proposal](proposal.md) lists each file's parts. The rules the split keeps are in the [frontend architecture](../../../frontend/ARCHITECTURE.md): reads are observations and never command authority; drafts, pinned questions and payload-bound intents live outside the query cache; a refresh never resets a draft; the write gate fences writes at a history boundary or when the server requires an update. [Lifecycle handoff rules](../../../frontend/src/lifecycle/README.md) and [fresh reads](../../../frontend/src/queries/README.md) govern bootstrap, the restore boundary and command gates.

Nontrivial: each file mixes state owners whose timing (render order, Effect order, synchronous dirty reports) tests can observe.

## Goals and constraints

- Each of the three components keeps its props and the markup it renders, so every test that mounts them is unchanged.
- No behaviour change:
  - the same requests at the same moments, focus moves and dirty-guard reports;
  - the same hooks in the same order, so the same Effects run in the same order with the same dependencies.
- **A hook moves only as a contiguous run.** A run is an unbroken span of source, with the values derived between its hooks. It moves whole and in order, no hook in the span stays behind, and the custom hook is called where the span was. Anything else that is extracted is a plain function.
- Every new file with logic ships a colocated test of the right project ([frontend testing](../../../frontend/TESTING.md#vitest-projects)): `unit` for plain functions, `unit-dom` for hooks.

## Decisions and alternatives

### What moves, by file

| File                      | Moves out                                                                                                                                                                                                                                           | Stays, and why                                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `ProcessingWorkspace.tsx` | Plain decisions to `processing/workspace-rules.ts`: the module-level helpers, and the inner decisions `liveRead`, `freshUnavailable`, `lastingRefusal` and `nextFocusAfter`, each taking the values it reads as arguments                           | Every hook. JSX-returning helpers, callbacks that call commands (`sessionRecovery`), and DOM or `location` helpers stay in the TSX file |
| `Batch.tsx`               | `useBatchStores`, the contiguous run of four store memos called where it was; `useSavedValuesRetry` with `SAVED_VALUES_RETRY_MS` to its own file; `manualStage` and `stageRoute` into `stage-route.ts`                                              | The saved-values state and its Effects, and the redirect Effect                                                                         |
| `App.tsx`                 | `useBootstrapLifecycle` (`lifecycle/`), the contiguous run from `refetchBootstrapRef` to the derived `bootstrap`; `useFeatureClients` (`components/query/`), the contiguous memo run from `scope` to `apiClients`. Each is called where its run was | The navigation guard, debug mode, route chunks, providers and the shell                                                                 |

**Dropped**, because their state and Effects are interleaved with other hooks: `useSessionDrawer`, `useAnswerFocus`, `useSavedBatch`, a redirect hook, and the queue and drawer components.

`stage-route.ts` rather than `batchState.tsx`: that file draws the Batches list's state pills, which #1780 is rewriting, and a route mapping needs neither JSX nor styles.

### The bootstrap run includes the write gate and access

The plan first left the write gate, its external-store reads and `refetchBootstrapRef` in App. Since then #1394 put sign-in access there too. The gate and `useAccess` now call back into the bootstrap read through three refs, and `useAccess` clears `adopted`.

- Started at `bootstrapSeq`, the run would take 15 values from App, among them three refs and a state setter. Passed as arguments, those are no longer known to be stable, so `exhaustive-deps` would make the moved dependency lists name them.
- Started at the first ref, the run is still contiguous. It takes two values, `hasUnsavedInput` and `onDirtyChange`, and every dependency list stays as it is.

So the hook owns the gate, the page's access and the bootstrap as one lifetime. App reads `writeGate`, `writesBlocked`, `history`, `historyEpoch`, `access` and `accessControl` from its result.

### The update-required rule in one place

- **Render-time comparisons** of the snapshot `writesBlocked` call one plain exported predicate, `requiresUpdate(writesBlocked)`, from `lifecycle/write-gate.ts`. Hook dependency lists keep `writesBlocked` itself, so every Effect, memo and callback reruns on the same snapshot changes as today, including a change that leaves the predicate false (for example `null` to `no_database` or `no_access`).
- **Live reads** of `writeGate.blocked()` become `writeGate.updateRequired()`, which exposes the gate's existing `isUpdateRequired` rule.
- **Latch calls** stay where the refusal is detected.

### Invariants the split must keep

- **Hook order.** A hook moves only as a contiguous run, called where the run was, so React sees the same hook list and every Effect keeps its order.
- **`prepared` has one owner,** `useBootstrapLifecycle`. So has `adopted`, which the adoption Effect and the handoff write, and a cleared workspace resets. `prepared` is written by the bootstrap query, cleared only when the history boundary ends, and its generation is checked by the handoff, all inside the hook.
- **Two refetches stay distinct.** `readRestored` uses the query's ordinary `refetch()`; so does the read `useAccess` asks for. `refreshBootstrap` and the two refs the write gate calls pass `cancelRefetch: false`.
- **`HistoryChanged` still propagates.** `readHealth` throws `HistoryChanged` for a superseded read, and `IntakeConnection` handles it apart from other failures (`IntakeConnection.test.tsx`). The hook returns `readHealth` unchanged.
- **Dependencies are explicit.** The hook imports what the run uses today, `useAccess` and the access helpers included, and `hasInvalidConfiguredHistory` and the prepared-bootstrap type move with it. The hook's dependency lists keep `exhaustive-deps` satisfied without changing when anything reruns.
- **Latch during a boundary.** An `update_required` latch while a restored read is prepared and dirty input holds the boundary does not clear `prepared`. It makes the handoff unavailable and stops automatic adoption, and the gate stays latched.

### Derived, not planned

The design does not list each run's inputs, outputs, imports or line numbers: review showed such lists miss entries. Each PR's first task derives them from the code at its base and records them in `notes.md` before moving code:

- the run's boundaries, checked to hold no hook from outside its responsibility;
- its free variables and the values used after it, by a trial move and `pnpm typecheck`;
- its imports, checked to need no import from `App.tsx`, nor from a component for a hook outside `components/` (`useBatchStores` may keep importing the sharper-request store from `ExamineView`);
- hook dependency lists, by `pnpm lint:frontend` (`exhaustive-deps`), compared with today's lists: lint accepts a narrower list, so a list that no longer names `writesBlocked` where it did is a stop condition;
- the tests that reach each moved file: the closure of the runtime import graph over test entry points, plus a search for tests that launch the moved code in a process (worker, guest or CLI entry points). The obligations register records chosen evidence only, so it does not list every reaching test;
- its obligations, from `pnpm test:obligations`, used only to decide registrations.

A PR stops and returns to design when a dependency list loses an entry it has today, a run is not contiguous, a moved hook would need an import the list above rules out, a dependency list would have to change what reruns, or an invariant above would change.

### Alternatives

- **A hook per stateful part, called at its first state.** Rejected in review round 1 (finding 9): it moves Effects across other hooks.
- **One reducer per file** (`useReducer` over all of a component's state). Rejected: it groups state by file rather than by owner.
- **Three separate changes.** Rejected (Mitch, 2026-12-22): one change keeps the ordering condition and verification in one place.

## State, authority and failure behavior

No server, contract or persisted state changes, so no persisted-field lifecycle table applies. Browser state keeps one owner each (invariants above).
Authority rules are unchanged:

- commands still check `commandsReady` or `settledAfterHint` immediately before dispatch;
- drafts and pinned questions stay out of the cache;
- the write gate's latch, epoch and boundary are read as today.

## Verification strategy

The component, feature and lifecycle suites that reach each file run unchanged; each PR's derivation lists them. The bootstrap, restore-boundary and restore-handoff feature suites, `IntakeConnection.test.tsx` and `write-gate.dom.test.ts` must be among PR-C's.

New tests, colocated:

- **`processing/workspace-rules.test.ts`** (unit): each decision with hand-written inputs and outputs, the unavailable and refused cases beside their valid controls.
- **Hook tests** (unit-dom, `renderHook`):
  - each moved hook's behaviour;
  - for `useBootstrapLifecycle`, the `prepared` generation check, the two refetch options and `HistoryChanged` reaching the caller.
- **`stage-route.test.ts`** (unit) for the moved route decisions.
- **`write-gate.dom.test.ts`.** First a case characterizing `blocked()` for `update_required`, with and without a boundary or lost access. Then cases showing `requiresUpdate` and `updateRequired()` agree with it.
- **The latch regression.** `App.restore-handoff.feature.test.tsx` gains a case, passing before and after the move, where `update_required` latches while a restored read is prepared and dirty input holds the boundary. It checks that the handoff becomes unavailable, dirty input and the current scope survive, the stale read cannot be adopted, and the gate stays latched. A separate case checks that `prepared` clears when the boundary ends.

Each PR runs:

- `pnpm typecheck`, `pnpm lint:frontend`, `pnpm build`, `pnpm test:obligations` and the suites that reach the moved file; the whole of `pnpm test:frontend` runs in CI;
- `pnpm --filter @invimport/frontend check:request-targets`;
- the screenshot diff: `pnpm screenshots:frontend -- --update` on the base commit, then `pnpm screenshots:frontend`, which must report no changed shot. Until #1782 is fixed, every page but `header-disclosure` is compared with `--only`. A difference on a page that also varies between captures of the base is settled by capturing both commits again.

The result goes on the PR as evidence. The e2e journey `e2e/journeys/routes.spec.ts` runs in CI.

Core flows touched: none in behaviour. Their flow tests are the evidence, unchanged:

- `batch-navigation`: `e2e/journeys/routes.spec.ts`, `frontend/src/App.navigation.feature.test.tsx`, `frontend/src/ProcessingShell.feature.test.tsx`.
- `access-bootstrap`: `frontend/src/App.bootstrap.feature.test.tsx`.
- `capture-edit-lots`: `frontend/src/App.capture-review.feature.test.tsx`.

## Migration, rollout and recovery

None: a frontend build with the same behaviour. Rollback is reverting the PR.

## Risks and open decisions

- **Ordering.** The plan waited for BI-028's remaining client bundles, to avoid conflicts rather than because it needs their code. PR-B3 has merged. PR-B4 opened as #1791 after this change started, and merges with it without conflict. Whichever lands second takes the other in.
  - BI-011 PR-E, which touched the drawer and `Batch.tsx`'s routing, has merged.
  - \#1722 has merged. It and its unmerged follow-up edit `Batch.tsx` outside the moved lines.
  - The Batch route chunk is already split (`load-inventory-details-on-demand` task 6.2); only its measurement is left.
- **Hidden timing.** A test may pass while a render or Effect runs once more or less. The contiguous-run rule keeps the hook list identical. The screenshot diff, request-target check and the feature suites' request counts guard the rest.
- **Decided (Mitch, 2026-12-22):** priority Medium; one change.
