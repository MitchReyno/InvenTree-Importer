# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Holds.** `held.ts` and `gate.ts` hold stages on a lot's state and `waits`. Something else sets the lot `held` until Check again.
- **Agents.** A write tool runs in one transaction that takes the Capture lock, then the job, attempt and session rows (`withSession` in `agents/tools/handlers.ts`). Operators reach agents through the inbox, and the wake sweep resumes `waiting_input`, `finished` and `interrupted` sessions that have unread items.
- **BI-022 PR-G2b, in `main`.** `processing/match/work.ts` holds `matchOwningStage(lot, researchOwned)`, with `researchOwnedLots(client, batchId)`, and `matchWork`, whose `held` counts are `{research, images}`, each `{choice, other}`.
- **Binding drift.** A Review rebind changes the lot's Capture binding at once, but Match learns of it only when the drift sweep requests a search (`requestDriftedSearches`, `processing/match/commands.ts`). The operator's answer closes that gap by comparing the live Capture binding with Match's under its locks (`answerRefusal`, `processing/match/answers.ts`).
- **`ask`.** The lead may ask about the whole batch or any live subject of it (`agents/tools/handlers.ts`), and `ask` may return an existing or replacement question rather than a new one.
- **From `bi-048-match-with-examine`.** `match_advice`, `routeQuestion`, the eligible-lead rule, `operator_only` and tools `/2` (its design, "Examine learns of its questions through one routing helper" and "Rollout needs a second stage tool profile").
- **From `bi-050-match-provisional-answers`.** The lock order and the refusal of an agent answer on an operator-only question (its design, "One transition contract for answers, Change and Confirm"), and the sequence test this change extends.

Complexity is high. The change adds follow-up state that several Match paths must end, across agent turns.

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. A follow-up's reply and ask are inputs to Match. The proposal's scope item 1 maps to the requirements in `specs/processing-match` and `specs/header-workflow-status`.
- **One rule, one place (BI-022 D9).** Whether a question is routed to the lead stays in `bi-048-match-with-examine`'s `routeQuestion`, which the reply reopen calls. The end of a follow-up lives in the paths that end it, starting with `requestSearch`, so every caller ends it.
- **Earlier sessions are untouched.** A follow-up needs a lead sealed with `native-session-stage-tools/2`.

## Decisions and alternatives

### Something else on an Examine-owned question goes to the lead

Answering Something else records the answer as today and sets the lot `held`. When `matchOwningStage` is `examine` and the batch has an eligible lead, the same transaction creates a `processing_match_follow_up` row, sets `processing_match.follow_up_id` and appends a `match_follow_up` inbox item, carrying the text and the follow-up ID, to the lead's lineage.

An eligible lead is as `bi-048-match-with-examine` defines it (its design, "Examine learns of its questions through one routing helper"). With no eligible lead, no follow-up is created, and the lot is held with today's Check again wording.

**Follow-up context.** A follow-up pins its lot, owner lineage, search generation, identity revision and the lot's Capture binding when it opened. A follow-up action names its `follow_up_id`. The app accepts a reply or an ask only in one transaction, in the write-tool lock order (Capture, then job, attempt and session, then Match), when all of these hold under those locks:

- `row.follow_up_id` equals it, it is `open`, and the caller is its owner lineage;
- the row's search generation and identity revision equal its pins;
- the live Capture binding (`processing_match_binding(lot_id)`, read under the Capture lock) equals the pinned binding and the row's, as the operator's answer checks, so a Review rebind that the drift sweep hasn't reached yet refuses the action;
- the lot's identity is current, as `questionAnswerableNow` checks it;
- the lot is not retired in the locked Capture snapshot.

Otherwise the action is refused with `follow_up_ended` and changes nothing. A refusal for drift doesn't end the follow-up: the drift sweep's `requestSearch` does.

The lead is not gated by Match, so the existing wake sweep reaches it. The turn has three outcomes:

- **It replies** with `match_advice` carrying `follow_up_id` and `reply` text, and no option. Under the follow-up context check, the follow-up ends with `reply`, and an operator-only question opens with the reply on it (PM-1), routed through `routeQuestion`.
- **It asks** with `ask` carrying `follow_up_id`. Under the follow-up context check, the ask's subject is the follow-up's lot, taken from the locked follow-up row. An ask with `follow_up_id` that names no subject is asked about that lot; one that names the whole batch or another subject is refused with `follow_up_subject_mismatch`, and nothing is asked or linked. When `ask` returns an existing or replacement question instead of a new one, it is recorded only after checking that it is open, about the same lot and asked by the same lineage; otherwise the call is refused and links nothing. Each linked question is recorded as its own row in `processing_match_follow_up_ask` (follow-up ID, question ID), never by overwriting an earlier link: `ask` can open a second distinct question without replacing the first (`agents/tools/handlers.ts`, the insert after `coveringQuestion`), and the operator can answer the two in either order. A replacement ask (`replaces`) is linked too, and `replaceQuestion` supersedes the question it replaces, so that one is no longer open. The follow-up stays open, the lot stays held, and while any linked question is open the popover counts the lot as waiting for the operator, once (see Projection).

  **A replacement through ordinary `ask`** (plan review round 4, finding 7). An `ask` without `follow_up_id` can already replace a question and supersede it (`requireReplaceable` and `replaceQuestion`, `agents/tools/handlers.ts`), which would leave a linked ask replaced by an open but unlinked question. So replacing a question linked to an open follow-up either inherits that link, after the same context, subject and lineage checks as a linked ask, or is refused without the follow-up ID. The delivery PR picks one and records it in `notes.md`; task 2's generator includes the omitted-ID replacement.
- **It corrects the lot** with its existing tools (`propose`, `regroup`, `propose_lot`), under their own pins. A correction is not a follow-up action and carries no follow-up ID. A correction that changes the lot's identity or splits it requests a search or retires the lot, which ends the follow-up.

**Ending a follow-up.** Every path that ends it does so in its own transaction, under the lot's Match lock:

- Any `requestSearch` on the lot ends it with `search`, because the generation advances before the search settles. This covers Check again, identity changes, corrections and newer searches.
- `reopenMatch` on a held lot ends it with `reopened` before opening its question.
- A split or retirement of the lot ends it with `retired`.
- A reply ends it with `reply`.
- The lead's lineage being superseded or reaching a terminal state ends it with `owner_gone`. The lot stays held with Check again.

**A linked ask after the end.** When a follow-up ends, its linked ask rows stay as history. A late reply or ask naming the ended follow-up is refused. What happens to a linked question depends on whether the attempt that asked it is still current (plan review round 4, finding 8) and whether its lot still exists (round 5, finding 5):

- **The asking attempt is still current** (a reply, a new search or Change). The question stays an ordinary agent question: it is non-blocking, and its answer goes to the lineage as an ordinary `answer` item that no longer touches the lot's Match.
- **The lot was split or retired** (plan review round 5, finding 5). An answer can't be delivered: a quantity answer edits the lot in Capture before its inbox append (`steppedAnswerPlan`, `processing/session-answers.ts`), and Capture refuses an edit to a retired lot with `lot_retired` (`capture/capture.service.ts`). So the transaction that retires the lot closes every open question linked to any of the lot's follow-ups, open or already ended, setting it `superseded` as `endGroupMembership` does for a lot leaving its group (`processing/lot-groups.ts`). A later answer is refused with `stale_question`, even while the asking attempt is current, and nothing reaches the lineage.
- **The asking attempt was replaced** (Start fresh, a restart, or the lineage superseded), whether or not that also ended the follow-up. The old ask closes with the attempt, as any open question of a replaced attempt does today (`processing/supersede.ts`; `staleOpenQuestion`, `processing/job-state.ts`), and an answer is refused with `stale_question` (`processing/session-answers.ts`). Nothing transfers to the new attempt.

**Projection.** `matchWork` puts a `held` lot with an open follow-up in exactly one of two states on its owning row, decided by one predicate, whether any of the follow-up's linked asks names a question that is open now, as `staleOpenQuestion` judges it, so a question from a replaced attempt is not open. The predicate is derived on each read from the link rows and the questions' live state, never stored, so answering the linked asks in any order, or superseding one, can't leave the lot in the wrong state:

| Linked ask                            | Owning row (Examine)                                                                                           | Successor rows (Research, Images)    |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| None, or every one answered or closed | Waits for Examine's follow-up; not counted as waiting for you                                                  | Queued, held for Examine's follow-up |
| At least one open                     | Waiting for you, counted once for the lot however many are open; not also counted as waiting for the follow-up | Queued, held for Examine's follow-up |

In both states the successor hold stands, since the lot stays held until the follow-up ends. A successor stage that has already finished the lot doesn't count it as held, keeping BI-022's rule in "Stage rows in workflow details".

**Rejected for now: routing Research-owned Something else (PM-5).** A held lot is never runnable, and group delivery skips non-runnable members. Reaching Research would need a Match gate exception, a per-turn restricted tool set (tool lists are sealed today) and protection so that normal Research and Images work isn't released.

**Rejected: a follow-up pin on the correction tools.** Every correction that matters to Match requests a search or retires the lot, and either ends the follow-up. A pin would add nothing.

## State, authority and failure behavior

| Field                                                                                                                                                                                                                                                        | Meaning                                                                               | Set by                                                                                                                                                                                                                            | Cleared by                                                                                           | Read by                                                           | Invariant                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing_match_advice.follow_up_id` and `.reply` (both null for ordinary advice)                                                                                                                                                                          | An agent's reply to a follow-up, recorded as advice with no option                    | `match_advice` with `follow_up_id` and `reply`, under the follow-up context check                                                                                                                                                 | Never; kept as history                                                                               | The reopened question, Processing › Match                         | Carries only a reply to an open follow-up, and then names no option                                                                                                                                                                                                                                                                   |
| `processing_match_follow_up` (id, lot_id, question_id, owner_stage, owner_lineage_id, search_generation, identity_revision, binding, inbox_item_id, state `open`/`replied`/`ended`, end_reason `reply`/`search`/`reopened`/`retired`/`owner_gone`, ended_at) | A Something else waiting on the lead                                                  | Something else's held branch, with an eligible lead                                                                                                                                                                               | Ended by a reply, `requestSearch`, `reopenMatch`, a split or retirement, or the lineage going        | Follow-up context check, `matchWork`, popover, Processing › Match | At most one open per lot; `owner_stage` is `examine`                                                                                                                                                                                                                                                                                  |
| `processing_match_follow_up_ask` (follow_up_id, question_id, linked_at), immutable, unique per pair                                                                                                                                                          | A question the lead asked for this follow-up; one row per question, never overwritten | `ask` with `follow_up_id`, under the context check, including a returned existing or replacement question after its checks; or an ordinary `ask` replacing a linked question, if the delivery PR chooses inheritance over refusal | Never; kept as history when the follow-up ends. Its question closes when the lot is split or retired | `matchWork`, popover                                              | Inserted only while the follow-up is open, and only for a question about the follow-up's lot asked by its owner lineage; no linked question is replaced by an unlinked open one; the waiting state is derived from every row's question being open now (`staleOpenQuestion`: a replaced attempt's question is not open), never stored |
| `processing_match.follow_up_id`                                                                                                                                                                                                                              | The lot's open follow-up                                                              | Created with the follow-up                                                                                                                                                                                                        | Every path that ends it                                                                              | Follow-up context check, `matchWork`                              | Set only on a `held` lot, and names an `open` row for that lot                                                                                                                                                                                                                                                                        |
| Inbox item `match_follow_up` (follow_up_id, text)                                                                                                                                                                                                            | Telling the lead of a Something else                                                  | Something else                                                                                                                                                                                                                    | Read by the lead                                                                                     | Lead turn, follow-up checks                                       | Sent only to an eligible `/2` lead                                                                                                                                                                                                                                                                                                    |

**Authority.**

- Replies and follow-up asks run with the session's tool authority, under the batch's Processing grant.
- No agent path writes to InvenTree.

**Failure.**

- When a woken agent never replies, the follow-up stays open and Check again recovers.
- A refused reply or ask returns `follow_up_ended`, or `follow_up_subject_mismatch` for an ask about another subject, and commits nothing.

## Verification strategy

- **Fast tests:**
  - `match-work` for the counts while a follow-up is open with no linked ask, while its linked ask is open, and after that ask is answered, checking that the owning row is in exactly one state and the successor hold stands in each; two open linked asks counting the lot once; and a successor that already finished the lot not counting it as held;
  - contract tests for the `match_follow_up` inbox item shape.
- **PG tests:**
  - a follow-up's three outcomes, and Check again landing between delivery and each of reply, ask and a correction; Change on a held lot ending the follow-up; a late answer to a linked ask after the end, delivered while the asking attempt is current, and refused with `stale_question` after Start fresh (round 4, finding 8); a quantity answer to a linked ask after the lot is split, with the same Examine attempt still current, refused with `stale_question` because the split closed the question, with no Capture edit and no inbox item (round 5, finding 5);
  - a Review rebind of the lot with the drift sweep held back, then a reply and then an ask: both refused, the question not reopened and nothing linked; and the same after the lot is retired;
  - an ask with `follow_up_id` naming the whole batch, and one naming lot C for lot B's follow-up: both refused, nothing asked or linked;
  - an ask that returns an existing question about lot C: refused, nothing linked; one that returns a replacement question about lot B from the same lineage: linked, and the replaced question no longer counted;
  - two distinct asks for one follow-up, the second answered first: the lot still waits for you on the first, then waits for Examine's follow-up once both are answered; and the same with the first answered first.
- **Sequence tests:** task 2 extends the base generator (`bi-048-match-with-examine` task 4, as extended by `bi-050-match-provisional-answers` task 3) with Something else, the follow-up item, reply, ask (including a second distinct ask, a replacement ask for the same follow-up and a replacement through ordinary `ask` with the follow-up ID omitted), operator answers to linked asks in any order, Check again, Change on a held lot, split, Review rebinds with the drift sweep held back, and lot retirement. Review events land in the gaps between the lead's separate tool calls (read the inbox, read evidence, then reply or ask), as well as between turns, and the state table's invariants are checked after every step. The transaction-level scenario tests above stay.
- **Frontend:** the follow-up wording.
- **Live check:** one VM run on `bench-agent-m1-local` covering a Something else follow-up (ask Mitch first).

## Migration, rollout and recovery

- **Migrations.** PR-A adds `processing_match_follow_up`, `processing_match_follow_up_ask`, `processing_match.follow_up_id`, the nullable `follow_up_id` and `reply` columns on `processing_match_advice`, and the inbox kind constraint with `match_follow_up`, in one migration numbered from the next free number when it is cut (`0069` is free today). Existing rows need no backfill, and rollback leaves new rows unread.
- **Rollout.** Follow-ups need a lead sealed with tools `/2`, which `bi-048-match-with-examine` ships (its design, "Rollout needs a second stage tool profile"). Sessions sealed with `/1` never see `match_follow_up` items, and their Something else is held as today.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-1 — The agent changes nothing (board C, outcome 3).**
  - **Recommended:** reopen the question with the agent's reply on it, as drawn. The reopened question is operator-only: Examine may advise on it but not answer it.
  - **Alternative:** keep the lot held until Check again, as today.
- **PM-5 — Something else on questions Research owns.**
  - **Recommended:** defer. Keep today's hold, with the text shown and Check again.
  - **Alternative:** a narrow follow-up gate that admits only the lot's Research lineage, limited to `read_lot`, `read_inbox`, `ask`, an identity proposal and the reply. It needs per-turn tool restriction in the tool server and a delivery exception for held lots.

**Deferred limits.** PM-5, if deferred, becomes a follow-up OpenSpec brief that owns the limit. The plan PR's body lists it.

**Risks.**

- The `header-workflow-status` delta stays two added requirements, "Follow-ups in the activity popover" and "Examine's follow-up question in the activity popover". BI-022 holds a pending modification of "Stage rows in workflow details" until its sync, and this change's PR-A doesn't wait for that sync, so this change never modifies that block. Its requirement is written as the exception to that block's generic hold wording: it names Examine's owning row and the queued successor rows (Research and Images) separately.
- Unverified until implementation: whether the database constrains the question kind. It is checked in task 1, which opens the reply's reopened question.
