# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Questions and answers.** Match owns its questions and answers in `processing_match_question` and `processing_match_answer`, and its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. Answers are keyed by question and immutable: a trigger refuses updates, and `actor_id` must name an operator (migration `0050`). A reopened lot keeps its old answer rows as history.
- **Holds and staleness.** `held.ts` and `gate.ts` hold stages on a lot's state and `waits`. `reconcileOutcomeStages` and the proposal pins make work stale when the outcome moves. `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).
- **Agents.** Agents reach the app only through the session tool server (`agents/tools/server.ts`). A write tool runs in one transaction that takes the Capture lock, then the job, attempt and session rows (`withSession` in `agents/tools/handlers.ts`). The native worker admits a session only when its tool list equals `sessionToolNames(manifest)` (`agents/session/session-runner.ts`). Operators reach agents through the inbox, and the wake sweep resumes `waiting_input`, `finished` and `interrupted` sessions that have unread items.
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval. Approval takes the Capture lock, then calls `requireMatchValidations`, which takes each lot's Match lock (`review/approve-preparation.ts`). Preparations are immutable.
- **BI-022 PR-G2b.** `processing/match/work.ts` holds `matchSettled`, `matchOwningStage(lot, researchRan)` (ownership from attempt history) and `matchWork`, whose `held` counts are `{research, images}`, each `{choice, other}`. These are on BI-022's PR-G2b branch, not yet in `main`; this change depends on them.

Complexity is high. The change spans Match state, the agent tool surface, review approval and apply. Delivery is split into PRs that each leave the app consistent.

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. Advice and provisional answers are inputs to Match, never a substitute for its checks. The proposal's scope items 1–5 map to the requirements in `specs/processing-match`, `specs/approval-preparation`, `specs/header-workflow-status`, `specs/ui-design-system` and `specs/processing-agent-sessions`.
- **Nothing unconfirmed reaches InvenTree.** A provisional answer never reaches InvenTree without the operator's confirmation, and an override re-runs pinned work through the existing staleness path.
- **One rule, one place (BI-022 D9).**
  - Whether a lot is settled, and which stage owns it, stay in `matchSettled` and `matchOwningStage`.
  - Whether a question can still be answered is one predicate, `questionAnswerableNow`, shared by answers, provisional answers and advice.
  - Whether a question is routed to the lead is one helper, `routeQuestion`, called wherever a question opens.
  - Which intake tools a `/7` session has is one function of its sealed tool profile, read by the tool server and by admission.
- **Authority records stay immutable.** Answers, preparations and confirmations are append-only.
- **Earlier pipelines and earlier sessions are untouched.** Everything an agent does here needs a lead sealed with `native-session-stage-tools/2`.

## Decisions and alternatives

### Advice is a tool call the app checks, not an answer

Examine records advice with a new session tool, `match_advice`. It carries the `match_question` inbox item it answers, the question's pins, one option ID, reasons (each a short line with a sign: same, differs or note) and up to two evidence references. A reference is one of:

- `{kind: 'lot_evidence', evidence_id, version_id}`: a version in `deliverableVersions(principal)` that belongs to a current observation of the lot;
- `{kind: 'candidate_fact', part_pk, fact, stock_pk?}`: a fact in the stored question bytes, such as `matched_by`, a stock batch code, a quantity or a missing field.

**Pins.** A question's pins are its question ID, the lot's outcome revision and the lot's identity revision. The search generation is not a pin: a search that settles with the same question (`keep_question`) moves the settled generation but leaves the question, its outcome revision and its advice as they were.

**Checks.** `match_advice` runs as a write tool, in one transaction, in the tool wrapper's lock order: Capture, then the job, attempt and session rows, then the lot's Match lock. Under that lock, the app accepts advice only when all of these hold:

- the principal is the batch's current Examine lead lineage: stage `examine`, the same batch, not superseded, sealed with tools `/2`;
- `matchOwningStage(lot, researchRan)` is `examine`;
- the advice names a `match_question` item delivered to that lineage for this question;
- the question is the lot's open question, and the live row matches its pins;
- `questionAnswerableNow` holds: no pending search, identity current, notes current, the question pinned, any amendment current and the binding unchanged (the checks in today's `requireAnswerable`);
- the option is one of the question's, and each evidence reference resolves as above.

Otherwise the tool returns an error naming the reason, so the agent can retry with current data.

**When advice shows.** Advice shows only while all of these hold: its question is the lot's open question, the lot's outcome and identity revisions equal its pins, and no search is pending. While a search is pending it is hidden. If that search keeps the question, the advice shows again; if it replaces the question, the advice stays as history and never shows again.

- **Rejected: letting the agent pick the option directly.** That is the "asking through an agent" BI-022 rejected: the app would lose the question as its record.
- **Rejected: free-text advice only.** The "Examine suggests" mark needs an option to sit on.
- **Rejected: pinning the search generation.** A kept question would strand its item and its advice after an equivalent search.

### Advice compares codes and stored facts, not candidate photos

The candidate contract has an image-present flag and stock summaries, and no candidate photo bytes are anywhere an agent can reach. Advice therefore compares the lot's delivered evidence with the candidate's stored facts.

- **Rejected for now: reading the candidate's Part image and this app's stock photos.** It needs a new InvenTree read, blob retention as a deliverable source and delivery under run access, which is out of proportion here. It is PM-6, a deferred limit.

### Examine learns of its questions through one routing helper

`routeQuestion` sends a `match_question` inbox item to the batch's Examine lead lineage when a question opens on a lot that Examine owns and the lead is eligible (see "Something else on an Examine-owned question goes to the lead"). The item carries the question ID, its pins, `operator_only`, the title, the options and the candidates' stored facts.

Every path that opens a question calls it in the same transaction: a search settling a new question (`settle.ts`), an amendment's question (`identity-work.ts`), Change (`reopenMatch`) and a follow-up reply's reopen. A question kept by an equivalent search keeps its item, since its pins are unchanged.

- A finished lead wakes for it through the existing sweep, which already resumes `finished` sessions with unread items (`tests/pg/stage-outputs.test.ts`). No new wake path is needed.
- The lead batches all pending items in one turn, as the board says ("in one turn for the batch").
- An `operator_only` item invites advice only.
- Questions that Research owns send nothing (PM-2).
- A lead sealed with tools `/1`, or no eligible lead, gets nothing. The question stays operator-only.

**Rejected: adding questions to the sealed brief.** The brief is sealed when the input is built, and questions open later.

### A provisional answer is a decided answer the agent recorded

`match_advice` may carry `answer: true`. The app then records the suggested option through the same answer core as the operator's, but only when every condition below holds:

- **(a) Option.** The option is add stock to the one exact candidate, or add stock and fill what's missing on it. New Part is never provisional (PM-7).
- **(b) The app's own checks agree.**
  - The question has exactly one candidate, and it is a Part.
  - Its match is exact on MPN with the manufacturer.
  - The lot has a batch code, and no stock item of that Part carries it.
  - The Part's uncoded stock fact is `none` (see "Levels and uncoded stock are read completely").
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

The operator's answer, Change and a follow-up reply take Capture because they can rebind. Confirm and Confirm all take Capture with `lockedCapture`, as approval does, then the Match locks in lot-ID order.

**The active answer.** Old answer rows are history. The active answer is the answer whose question is `processing_match_outcome.question_id` at the row's current `outcome_revision`. Nothing else counts as the lot's answer.

**Pins.**

- Confirm pins `(lot_id, question_id, outcome_revision)` as Review › Ready showed them. Under the locks it requires that the row is `decided`, its outcome revision equals the pin, the outcome at that revision names the pinned question, and that question's answer is provisional and unconfirmed. Otherwise it refuses with `match_provisional_changed`.
- Confirm all is all-or-nothing and names every lot that changed.
- Change is `reopenMatch`. It opens a new question and bumps the outcome revision, so any older Confirm pin goes stale.

**Operator-only questions.** `processing_match_question.operator_only` is written when the question is inserted: true for the question that Change opens and the question a reply reopens, false for questions opened by a search or an amendment. An agent `answer: true` on it is refused with `operator_only`; advice is still allowed.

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

### Levels and uncoded stock are read completely

Levels apply only to a **candidate-backed decision**: add stock, or add stock and fill what's missing, on a Part candidate the question showed. A clear outcome, an operator-chosen Part (BI-022's "Choosing an existing Part for an operator lot") and New Part record no levels and plan as today (PM-8).

For each Part candidate, Match reads its manufacturer and supplier Part exactly, using the filters the reader already supports, and through `everyRow`, so a read that cannot be proved complete is not read as absent:

- **Manufacturer Part:** `list_manufacturer_parts {part, mpn}`, filtered by `mpnKey` and the manufacturer's pk.
- **Supplier Part:** `list_supplier_parts {part, supplier, sku}`, filtered the same way.

Each read gives one of five facts:

| Fact | When | Effect |
| --- | --- | --- |
| `existing(pk)` | One row | The lot uses it. |
| `create` | No row, proved complete | Apply creates it under the Part. |
| `n/a` | The lot has no MPN or manufacturer (or no supplier or SKU) | Nothing to create. |
| `ambiguous` | More than one row | Blocks provisional answers, and pass 3 blocks the lot with `level_ambiguous`. |
| `unknown` | The read failed or could not be proved complete | The search is unavailable, as for any failed read. Unknown is never read as absent. |

**Uncoded stock.** A separate `list_stock {part}` read, through `everyRow`, gives the candidate's uncoded stock fact:

- `none`: the complete list has no item without a batch code;
- `some`: the complete list has such items; the fact keeps a digest of every uncoded item's pk and quantity, and the candidate shows the first `MAX_MATCH_CANDIDATE_STOCK` as `stock_without_code`, with the count;
- `unknown`: the list could not be proved complete within one page. The question says the Part has more stock than Match can list. The search stays available.

The display sample is never used as proof. Only `none` makes a provisional add stock eligible.

**Fingerprints.** The level facts and the uncoded stock fact (kind and digest) join the candidate's covered fingerprint (`coveredOf` and `questionCoveredOf`). So `nextStep` keeps a question or a decided outcome only while they are unchanged: a changed level or uncoded stock asks the question again, as changed batch-code stock does today.

**Outcome.** A candidate-backed decision's `MatchOutcome.levels` records the target's manufacturer and supplier facts as `existing`, `create`, `n/a` or `ambiguous`. `unknown` never reaches an outcome. If strict outcome decoding under `bench-intake-match-outcome/1` refuses an optional field, the outcome bumps to `/2`.

**Pass 3** re-reads both levels and the uncoded stock fact for the outcome's target, and blocks with:

- `level_changed`: an existing pk is gone, or a `create` level now exists, which would make a duplicate;
- `level_unknown`: a read failed or was not provably complete;
- `level_ambiguous`: more than one row;
- `uncoded_stock_changed`: the fact's kind or digest differs from the outcome's. An `unknown` fact at both times is not a finding, since no decision relied on it.

The preparation tree shows each level and its finding.

- **Rejected: a separate `stock` question kind.** Without adding to existing stock (PM-3), its options reduce to new stock and already imported, which the candidates question already offers. One answer then settles the Part and stock and keeps its Part pin.
- **Rejected: a level-choice step after the Part.** It doubles the questions for the common case where the codes decide.
- **Rejected: treating a capped stock page as complete.** A first page can hold only coded items while later pages hold uncoded stock.

### Apply creates levels under an existing Part

Preparation writes `bench-effects-plan/4`. Plans `/1`–`/3` decode and run as today. A `/4` plan adds typed level bindings, which the strict decoder rebuilds like every other binding:

- `create_manufacturer_part`: `{part_pk, manufacturer_pk, mpn}`, keyed `(part pk, manufacturer pk, normalised MPN)`;
- `create_supplier_part`: `{part_pk, supplier_pk, sku, manufacturer_part}`, keyed `(part pk, supplier pk, SKU)`;
- on each stock step, `supplier_part`: a reference that is either `{existing: pk}` or `{create: key}`;
- `manufacturer_part` on a supplier create is a reference of the same shape.

**Sharing and conflicts.** Two lots whose creates have the same key share one effect, and both lots' stock steps reference it. Two lots that share a supplier key but need different `manufacturer_part` references conflict: preparation blocks both lots with `level_conflict`, and nothing is deduplicated.

**Execution.**

- Preconditions: before dispatch, a create re-reads its key and refuses if a row exists. An `existing` reference re-reads its pk and refuses if it is gone.
- Dispatch: a `{create: key}` reference waits until that create's pk is attributed.
- Bodies: the supplier create's `manufacturer_part` and the stock body's `supplier_part` are the resolved references.
- Receipts list each created row with its key.
- Recovery: create-intent attribution covers the new creates by key. `effects-sent-body.ts` checks a supplier body's `manufacturer_part` and a stock body's `supplier_part` against the resolved references, not the Part subject's manufacturer key.

**Rejected here: adding the lot's quantity to an existing stock item (PM-3).** The transport has no stock-add operation, and an add is non-idempotent and creates no attributable record, so a retry after an unknown write could add the quantity twice. It needs a tracking-entry marker that recovery can search, which is a change of its own.

### Something else on an Examine-owned question goes to the lead

Answering Something else records the answer as today and sets the lot `held`. When `matchOwningStage` is `examine` and the batch has an eligible lead, the same transaction creates a `processing_match_follow_up` row, sets `processing_match.follow_up_id` and appends a `match_follow_up` inbox item, carrying the text and the follow-up ID, to the lead's lineage.

An eligible lead is the batch's current Examine lineage, sealed with tools `/2`, not superseded, not retired or terminal, on a batch that is not archived. With no eligible lead, no follow-up is created, and the lot is held with today's Check again wording.

**Follow-up context.** A follow-up pins its lot, owner lineage, search generation and identity revision. A follow-up action names its `follow_up_id`. The app accepts it only in one transaction, in the write-tool lock order (Capture, then job, attempt and session, then Match), when `row.follow_up_id` equals it, it is `open`, the caller is its owner lineage, and the row's search generation and identity revision equal its pins. Otherwise the action is refused with `follow_up_ended`.

The lead is not gated by Match, so the existing wake sweep reaches it. The turn has three outcomes:

- **It replies** with `match_advice` carrying `follow_up_id` and `reply` text, and no option. Under the follow-up context check, the follow-up ends with `reply`, and an operator-only question opens with the reply on it (PM-1), routed through `routeQuestion`.
- **It asks** with `ask` carrying `follow_up_id`. Under the follow-up context check, the question asked, or the existing one `ask` returns, is recorded as `asked_question_id`. The follow-up stays open, the lot stays held, and the popover says Examine asked the operator.
- **It corrects the lot** with its existing tools (`propose`, `regroup`, `propose_lot`), under their own pins. A correction is not a follow-up action and carries no follow-up ID. A correction that changes the lot's identity or splits it requests a search or retires the lot, which ends the follow-up.

**Ending a follow-up.** Every path that ends it does so in its own transaction, under the lot's Match lock:

- Any `requestSearch` on the lot ends it with `search`, because the generation advances before the search settles. This covers Check again, identity changes, corrections and newer searches.
- `reopenMatch` on a held lot ends it with `reopened` before opening its question.
- A split or retirement of the lot ends it with `retired`.
- A reply ends it with `reply`.
- The lead's lineage being superseded or reaching a terminal state ends it with `owner_gone`. The lot stays held with Check again.

**A linked ask after the end.** When a follow-up ends, its `asked_question_id` stays on the ended row as history. The question stays an ordinary agent question: it is non-blocking, and its answer goes to the lineage as an ordinary `answer` item that no longer touches the lot's Match. A late reply or ask naming the ended follow-up is refused.

**Projection.** `matchWork` counts a `held` lot with an open follow-up as held for the follow-up of its owner stage, not as waiting on the operator's choice. While its `asked_question_id` is open, the lot counts as waiting on the operator.

**Rejected for now: routing Research-owned Something else (PM-5).** A held lot is never runnable, and group delivery skips non-runnable members. Reaching Research would need a Match gate exception, a per-turn restricted tool set (tool lists are sealed today) and protection so that normal Research and Images work isn't released.

**Rejected: a follow-up pin on the correction tools.** Every correction that matters to Match requests a search or retires the lot, and either ends the follow-up. A pin would add nothing.

### Rollout needs a second stage tool profile

Tools are offered on the sealed schema version and stage. The claim refuses a sealed tool profile other than `expectedToolProfile`, and the native worker admits a session only when its tools equal `sessionToolNames(manifest)`. Bumping `native-session-stage-tools/1` in place would make every existing `/7` session fail its claim.

- New `/7` inputs seal `native-session-stage-tools/2`. The `/7` manifest decoder (`contracts/src/stage-input.ts`) accepts `/1` or `/2`. `expectedToolProfile` and the claim guard `sealedToolProfile` accept the sealed one if it is either.
- One function of the sealed manifest, `stageToolSet(manifest)`, lists a `/7` session's intake tools. A `/2` Examine lead's list adds `match_advice`. `sessionToolNames` and the tool server's offering both read it, so admission and offering can't disagree.
- `match_question` and `match_follow_up` items are sent only to a lead sealed with `/2`. A Start fresh lead reseals as `/2`.
- Guidance for the tool and items lives in the tool description and the item text, not the profile instructions, so sealed instruction digests are unaffected.
- The inbox kind constraint is recreated with each new kind, as migration `0030` did, and `SessionInboxItem` gains the kinds. System items keep having no actor.

## State, authority and failure behavior

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `processing_match_advice` (question_id, outcome revision, identity revision, option or null, reasons, evidence refs, follow_up_id or null, reply or null, lineage, inbox item, at) | An agent's latest advice on a question, or its reply to a follow-up | `match_advice` | Replaced by newer advice from the lineage on the same question; kept as history when the question closes | Match read ("Examine suggests", under "When advice shows"), the drawer, Needs you | Names an option of the question at its pins, or carries only a reply to an open follow-up |
| `processing_match_answer` (unchanged, immutable) | An answer to a question | The answer core | Never | Outcome, Confirm, `provisionalRefusals` | `actor_id` is an operator: the operator who answered, or the batch's configured operator for a provisional answer |
| `processing_match_provisional` (question_id, lineage, attempt, advice, at), immutable | The answer was recorded by an agent | `match_advice` with `answer: true`, when (a)–(c) hold, in the answer's transaction | Never | `provisionalRefusals`, the Review › Ready notice, Processing › Match | Only add stock or fill what's missing; never on an `operator_only` question |
| `processing_match_confirmation` (question_id, outcome revision, operator, at), immutable | The operator confirmed a provisional answer | Confirm or Confirm all | Never; Change makes a new active answer | `provisionalRefusals`, the notice | References a provisional row; its outcome revision was the lot's when inserted |
| `processing_match_question.operator_only` | Only the operator may answer | Insert, by `reopenMatch` or a reply reopen | Never | Provisional check, `match_question` item | False for questions a search or amendment opens |
| Active answer (derived) | The lot's current answer | Derived: the answer of `outcome(row.outcome_revision).question_id` | — | Confirm, `provisionalRefusals`, the notice | No other answer row counts |
| `processing_match_follow_up` (id, lot_id, question_id, owner_stage, owner_lineage_id, search_generation, identity_revision, inbox_item_id, asked_question_id, state `open`/`replied`/`ended`, end_reason `reply`/`search`/`reopened`/`retired`/`owner_gone`, ended_at) | A Something else waiting on the lead | Something else's held branch, with an eligible lead | Ended by a reply, `requestSearch`, `reopenMatch`, a split or retirement, or the lineage going | Follow-up context check, `matchWork`, popover, Processing › Match | At most one open per lot; `owner_stage` is `examine` |
| `processing_match_follow_up.asked_question_id` | The question the lead asked for this follow-up | `ask` with `follow_up_id`, under the context check | Never; kept as history when the follow-up ends | `matchWork`, popover | Set only while the follow-up is open |
| `processing_match.follow_up_id` | The lot's open follow-up | Created with the follow-up | Every path that ends it | Follow-up context check, `matchWork` | Set only on a `held` lot, and names an `open` row for that lot |
| Candidate level facts and uncoded stock fact | The Part's manufacturer and supplier Part facts, and `none`/`some(digest)`/`unknown` uncoded stock with a display sample | Search | A newer search | Question, provisional check, `nextStep` (covered fingerprint) | Never derived from a page not proved complete |
| `MatchOutcome.levels` | The target's manufacturer and supplier Part facts | `recordOutcome` for a candidate-backed decision | A newer outcome | Preparation tree, pass 3, apply effects, Processing › Match | `existing` with a pk read in the deciding search, `create`, `n/a` or `ambiguous`; never `unknown`; absent on other outcomes |
| `bench-effects-plan/4` level bindings | The frozen creates and references for levels | Preparation | Never (immutable plan) | Executor preconditions, dispatch, receipts, recovery | Every reference resolves to an existing pk or a create in the same plan; no supplier key has two manufacturer references |
| Sealed `tool_profile_version` | `native-session-stage-tools/1` or `/2` | Input sealing | Never; Start fresh seals anew | Claim, `stageToolSet`, item routing | `/7` claims accept both; only `/2` gets the tool and items |
| Inbox items `match_question` (question_id, pins, operator_only) and `match_follow_up` (follow_up_id, text) | Telling the lead of a question or a Something else | `routeQuestion`; Something else | Read by the lead | Lead turn, advice and follow-up checks | Sent only to an eligible `/2` lead |

**Authority.**

- Advice, provisional answers, replies and follow-up asks run with the session's tool authority, under the batch's Processing grant.
- Confirm runs with the authenticated operator's Review grant.
- No agent path writes to InvenTree.

**Failure.**

- Refused advice returns a tool error naming the reason.
- When a woken agent never replies, the follow-up stays open and Check again recovers.
- Stale reruns after Change use the existing path.
- A lost response from a level create is recovered through its create-intent attribution by key.

## Verification strategy

- **Fast tests:**
  - `match-rules` for the provisional conditions (a)–(c), the level facts and the uncoded stock fact;
  - `match-work` for the counts while a follow-up is open, and after the lead asks;
  - contract tests for the advice, outcome levels, `/4` plan bindings and inbox item shapes, and `/1`–`/3` plans still decoding.
- **PG tests:**
  - advice recorded and replaced; hidden while a search is pending, shown again after an equivalent search keeps the question, and refused and hidden after a replacing search; refused for a foreign lineage or evidence; `match_question` items for a Change question, marked operator-only;
  - a provisional answer settling the lot and applying its modes in one transaction, each ordering in the transitions table, and an eligibility refusal committing advice only;
  - Confirm writing a confirmation row, the live notice clearing, approval refused until confirmed and then allowed, and preparation succeeding with unconfirmed answers;
  - uncoded stock after the first page making the fact `unknown`, and a changed level asking the question again;
  - apply under a `/4` plan: two lots sharing one supplier create, a `level_conflict`, an `existing` reference gone before dispatch, and a lost create response recovered (fake InvenTree);
  - a follow-up's three outcomes, and Check again landing between delivery and each of reply, ask and a correction; Change on a held lot ending the follow-up; a late answer to a linked ask after the end;
  - one test with two `/7` batches that runs native admission through both the Claude and Codex adapters: a lead sealed with tools `/1` (no tool, no items, operator-only, Something else held as today) and a lead sealed with `/2`, plus a Start fresh lead that reseals as `/2`.
- **Sequence tests:** seeded random sequences, with Review events injected between the advice tool's read and its write, checking the state table's invariants after every step:
  - task 7 over search settle (new, equivalent and replacing), advise, provisional answer, operator answer, Change, Confirm and Confirm all;
  - task 7b extending it with Something else, follow-up, reply, ask, Check again, Change on a held lot and split.
- **Frontend:** the "Examine suggests" option in both states, the provisional card, Review › Ready's live confirm notice, the level rows and uncoded stock, and the follow-up wording.
- **Live check:** one VM run on `bench-agent-m1-local` covering advice, a provisional answer and a Something else follow-up (ask Mitch first).

## Migration, rollout and recovery

- **Migrations.** Each PR that adds storage adds its own migration, numbered from the next free number when it is cut (`0069` is free today). New tables are append-only where they hold authority; new columns are written at insert. Existing rows need no backfill, and rollback leaves new rows unread.
  - PR-A: `processing_match_advice`, the inbox kind constraint with `match_question`, and `processing_match_question.operator_only` (default false), which `routeQuestion` reads.
  - PR-B: none if `levels` is an optional outcome field; otherwise the outcome contract moves to `/2`. The `/4` effects plan is a contract version, not a migration.
  - PR-C: `processing_match_provisional` and `processing_match_confirmation`, both immutable.
  - PR-D: `processing_match_follow_up`, `processing_match.follow_up_id`, and the inbox kind constraint with `match_follow_up`.
- **Rollout.** PR-A ships `native-session-stage-tools/2`. Sessions sealed before it keep `/1`: they never see the tool or items, their questions stay operator-only, and their Something else is held as today.
- **Apply.** The new effects are additive. Earlier preparations use plans `/1`–`/3` and have no `levels`, so they plan as today.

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
- **PM-7 — Provisional New Part.**
  - **Recommended:** defer. Examine may advise New Part but not answer it. The stored candidate facts record positive matches only, the candidate list is capped, and some question kinds offer New Part with no candidates, so "every candidate differs" can't be established.
  - **Alternative:** add explicit mismatch facts (each candidate's MPN, manufacturer and value as read), a complete uncapped candidate read for eligibility, and a rule that a competing lot or import-reference hit refuses.
- **PM-8 — Levels for operator-chosen Parts and clear outcomes.**
  - **Recommended:** defer. Only a decision on a candidate the question showed settles levels. A Part the operator chose by pk, and a clear verdict on an earlier run's Part, plan as today, with no creates under the existing Part.
  - **Alternative:** add level reads to the chosen-Part path and preparation-time level reads for a clear verdict's resolved Part, and amend BI-022's "Choosing an existing Part" requirement, whose pass 3 does no list reads today.

**Deferred limits.** PM-3, PM-5, PM-6, PM-7 and PM-8, if deferred, each become a follow-up item in the functionality index that owns the limit. The plan PR's body lists them.

**Risks.**

- The PR-G2b helpers may change before they merge. PR-A starts from them as merged and updates this design if their contract moved.
- The `header-workflow-status` delta is written as an added requirement because the stage-row requirement it refines is changed by BI-022's unmerged PR-G2b. Once PR-G2b merges, PR-D turns it into a modified block copied from that text.
- Unverified until implementation: whether `fail()` can carry the lot list, whether strict outcome decoding accepts an optional `levels`, whether the database constrains the question kind, and whether InvenTree's supplier SKU uniqueness conflicts with the shared-create preconditions. Each is checked in the task that relies on it.
