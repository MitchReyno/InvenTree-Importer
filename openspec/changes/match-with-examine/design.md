# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Questions and answers.** Match owns its questions and answers in `processing_match_question` and `processing_match_answer`, and its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. Answers are keyed by question, so a reopened lot keeps its old answer rows as history.
- **Holds and staleness.** `held.ts` and `gate.ts` hold stages on a lot's state and `waits`. `reconcileOutcomeStages` and the proposal pins make work stale when the outcome moves.
- **Agents.** Agents reach the app only through the session tool server (`agents/tools/server.ts`). Operators reach agents through the inbox, and the wake sweep resumes `waiting_input`, `finished` and `interrupted` sessions that have unread items.
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval, where `requireMatchValidations` calls it under each lot's Match lock.
- **BI-022 PR-G2b.** `processing/match/work.ts` holds `matchSettled`, `matchOwningStage(lot, researchRan)` (ownership from attempt history) and `matchWork`, whose `held` counts are `{research, images}`, each `{choice, other}`. These are on BI-022's PR-G2b branch, not yet in `main`; this change depends on them.

Complexity is high. The change spans Match state, the agent tool surface, review approval and apply. Delivery is split into PRs that each leave the app consistent.

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. Advice and provisional answers are inputs to Match, never a substitute for its checks. The proposal's scope items 1–5 map to the requirements in `specs/processing-match`, `specs/approval-preparation`, `specs/header-workflow-status`, `specs/ui-design-system` and `specs/processing-agent-sessions`.
- **Nothing unconfirmed reaches InvenTree.** A provisional answer never reaches InvenTree without the operator's confirmation, and an override re-runs pinned work through the existing staleness path.
- **One rule, one place (BI-022 D9).**
  - Whether a lot is settled, and which stage owns it, stay in `matchSettled` and `matchOwningStage`.
  - Whether a question can still be answered is one predicate, `questionAnswerableNow`, shared by answers, provisional answers and advice.
- **Earlier pipelines and earlier sessions are untouched.** Everything an agent does here needs a lead sealed with `native-session-stage-tools/2`.

## Decisions and alternatives

### Advice is a tool call the app checks, not an answer

Examine records advice with a new session tool, `match_advice`. It carries the `match_question` inbox item it answers, the question's pins, one option ID, reasons (each a short line with a sign: same, differs or note) and up to two evidence references. A reference is one of:

- `{kind: 'lot_evidence', evidence_id, version_id}`: a version in `deliverableVersions(principal)` that belongs to a current observation of the lot;
- `{kind: 'candidate_fact', part_pk, fact, stock_pk?}`: a fact in the stored question bytes, such as `matched_by`, a stock batch code, a quantity or a missing field.

Under the lot's Match lock, the app accepts advice only when all of these hold:

- the principal is the batch's current Examine lead lineage: stage `examine`, the same batch, not superseded, sealed with tools `/2`;
- `matchOwningStage(lot, researchRan)` is `examine`;
- the advice names a `match_question` item delivered to that lineage;
- the live row matches the pins: question ID, question generation, outcome revision, search generation and identity revision;
- `questionAnswerableNow` holds: no pending search, identity current, notes current, the question pinned, any amendment current and the binding unchanged (the checks in today's `requireAnswerable`);
- the option is one of the question's, and each evidence reference resolves as above.

Otherwise the tool returns an error naming the reason, so the agent can retry with current data.

- **Rejected: letting the agent pick the option directly.** That is the "asking through an agent" BI-022 rejected: the app would lose the question as its record.
- **Rejected: free-text advice only.** The "Examine suggests" mark needs an option to sit on.
- **Rejected: checking only the question ID and generation.** A question can stay open with the same ID and generation while a newer search is pending.

### Advice compares codes and stored facts, not candidate photos

The candidate contract has an image-present flag and stock summaries, and no candidate photo bytes are anywhere an agent can reach. Advice therefore compares the lot's delivered evidence with the candidate's stored facts.

- **Rejected for now: reading the candidate's Part image and this app's stock photos.** It needs a new InvenTree read, blob retention as a deliverable source and delivery under run access, which is out of proportion here. It is PM-6, a deferred limit.

### Examine learns of its questions through an inbox item

When a question opens on a lot that Examine owns, `tellQuestion` (beside `tellOutcome` in `processing/match/settle.ts`) sends a `match_question` inbox item to the batch's Examine lead lineage. The item carries the question ID and its pins, the title, the options and the candidates' stored facts.

- A finished lead wakes for it through the existing sweep, which already resumes `finished` sessions with unread items (`tests/pg/stage-outputs.test.ts`). No new wake path is needed.
- The lead batches all pending items in one turn, as the board says ("in one turn for the batch").
- Questions that Research owns send nothing (PM-2).
- A lead sealed with tools `/1`, or no eligible lead, gets nothing. The question stays operator-only.

**Rejected: adding questions to the sealed brief.** The brief is sealed when the input is built, and questions open later.

### A provisional answer is a decided answer the agent recorded

`match_advice` may carry `answer: true`. The app then records the suggested option through the same answer path as the operator's (`applyAnswers`), with `actor_kind = 'agent'` and `provisional = true`, but only when every condition below holds:

- **(a) Option.** The option is add stock to the one exact candidate, fill what's missing on it, or new Part.
- **(b) The app's own checks agree.** For add stock or fill what's missing:
  - the question has exactly one candidate;
  - its match is exact on MPN with the manufacturer;
  - the lot has a batch code, no stock item of that Part carries it, and the Part has no stock without a code;
  - neither the manufacturer nor the supplier level is `ambiguous` or `unknown`;
  - no import-reference hit.

  For new Part, every candidate differs on a code the app compares (MPN, manufacturer or value).
- **(c) Not the operator's.** The question is not `operator_only`, and it is still open.

Otherwise the advice is kept and the question stays open for the operator. An empty batch-code read is not proof of eligibility: condition (b) uses the level and stock reads from "Levels ride on the outcome".

The lot settles as for any decision: `decided`, waits cleared, and an outcome written with the decision's modes. Those modes apply at once, so add stock skips Research and starts Images.

- **Same stock and already imported** are never provisional (board A's ✕ rows).
- **The two helpers.** `matchSettled` stays `clear || decided`, since a provisional answer is decided. `matchOwningStage` is unchanged.
- **Rejected: a separate `provisional` lot state.** Every hold, count and gate would need it too, which is the rework BI-022 D9 avoids.
- **Rejected: a separate write path for agent answers.** Two paths would drift on answerability and binding.

### One transition contract for answers, Change and Confirm

**Lock order.** Every path takes locks in one order:

1. the Capture lock, for any path that can rebind: the operator's answer and the provisional answer (`lockCaptureForOperatorCommand`, with an agent-actor variant) and Change (`lockCaptureForInputs`);
2. then each lot's Match lock, in lot-ID order;
3. then the question and answer rows.

Confirm and Confirm all take only the Match locks, in lot-ID order, as approval does. Advice takes only the lot's Match lock.

**The active answer.** Old answer rows are history. The active answer is the answer whose question is `processing_match_outcome.question_id` at the row's current `outcome_revision`. Nothing else counts as the lot's answer.

**Pins.**

- Confirm pins `(lot_id, question_id, outcome_revision)` as Review › Ready showed them. Under the lock it requires that the row is `decided`, its outcome revision equals the pin, the outcome at that revision names the pinned question, and that question's answer is provisional and unconfirmed. Otherwise it refuses with `match_provisional_changed`.
- Confirm all is all-or-nothing and names every lot that changed.
- Change is `reopenMatch`. It opens a new question and bumps the outcome revision, so any older Confirm pin goes stale.

**Operator-only questions.** `processing_match_question.operator_only` is set on the question that Change opens and on the question an agent's reply reopens. An agent `answer: true` on it is refused with `operator_only`; advice is still allowed. Questions opened by a search are not operator-only.

**Orderings.**

| First | Second | Result |
| --- | --- | --- |
| Operator answers | Agent answers provisionally | The agent's call fails `questionAnswerableNow`: the question is closed. |
| Agent answers provisionally | Operator answers the same question | The operator's answer is refused as stale. The drawer keeps the operator's selection and shows the provisional answer, with Change. |
| Operator answers | Agent advises | Refused: the question is closed. |
| Confirm | Change | The confirmation stays on the historical row. The new question is open, and the preparation's outcome pin is stale. |
| Change | Confirm (stale) | Refused on the outcome revision. |
| Change | Agent answers the new question | Refused: the question is operator-only. |

### Confirmation gates approval, not preparation

Preparation publishes a non-blocking notice, "N answers from Examine to confirm", listing each lot with its `(question_id, outcome_revision)`, with Change, Confirm and Confirm all. It never blocks preparation, since the operator needs the prepared tree to judge the answers.

Approval adds `provisionalRefusals(client, lotId, pin)`. Only `requireMatchValidations` calls it, right after `pinnedValidationRefusal`, so it runs under the same Match locks and in the same lot order. `pinnedValidationRefusal` is unchanged, so preparation publishing is unchanged.

- The pinned outcome revision equals the live one at that point, so the answer to check is the active answer.
- It refuses when that answer is provisional and has no `confirmed_at`.
- It collects every refusing lot across the selection, then fails once with `match_provisional_unconfirmed`, naming them. If `fail()` cannot carry the lot list, the refusal gains a typed payload.

Confirm writes `confirmed_at` and `confirmed_by` on the active answer and does not move the outcome revision. A still-current preparation therefore stays valid, and no new pass 3 is needed: pass 3 already validated this decision at preparation.

- **Rejected: the refusal inside `pinnedValidationRefusal`.** That helper also runs when a preparation is published, so it would block the preview the operator needs to confirm.
- **Rejected: requiring a fresh preparation after Confirm.** Confirm changes no fact pass 3 reads.

### Levels ride on the outcome

Match reads the target Part's manufacturer and supplier Part exactly, using the filters the reader already supports:

- **Manufacturer Part:** `list_manufacturer_parts {part, mpn}`, every row, filtered by `mpnKey` and the manufacturer's pk.
- **Supplier Part:** `list_supplier_parts {part, supplier, sku}`, filtered the same way.

Each read gives one of five facts:

| Fact | When | Effect |
| --- | --- | --- |
| `existing(pk)` | One row | The lot uses it. |
| `create` | No row | Apply creates it under the Part. |
| `n/a` | The lot has no MPN or manufacturer (or no supplier or SKU) | Nothing to create. |
| `ambiguous` | More than one row | Blocks provisional answers, and pass 3 blocks the lot with `level_ambiguous`. |
| `unknown` | The read failed | The search is unavailable, as for any failed read. Unknown is never read as absent. |

`MatchOutcome.levels` records the target's manufacturer and supplier facts as `existing`, `create`, `n/a` or `ambiguous`. `unknown` never reaches an outcome. If strict outcome decoding under `bench-intake-match-outcome/1` refuses an optional field, the outcome bumps to `/2`.

**Stock without a code.** The candidate gains `stock_without_code`: a bounded `list_stock {part}` read of up to `MAX_MATCH_CANDIDATE_STOCK` items and a count. The question shows it so the operator can judge new stock against already imported. These items enter the candidate's `covered` set, so `validationFindings` blocks on new or changed stock as it does for batch-code stock.

- **Rejected: a separate `stock` question kind.** Without adding to existing stock (PM-3), its options reduce to new stock and already imported, which the candidates question already offers. One answer then settles the Part and stock and keeps its Part pin.
- **Rejected: a level-choice step after the Part.** It doubles the questions for the common case where the codes decide.

### Apply creates levels under an existing Part

Pass 3 re-reads the levels and adds findings:

- `level_changed`: an existing pk is gone, or a `create` level now exists, which would make a duplicate;
- `level_unknown`: the read failed;
- `level_ambiguous`: more than one row.

The preparation tree shows each level and its finding.

Manufacturer and supplier creates under an existing Part get logical keys from what they create: `(part pk, manufacturer pk, normalised MPN)` and `(part pk, supplier pk, SKU)`, not the Part's subject as today. Two lots needing the same missing record then share one effect, and both lots' stock depends on it.

- The supplier create takes `manufacturer_part` from the existing pk, or from the shared manufacturer create's confirmed state.
- `stockCreateBody` gains `supplier_part`, resolved the same way. It waits until that create is confirmed.
- Receipts and unknown-write recovery reuse the create-intent attribution that already covers the `manufacturer` and `supplier` paths.

**Rejected here: adding the lot's quantity to an existing stock item (PM-3).** The transport has no stock-add operation, and an add is non-idempotent and creates no attributable record, so a retry after an unknown write could add the quantity twice. It needs a tracking-entry marker that recovery can search, which is a change of its own.

### Something else on an Examine-owned question goes to the lead

Answering Something else records the answer as today and sets the lot `held`. When `matchOwningStage` is `examine` and the batch has an eligible lead, the same transaction creates a `processing_match_follow_up` row, sets `processing_match.follow_up_id` and appends a `match_follow_up` inbox item, carrying the text and the follow-up ID, to the lead's lineage.

An eligible lead is the batch's current Examine lineage, sealed with tools `/2`, not superseded, not retired or terminal, on a batch that is not archived. With no eligible lead, no follow-up is created, and the lot is held with today's Check again wording.

The lead is not gated by Match, so the existing wake sweep reaches it. Its correction tools are the ones it already has: `propose`, `regroup` and `propose_lot`. The turn has three outcomes:

- **It corrects the lot.** An identity change or split requests a search, which ends the follow-up.
- **It asks** with `ask`. The follow-up stays open and records `asked_question_id`, so the popover can say Examine asked the operator. The operator's answer goes back to the lineage as an `answer` item. The lot stays held.
- **It replies** with `match_advice` carrying `follow_up_id` and `reply` text, and no option. The follow-up ends, and an operator-only question opens with the reply on it (PM-1).

**Ending a follow-up.**

- Any `requestSearch` on the lot ends it with `search`, in the same transaction as the request, because the generation advances before the search settles. This covers Check again, identity changes and newer searches.
- A split or retirement of the lot ends it with `retired`.
- A reply ends it with `reply`.
- The lead's lineage being superseded or reaching a terminal state ends it with `owner_gone`. The lot stays held with Check again.

**Late replies.** Under the Match lock a reply must name a `follow_up_id` equal to `row.follow_up_id`, whose state is `open` and whose search generation equals the row's. Otherwise it is refused with `follow_up_ended`. A late reply to Something else A is therefore refused once Something else B has created a new follow-up.

**Projection.** `matchWork` counts a `held` lot with an open follow-up as held for the follow-up of its owner stage, not as waiting on the operator's choice. While its `asked_question_id` is open, the lot counts as waiting on the operator.

**Rejected for now: routing Research-owned Something else (PM-5).** A held lot is never runnable, and group delivery skips non-runnable members. Reaching Research would need a Match gate exception, a per-turn restricted tool set (tool lists are sealed today) and protection so that normal Research and Images work isn't released.

### Rollout needs a second stage tool profile

Tools are offered on the sealed schema version and stage, and the claim refuses a sealed tool profile other than `expectedToolProfile`. Bumping `native-session-stage-tools/1` in place would make every existing `/7` session fail its claim.

- New `/7` inputs seal `native-session-stage-tools/2`. `expectedToolProfile` accepts both `/1` and `/2` for `/7`.
- `match_advice` is offered, and `match_question` and `match_follow_up` items are sent, only to a lead sealed with `/2`. A Start fresh lead reseals as `/2`.
- Guidance for the tool and items lives in the tool description and the item text, not the profile instructions, so sealed instruction digests are unaffected.
- The inbox kind constraint is recreated with each new kind, as migration `0030` did, and `SessionInboxItem` gains the kinds. System items keep having no actor.

## State, authority and failure behavior

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `processing_match_advice` (question_id, question generation, outcome revision, search generation, identity revision, option or null, reasons, evidence refs, follow_up_id or null, reply or null, lineage, inbox item, at) | An agent's latest advice on a question, or its reply to a follow-up | `match_advice` | Replaced by newer advice from the lineage on the same question; kept as history when the question closes | Match read for the open question ("Examine suggests"), the drawer, Needs you, the provisional check | Names an option of the question at its pins, or carries only a reply to an open follow-up |
| `processing_match_answer.actor_kind` | Who recorded the answer: `operator` or `agent` | Answer path | Never; a new question gets a new row | Preparation notice, approval gate, Processing › Match | `agent` only with `provisional` |
| `processing_match_answer.provisional` | The agent recorded the answer for the operator | `match_advice` with `answer: true`, when conditions (a)–(c) hold | Never | `provisionalRefusals`, preparation notice, Processing › Match | Only add stock, fill what's missing or new Part; never on an `operator_only` question |
| `processing_match_answer.confirmed_at`, `confirmed_by` | The operator confirmed a provisional answer | Confirm or Confirm all | Never; Change makes a new active answer | `provisionalRefusals`, preparation notice | Set only on the active, provisional answer, under its pins |
| `processing_match_question.operator_only` | Only the operator may answer | `reopenMatch`; a reply reopening the question | Never | Provisional check | Never set by a search |
| Active answer (derived) | The lot's current answer | Derived: the answer of `outcome(row.outcome_revision).question_id` | — | Confirm, `provisionalRefusals` | No other answer row counts |
| `processing_match_follow_up` (id, lot_id, question_id, owner_stage, owner_lineage_id, search_generation, identity_revision, inbox_item_id, asked_question_id, state `open`/`replied`/`ended`, end_reason `reply`/`search`/`retired`/`owner_gone`, ended_at) | A Something else waiting on the owning agent | Something else's held branch, with an eligible lead | Ended by a reply, a search request, a split or retirement, or the lineage going | Reply validation, `matchWork`, popover, Processing › Match | At most one open per lot; `owner_stage` is `examine` |
| `processing_match.follow_up_id` | The lot's open follow-up | Created with the follow-up | Every path that ends it | Reply validation, `matchWork` | Set only on a `held` lot, and names an `open` row for that lot |
| `MatchOutcome.levels` | The target's manufacturer and supplier Part facts | `recordOutcome` from the settled search and the decision | A newer outcome | Preparation tree, pass 3, apply effects, Processing › Match | `existing` with a pk read in the deciding search, `create`, `n/a` or `ambiguous`; never `unknown` |
| Candidate `stock_without_code` | The Part's stock without a batch code, up to the cap, and a count | Search | A newer search | Question, provisional check, pass 3 (`covered`) | Bounded; the count says when items were left out |
| Sealed `tool_profile_version` | `native-session-stage-tools/1` or `/2` | Input sealing | Never; Start fresh seals anew | Claim, tool offering, item routing | `/7` claims accept both; only `/2` gets the tool and items |
| Inbox items `match_question` (question_id, pins) and `match_follow_up` (follow_up_id, text) | Telling the lead of a question or a Something else | `tellQuestion`; Something else | Read by the lead | Lead turn, advice validation | Sent only to an eligible `/2` lead |
| Preparation's provisional notice | Lots with unconfirmed provisional answers, with `(question_id, outcome_revision)` | Preparation | A newer preparation | Review › Ready | A notice only, never a gate |

**Authority.**

- Advice, provisional answers and replies run with the session's tool authority, under the batch's Processing grant.
- Confirm runs with the operator's Review grant.
- No agent path writes to InvenTree.

**Failure.**

- Refused advice returns a tool error naming the reason.
- When a woken agent never replies, the follow-up stays open and Check again recovers.
- Stale reruns after Change use the existing path.
- A lost response from a manufacturer or supplier create is recovered through its create-intent attribution, as for a new Part.

## Verification strategy

- **Fast tests:**
  - `match-rules` for the provisional conditions (a)–(c), the level facts and `stock_without_code`;
  - `match-work` for the counts while a follow-up is open, and after the agent asks;
  - contract tests for the advice, outcome levels and inbox item shapes.
- **PG tests:**
  - advice recorded, replaced, refused when stale (after a new search starts, and after a replacement settles), refused for a foreign lineage or evidence;
  - a provisional answer settling the lot and applying its modes, each ordering in the transitions table, and approval refused until confirmed and then allowed;
  - preparation succeeding with unconfirmed provisional answers;
  - a follow-up's three outcomes, a late reply refused, Check again, and no follow-up without an eligible lead;
  - level facts through preparation, and apply for a manufacturer or supplier Part under an existing Part, with two lots sharing one create (fake InvenTree);
  - one test with two `/7` batches: a lead sealed with tools `/1` (no tool, no items, operator-only, Something else held as today) and a lead sealed with `/2`, plus a Start fresh lead that reseals as `/2`.
- **Sequence tests:** seeded random sequences, with Review events injected between the advice tool's read and its write, checking the state table's invariants after every step:
  - task 7 over search settle, advise, provisional answer, operator answer, Change, Confirm and Confirm all;
  - task 7b extending it with Something else, follow-up, reply, ask, Check again and split.
- **Frontend:** the "Examine suggests" option in both states, the provisional card, Review › Ready's confirm notice, the level rows and the follow-up wording.
- **Live check:** one VM run on `bench-agent-m1-local` covering advice, a provisional answer and a Something else follow-up (ask Mitch first).

## Migration, rollout and recovery

- **Migrations.** Each PR that adds storage adds its own migration, numbered from the next free number when it is cut (`0069` is free today). All columns are nullable or defaulted, existing rows need no backfill, and rollback leaves them unread.
  - PR-A: `processing_match_advice`, and the inbox kind constraint with `match_question`.
  - PR-B: none if `levels` is an optional outcome field; otherwise the outcome contract moves to `/2`, which needs no migration.
  - PR-C: answer `actor_kind`, `provisional`, `confirmed_at` and `confirmed_by`, and question `operator_only`.
  - PR-D: `processing_match_follow_up`, `processing_match.follow_up_id`, and the inbox kind constraint with `match_follow_up`.
- **Rollout.** PR-A ships `native-session-stage-tools/2`. Sessions sealed before it keep `/1`: they never see the tool or items, their questions stay operator-only, and their Something else is held as today.
- **Apply.** The new effects are additive. Earlier preparations have no `levels`, so they plan as today.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-1 — The agent changes nothing (board C, outcome 3).**
  - **Recommended:** reopen the question with the agent's reply on it, as drawn. The reopened question is operator-only: Examine may advise on it but not answer it.
  - **Alternative:** keep the lot held until Check again, as today.
- **PM-2 — Advice on questions Research owns.**
  - **Recommended:** Examine advises only on questions it owns, as the board shows.
  - **Alternative:** the owning agent advises.
- **PM-3 — More of the same stock.**
  - **Recommended:** defer to a follow-up change. There is no stock question: the candidate shows the Part's stock without a code, and the operator chooses new stock or already imported.
  - **Alternative:** build stock add here, with a tracking-entry marker that recovery can search, so a retry after an unknown write can't add the quantity twice.
- **PM-4 — Provisional answers on by default.**
  - **Recommended:** on for every `/7` batch whose Examine lead was sealed with `native-session-stage-tools/2`. Leads sealed earlier get no advice or provisional answers, and their Something else is held as today.
  - **Alternative:** a per-profile setting, off by default.
- **PM-5 — Something else on questions Research owns.**
  - **Recommended:** defer. Keep today's hold, with the text shown and Check again.
  - **Alternative:** a narrow follow-up gate that admits only the lot's Research lineage, limited to `read_lot`, `read_inbox`, `ask`, an identity proposal and the reply. It needs per-turn tool restriction in the tool server and a delivery exception for held lots.
- **PM-6 — Candidate photos in advice.**
  - **Recommended:** defer. Examine compares codes and stored candidate facts only.
  - **Alternative:** read and retain the candidate Part's image and this app's stock photos as deliverable sources, delivered under run access.

**Deferred limits.** PM-3, PM-5 and PM-6, if deferred, each become a follow-up item in the functionality index that owns the limit. The plan PR's body lists them.

**Risks.**

- The PR-G2b helpers may change before they merge. PR-A starts from them as merged and updates this design if their contract moved.
- The `header-workflow-status` delta is written as an added requirement because the stage-row requirement it refines is changed by BI-022's unmerged PR-G2b. Once PR-G2b merges, PR-D turns it into a modified block copied from that text.
- Unverified until implementation: whether `fail()` can carry the lot list, whether strict outcome decoding accepts an optional `levels`, whether the database constrains the question kind, whether approval takes the Capture lock before `requireMatchValidations`, and whether InvenTree's supplier SKU uniqueness conflicts with the shared-create preconditions. Each is checked in the task that relies on it.
