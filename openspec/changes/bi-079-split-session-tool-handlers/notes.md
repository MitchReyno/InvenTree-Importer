# Implementation notes

Planning only; no PR has been delivered yet.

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
  - Recorded that BI-011 PR-F removes `requirePreviewRelay` and PR-G removes `TODO(#386)`, both before PR-B (N9).

## Unexpected challenges

None.

## Decisions made during implementation

- Dropping the Processing move (above) was decided on the evidence of review round 1. Ask Mitch if the move should be planned again under BI-053.

## Open items

None.

## Pre-review adversarial pass

- **2026-12-22T23:39+11:00, planning, on main `765e9c8a` merged:**
  - #1144 and #1145 did not change `handlers.service.ts`, so its counts hold: 3,532 lines, 82 top-level functions and 23 `/7` comparisons. Of those comparisons, 4 sit in PR-A's code (lines 430, 984, 2571 and 2596).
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
