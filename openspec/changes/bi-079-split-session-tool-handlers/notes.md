# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Named BI-011 PR-G as the `/6` removal that PR-B and PR-C wait for. PR-A waits only for BI-077 and moves its four `/6` comparisons unchanged. Recorded Mitch's decisions: keep the planned order after BI-071, BI-072 and `revalidate-stale-lots-in-session`, and priority Medium.
- **2026-12-23T00:30+11:00, review round 1:** Dropped the move of the reliance checks into Processing. They keep throwing `ToolRefusal` with their issue lists, and `refuseRemovedVersions` stays one throwing helper for every caller. The SQL stays in `evidence-reads.repository.ts`.
  - Replaced the module plan with five layers and no upward calls: context, evidence scope, envelope and messages, image delivery, then image tools, questions and publication.
  - `sessionTools` keeps each tool's orchestration, including the read tools.
  - PR-A no longer waits for BI-077, which changes only the publication checks PR-C moves.
  - Size stays L.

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
- **2026-12-23T00:30+11:00, after review round 1, aimed at inputs, failures, dependencies and order:**
  - Scripted the call graph over every top-level declaration (comments excluded). No function calls one in a higher layer, and the three layer 4 modules call none of each other.
  - The script found constants and helpers the table had not placed. `subjectIdPattern` went to the envelope; the image limits to layer 0; the preview, question and image tool constants to their users; and `carriesIdentity`, `reliesOnOwnSet`, `relianceRefusal`, `valuePages` and the recipe and text checks to publication.
  - Checked that `SessionToolContext`'s three worker-wide fields keep one owner and stay arguments.
  - Corrected `withLeadSession`'s span to 1029–1103.

## Review rounds

- **Round 1, Codex, on `2bf05460`:** this change's findings:
  - **Finding 2 (blocking, valid):** a returned refusal loses the structured issues (`handlers.service.ts:1435`, `:1803`). Fixed by dropping the Processing move.
  - **Finding 3 (blocking, valid):** `refuseRemovedVersions` has callers outside publication (`:390`, `:668`, `:2149`, `:2631`). Fixed: it stays one throwing helper in layer 1.
  - **Finding 4 (blocking, valid):** the module plan had circular calls (`finishEvidenceFetch` → `requireLiveMediaLot`, image tools → evidence and envelope helpers, `ask` and `propose` → messages). Fixed with the layers and a scripted call-graph check.
  - **Finding 12 (non-blocking):** moot. No SQL moves, so `table-ownership.json` is unchanged.
  - **Finding 13 (non-blocking, valid):** the read tools, `withBriefRead` versus `withLeadSession`, and the `imageToolsRunning` counter. All are now named in the design.
  - **Finding 15 (non-blocking, valid):** BI-077's role, the `evidenceImageMode` import shared with BI-080, and the `testedBy` entries. Fixed.
  - Rejected: none.
