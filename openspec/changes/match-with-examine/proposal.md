# Change proposal

## Problem and intended outcome

Match (the `bench-intake-input/7` pipeline) asks the operator about every lot whose InvenTree search finds a candidate, and it can only decide at the Part level. Most of those questions turn on evidence Examine has already read: the label's date code, a reel ID, a torn corner on a stock photo. The operator still has to compare the candidates alone, every question stops Research and Images until answered, and "Something else…" holds the lot with no one reading what the operator wrote.

After this change:

- **Examine advises on match questions.** Examine compares each question's candidates with the lot (codes against the candidate's stock, photos against the Part image and the stock photos this app attached) and marks one option "Examine suggests" with its reasons. The app still runs every search and checks every option Examine suggests.
- **Examine may answer some questions provisionally.** It may do so only when the app's own checks agree, and only with add as new stock of one exact Part, add stock and fill what's missing for that Part, or new Part when the candidates clearly differ. Research and Images run on the answer at once. The operator can change it at any time, and approval waits until the operator confirms every provisional answer. A provisional answer never reaches InvenTree on its own.
- **Match settles every level, not just the Part.** A decided lot names its manufacturer Part, supplier Part and stock item, each existing or to be created. Where the Part has stock and no code decides, Match asks whether the lot is new stock, more of the same stock, or stock already imported, with Examine's advice.
- **Something else goes to the stage's agent.** Something else is addressed to the agent of the stage that owns the question (Examine until the lot's Research has run, then Research). That agent follows up: it corrects the lot, asks the operator, or replies, which reopens the question.

## Change identity and linked items

- Change: `match-with-examine`. Branches `feat/match-with-examine-<suffix>`; subjects `type(match-with-examine): …`.
- Index: [BI-041 — Match with Examine](../../../docs/PLANNED_FUNCTIONALITY.md#bi-041--match-with-examine).
- Origin: BI-022 (`agent-stage-inputs-outputs`) receiver decision D8 (2026-12-10). D8 made this one design, M2 (extended), and its own change after BI-022 PR-G2c. D9 had BI-022 PR-G2b build the shared helpers this change extends: one decides a lot's owning stage (`matchOwningStage`) and one decides when its Match has settled (`matchSettled`), both in `intake-server/src/processing/match/work.ts`.
- Design: the canvas boards "M2 · Examine advises on the question, and Match settles every level", "M2 · Examine answers provisionally; you change or confirm" and "M2 · Something else goes to the stage's agent", in the look Mitch approved on 2026-12-10 ("Okay, I like this. This is the final version we should go ahead with").

## Current behavior and evidence

- **States and holds.**
  - A lot's Match is searching, unavailable, question, decided, clear, identifying or held (`contracts/src/match.ts`, `processing/match/schema.ts`).
  - Questions, held and unavailable lots hold Research and Images (`processing/match/held.ts`, `gate.ts`).
- **Options.**
  - A candidates question offers add stock to up to two Parts, fill what's missing (when fillable), new Part, already imported and Something else (`processing/match/questions.ts`).
  - Decisions set the stage modes (`decisionModes`, `processing/match/outcome.ts`).
- **Something else.**
  - It records no decision and holds the lot until Check again (`answers.ts`, the `held` branch of `settleAnswer`).
  - The text stays in the answer bytes, and nothing sends it to an agent.
  - No test answers Something else and then checks the hold.
- **Agents and questions.**
  - No agent tool reads or answers a match question (`agents/tools/server.ts`).
  - The Examine brief carries each lot's `MatchLot` but not a question's options (`processing/brief.ts`).
  - `tellOutcome` tells only Research and Images (`settle.ts`).
  - BI-022's design rejected "asking through an agent" for Match. This change keeps the app asking and searching, and adds an agent's advice and a narrow provisional answer on top.
- **Waking agents.** A finished Examine lead can already be woken by an inbox item: the wake sweep resumes `finished` sessions with unread items (`agents/session/session-execution.ts`, `session-runner.ts`), and `tests/pg/stage-outputs.test.ts` covers it. This settles the board's open question 2.
- **Levels beyond the Part.**
  - Search reads manufacturer Parts, supplier Parts (SKU) and stock (NSN tags and batch codes), but only to find or rule out a Part candidate (`processing/match/search.ts`).
  - A missing manufacturer Part or supplier Part on an existing Part is only shown as missing (`partGaps`). The question text and Processing › Match say so, and it is excluded from fill what's missing.
  - Apply creates manufacturer and supplier Parts only with a new Part, and always creates a new stock item (`review/preparation-tree.ts`, `execution/effects/`).
- **Approval.**
  - Preparation and approval refuse on Match standings and re-run the search ("pass 3": `review/match-gate.ts`, `processing/match/validation.ts`).
  - Nothing distinguishes a decision the operator made from one made for them.

## Scope and non-goals

In scope:

1. Examine reads the Match questions it owns and records advice: a suggested option with reasons and the evidence compared.
2. Processing › Match, the question drawer and Needs you show the advice, with the approved "Examine suggests" look. The design system's rule for `ai` widens to cover it.
3. Provisional answers: their limits, the app's agreement check, how they settle the lot, Change, and confirmation in Review › Ready before approval.
4. Match beyond the Part: the outcome names the manufacturer Part, the supplier Part and the stock item. A stock question asks new or same stock, and apply creates a missing manufacturer or supplier Part under an existing Part.
5. Something else goes to the owning stage's agent, with its three outcomes. The popover and Processing › Match show the lot waiting on the follow-up.
6. A live VM check of advice, a provisional answer and a Something else follow-up.

Non-goals:

- Removing Inventory from earlier batches (BI-022 D7 left that unplanned).
- Agents running searches or choosing among options outside the provisional limits.
- Batch answers beyond what Match allows today.
- Advice for questions that Research owns (see PM-2).

Compatibility:

- Earlier batches (`/6` and before) keep today's behaviour.
- A `/7` batch's existing answers stay valid.
- A batch prepared before this change has no provisional answers to confirm.

## Reuse and dependency assessment

No external package fits: this is the app's own Match state, agent tool surface and apply plan. The change reuses:

- **Questions and the outcome revision:** the existing tables, answer recording and outcome revision. A provisional answer is an answer with a provisional flag, and Change is today's reopen.
- **Reruns:** the existing staleness and rerun path, where `reconcileOutcomeStages` and proposals pinned to the outcome revision go stale.
- **Agent messaging:** the existing inbox and wake sweep. Something else is an inbox item to the owning lineage, as a chat is.
- **Advice tool:** the tool server's existing pattern for a new `match_advice` tool, and the sealed-brief contract for what the tool may read.
- **Helpers:** BI-022's `matchOwningStage` and `matchSettled`, which this change extends rather than duplicates.
- **Apply effects:** the existing manufacturer and supplier Part effects, extended to an existing Part.

## Open decisions for Mitch (PM)

Each has a recommendation; the plan is written to the recommendation until Mitch decides.

- **PM-1 — The agent changes nothing (board C, outcome 3).**
  - **Recommended:** reopen the question with the agent's reply on it, as drawn.
  - **Alternative:** keep the lot held until Check again, as today.
- **PM-2 — Advice on questions Research owns.**
  - **Recommended:** Examine advises only on questions it owns, as the board shows. Research-owned questions get Something else routing but no advice.
  - **Alternative:** the owning agent advises.
- **PM-3 — More of the same stock.**
  - **Recommended:** include it, as drawn on board B. Apply then adds the lot's quantity to the existing stock item, with a stock-tracking note. This is a new kind of InvenTree write, so it needs Mitch's yes.
  - **Alternative:** offer only new stock and already imported.
- **PM-4 — Provisional answers on by default.**
  - **Recommended:** on for every `/7` batch, since approval always waits for confirmation.
  - **Alternative:** a per-profile setting, off by default.

## Impact

- `contracts`: the advice record, provisional answers, level outcomes, the stock question kind, new refusal codes and the `match_advice` tool.
- `intake-server`:
  - Match (`processing/match/*`) and the session tools and inbox (`agents/*`);
  - the brief (`processing/brief.ts`), preparation and approval (`review/*`) and apply effects (`execution/effects/*`);
  - migrations for the new columns.
- `frontend`: Processing › Match, the question drawer, Needs you, Review › Ready and the activity popover's reasons; the design-system rule and tokens for `ai`.
- Specs: `processing-match`, `review-workspace` and `header-workflow-status` gain requirements.
