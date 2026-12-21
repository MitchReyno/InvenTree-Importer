# Change proposal

## Problem and intended outcome

With [`bi-048-match-with-examine`](../bi-048-match-with-examine/), Examine advises on the Match questions it owns, but every question still stops Research and Images until the operator answers it. Many are clear-cut: one exact candidate, a new batch code and no uncoded stock.

After this change:

- **Examine may answer some questions provisionally.** It may do so only when the app's own checks agree, and only with add as new stock of one exact Part, or add stock and fill what's missing for that Part. New Part stays advice only (PM-7). The decision's stage modes apply at once: add stock skips Research, as any add-stock decision does. The operator can change it at any time, and approval waits until the operator confirms every provisional answer. A provisional answer never reaches InvenTree on its own.

This change is one of four that together build "Match with Examine", split on 2026-12-11 (see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#changes-to-the-plan)).

## Change identity and linked items

- Change: `bi-050-match-provisional-answers`. Branches `feat/bi-050-match-provisional-answers-<suffix>`; subjects `type(bi-050-match-provisional-answers): …`.
- Legacy ID: [BI-050 — Match provisional answers](.openspec.yaml).
- Origin: BI-022 (`bi-022-agent-stage-inputs-outputs`) receiver decision D8 (2026-12-10), which made Match with Examine one design (M2, extended). This part was planned in `bi-048-match-with-examine` until the 2026-12-11 split.
- Design: the canvas board "M2 · Examine answers provisionally; you change or confirm", in the look Mitch approved on 2026-12-10.

## Current behavior and evidence

Paths are under `intake-server/src` unless noted. This change also relies on what `bi-048-match-with-examine` and `bi-049-match-outcome-levels` add; their proposals list the evidence for those.

- **Answers.**
  - Answer rows are immutable, and their actor must be an operator (migration `0050`).
  - Answers take the Capture lock and then the lot's Match lock, and recheck the lot's current question, pending search, identity, notes and binding (`processing/match/answers.ts`). `bi-048-match-with-examine` extracts those checks as `questionAnswerableNow`.
  - Decisions set the stage modes (`decisionModes`, `processing/match/outcome.ts`). Add stock skips Research.
  - Change is `reopenMatch` (`processing/match/commands.ts`): it opens a fresh question and bumps the outcome revision. Old answer rows stay, keyed by their question.
- **Approval.**
  - Pass 3 re-runs the search at preparation (`review/prepare-selection.service.ts`). `pinnedValidationRefusal` runs both when a preparation is published and at approval, inside `requireMatchValidations`, which fails at the first refusing lot (`review/match/match-gate.service.ts`). Approval takes the Capture lock first (`review/approve-preparation.service.ts`). Preparations are immutable.
  - Nothing distinguishes a decision the operator made from one made for them.
- **Candidates.** `matched_by` records positive matches only, and the candidate list is capped (`contracts/src/match.ts`, `processing/match/search.ts`).

## Scope and non-goals

In scope:

1. Provisional answers: their limits, the app's agreement check, how they settle the lot, Change, and confirmation in Review › Ready before approval.
2. A provisional answer counted as settled in the activity popover.
3. A live VM check of a provisional answer and its confirmation.

Non-goals:

- Agents running searches or choosing among options outside the provisional limits.
- Provisional New Part (PM-7).
- Provisional already imported.

Compatibility:

- Earlier batches (`/6` and before) keep today's behaviour.
- A `/7` batch whose Examine lead was sealed with `native-session-stage-tools/1` gets no provisional answers.
- A batch prepared before this change has no provisional answers to confirm.

## Reuse and dependency assessment

No external package fits: this is the app's own Match state and approval gate. The change reuses:

- **Questions and the outcome revision:** the existing tables, the decision logic inside `applyAnswers` (shared by the operator's entry and a narrow provisional entry, not the operator's Capture command surface) and the outcome revision. A provisional answer is an ordinary answer row with an immutable provisional record beside it, and Change is today's reopen.
- **Answerability and advice:** `bi-048-match-with-examine`'s `questionAnswerableNow`, `match_advice` and `operator_only`.
- **Level facts:** `bi-049-match-outcome-levels`' level and uncoded stock facts.
- **Reruns:** the existing staleness and rerun path, where `reconcileOutcomeStages` and proposals pinned to the outcome revision go stale.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: provisional answers, the stage modes they set and the approval refusal. It exists only as BI-022's delta until BI-022 archives.
- `approval-preparation`: the provisional notice and Confirm in Review › Ready.
- `header-workflow-status`: provisional answers in the activity popover.

## Impact and dependencies

- `contracts`: provisional answers, the confirm route and refusal codes.
- `intake-server`: Match answers (`processing/match/*`), the `match_advice` tool (`agents/*`), preparation and approval (`review/*`), the agent writer's grants (`processing/grants.ts`), and one migration for the provisional and confirmation tables and the database guard on agent-writer answers.
- `frontend`: Processing › Match's provisional card, Review › Ready and the activity popover's counts.
- Dependencies: BI-048 (`bi-048-match-with-examine`) PR-A and BI-049 (`bi-049-match-outcome-levels`) PR-A merged; BI-022's archive before this change's sync.
- Spec dependency: this change's `processing-match` delta adds requirements rather than modifying "Match questions are pinned" again, since `bi-048-match-with-examine` already modifies it.
- Dependents: `bi-051-match-something-else-follow-ups` builds on the operator-only reopen and extends this change's sequence test.

## Open decisions and assumptions

PM-4 and PM-7 await Mitch. Each has a recommendation, and the plan is written to it. They are listed in the design's [Risks and open decisions](design.md#risks-and-open-decisions).
