# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Questions and answers.** Match owns its questions and answers in `processing_match_question` and `processing_match_answer`, and its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. Answers are keyed by question and immutable: a trigger refuses updates, and `actor_id` must name an operator (migration `0050`). A reopened lot keeps its old answer rows as history.
- **Holds and staleness.** `reconcileOutcomeStages` and the proposal pins make work stale when the outcome moves.
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval. Approval takes the Capture lock, then calls `requireMatchValidations`, which takes each lot's Match lock (`review/approve-preparation.ts`). Preparations are immutable.
- **From `match-with-examine`.** The `match_advice` tool and its checks, `questionAnswerableNow`, `routeQuestion`, `processing_match_question.operator_only` and tools `/2` (its design, "Advice is a tool call the app checks, not an answer", "Examine learns of its questions through one routing helper" and "Rollout needs a second stage tool profile").
- **From `match-outcome-levels`.** The candidate level facts and uncoded stock fact (its design, "Levels and uncoded stock are read completely").

Complexity is high. The change adds an agent write path to Match decisions and a new approval gate.

## Goals and constraints

- **Inputs, never outputs.** Provisional answers are inputs to Match, never a substitute for its checks. The proposal's scope items 1–2 map to the requirements in `specs/processing-match`, `specs/approval-preparation` and `specs/header-workflow-status`.
- **Nothing unconfirmed reaches InvenTree.** A provisional answer never reaches InvenTree without the operator's confirmation, and an override re-runs pinned work through the existing staleness path.
- **One rule, one place (BI-022 D9).** Whether a lot is settled stays in `matchSettled`. Whether a question can still be answered stays in `match-with-examine`'s `questionAnswerableNow`, now shared by answers, advice and provisional answers.
- **Authority records stay immutable.** Answers, preparations and confirmations are append-only.
- **Earlier sessions are untouched.** A provisional answer needs a lead sealed with `native-session-stage-tools/2`.

## Decisions and alternatives

### A provisional answer is a decided answer the agent recorded

`match_advice` may carry `answer: true`. The app then records the suggested option through the same answer core as the operator's, but only when every condition below holds:

- **(a) Option.** The option is add stock to the one exact candidate, or add stock and fill what's missing on it. New Part is never provisional (PM-7).
- **(b) The app's own checks agree.**
  - The question has exactly one candidate, and it is a Part.
  - Its match is exact on MPN with the manufacturer.
  - The lot has a batch code, and no stock item of that Part carries it.
  - The Part's uncoded stock fact is `none` (see `match-outcome-levels`' "Levels and uncoded stock are read completely").
  - Neither the manufacturer nor the supplier level is `ambiguous` or `unknown`.
  - There is no import-reference hit and no competing lot.
- **(c) Not the operator's.** The question is not `operator_only`, and it is still open.

**Transaction.** The whole call is one transaction in the write-tool lock order: Capture, then job, attempt and session, then the lot's Match lock. Under those locks the app re-runs every advice check and conditions (a)–(c), records the advice, and only then calls the answer core, which rebinds and settles. The answer core is today's `applyAnswers` with its locking moved to its callers: the operator's route takes `lockCaptureForOperatorCommand` and the agent's call already holds the tool wrapper's Capture lock. No lock is taken out of order or released between the checks and the write.

If (a)–(c) refuse, the advice is still committed and the result names the refusal; the question stays open for the operator. Any other refusal commits nothing.

**Provenance.** The answer row is inserted as any answer is, with `actor_id` the batch's configured operator, on whose grant the session runs. In the same transaction, an immutable `processing_match_provisional` row keyed by the question records the agent's lineage, attempt and advice. An answer is provisional exactly when that row exists.

The lot settles as for any decision: `decided`, waits cleared, and an outcome written with the decision's modes. Those modes apply at once, so add stock skips Research and starts Images.

- **Already imported** is never provisional (board A's ✕ rows).
- **The two helpers.** `matchSettled` stays `clear || decided`, since a provisional answer is decided. `matchOwningStage` is unchanged.
- **Rejected: a separate `provisional` lot state.** Every hold, count and gate would need it too, which is the rework BI-022 D9 avoids.
- **Rejected: a separate write path for agent answers.** Two paths would drift on answerability and binding.
- **Rejected: provenance columns updated on the answer row.** The row is immutable by design.

### One transition contract for answers, Change and Confirm

**Lock order.** Every path takes locks in one order:

1. the Capture lock;
2. for an agent call, the job, attempt and session rows;
3. each lot's Match lock, in lot-ID order;
4. the question, answer, provisional and confirmation rows.

The operator's answer, Change and a follow-up reply (once `match-something-else-follow-ups` adds it) take Capture because they can rebind. Confirm and Confirm all take Capture with `lockedCapture`, as approval does, then the Match locks in lot-ID order.

**The active answer.** Old answer rows are history. The active answer is the answer whose question is `processing_match_outcome.question_id` at the row's current `outcome_revision`. Nothing else counts as the lot's answer.

**Pins.**

- Confirm pins `(lot_id, question_id, outcome_revision)` as Review › Ready showed them. Under the locks it requires that the row is `decided`, its outcome revision equals the pin, the outcome at that revision names the pinned question, and that question's answer is provisional and unconfirmed. Otherwise it refuses with `match_provisional_changed`.
- Confirm all is all-or-nothing and names every lot that changed.
- Change is `reopenMatch`. It opens a new question and bumps the outcome revision, so any older Confirm pin goes stale.

**Operator-only questions.** `match-with-examine` writes `processing_match_question.operator_only` at insert (its design, "Operator-only questions"). An agent `answer: true` on an operator-only question is refused with `operator_only`; advice is still allowed.

**Orderings.**

| First | Second | Result |
| --- | --- | --- |
| Operator answers | Agent answers provisionally | The agent's call fails `questionAnswerableNow`: the question is closed. |
| Agent answers provisionally | Operator answers the same question | The operator's answer is refused as stale. The drawer keeps the operator's selection and shows the provisional answer, with Change. |
| Operator answers | Agent advises | Refused: the question is closed. |
| Confirm | Change | The confirmation stays with the historical answer. The new question is open, and the preparation's outcome pin is stale. |
| Change | Confirm (stale) | Refused on the outcome revision. |
| Change | Agent answers the new question | Refused: the question is operator-only. |

### Confirmation gates approval, not preparation

**Confirmation record.** Confirm inserts an immutable `processing_match_confirmation` row: the question ID (referencing its provisional row), the outcome revision it confirmed, the authenticated Review operator's ID and the time. The answer and the preparation are never rewritten.

**Notice.** Review › Ready reads the notice live, not from the preparation: for each selected `/7` lot whose active answer is provisional and has no confirmation, it lists the lot with its `(question_id, outcome_revision)`, with Change, Confirm and Confirm all. Confirm therefore clears its line at once. The notice never blocks preparation, since the operator needs the prepared tree to judge the answers.

**Gate.** Approval adds `provisionalRefusals(client, lotId, pin)`. Only `requireMatchValidations` calls it, right after `pinnedValidationRefusal`, so it runs under the same Capture and Match locks and in the same lot order. `pinnedValidationRefusal` is unchanged, so preparation publishing is unchanged.

- The pinned outcome revision equals the live one at that point, so the answer to check is the active answer.
- It refuses when that answer is provisional and has no confirmation for that outcome revision.
- It collects every refusing lot across the selection, then fails once with `match_provisional_unconfirmed`, naming them. If `fail()` cannot carry the lot list, the refusal gains a typed payload.

Confirm does not move the outcome revision. A still-current preparation therefore stays valid, and no new pass 3 is needed: pass 3 already validated this decision at preparation.

- **Rejected: the refusal inside `pinnedValidationRefusal`.** That helper also runs when a preparation is published, so it would block the preview the operator needs to confirm.
- **Rejected: requiring a fresh preparation after Confirm.** Confirm changes no fact pass 3 reads.
- **Rejected: confirmation columns on the answer.** The answer is immutable.

## State, authority and failure behavior

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `processing_match_answer` (unchanged, immutable) | An answer to a question | The answer core | Never | Outcome, Confirm, `provisionalRefusals` | `actor_id` is an operator: the operator who answered, or the batch's configured operator for a provisional answer |
| `processing_match_provisional` (question_id, lineage, attempt, advice, at), immutable | The answer was recorded by an agent | `match_advice` with `answer: true`, when (a)–(c) hold, in the answer's transaction | Never | `provisionalRefusals`, the Review › Ready notice, Processing › Match | Only add stock or fill what's missing; never on an `operator_only` question |
| `processing_match_confirmation` (question_id, outcome revision, operator, at), immutable | The operator confirmed a provisional answer | Confirm or Confirm all | Never; Change makes a new active answer | `provisionalRefusals`, the notice | References a provisional row; its outcome revision was the lot's when inserted |
| Active answer (derived) | The lot's current answer | Derived: the answer of `outcome(row.outcome_revision).question_id` | — | Confirm, `provisionalRefusals`, the notice | No other answer row counts |

This change also reads `match-with-examine`'s `operator_only` and `match-outcome-levels`' level and uncoded stock facts; their state tables own those rows.

**Authority.**

- Provisional answers run with the session's tool authority, under the batch's Processing grant.
- Confirm runs with the authenticated operator's Review grant.
- No agent path writes to InvenTree.

**Failure.**

- A provisional answer refused on (a)–(c) keeps the advice and returns the refusal; any other refusal commits nothing.
- Stale reruns after Change use the existing path.

## Verification strategy

- **Fast tests:** `match-rules` for the provisional conditions (a)–(c).
- **PG tests:**
  - a provisional answer settling the lot and applying its modes in one transaction, each ordering in the transitions table, and an eligibility refusal committing advice only;
  - Confirm writing a confirmation row, the live notice clearing, approval refused until confirmed and then allowed, and preparation succeeding with unconfirmed answers.
- **Sequence tests:** seeded random sequences, with Review events injected between the advice tool's read and its write, checking the state table's invariants after every step. Task 3 covers search settle (new, equivalent and replacing), advise, provisional answer, operator answer, Change, Confirm and Confirm all.
- **Frontend:** the provisional card, and Review › Ready's live confirm notice.
- **Live check:** one VM run on `bench-agent-m1-local` covering a provisional answer and its confirmation (ask Mitch first).

## Migration, rollout and recovery

- **Migrations.** PR-A adds `processing_match_provisional` and `processing_match_confirmation`, both immutable, in one migration numbered from the next free number when it is cut (`0069` is free today). Existing rows need no backfill, and rollback leaves new rows unread.
- **Rollout.** Provisional answers need a lead sealed with tools `/2`, which `match-with-examine` ships (its design, "Rollout needs a second stage tool profile"). Leads sealed with `/1` never answer provisionally.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-4 — Provisional answers on by default.**
  - **Recommended:** on for every `/7` batch whose Examine lead was sealed with `native-session-stage-tools/2`. Leads sealed earlier get no advice or provisional answers, and their Something else is held as today.
  - **Alternative:** a per-profile setting, off by default.
- **PM-7 — Provisional New Part.**
  - **Recommended:** defer. Examine may advise New Part but not answer it. The stored candidate facts record positive matches only, the candidate list is capped, and some question kinds offer New Part with no candidates, so "every candidate differs" can't be established.
  - **Alternative:** add explicit mismatch facts (each candidate's MPN, manufacturer and value as read), a complete uncapped candidate read for eligibility, and a rule that a competing lot or import-reference hit refuses.

**Deferred limits.** PM-7, if deferred, becomes a follow-up item in the functionality index that owns the limit. The plan PR's body lists it.

**Risks.**

- The `header-workflow-status` delta is written as an added requirement because the stage-row requirement it refines is changed by BI-022's unmerged PR-G2b. `match-something-else-follow-ups` turns its own popover requirement into a modified block once PR-G2b merges; this change's requirement stays added, so the two never modify the same block.
- Unverified until implementation: whether `fail()` can carry the lot list. It is checked in task 2.
