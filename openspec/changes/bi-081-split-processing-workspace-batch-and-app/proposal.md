# Change proposal

## Problem and intended outcome

Three frontend files are each one large component that most frontend changes edit (measured on `main` at `e52955ec7`, 2027-01-01; each has changed between 2 and 14 times since the plan was written on 2026-12-22):

| File                                                         | Lines | Shape                                                                                                                                                                                                                                       |
| ------------------------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frontend/src/components/processing/ProcessingWorkspace.tsx` | 1,795 | One component of about 1,490 lines: 13 `useState`, 5 `useEffect`, about 20 inner handlers and decisions, then a render of about 350 lines                                                                                                   |
| `frontend/src/components/batches/Batch.tsx`                  | 1,116 | One component of about 940 lines: 9 `useState`, 6 `useEffect`, the saved-values lifecycle (`edit`, `answerField`, `commit`, `observe`, reload, retry, discard), per-batch stores and the old-link redirect                                  |
| `frontend/src/App.tsx`                                       | 794   | One component of about 660 lines: the write gate and its `update_required` rule (15 sites: 4 latch calls, 11 comparisons), the page's sign-in access, the bootstrap read, the restored-history handoff, the health read and 12 client memos |

The [frontend guidelines](../../../frontend/CODE_GUIDELINES.md#components-and-state) ask for components cohesive around visible responsibilities, extracting "for clearer UI/state ownership or independent behavior". `App.tsx` is on the unit-test gap list. App's logic is reached only through the `App.*.feature` suites and `ProcessingShell.feature`; Batch's through its `Batch.*` component tests and those suites.

The outcome is narrower than first planned. Review round 1 showed that hooks called where their first state sits would move Effects across other hooks, so only parts that can move without changing hook order are extracted:

- plain decisions, which become functions with explicit inputs;
- contiguous runs of hooks, which become one hook called at the same position.

Each file keeps its role: the Processing page, the batch page and the app shell. Behaviour, markup, accessibility names, styling, request patterns and Effect order do not change.

## Change identity and linked items

- Canonical change name: `bi-081-split-processing-workspace-batch-and-app`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/) (in progress): PR-B3 merged as [#1763](https://github.com/MitchReyno/InvenTree-Importer/pull/1763). PR-B4, PR-B5 and PR-C change command gates, chat sends and status lines in these files. PR-B4 is open as [#1791](https://github.com/MitchReyno/InvenTree-Importer/pull/1791); whichever lands second takes the other in.
  - [`bi-040-save-agent-settings-together`](../archive/2026-12-23-bi-040-save-agent-settings-together/) added the readiness strip to `App.tsx`, at the top of `Main` before the alert block. It is archived, and #1200 holds its remaining VM checks. [`load-inventory-details-on-demand`](../load-inventory-details-on-demand/) task 6 measures splitting the Settings, Agents and Batch route chunks in `App.tsx`. [`speed-up-page-component-tests`](../archive/2026-12-27-speed-up-page-component-tests/) moved page tests, and is archived.
  - [`bi-011-remove-unused-legacy-code`](../bi-011-remove-unused-legacy-code/) PR-E merged as [#1367](https://github.com/MitchReyno/InvenTree-Importer/pull/1367), so nothing is left to coordinate. The old-link redirect (`legacySubject`) stays in `Batch.tsx`, untouched.
  - Siblings: [`bi-078-split-session-bridge-by-service`](../archive/2026-12-23-bi-078-split-session-bridge-by-service/), [`bi-079-split-session-tool-handlers`](../bi-079-split-session-tool-handlers/).

## Current behavior and evidence

- **ProcessingWorkspace.** Owns the session drawer (`drawer`, `lastDrawerJob`, `closeBlocked`, `leave`, `setSessionJobId`, `closeDrawer`, the effect that clears the session link), the commands (`perform`, `answer`, `start`, `restart`, `saveInstructions` with `saving`, `busy`, `refusal`, `sentStart`, `pinned`), answer focus (`nextFocusAfter`, the focus effect, `focusTarget`), decisions over the snapshot (`freshUnavailable`, `lastingRefusal`, `sessionRecovery`, `questionOutcome`, `closedQuestions`, `answeredGroup`) and the page render. Six component suites cover it (`ProcessingWorkspace.commands`, `.drawer`, `.match`, `.pages`, `.session-page`, `.sessions`) plus `ProcessingShell.feature.test.tsx`, sharing `src/test/processing-workspace.tsx`.
- **Batch.** Keys per-batch stores by batch ID (`sharperRequests`, `drawerRestore`, `answerOutcomes`, `savedStatus`), holds the accepted and current Capture snapshots with `reset` and `discarded` counters, runs the saved-values read, reload, retry and discard, redirects old subject links (the `legacySubject` effect), and renders the tabs. Covered by eight `Batch.*` component suites (edits, follow, reload, restore, review, revision and two seeded sequences) and the `App.*.feature` tests.
- **App.** Three refs the bootstrap fills for others, `writeGate`, six `useSyncExternalStore` reads, the `adopted` bootstrap and `useAccess` (#1394); the bootstrap query with header-history parsing; the restored-history handoff (`readRestored`, `adoptRestored`, `loadRestored`, `boundaryHandoff`); `readHealth`; `refreshBootstrap`; the scope and every feature client (`client`, `agents`, `manual`, `processing`, `operator`, `catalogue`, `batchDefaults`, `media`, `attention`, `records`, `header`); route chunks. `TODO(#455)` sits in the adoption Effect. Covered by thirteen `App.*.feature.test.tsx` suites and `ProcessingShell.feature`.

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
- New tests of what stays in `App.tsx` and `Batch.tsx`. The moved code's tests sit beside the new files.
- The `update_required` comparisons outside `App.tsx` (`LiveUpdates`, `ServerStateProvider`, `WritesBlockedNotice`, `ConnectionDetails` and three Records hooks). They can adopt `requiresUpdate` when next edited.

Behaviour preserving: `skip_specs: true`.

## Reuse and dependency assessment

| Option and relevant version                                         | Goal fit and strengths                                                                               | Limitations, risks and total adoption cost                                                                                          | Primary evidence and date checked                                              | Unknowns / proof of fit |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------- |
| Extract plain decisions and contiguous hook runs only (recommended) | Keeps hook and Effect order by construction; uses existing patterns (`processing/*.ts`, `useAccess`) | Leaves the interleaved state in the components                                                                                      | `frontend/CODE_GUIDELINES.md`, the hook order traced in the design, 2026-12-22 | None                    |
| Hooks for every stateful part, called at their first state          | Shorter components                                                                                   | Moves Effects across other hooks (round 1, finding 9)                                                                               | The hook order traced in the design                                            | Rejected                |
| A state library (reducer store, Zustand, XState)                    | Central state                                                                                        | A new framework needs "demonstrated requirements and an explicit engineering decision" (guidelines, Tooling); changes render timing | `frontend/CODE_GUIDELINES.md` "Tooling and tests"                              | Not applicable          |
| React Compiler or more memoization                                  | Fewer hand-written memos                                                                             | Does not split responsibilities; the app does not use the compiler                                                                  | `frontend/CODE_GUIDELINES.md` "Effects"                                        | Not applicable          |

No external package is recommended.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: a behaviour-preserving refactor.

## Impact and dependencies

- **Code:** the three files; new files under `processing/`, `components/batches/`, `lifecycle/` and `components/query/`; `lifecycle/write-gate.ts` gains `requiresUpdate` and `updateRequired()`.
- **Docs:** as listed in scope.
- **State:** browser state only; no server, contract or persisted change.
- **Ordering:** none before it; whichever of it and BI-028's remaining frontend bundles lands second takes the other in. See the design.

## Open decisions and assumptions

- **Decided (Mitch, 2026-12-22):** priority Medium, and one change with three PRs, because the three files share the reason and the verification (feature tests and the screenshot diff).
