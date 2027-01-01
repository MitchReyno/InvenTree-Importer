# Change proposal

## Problem and intended outcome

Three frontend files are each one large component that most frontend changes edit (measured on `main` at `894db3ed`, 2026-12-22, commits over the three months before):

| File                                                         | Lines | Commits | Shape                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ----- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `frontend/src/components/processing/ProcessingWorkspace.tsx` | 1,712 | 49      | One component from line 171 to 1612: 13 `useState`, 5 `useEffect`, about 20 inner handlers and decisions (lines 230–1000), then a render of about 390 lines                                                                                                        |
| `frontend/src/components/batches/Batch.tsx`                  | 886   | 46      | One component from line 112: 9 `useState`, 5 `useEffect`, 9 `useMemo`/`useCallback`, the saved-values lifecycle (`edit`, `observe`, reload, retry, discard), per-batch stores and the old-link redirect                                                            |
| `frontend/src/App.tsx`                                       | 755   | 46      | One component from line 131: the bootstrap read, the write gate's `update_required` state (11 sites: 4 latch calls, 7 comparisons), the restored-history handoff, the health read, about 10 feature-client memos and route chunks, with 20 `useMemo`/`useCallback` |

The [frontend guidelines](../../../frontend/CODE_GUIDELINES.md#components-and-state) ask for components cohesive around visible responsibilities, extracting "for clearer UI/state ownership or independent behavior". `App.tsx` and `Batch.tsx` are on the unit-test gap list. App's logic is reached only through the `App.*.feature` suites; Batch's through its component tests (`BatchHeader`, `BatchReload`, `BatchRestore`, `BatchRevision`) and those suites.

The outcome is narrower than first planned. Review round 1 showed that hooks called where their first state sits would move Effects across other hooks, so only parts that can move without changing hook order are extracted:

- plain decisions, which become functions with explicit inputs;
- contiguous runs of hooks, which become one hook called at the same position.

Each file keeps its role: the Processing page, the batch page and the app shell. Behaviour, markup, accessibility names, styling, request patterns and Effect order do not change.

## Change identity and linked items

- Canonical change name: `bi-081-split-processing-workspace-batch-and-app`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/) (in progress; tasks 5 to 9 open): PR-B3 to PR-B5 and PR-C change Processing reads, command gates, chat sends and status lines in these files. This change starts after them.
  - [`bi-040-save-agent-settings-together`](../archive/2026-12-23-bi-040-save-agent-settings-together/) added the readiness strip to `App.tsx`, at the top of `Main` before the alert block. It is archived, and #1200 holds its remaining VM checks. [`load-inventory-details-on-demand`](../load-inventory-details-on-demand/) task 6 measures splitting the Settings, Agents and Batch route chunks in `App.tsx`. [`speed-up-page-component-tests`](../archive/2026-12-27-speed-up-page-component-tests/) moved page tests, and is archived.
  - [`bi-011-remove-unused-legacy-code`](../archive/2027-01-02-bi-011-remove-unused-legacy-code/) PR-E stops the frontend reading `/6` and touches the Processing › Inventory drawer and `Batch.tsx`'s routing. PR-A and PR-B of this change coordinate with it; whichever lands second rebases. The old-link redirect (`legacySubject`) stays in `Batch.tsx`, untouched.
  - Siblings: [`bi-078-split-session-bridge-by-service`](../archive/2026-12-23-bi-078-split-session-bridge-by-service/), [`bi-079-split-session-tool-handlers`](../bi-079-split-session-tool-handlers/).

## Current behavior and evidence

- **ProcessingWorkspace.** Owns the session drawer (`drawer`, `lastDrawerJob`, `closeBlocked`, `leave`, `setSessionJobId`, `closeDrawer`, the effect that clears the session link), the commands (`perform`, `answer`, `start`, `restart`, `saveInstructions` with `saving`, `busy`, `error`, `pinned`), answer focus (`nextFocusAfter`, the focus effect at line 849, `focusTarget`), decisions over the snapshot (`freshUnavailable`, `lastingRefusal`, `sessionRecovery`, `questionOutcome`, `closedQuestions`, `answeredGroup`) and the page render. Six component suites cover it (`ProcessingWorkspace.commands`, `.drawer`, `.match`, `.pages`, `.session-page`, `.sessions`) plus `ProcessingShell.feature.test.tsx`, sharing `src/test/processing-workspace.tsx`.
- **Batch.** Keys per-batch stores by batch ID (`sharperRequests`, `drawerRestore`, `answerOutcomes`, `savedStatus`), holds the accepted and current Capture snapshots with `reset` and `discarded` counters, runs the saved-values read, reload, retry and discard, redirects old subject links (`legacySubject` effect, lines 275–296), and renders the tabs. Covered by `BatchHeader`, `BatchReload`, `BatchRestore`, `BatchRevision` component tests and the `App.*.feature` tests.
- **App.** `writeGate` and five `useSyncExternalStore` reads; the bootstrap query (lines 157–258) with header-history parsing; `adopted` and the restored-history handoff (`readRestored`, `adoptRestored`, `loadRestored`, `boundaryHandoff`, 271–370); `readHealth` (372–417); `refreshBootstrap`; the scope and every feature client (`client`, `agents`, `manual`, `processing`, `operator`, `catalogue`, `batchDefaults`, `media`, `attention`, `records`, `header`, 429–538); route chunks. `TODO(#455)` sits at line 278. Covered by nine `App.*.feature.test.tsx` suites (bootstrap, capture-review, live-updates, media, navigation, readiness, restore-boundary, restore-handoff, settings).

## Scope and non-goals

In scope:

- Extract from each file the parts the design names, each into its own file with a colocated unit or unit-dom test.
- Name the update-required rule once in App. The render-time comparisons call one plain predicate while hook dependencies keep `writesBlocked`; the live reads use one write-gate method.
- Update `frontend/ARCHITECTURE.md` and `frontend/src/lifecycle/README.md` where they name moved code. The change clears [#1193](https://github.com/MitchReyno/InvenTree-Importer/issues/1193).

Non-goals:

- Any behaviour change, including focus order, request timing, dirty-guard reports, the number of renders a test can observe, and Effect timing. An Effect that the [Effects table](../../../frontend/CODE_GUIDELINES.md#effects) would put in a handler moves unchanged; this change lists it in `notes.md` as a follow-up rather than changing when it runs.
- Styling, markup or copy changes; the screenshot diff must show no pixel change.
- Route splitting (`load-inventory-details-on-demand`) and removing old-link redirects (BI-011).
- Moving hooks that are not contiguous, the session drawer, the saved-values lifecycle and the commands. Their state and Effects are interleaved with other hooks.
- Filling the unit-test gaps of `App.tsx` and `Batch.tsx`. The gap entries stay; the moved code's tests sit beside the new files.

Behaviour preserving: `skip_specs: true`.

## Reuse and dependency assessment

| Option and relevant version                                         | Goal fit and strengths                                                                                    | Limitations, risks and total adoption cost                                                                                          | Primary evidence and date checked                                              | Unknowns / proof of fit |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------- |
| Extract plain decisions and contiguous hook runs only (recommended) | Keeps hook and Effect order by construction; uses existing patterns (`batchState.tsx`, `createWriteGate`) | Leaves the interleaved state in the components                                                                                      | `frontend/CODE_GUIDELINES.md`, the hook order traced in the design, 2026-12-22 | None                    |
| Hooks for every stateful part, called at their first state          | Shorter components                                                                                        | Moves Effects across other hooks (round 1, finding 9)                                                                               | The hook order traced in the design                                            | Rejected                |
| A state library (reducer store, Zustand, XState)                    | Central state                                                                                             | A new framework needs "demonstrated requirements and an explicit engineering decision" (guidelines, Tooling); changes render timing | `frontend/CODE_GUIDELINES.md` "Tooling and tests"                              | Not applicable          |
| React Compiler or more memoization                                  | Fewer hand-written memos                                                                                  | Does not split responsibilities; the app does not use the compiler                                                                  | `frontend/CODE_GUIDELINES.md` "Effects"                                        | Not applicable          |

No external package is recommended.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: a behaviour-preserving refactor.

## Impact and dependencies

- **Code:** the three files; new files under `processing/`, `components/batches/`, `lifecycle/` and `components/query/`; `lifecycle/write-gate.ts` gains `updateRequired()`.
- **Docs:** as listed in scope.
- **State:** browser state only; no server, contract or persisted change.
- **Ordering:** after BI-028's frontend bundles; see the design.

## Open decisions and assumptions

- **Decided (Mitch, 2026-12-22):** priority Medium, and one change with three PRs, because the three files share the reason, the ordering against BI-028 and the verification (feature tests and the screenshot diff).
