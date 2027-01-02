# Change proposal

## Problem and intended outcome

`intake-server/src/agents/tools/handlers.service.ts` is 3,532 lines with 82 top-level function declarations (measured on `main` at `894db3ed`, 2026-12-22). `sessionTools` alone runs from line 2925 to the end, about 608 lines, and builds every tool's handler inline.
The file mixes five responsibilities: the tool transport and session envelope, evidence image delivery with its per-run byte budget, the image tools, question publication with replacement and previews, and proposal publication with the checks that decide whether a proposal's sources and reliance are current.
The file had 42 commits in the three months to 2026-12-22 (following its rename from `handlers.ts` on 2026-12-15), and three planned features (BI-071, BI-072, `revalidate-stale-lots-in-session`) each change it again.

The outcome is a set of layered modules under `agents/tools/` holding the helpers, with `sessionTools` keeping each tool's orchestration in one place. Behaviour does not change: the same tool names, arguments, results, refusal reasons and messages, transaction boundaries, lock order and events.

## Change identity and linked items

- Canonical change name: `bi-079-split-session-tool-handlers`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-053-module-public-surfaces`](../bi-053-module-public-surfaces/) (BI-053, a brief) owns the agents↔processing import cycle and the rule that modules import only each other's services and named types. This change adds no import in either direction and does not add the lint rule. It first planned to move the reliance checks into Processing, but review round 1 showed the move would lose refusal data or invert imports, so it was dropped (design). Kept separate because BI-053 covers every module's 175 cross-module import targets and is unplanned, while this change is one file's decomposition; folding it in would hold this work behind that plan.
  - [`bi-077-move-agent-profiles-to-stage-inputs`](../archive/2026-12-24-bi-077-move-agent-profiles-to-stage-inputs/) (BI-077) adds a web-source refusal for host sessions to the publication checks, which only PR-C moves. It adds its release helper in `tools/server.ts` and keeps `requirePreviewRelay`. [`bi-011-remove-unused-legacy-code`](../archive/2027-01-02-bi-011-remove-unused-legacy-code/) (BI-011) PR-G removes the `/6` input and its branches (23 comparisons with `'bench-intake-input/7'` today, 6 of them in the code PR-A moves). BI-011 PR-F removes `requirePreviewRelay` before PR-B.
  - [`bi-071-decide-fields-from-confidence`](../archive/2026-12-24-bi-071-decide-fields-from-confidence/) PR-B (`publish` and the ask dedupe), [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) (a `flag` tool, publication reliance per value) and [`revalidate-stale-lots-in-session`](../archive/2027-01-02-revalidate-stale-lots-in-session/) (`close_question`, keeping an earlier output, `publish`'s refusal and `requireDeliveredSources`) all change this file.
  - [`bi-034-catch-version-skew-early`](../bi-034-catch-version-skew-early/) task 7 changes what write tools report about uncertain outcomes.
  - Siblings: [`bi-078-split-session-bridge-by-service`](../archive/2026-12-23-bi-078-split-session-bridge-by-service/), [`bi-081-split-processing-workspace-batch-and-app`](../archive/2027-01-02-bi-081-split-processing-workspace-batch-and-app/).

## Current behavior and evidence

Function groups in `handlers.service.ts` at `894db3ed`:

| Lines     | Responsibility             | Functions (examples)                                                                                                                                                                                                                                               |
| --------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 197–702   | Evidence image delivery    | `evidenceImageMode`, `deliverableVersions`, `boundedImage`, `fetchEvidenceImage`, `recordMediaDelivery`, `reserveImageBudget`, `releaseImageBudget`, `finishEvidenceFetch`                                                                                         |
| 703–1112  | Session envelope           | `validated`, `withMediaSession`, `withSession`, `requireRunningSession`, `withBriefRead`, `withLeadSession`, `refusalOutput`, `ok`                                                                                                                                 |
| 1113–2083 | Publication and its checks | `publishedProposal`, `currentMatch`, `refuseHeldLot`, `storeProposalImages`, `requireDeliveredSources`, `requireCurrentReliance`, `requireOwnObservationSet`, `refuseExamineReliance`, `requireOwnMarkings`, `requireRoom`, `requireReplaceable`                   |
| 2084–2568 | Questions and previews     | `askOf`, `replaceQuestion`, `sealSessionEnvelope`, `retainSessionMessage`, `queuePreviews`, `storeQuestionFigures`, `previewState`, `previewOutput`                                                                                                                |
| 2569–2924 | Image tools                | `requireImageToolStage`, `runImageTool`, `renderAndDeliver`, `inspectRegionPlan`, `matchLogoPlan`, `previewImagesPlan`                                                                                                                                             |
| 2925–3532 | Registry                   | `sessionTools`: `read_batch`, `read_lot`, `read_guide`, `read_vocabulary`, `record_observation`, `propose_lot`, `regroup`, `status`, `reply`, `read_inbox`, `propose`, `ask`, `fetch_evidence`, `inspect_region`, `match_logo`, `preview_images`, `propose_images` |

- `requireCurrentReliance` (line 1681) reads Processing (`notCurrent` in `processing/identity-basis.service.ts`) and Capture (`changedObservation`, `movedLot`, `anyLotRetired`, `reliesOnMovedOutcome` through `capture/reads.service.ts`) and the agents repository `evidence-reads.repository.ts` (`selectReplacedNote`), then refuses through `refuse()` from `agents/tools/refusal.ts`. `relianceRefusal` and `new ToolRefusal(...)` attach issue lists (path, rule, reason) that `refusalOutput` returns after rollback.
- **The cycle, counted over non-test source files:** 55 agents files import 38 distinct processing files; 20 processing files import 16 distinct agents files, including `agents/resolve-selection.ts` (5 importers), `agents/session/session-list.repository.ts` (`processing/jobs/jobs.repository.ts`), `agents/settings.service.ts`, `agents/instructions.service.ts` and `agents/tools/refusal.ts`.
- **Importers of the file:** `tools/server.ts` (`sessionTools`) and `session/session-worker-main.ts` (`evidenceImageMode`), plus 26 test and support files.
- **Tests that pin behaviour:** `handlers.service.asks`, `.evidence-bounds` and `.evidence-citations` integration tests; `session-photo-views`, `history.service`, `history.service.briefs`, `activity.service` integration tests; `image-tools.service` functional test; `synthetic-lead.sequence.test.ts`; `handlers.service.figure-previews`, `mcp-proxy.figure-previews`, `processing/match/identity-work.service.identify`, `agents/tools/handlers.service.publication`, `media/media-removal-processing`, `approve-preparation.service.proposed-records`; and under `tests/`: `agents/image-tools.dispatcher`. `handlers.service.ts` is on the unit-test gap list.

## Scope and non-goals

In scope:

- Move the helpers into layered modules under `agents/tools/` (design), with `handlers.service.ts` keeping `sessionTools` and each tool's orchestration.
- Colocated unit tests for each new module's pure logic, and `testedBy` entries naming the existing suites that cover the SQL paths.
- Update `agents/tools/README.md` and `agents/stages.md` where they name moved functions. The change clears [#1191](https://github.com/MitchReyno/InvenTree-Importer/issues/1191).

Non-goals:

- Any behaviour change, including refusal messages agents read.
- Moving rules into Processing or breaking the agents↔processing cycle: BI-053.
- Moving each tool's orchestration out of `sessionTools`.
- Removing `/6` branches (BI-011 PR-G) or changing reliance rules (BI-071, BI-072, `revalidate-stale-lots-in-session`).

Behaviour preserving: `skip_specs: true`.

## Reuse and dependency assessment

| Option and relevant version                                     | Goal fit and strengths                                                | Limitations, risks and total adoption cost                                                            | Primary evidence and date checked                                                                                                      | Unknowns / proof of fit                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Split by responsibility into layered tool modules (recommended) | Each shared helper has one owner; each new feature touches one module | Moves many lines while three features plan edits to the same file                                     | `processing/ARCHITECTURE.md`, `agents/tools/README.md`, the plans of BI-071, BI-072 and `revalidate-stale-lots-in-session`, 2026-12-22 | Call graph traced; no upward call (design C) |
| Fold the whole hot spot into BI-053                             | One owner for every cross-module import                               | BI-053 is an unplanned brief over every module; the decomposition would wait for it                   | `openspec/changes/bi-053-module-public-surfaces/.openspec.yaml`                                                                        | Not applicable                               |
| Move the reliance checks into Processing                        | Rules next to the facts they read                                     | Loses issue lists or inverts imports; every `refuseRemovedVersions` caller needs an adapter (round 1) | `handlers.service.ts:390,668,1435,1803,2149,2631`                                                                                      | Rejected                                     |

No external package is relevant; MCP transport stays on the existing SDK through `tools/server.ts`.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: a behaviour-preserving refactor.

## Impact and dependencies

- **Code:** `agents/tools/handlers.service.ts` and new modules beside it; `agents/session/session-worker-main.ts` imports `evidenceImageMode` from its new module. No SQL moves.
- **Docs:** as listed in scope.
- **State:** none persisted. `SessionToolContext.imageBudget` (in-memory, per worker) keeps its meaning and owner.
- **Ordering:** see the design.

## Open decisions and assumptions

- **Decided (Mitch, 2026-12-22): keep the planned order.** PR-B and PR-C land after BI-071 PR-B, BI-072 and `revalidate-stale-lots-in-session` have made their edits to this file (design, "Ordering"); PR-A, which they do not touch, can start now.
- **Decided (Mitch, 2026-12-22):** priority Medium.
- **Assumption:** BI-011 PR-G lands before PR-B. PR-A moves the `/7` comparisons in its code unchanged (six at `765e9c8a`), and PR-G removes them from the new modules.
