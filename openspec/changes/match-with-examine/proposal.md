# Change proposal

## Problem and intended outcome

Match (the `bench-intake-input/7` pipeline) asks the operator about every lot whose InvenTree search finds a candidate, and it can only decide at the Part level. Most of those questions turn on evidence Examine has already read: the label's date code, a reel ID, the MPN printed on the packet. The operator still has to compare the candidates alone, every question stops Research and Images until answered, and "Something else…" holds the lot with no one reading what the operator wrote.

After this change:

- **Examine advises on match questions.** Examine compares each question's candidates with the lot (the lot's evidence against the candidate's codes, stock batch codes and missing fields) and marks one option "Examine suggests" with its reasons. The app still runs every search and checks every option Examine suggests. Candidate photos are not compared in this change (PM-6).
- **Examine may answer some questions provisionally.** It may do so only when the app's own checks agree, and only with add as new stock of one exact Part, or add stock and fill what's missing for that Part. New Part stays advice only (PM-7). The decision's stage modes apply at once: add stock skips Research, as any add-stock decision does. The operator can change it at any time, and approval waits until the operator confirms every provisional answer. A provisional answer never reaches InvenTree on its own.
- **Match settles the manufacturer and supplier Part.** A lot decided as stock of a Part the question showed names its manufacturer Part and supplier Part, each existing, to be created or not applicable. Apply creates a missing one under that Part. Clear verdicts and Parts the operator chose by key plan as today (PM-8). The candidate shows the Part's stock without a batch code, so the operator can judge new stock against already imported. Adding to an existing stock item is deferred (PM-3).
- **Something else on an Examine-owned question goes to Examine.** Examine follows up: it corrects the lot, asks the operator, or replies, which reopens the question. Something else on a question Research owns stays held as today (PM-5).

## Change identity and linked items

- Change: `match-with-examine`. Branches `feat/match-with-examine-<suffix>`; subjects `type(match-with-examine): …`.
- Index: [BI-041 — Match with Examine](../../../docs/PLANNED_FUNCTIONALITY.md#bi-041--match-with-examine).
- Origin: BI-022 (`agent-stage-inputs-outputs`) receiver decision D8 (2026-12-10), which made this one design (M2, extended) and its own change after BI-022 PR-G2c. D9 had BI-022 PR-G2b build the shared helpers this change extends, in `intake-server/src/processing/match/work.ts`: `matchOwningStage(lot, researchRan)` decides a lot's owning stage from attempt history, `matchSettled` decides when its Match has settled, and `matchWork` counts holds per stage as `held: {research, images}`, each `{choice, other}`. Those helpers are on BI-022's PR-G2b branch and not yet in `main`, so PR-G2b is a prerequisite.
- Design: the canvas boards "M2 · Examine advises on the question, and Match settles every level", "M2 · Examine answers provisionally; you change or confirm" and "M2 · Something else goes to the stage's agent", in the look Mitch approved on 2026-12-10 ("Okay, I like this. This is the final version we should go ahead with"). This plan departs from the boards where the design's decisions say so: no compared photos, no stock question, and Research-owned Something else stays held.

## Current behavior and evidence

Paths are under `intake-server/src` unless noted.

- **States and holds.**
  - A lot's Match is searching, unavailable, question, decided, clear, identifying or held (`contracts/src/match.ts`, `processing/match/schema.ts`).
  - Questions, held and unavailable lots hold Research and Images (`processing/match/held.ts`, `gate.ts`). A held lot is never runnable, so a Research group never delivers to it (`agents/session/group-turn.ts`, `lot-delivery.ts`).
- **Options and answers.**
  - A candidates question offers add stock to up to two Parts, fill what's missing (when fillable), new Part, already imported and Something else (`processing/match/questions.ts`).
  - Answers take the Capture lock and then the lot's Match lock, and recheck the lot's current question, pending search, identity, notes and binding (`processing/match/answers.ts`, `requireAnswerable`). Settling closes the question.
  - Answer rows are immutable, and their actor must be an operator (migration `0050`).
  - A search that finds the same candidates keeps the open question and only moves the settled generation (`keep_question` in `processing/match/settle.ts`).
  - Decisions set the stage modes (`decisionModes`, `processing/match/outcome.ts`). Add stock skips Research.
  - Change is `reopenMatch` (`processing/match/commands.ts`): it opens a fresh question and bumps the outcome revision. Old answer rows stay, keyed by their question.
- **Something else.**
  - It records no decision, closes the question and holds the lot until Check again (`answers.ts`, the `held` branch of `settleAnswer`).
  - The text stays in the answer bytes, and nothing sends it to an agent.
  - No test answers Something else and then checks the hold.
- **Agents and questions.**
  - No agent tool reads or answers a match question (`agents/tools/server.ts`). Tools are offered on the sealed input's schema version and stage, and the native worker admits a session only when its tools equal `sessionToolNames(manifest)` (`agents/session/session-runner.ts`).
  - A `/7` input seals the stage tool profile `native-session-stage-tools/1` (`contracts/src/stage-input.ts`), and the claim refuses a sealed profile other than `expectedToolProfile` (`processing/stage-policy.ts`).
  - Inbox item kinds are constrained in storage (`agent_session_inbox_kind_check`, migration `0030`) and in the `SessionInboxItem` contract (`contracts/src/sessions.ts`).
  - `fetch_evidence` serves only manifest media and `evidence` notices (`agents/tools/handlers.ts`). Candidates carry an image-present flag and stock summaries, not photos (`contracts/src/match.ts`).
  - The Examine brief carries each lot's `MatchLot` but not a question's options (`processing/brief.ts`). `tellOutcome` tells only Research and Images (`processing/match/settle.ts`).
  - BI-022's design rejected "asking through an agent" for Match. This change keeps the app asking and searching, and adds an agent's advice and a narrow provisional answer on top.
- **Waking agents.** A finished Examine lead can already be woken by an inbox item: the wake sweep resumes `finished` sessions with unread items (`agents/session/session-execution.ts`, `session-runner.ts`), and `tests/pg/stage-outputs.test.ts` covers it.
- **Levels beyond the Part.**
  - Search reads manufacturer Parts, supplier Parts (SKU) and stock (NSN tags and batch codes), but only to find or rule out a Part candidate (`processing/match/search.ts`).
  - `partGaps` only checks whether any manufacturer row, or any row for the supplier, exists. It returns no keys. `batchStock` reads nothing without a batch code. Stock reads used as proof of absence must be proved complete (`everyRow`).
  - `matched_by` records positive matches only, and the candidate list is capped (`contracts/src/match.ts`, `search.ts`).
  - A Part the operator chose by key is read by pk with no list reads, and a clear outcome records no Part (`search.ts`, `settle.ts`).
  - A missing manufacturer Part or supplier Part on an existing Part is only shown as missing, and it is excluded from fill what's missing.
  - Apply creates manufacturer and supplier Parts only with a new Part, keyed by the Part's subject (`execution/effects/effects-body.ts`). The stock body has no supplier Part link. The executor allows only creates its typed plan bindings name, and recovery resolves a supplier's manufacturer by the Part subject's key (`effects-plan.ts`, `effects-sent-body.ts`). The transport has a stock-create route and no stock-add operation (`inventory/transport.ts`).
- **Approval.**
  - Pass 3 re-runs the search at preparation (`review/prepare-selection.ts`). `pinnedValidationRefusal` runs both when a preparation is published and at approval, inside `requireMatchValidations`, which fails at the first refusing lot (`review/match-gate.ts`). Approval takes the Capture lock first (`review/approve-preparation.ts`). Preparations are immutable.
  - Nothing distinguishes a decision the operator made from one made for them.

## Scope and non-goals

In scope:

1. Examine reads the Match questions it owns and records advice: a suggested option with reasons and the evidence compared.
2. Processing › Match, the question drawer and Needs you show the advice, with the approved "Examine suggests" look. The design system's rule for `ai` widens to cover it.
3. Provisional answers: their limits, the app's agreement check, how they settle the lot, Change, and confirmation in Review › Ready before approval.
4. Match beyond the Part: a decision on a Part the question showed names the manufacturer Part and the supplier Part, and apply creates a missing one under that Part. Candidates show the Part's stock without a batch code.
5. Something else on an Examine-owned question goes to the Examine lead, with its three outcomes. The popover and Processing › Match show the lot waiting on the follow-up.
6. A live VM check of advice, a provisional answer and a Something else follow-up.

Non-goals:

- Removing Inventory from earlier batches (BI-022 D7 left that unplanned).
- Agents running searches or choosing among options outside the provisional limits.
- Batch answers beyond what Match allows today.
- Advice for questions that Research owns (PM-2).
- Adding the lot's quantity to an existing stock item (PM-3).
- Something else follow-ups by Research (PM-5).
- Candidate photos in advice (PM-6).
- Provisional New Part (PM-7).
- Levels for clear verdicts and for Parts the operator chose by key (PM-8).

Compatibility:

- Earlier batches (`/6` and before) keep today's behaviour.
- A `/7` batch whose Examine lead was sealed with `native-session-stage-tools/1` gets no advice, no provisional answers and no follow-ups. Its questions stay operator-only and its Something else is held as today.
- A `/7` batch's existing answers stay valid.
- A batch prepared before this change has no provisional answers to confirm and no levels.

## Reuse and dependency assessment

No external package fits: this is the app's own Match state, agent tool surface and apply plan. The change reuses:

- **Questions and the outcome revision:** the existing tables, answer core (`applyAnswers`) and outcome revision. A provisional answer is an ordinary answer row with an immutable provisional record beside it, and Change is today's reopen.
- **Answerability:** the checks in `requireAnswerable`, extracted into one predicate shared by answers and advice.
- **Reruns:** the existing staleness and rerun path, where `reconcileOutcomeStages` and proposals pinned to the outcome revision go stale.
- **Agent messaging:** the existing inbox and wake sweep. A question and a Something else reach the Examine lead as inbox items, as a chat does.
- **Advice tool:** the tool server's existing pattern for a new `match_advice` tool, and the sealed-brief contract for what the tool may read.
- **Helpers:** BI-022's `matchOwningStage`, `matchSettled` and `matchWork`, which this change extends rather than duplicates.
- **Apply effects:** the existing manufacturer and supplier Part effect bodies and create-intent recovery, extended to an existing Part through a new effects plan version.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: advice, provisional answers, levels and Something else follow-ups. It exists only as BI-022's delta until BI-022 archives.
- `approval-preparation`: the provisional notice and Confirm in Review › Ready.
- `header-workflow-status`: provisional answers and follow-ups in the activity popover.
- `ui-design-system`: the `ai` rule for the suggested option.
- `processing-agent-sessions`: the `match_advice` tool and the second stage tool profile.

## Impact and dependencies

- `contracts`: the advice record and tool, provisional answers, outcome levels, candidate stock without a code, the new inbox kinds, refusal codes, `native-session-stage-tools/2` and `bench-effects-plan/4`.
- `intake-server`:
  - Match (`processing/match/*`), the session tools and inbox (`agents/*`) and the stage policy (`processing/stage-policy.ts`);
  - preparation and approval (`review/*`) and apply effects (`execution/effects/*`);
  - migrations, one per PR that adds storage.
- `frontend`: Processing › Match, the question drawer, Needs you, Review › Ready and the activity popover's reasons; the design-system rule and tokens for `ai`.
- Dependencies: BI-022 through PR-G2c, including PR-G2b's helpers; BI-022's archive before this change's sync.

## Open decisions and assumptions

PM-1 to PM-8 await Mitch. Each has a recommendation, and the plan is written to it. They are listed in the design's [Risks and open decisions](design.md#risks-and-open-decisions).
