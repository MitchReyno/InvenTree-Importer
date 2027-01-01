# Implementation notes

PR-A is implemented on its branch; PR-B and PR-C wait for their prerequisites.

## PR-A derivation (task 1.1)

**2026-12-23T16:06+11:00, task 1.1, at `f06935c56`:** scripted over the TypeScript syntax tree, comments excluded. The file has 113 top-level declarations, and PR-A moves 64 of them (40 functions). The table leaves out callers in the declaration's own module.

| Module                           | Declaration (base line) → callers in other modules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Calls into lower layers                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 `session-tool-context.ts`      | `SESSION_IMAGE_BUDGET_BYTES` (195) → `reserveImageBudget`, `runImageTool`; `SessionToolContext` (207) → 6 in `image-delivery`, 6 in `session-envelope`, `deliveredPages`, `deliveredSourcePredicate`, 6 in `handlers`, `runImageTool`, `renderAndDeliver`; `LEAD_PREVIEW_LONG_EDGE` (262) → `fetchEvidenceImage`; `AGENT_IMAGE_LONG_EDGE` (268) → `fetchEvidenceImage`, `previewOutput`, `renderAndDeliver`; `AGENT_IMAGE_MAX_BYTES` (274) → `boundedImage`; `DeliveredPages` (559) → `recordMediaDelivery`, `deliveredPages`; `DeliveredMedia` (566) → `recordMediaDelivery`; `DeliveredPage` (569) → `recordMediaDelivery`; `SessionToolOutput` (697) → `fetchEvidenceImage`, `FinalFetchOutcome`, `finishImageTool`, 5 in `session-envelope`, `previewOutput`, `sessionTools`, `runImageTool`, `renderAndDeliver`; `LockedCapture` (725) → `withSession`, `retainSessionMessage`, `sessionTools` | None                                                                                                                                                                                                                                                                                                                                                                                        |
| 1 `evidence-scope.service.ts`    | `deliverableVersions` (247) → `fetchEvidenceImage`, `finishEvidenceFetch`, `finishImageTool`, `lotForEvidence`, `requireNamedEvidence`, `sessionTools`, `runImageTool`; `refuseRemovedVersions` (1113) → `fetchEvidenceImage`, `finishEvidenceFetch`, `finishImageTool`, `requireNamedEvidence`; `deliveredPages` (1532) → `requireFigures`; `deliveredSourcePredicate` (1554) → `requireDeliveredSources`, `requireFigures`; `requireLiveMediaLot` (2594) → `finishEvidenceFetch`, `finishImageTool`                                                                                                                                                                                                                                                                                                                                                                                               | `SessionToolContext`, `DeliveredPages`                                                                                                                                                                                                                                                                                                                                                      |
| 2 `session-envelope.service.ts`  | `validated` (703) → `publishedProposal`, `imagesProposal`, `askOf`, `sessionTools`; `batchStream` (714) → `sessionTools`; `shareBatchStream` (720) → `finishEvidenceFetch`, `finishImageTool`; `subjectIdPattern` (727); `publicationLot` (730) → `sessionTools`; `withMediaSession` (753) → `fetchEvidenceImage`, `runImageTool`; `lotForEvidence` (784); `withSession` (851) → `sessionTools`; `requireRunningSession` (916) → `finishEvidenceFetch`, `finishImageTool`; `principalPending` (929) → `finishEvidenceFetch`, `finishImageTool`; `groupLotCurrent` (936); `refusalOutput` (942) → `finishEvidenceFetch`, `finishImageTool`; `hasBrief` (982) → `sessionTools`; `withBriefRead` (993) → `sessionTools`; `withLeadSession` (1029) → `sessionTools`; `ok` (1105) → `fetchEvidenceImage`, `runImageTool`, `sessionTools`                                                                 | `SessionToolContext`, `SessionToolOutput`, `deliverableVersions`, `LockedCapture`                                                                                                                                                                                                                                                                                                           |
| 2 `session-messages.service.ts`  | `requireRoom` (2012) → `sessionTools`; `requireReplaceable` (2049) → `sessionTools`; `MAX_SESSION_ENVELOPE_BYTES` (2168); `SealedSessionEnvelope` (2170); `sealSessionEnvelope` (2181) → `sessionTools`; `retainSessionMessage` (2213) → `sessionTools`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `LockedCapture`                                                                                                                                                                                                                                                                                                                                                                             |
| 3 `image-delivery.service.ts`    | `evidenceImageMode` (197); `JPEG_QUALITIES` (277); `SCALE_DECIMALS` (278); `DeliveredImage` (280) → `previewOutput`; `boundedImage` (293) → `previewOutput`, `renderAndDeliver`; `fetchEvidenceImage` (348) → `sessionTools`; `recordMediaDelivery` (575); `imageBudgetApplies` (596) → `runImageTool`; `reserveImageBudget` (601) → `previewOutput`, `renderAndDeliver`; `releaseImageBudget` (613) → `renderAndDeliver`; `FinalFetchOutcome` (625); `finishEvidenceFetch` (636); `finishImageTool` (2609) → `previewOutput`, `renderAndDeliver`                                                                                                                                                                                                                                                                                                                                                   | `AGENT_IMAGE_MAX_BYTES`, `SessionToolContext`, `SessionToolOutput`, `withMediaSession`, `deliverableVersions`, `refuseRemovedVersions`, `ok`, `AGENT_IMAGE_LONG_EDGE`, `LEAD_PREVIEW_LONG_EDGE`, `DeliveredMedia`, `DeliveredPage`, `DeliveredPages`, `SESSION_IMAGE_BUDGET_BYTES`, `shareBatchStream`, `requireRunningSession`, `requireLiveMediaLot`, `principalPending`, `refusalOutput` |
| 4 `image-stage-tools.service.ts` | `IMAGE_TOOLS_AT_ONCE` (2553); `DEFAULT_GRID_PREVIEW_WIDTH` (2556); `DEFAULT_LOGO_CANDIDATES` (2558); `IMAGE_TOOL_STAGES` (2561); `ImageToolName` (2567); `requireImageToolStage` (2569); `ImageOperationOutcome` (2578); `ImageToolPlan` (2587); `runImageTool` (2648) → `sessionTools`; `readPages` (2723); `renderAndDeliver` (2733); `inspectRegionPlan` (2786) → `sessionTools`; `matchLogoPlan` (2834) → `sessionTools`; `previewImagesPlan` (2869) → `sessionTools`                                                                                                                                                                                                                                                                                                                                                                                                                           | `SessionToolContext`, `SessionToolOutput`, `withMediaSession`, `deliverableVersions`, `ok`, `imageBudgetApplies`, `SESSION_IMAGE_BUDGET_BYTES`, `boundedImage`, `AGENT_IMAGE_LONG_EDGE`, `reserveImageBudget`, `finishImageTool`, `releaseImageBudget`                                                                                                                                      |

- **Import direction.** The script found no call to the same or a higher layer. After the trial move each module imports only lower layers, none reaches itself or a sibling, and `pnpm typecheck:intake` passes. `session-tool-context.ts` has type-only imports.
- **`/7` comparisons for BI-011 PR-G,** at base lines 430 (`fetchEvidenceImage`), 984 (`hasBrief`), 1537 (`deliveredPages`), 2060 (`requireReplaceable`), 2571 (`requireImageToolStage`) and 2596 (`requireLiveMediaLot`): the six the design names. `handlers.service.ts` keeps the other 17.
- **External importers of moved names.** In `src`: `tools/server.ts` (`DeliveredMedia`, `SessionToolOutput`) and `session/session-worker-main.ts` (`evidenceImageMode`).
  - In tests: the `handlers.service.evidence-bounds` and `.evidence-citations`, `session-photo-views` and `image-tools.service` suites beside the file; `media/figure-renders.functional` and `media/session-photo-view-crops.integration`; `tests/agents/question-figures.integration` and `image-tools.dispatcher.functional`; and `tests/support/lot-groups.ts` and `stage-outputs.ts`.
  - The one dynamic import (`capture/evidence-observations.integration.test.ts`) takes `sessionTools`, which stays.
- **Obligations.** The five service modules owe a unit test, which they ship. `session-envelope.service.ts` and `image-delivery.service.ts` open transactions, so each has a `testedBy` integration entry. The context module owes nothing.
- **Reaching suites.** One unit, 53 integration and 25 functional files load the moved code. Four more functional files start `session-worker-main.ts` by path. All the suites the design names are among them.
- **Pure logic and its unit tests.** Evidence scope: fetchable versions, delivered pages and citations. Envelope: argument checks and a group call's lot. Messages: capacity, replacement and envelope limits. Image delivery: mode, delivery record, budget and image bounds. Image tools: stages, defaults and decoder requests.
- **Stop conditions.** None met.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Named BI-011 PR-G as the `/6` removal that PR-B and PR-C wait for. PR-A waits only for BI-077 and moves its four `/6` comparisons unchanged. Recorded Mitch's decisions: keep the planned order after BI-071, BI-072 and `revalidate-stale-lots-in-session`, and priority Medium.
- **2026-12-23T00:03+11:00, review round 1:** Dropped the move of the reliance checks into Processing. They keep throwing `ToolRefusal` with their issue lists, and `refuseRemovedVersions` stays one throwing helper for every caller. The SQL stays in `evidence-reads.repository.ts`.
  - Replaced the module plan with five layers and no upward calls: context, evidence scope, envelope and messages, image delivery, then image tools, questions and publication.
  - `sessionTools` keeps each tool's orchestration, including the read tools.
  - PR-A no longer waits for BI-077, which changes only the publication checks PR-C moves.
  - Size stays L.
- **2026-12-23T00:29+11:00, review round 2 (partial), superseded by the next entry:** Gave `SessionToolOutput`, `DeliveredMedia`, `DeliveredPages` and `DeliveredPage` a home in layer 0. Listed every external importer of each moved export, by PR; no re-export is kept. References to BI-080 now point to BI-031's optional task 9.
- **2026-12-23T00:29+11:00, review round 2:** Changed the plan's form. Two rounds found the same class: line-by-line inventories of what a moved body needs miss entries. The design now keeps only decisions (owners, dependency direction, state ownership, invariants, known traps). Each PR's first task derives the inventories with tools and states when the PR stops.
  - The layer table now gives responsibilities and a placement rule. The importer list was replaced by a derivation step and a no-re-export invariant.
  - Added invariants for uncertain commits and preview outcomes (N6).
  - Corrected the `/7` comparisons in PR-A's code to six (N4).
  - Recorded that BI-011 PR-F removes `requirePreviewRelay` and PR-G removes the #386 marker, both before PR-B (N9).

## Unexpected challenges

- **2026-12-23T16:06+11:00, task 1.2:** Most of the functions under test were private to `handlers.service.ts`. The unit tests first ran against today's code through temporary exports and one-line shim modules, which the move replaced.
- **2026-12-23T16:36+11:00, task 1.3:** On a machine under heavy load, `session-continuation-groups.integration.test.ts` failed one case in each of two runs. The first passed its 60-second limit, and the second was a fixture HTTP timeout in another case. Each case passed in the other run. CI's full tier is the evidence for this file.

## Decisions made during implementation

- **2026-12-23T16:06+11:00, task 1.1, placements the layer table leaves open:**
  - `deliveredSourcePredicate` goes to evidence scope. Its users, `requireFigures` and `requireDeliveredSources`, will be layer 4 siblings.
  - `LockedCapture` goes to the context module, because both layer 2 modules use it.
  - `queueSuccessors` stays for PR-C. Only `publish` calls it, and it decides how a proposal is refused.
- **2026-12-23T16:06+11:00, task 1.3:** `agents/tools/README.md` now states the layers and the placement rule, because the features that land before PR-B add helpers here.
- Dropping the Processing move (above) was decided on the evidence of review round 1. Ask Mitch if the move should be planned again under BI-053.

## Open items

None.

## Pre-review adversarial pass

- **2026-12-22T23:39+11:00, planning, on main `765e9c8a` merged:**
  - \#1144 and #1145 did not change `handlers.service.ts`, so its counts hold: 3,532 lines, 82 top-level functions and 23 `/7` comparisons. Of those comparisons, 4 sit in PR-A's code (lines 430, 984, 2571 and 2596).
  - Found and fixed one inconsistency: the proposal said PR-A waits for the `/6` removal, but the tasks did not. PR-A does not wait.
  - Checked that every cited test file and core-flow path exists.
- **2026-12-23T00:03+11:00, after review round 1, aimed at inputs, failures, dependencies and order:**
  - Scripted the call graph over every top-level declaration (comments excluded). No function calls one in a higher layer, and the three layer 4 modules call none of each other.
  - The script found constants and helpers the table had not placed. `subjectIdPattern` went to the envelope; the image limits to layer 0; the preview, question and image tool constants to their users; and `carriesIdentity`, `reliesOnOwnSet`, `relianceRefusal`, `valuePages` and the recipe and text checks to publication.
  - Checked that `SessionToolContext`'s three worker-wide fields keep one owner and stay arguments.
  - Corrected `withLeadSession`'s span to 1029–1103.
- **2026-12-23T00:29+11:00, after round 2's partial findings:** Scripted every `import {…} from '…handlers.service'` in `src` and `tests`. There are nine imported names. `sessionTools`, with 19 importers including one dynamic import, stays; the other eight are listed with the PR that moves them.
- **2026-12-23T00:29+11:00, adversarial pass against the invariants:**
  - The budget release on a known refusal and the reservation kept on an uncertain commit both live in image delivery (layer 3), so the uncertain-commit invariant does not cross a module.
  - Preview cancellation stays inside the question module.
  - No re-export: test support modules import types too, so the derivation must include `tests/`. It does.

## Review rounds

- **2026-12-23T17:06+11:00, PR-A round 3, Codex, on `b0b71f970`:** no blocking finding. One non-blocking, valid: `main` had since changed `boundedImage`, which this PR moves, to use `deliveredScale`. Merged `main` and put that edit in `image-delivery.service.ts`.
  - Impact check: repeated the line comparison against `main`'s new `handlers.service.ts`, with the same two differences as before, so no other edit of `main`'s was lost. Also updated one comment in `shared-vm-policy.functional.test.ts` that named the old file.

- **2026-12-23T17:15+11:00, PR-A round 2, Codex, on `f6f842fd2`:** no behaviour change found. Two blocking findings, both valid and the same class as round 1: photos sharing one evidence item, non-PNG page bytes, and crops pinned with no attachment selecting them.
  - Changed the design of the fixtures rather than the cases. `session-principals.ts` now builds a contract-checked media snapshot and scopes it with `scopeMediaInputs`, as a real session's input is, so a test names photos and cannot state a manifest. The decoder fakes read each page as a PNG of its stated size before answering.
  - Impact check: searched the five files for hand-written manifests, versions and page bytes. None is left.

- **2026-12-23T16:58+11:00, PR-A round 1, Codex, on `13d1ab2d2`:** no behaviour change found. Two blocking findings, both valid, on fixtures the real system cannot produce: a preview reply with one outcome for three crops, and a lot group whose lots came from different batches.
  - Fixed as one class. The decoder fakes now answer from their input with replies recorded from the real decoder, which also corrected the grid's step, labels and image sizes. `groupedLots` builds both lots from one capture, and evidence notices are keyed by lineage.
  - Impact check: read every fixture in the five new files against its source. The rest are rows and limits the cited functions return.

- **2026-12-23T16:50+11:00, PR-A, pass before round 1, by the coordinating agent:** compared every line of the old file with the seven files as a multiset. Only `requireRunningSession`'s signature differs, wrapped after gaining `export`.
  - One departure from verbatim, made afterwards: `deliverableVersions` had two stacked doc comments, and the stale first one is gone.
  - Order and state: `sessionTools` calls the same helpers at the same points, and the worker-wide state is still created in `tools/server.ts` and reached through `context`.
  - Siblings: every comment that named a moved function's old file now names its new one.

- **2026-12-23T00:03+11:00, round 1, Codex, on `2bf05460`:** this change's findings:
  - **Finding 2 (blocking, valid):** a returned refusal loses the structured issues (`handlers.service.ts:1435`, `:1803`). Fixed by dropping the Processing move.
  - **Finding 3 (blocking, valid):** `refuseRemovedVersions` has callers outside publication (`:390`, `:668`, `:2149`, `:2631`). Fixed: it stays one throwing helper in layer 1.
  - **Finding 4 (blocking, valid):** the module plan had circular calls (`finishEvidenceFetch` → `requireLiveMediaLot`, image tools → evidence and envelope helpers, `ask` and `propose` → messages). Fixed with the layers and a scripted call-graph check.
  - **Finding 12 (non-blocking):** moot. No SQL moves, so `table-ownership.json` is unchanged.
  - **Finding 13 (non-blocking, valid):** the read tools, `withBriefRead` versus `withLeadSession`, and the `imageToolsRunning` counter. All are now named in the design.
  - **Finding 15 (non-blocking, valid):** BI-077's role, the `evidenceImageMode` import shared with BI-080, and the `testedBy` entries. Fixed.
  - Rejected: none.

- **2026-12-23T00:29+11:00, round 2 (partial), Codex, on `06dc1937`:** the shared types had no home (valid). Fixed in the layer table and design E. The full round is still running.

- **2026-12-23T00:29+11:00, round 2, Codex, on `06dc1937`:** this change's findings, all non-blocking and all valid:
  - N4: six `/7` comparisons;
  - N5: type homes and test ownership, now derived;
  - N6: uncertain commits and preview outcomes, now invariants;
  - N9: BI-011 sequencing.
  - Rejected: none.

- **2026-12-23T00:42+11:00, round 3, Codex, on `d6c5e63f`:** this change's findings: B1 and B2 (blocking), N1 and N2 (non-blocking). All valid. Rejected: none.
  - B1: evidence fetch and image tools now have separate contracts. Evidence fetch (`handlers.service.ts` 495–526) releases on a refusal or a thrown failure and keeps the reservation on `uncertain`. `finishImageTool` (2609–2640) turns only `ToolRefusal` into a refusal; its caller (2755–2767) releases only then.
  - B2: `withLeadSession` refuses before its transaction (1033–1044) and returns `stale` from inside it (1072–1086). The invariant now keeps each refusal and returned result in its place and form.
  - N1: reaching tests as in BI-078. N2: the proposal now says six `/7` comparisons and that BI-011 PR-F removes `requirePreviewRelay`.
  - Pre-review pass: checked the other universal sentences. The worker-wide state is created in `tools/server.ts` 267–280, so the invariant now says it is created there and reached through `context` in the handler modules. The only SQL statement in the file is the repeatable-read one at 1003, so "no SQL moves" holds.

- **2026-12-23T00:51+11:00, round 4, Codex, on `77cb484b`:** N2 and N3 (non-blocking). Both valid. Rejected: none.
  - N2: `agent-question-answer` names the session worker suite at its old path for PR-A and at BI-077's new path for PR-B and PR-C, which follow it. Each PR's derivation confirms the path.
  - N3: review entries now carry timestamps.
  - Pre-review impact check: searched the change for `session-worker.functional`; the core-flow line was the only match.

- **2026-12-23T00:57+11:00, round 5, Codex, on `5a56af4f`:** N2 and N3 (non-blocking). Both valid. Rejected: none.
  - N2: PR-A has no BI-077 prerequisite, so it runs the worker suite at whichever path its base has.
  - N3: the partial round 2 entry now carries a timestamp; the claim that timestamps match commits is dropped, and round 4 records its impact check.
  - Pre-review impact check: the core-flow line is the only reference to the worker suite in this change.
