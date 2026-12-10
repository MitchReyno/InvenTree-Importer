# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. In short:

- **Questions and answers.** Match owns its questions and answers in `processing_match_question` and `processing_match_answer`, and its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`.
- **Holds and staleness.** `held.ts` and `gate.ts` hold stages on a lot's state and `waits`. `reconcileOutcomeStages` and the proposal pins make work stale when the outcome moves.
- **Agents.** Agents reach the app only through the session tool server (`agents/tools/server.ts`). Operators reach agents through the inbox, and the wake sweep resumes `waiting_input`, `finished` and `interrupted` sessions that have unread items.
- **Approval.** It is gated by `validationStanding` at preparation and `pinnedValidationRefusal` at approval.

Complexity is high. The change spans Match state, the agent tool surface, review approval and apply. Delivery is split into PRs that each leave the app consistent.

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. Advice and provisional answers are inputs to Match, never a substitute for its checks. The proposal's scope items 1–5 map to the requirements in `specs/processing-match`, `specs/review-workspace` and `specs/header-workflow-status`.
- **Nothing unconfirmed reaches InvenTree.** A provisional answer never reaches InvenTree without the operator's confirmation, and an override re-runs pinned work through the existing staleness path.
- **One rule, one place (BI-022 D9).**
  - Whether a lot is settled, and which stage owns it, stay in `matchSettled` and `matchOwningStage` (`processing/match/work.ts`).
  - "Provisional" is a property of a decided answer, so the popover counts a provisional answer as settled without a second rule.
- **Earlier pipelines are untouched.**

## Decisions and alternatives

### Advice is a tool call the app checks, not an answer

Examine records advice with a new session tool, `match_advice`. It carries the question ID, the generation, one option ID, reasons (each a short line with a sign: same, differs or note) and up to two compared evidence references (this lot's observation and the candidate's image or stock photo).

The app refuses advice in these cases:

- the question is no longer open, or its generation is old;
- the option isn't one of the question's;
- the evidence isn't in the lot's or the candidate's retained material.

The tool server already validates tool calls against the session's sealed input this way.

- **Rejected: letting the agent pick the option directly.** That is the "asking through an agent" BI-022 rejected: the app would lose the question as its record.
- **Rejected: free-text advice only.** The "Examine suggests" mark needs an option to sit on.

### Examine learns of its questions through an inbox item

When a question opens on a lot that Examine owns (`matchOwningStage` is `examine`), `tellOutcome`'s sibling `tellQuestion` sends a `match_question` inbox item to the batch's Examine lineage. The item carries the question's title, options, candidates and the lot's compared material.

- A finished lead wakes for it through the existing sweep.
- The lead batches all pending items in one turn, as the board says ("in one turn for the batch").
- Questions that Research owns send nothing (PM-2).

**Rejected: adding questions to the sealed brief.** The brief is sealed when the input is built, and questions open later.

### A provisional answer is a decided answer marked provisional

`match_advice` may carry `answer: true`. The app then records the suggested option as the question's answer, with `provisional = true` and the agent as actor, but only when every condition below holds:

- **(a) Option.** The option is add stock to the one exact candidate, fill what's missing on it, or new Part.
- **(b) The app's own checks agree.** For add stock or fill what's missing:
  - the question has exactly one candidate;
  - its match is exact on MPN with the manufacturer;
  - no stock item of that Part carries the lot's batch code;
  - no import-reference hit.

  For new Part, every candidate differs on a code the app compares (MPN, manufacturer or value).
- **(c) Not the operator's.** The question has no answer from the operator.

Otherwise the advice is kept and the question stays open for the operator. The lot settles as for any decision: `decided`, waits cleared, and an outcome written with the decision's modes. Research and Images start at once.

- **Change** is today's reopen. Answering again bumps the outcome revision, and the existing staleness path reruns pinned work in the new mode.
- **Same stock and already imported** are never provisional (board A's ✕ rows).
- **The two helpers.**
  - `matchSettled` stays `clear || decided`: provisional answers are decided, so the popover needs no change.
  - `matchOwningStage` is unchanged.
- **Rejected: a separate `provisional` lot state.** Every hold, count and gate would need it too, which is the rework D9 avoids.

### Confirmation gates approval, not preparation

Preparation lists provisional answers as a Review › Ready notice ("N answers from Examine to confirm", with Change and Confirm all). Approval refuses with `match_provisional_unconfirmed` while any lot in the selection has an unconfirmed provisional answer.

- Confirm records `confirmed_at` and the confirming actor on the answer.
- Change reopens the question.
- Pass 3 then searches again against the confirmed answer, as it does today.

**Rejected: refusing at preparation.** The operator needs the prepared tree to judge the answers.

### Levels beyond the Part ride on the outcome

`MatchOutcome` gains `levels`: the manufacturer Part, the supplier Part and the stock item. Each is `existing` (with its pk) or `create`, read from the settled search's `partGaps` and batch-stock reads.

- A new question kind, `stock`, asks when the target Part has stock, no batch code decides, and the lot isn't already imported. Its options are:
  - `same_stock_N`: already imported, leave the lot out;
  - `more_stock_N`: add this lot's quantity to stock item N (PM-3);
  - `new_stock`.

  Examine advises on it but never answers it provisionally.
- Apply plans manufacturer and supplier Part effects under an existing Part when the level is `create`. The effect bodies exist today for new Parts. Apply plans a stock-add effect for `more_stock`, with a tracking note naming the batch (PM-3).

**Rejected: a separate level-choice step after the Part.** It doubles the questions for the common case where the codes decide.

### Something else is an inbox item to the owning agent

Answering Something else records the answer as today and sets the lot `held`. It also appends a `match_reply` inbox item, carrying the text, to the lineage of `matchOwningStage(lot)` (the lot's Examine lineage or its Research job). The lot records `follow_up = 'pending'`.

The agent's turn has three outcomes:

- **It corrects the lot** through existing tools (identity change or split). This triggers Match's search again, which clears `follow_up`.
- **It asks** with `ask_question`. The lot stays held, and the agent's question is listed like any other.
- **It replies** with `match_advice` carrying `reply` text and no option. The question reopens with the reply on it (PM-1), and `follow_up` clears.

Check again at any time clears `follow_up` and searches afresh. While `follow_up` is pending, the owning row reads Queued with "N lots held for Examine's follow-up" (or Research's), and Processing › Match reads "Waiting for Examine's follow-up".

## State, authority and failure behavior

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `processing_match_advice` row (question_id, generation, option_id or null, reasons, evidence, reply, session lineage, at) | An agent's latest advice on a question | `match_advice` | Replaced by newer advice; dropped with the question when it is superseded | Match read (the "Examine suggests" mark), the drawer, Needs you, the provisional check | Names an option of the question's current generation, or carries only a reply |
| `processing_match_answer.provisional` | The answer was recorded for the operator by an agent | `match_advice` with `answer: true`, when the app's check agrees | Never cleared; a new answer replaces the row | `matchWork` (counts as settled), preparation notice, approval gate | Only add stock, fill what's missing or new Part; never on a question the operator answered |
| `processing_match_answer.confirmed_at`, `confirmed_by` | The operator confirmed a provisional answer | Confirm or Confirm all in Review › Ready | A new answer (Change) replaces the row | Approval gate | Set only on a provisional answer |
| `processing_match.follow_up` (`pending` or null) | Something else waits on the owning agent | Something else answer | Search settling for the lot, a reply reopening the question, Check again | Match read, `matchWork` (a held reason), popover | Only on a `held` lot |
| `MatchOutcome.levels` | The manufacturer Part, supplier Part and stock item the outcome settles | `recordOutcome` from the settled search and the decision | A newer outcome | Preparation tree, apply effects, Processing › Match | Each level is `existing` with a pk read in the deciding search, or `create` |

**Authority.**

- Advice and provisional answers run with the session's tool authority, under the batch's Processing grant.
- Confirm runs with the operator's Review grant.
- No agent path writes to InvenTree.

**Concurrency.**

- `match_advice` locks the question row and checks its generation, as answers do. An advice tool call racing the operator's answer loses (condition (c)).
- A provisional answer racing a newer search is refused, as any answer is.

**Failure.**

- Refused advice returns a tool error naming the reason, so the agent can retry with current data.
- When a woken agent never replies, `follow_up` stays pending and Check again recovers.
- Stale reruns after Change use the existing path.

## Verification strategy

- **Fast tests:**
  - `match-rules` for the provisional conditions (a)–(c), the stock-question options and the level reads;
  - `match-work` for the counts while a follow-up is pending;
  - contract tests for the advice and outcome shapes.
- **PG tests:**
  - advice recorded, refused when stale, and replaced;
  - a provisional answer settling the lot and starting Research and Images, Change rerunning them, and approval refused until confirmed;
  - a Something else follow-up's three outcomes, and Check again;
  - stock questions and level outcomes through preparation;
  - apply effects for a manufacturer or supplier Part under an existing Part, and for stock add (fake InvenTree).
- **Sequence test:** a seeded random sequence over search, advise, provisional answer, operator answer, Change, Confirm, Something else, agent reply and Check again. After every step it checks the invariants in the state table, with Review events injected between the advice tool's read and write.
- **Frontend:** the "Examine suggests" option in both states, the provisional card, Review › Ready's confirm notice and the follow-up wording.
- **Live check:** one VM run on `bench-agent-m1-local` covering advice, a provisional answer and a Something else follow-up (ask Mitch first).

## Migration, rollout and recovery

- **Migrations.** One migration adds `processing_match_advice` and the answer and lot columns, all nullable or defaulted. Existing rows need no backfill, and rollback leaves them unread.
- **Rollout.** The tool and inbox items ship with a manifest revision bump for the `/7` brief contract. Sessions sealed before it never see the tool, and their questions stay operator-only.
- **Apply.** The new effects are additive. Earlier preparations have no `levels`, so they plan as today.
