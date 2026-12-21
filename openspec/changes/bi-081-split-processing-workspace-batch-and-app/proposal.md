# Change proposal

## Problem and intended outcome

Three frontend files are each one large component that most frontend changes edit (measured on `main` at `894db3ed`, 2026-12-22, commits over the three months before):

| File                                                     | Lines | Commits | Shape                                                                                                                                                       |
| -------------------------------------------------------- | ----- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frontend/src/components/processing/ProcessingWorkspace.tsx` | 1,712 | 49      | One component from line 171 to 1612: 13 `useState`, 5 `useEffect`, about 20 inner handlers and decisions (lines 230–1000), then a render of about 390 lines |
| `frontend/src/components/batches/Batch.tsx`               | 886   | 46      | One component from line 112: 9 `useState`, 5 `useEffect`, 9 `useMemo`/`useCallback`, the saved-values lifecycle (`edit`, `observe`, reload, retry, discard), per-batch stores and the old-link redirect |
| `frontend/src/App.tsx`                                    | 755   | 46      | One component from line 131: the bootstrap read, the write gate's `update_required` state (11 sites: 4 latch calls, 7 comparisons), the restored-history handoff, the health read, about 10 feature-client memos and route chunks, with 20 `useMemo`/`useCallback` |

The [frontend guidelines](../../../frontend/CODE_GUIDELINES.md#components-and-state) ask for components cohesive around visible responsibilities, extracting "for clearer UI/state ownership or independent behavior". `App.tsx` and `Batch.tsx` are on the unit-test gap list; their logic is reached only through feature tests.

The outcome: each file keeps the role it has (the Processing page, the batch page, the app shell), and the parts with their own state or rules move into components, hooks and plain functions with colocated unit tests. Behaviour, markup, accessibility names, styling and request patterns do not change.

## Change identity and linked items

- Canonical change name: `bi-081-split-processing-workspace-batch-and-app`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/) (in progress; tasks 5 to 9 open): PR-B3 to PR-B5 and PR-C change Processing reads, command gates, chat sends and status lines in these files. This change starts after them.
  - [`bi-040-save-agent-settings-together`](../bi-040-save-agent-settings-together/) adds the readiness strip to `App.tsx`'s alert block (its implementation tasks are done; live checks remain). [`load-inventory-details-on-demand`](../load-inventory-details-on-demand/) task 6 measures splitting the Settings, Agents and Batch route chunks in `App.tsx`. [`speed-up-page-component-tests`](../speed-up-page-component-tests/) moves page tests; its remaining work is archival.
  - [`bi-011-remove-unused-legacy-code`](../bi-011-remove-unused-legacy-code/) keeps `legacySubject` in `Batch.tsx` and the `legacy` mode of `frontend/src/test/app-feature.tsx` unless their requirements change; this change moves them unchanged.
  - Siblings: [`bi-078-split-session-bridge-by-service`](../bi-078-split-session-bridge-by-service/), [`bi-079-split-session-tool-handlers`](../bi-079-split-session-tool-handlers/), [`bi-080-split-session-turn-and-worker-start`](../bi-080-split-session-turn-and-worker-start/).

## Current behavior and evidence

- **ProcessingWorkspace.** Owns the session drawer (`drawer`, `lastDrawerJob`, `closeBlocked`, `leave`, `setSessionJobId`, `closeDrawer`, the effect that clears the session link), the commands (`perform`, `answer`, `start`, `restart`, `saveInstructions` with `saving`, `busy`, `error`, `pinned`), answer focus (`nextFocusAfter`, the focus effect at line 849, `focusTarget`), decisions over the snapshot (`freshUnavailable`, `lastingRefusal`, `sessionRecovery`, `questionOutcome`, `closedQuestions`, `answeredGroup`) and the page render. Six component suites cover it (`ProcessingWorkspace.commands`, `.drawer`, `.match`, `.pages`, `.session-page`, `.sessions`) plus `ProcessingShell.feature.test.tsx`, sharing `src/test/processing-workspace.tsx`.
- **Batch.** Keys per-batch stores by batch ID (`sharperRequests`, `drawerRestore`, `answerOutcomes`, `savedStatus`), holds the accepted and current Capture snapshots with `reset` and `discarded` counters, runs the saved-values read, reload, retry and discard, redirects old subject links (`legacySubject` effect, lines 275–296), and renders the tabs. Covered by `BatchHeader`, `BatchReload`, `BatchRestore`, `BatchRevision` component tests and the `App.*.feature` tests.
- **App.** `writeGate` and five `useSyncExternalStore` reads; the bootstrap query (lines 157–258) with header-history parsing; `adopted` and the restored-history handoff (`readRestored`, `adoptRestored`, `loadRestored`, `boundaryHandoff`, 271–370); `readHealth` (372–417); `refreshBootstrap`; the scope and every feature client (`client`, `agents`, `manual`, `processing`, `operator`, `catalogue`, `batchDefaults`, `media`, `attention`, `records`, `header`, 429–538); route chunks. `TODO(#455)` sits at line 278. Covered by nine `App.*.feature.test.tsx` suites (bootstrap, capture-review, live-updates, media, navigation, readiness, restore-boundary, restore-handoff, settings).

## Scope and non-goals

In scope:

- Extract from each file the parts the design names, each into its own file with a colocated unit, unit-dom or component test, following the [one component per file](../../../frontend/CODE_GUIDELINES.md#components-and-state) rule.
- Name the update-required rule once in App (one derived value and one write-gate method) instead of repeating `=== 'update_required'` at each site.
- Fill the unit-test gaps of `App.tsx` and `Batch.tsx`.
- Update `frontend/ARCHITECTURE.md` and `frontend/src/lifecycle/README.md` where they name moved code, and `docs/tech-debt.md`.

Non-goals:

- Any behaviour change, including focus order, request timing, dirty-guard reports, the number of renders a test can observe, and Effect timing. An Effect that the [Effects table](../../../frontend/CODE_GUIDELINES.md#effects) would put in a handler moves unchanged; this change lists it in `notes.md` as a follow-up rather than changing when it runs.
- Styling, markup or copy changes; the screenshot diff must show no pixel change.
- Route splitting (`load-inventory-details-on-demand`) and removing old-link redirects (BI-011).

Behaviour preserving: `skip_specs: true`.

## Reuse and dependency assessment

| Option and relevant version                                  | Goal fit and strengths                                                                       | Limitations, risks and total adoption cost                                                  | Primary evidence and date checked                                                     | Unknowns / proof of fit                                     |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Extract components, hooks and plain functions (recommended) | Uses the patterns already in the codebase (`useDirtySources`, `useReportDirty`, `createWriteGate`, `batchState.tsx`) | Many small diffs across tests' support modules                                             | `frontend/CODE_GUIDELINES.md`, `frontend/src/lifecycle/`, `frontend/src/processing/`, 2026-12-22 | Whether every extracted hook can be tested without the App |
| A state library (reducer store, Zustand, XState)             | Central state                                                                                | A new framework needs "demonstrated requirements and an explicit engineering decision" (guidelines, Tooling); changes render timing | `frontend/CODE_GUIDELINES.md` "Tooling and tests"                                     | Not applicable                                              |
| React Compiler or more memoization                           | Fewer hand-written memos                                                                     | Does not split responsibilities; the app does not use the compiler                          | `frontend/CODE_GUIDELINES.md` "Effects"                                               | Not applicable                                              |

No external package is recommended.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: a behaviour-preserving refactor.

## Impact and dependencies

- **Code:** the three files; new files under `components/processing/`, `processing/`, `components/batches/`, `lifecycle/` and `components/query/`; test support modules in `src/test/` where an import moves.
- **Docs:** as listed in scope.
- **State:** browser state only; no server, contract or persisted change.
- **Ordering:** after BI-028's frontend bundles; see the design.

## Open decisions and assumptions

- **Open (for Mitch):** priority, proposed Medium; and whether the three files should be three changes. Recommendation: one change with three PRs, because they share the reason, the ordering against BI-028 and the verification (feature tests and the screenshot diff).
