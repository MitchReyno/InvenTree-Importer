# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Questions and answers.** Match owns its questions and answers in `processing_match_question` and `processing_match_answer`, and its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. Answers are keyed by question and immutable: a trigger refuses updates, and `actor_id` must name an operator (migration `0050`). A reopened lot keeps its old answer rows as history.
- **Holds and staleness.** `reconcileOutcomeStages` and the proposal pins make work stale when the outcome moves.
- **Answer core.** `applyAnswers` (`processing/match/answers.ts`) checks answerability, then takes `lockCaptureForOperatorCommand`, which returns an `OperatorCommandScope` (`capture/capture.service.ts`) whose mutation methods (`setLotPart`, `addPart`, `setPartChoice`, `retainObservation`, `commit`) `bindTarget` uses to rebind the lot. A write tool instead gets a `LockedCapture` snapshot from `lockCaptureForInputSettlement`, with no mutation methods (`withSession` in `agents/tools/handlers.ts`).
- **Grants.** The Examine lead writes as the agent writer role (`grantAgentWriter`, `processing/grants.ts`), which may insert Match questions and update Match rows but not insert answer or outcome rows; the API role inserts those. Its capture writes are limited to draft columns (`grantCaptureAgentWrites`, `capture/grants.ts`), and the `intake_agent_writer_marker` role lets database guards recognise it.
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval. Approval takes the Capture lock, then calls `requireMatchValidations`, which takes each lot's Match lock (`review/approve-preparation.service.ts`). Preparations are immutable.
- **From `bi-048-match-with-examine`.** The `match_advice` tool and its checks, `questionAnswerableNow`, `routeQuestion`, `processing_match_question.operator_only` and tools `/2` (its design, "Advice is a tool call the app checks, not an answer", "Examine learns of its questions through one routing helper" and "Rollout needs a second stage tool profile").
- **From `bi-049-match-outcome-levels`.** The candidate level facts and uncoded stock fact (its design, "Levels and uncoded stock are read completely").

Complexity is high. The change adds an agent write path to Match decisions and a new approval gate.

## Goals and constraints

- **Inputs, never outputs.** Provisional answers are inputs to Match, never a substitute for its checks. The proposal's scope items 1–2 map to the requirements in `specs/processing-match`, `specs/approval-preparation` and `specs/header-workflow-status`.
- **Nothing unconfirmed reaches InvenTree.** A provisional answer never reaches InvenTree without the operator's confirmation, and an override re-runs pinned work through the existing staleness path.
- **One rule, one place (BI-022 D9).** Whether a lot is settled stays in `matchSettled`. Whether a question can still be answered stays in `bi-048-match-with-examine`'s `questionAnswerableNow`, now shared by answers, advice and provisional answers.
- **Authority records stay immutable.** Answers, preparations and confirmations are append-only.
- **Earlier sessions are untouched.** A provisional answer needs a lead sealed with `native-session-stage-tools/2`.

## Decisions and alternatives

### A provisional answer is a decided answer the agent recorded

`match_advice` may carry `answer: true`. The app then records the suggested option through the same decision logic as the operator's answer, but only when every condition below holds:

- **(a) Option.** The option is add stock to the one exact candidate, or add stock and fill what's missing on it. New Part is never provisional (PM-7).
- **(b) The app's own checks agree.**
  - The question has exactly one candidate, and it is a Part.
  - Its match is exact on MPN with the manufacturer.
  - The lot has a batch code, and no stock item of that Part carries it: Match's lookup of that code within the Part (`processing/match/search.ts`, read in full with `everyRow`) completed and returned zero rows. A lot with no batch code, or a lookup that wasn't read, failed or wasn't proved complete, refuses; only a complete lookup with zero rows counts as no stock with the code.
  - The Part's uncoded stock fact is `none` (see `bi-049-match-outcome-levels`' "Levels and uncoded stock are read completely").
  - Neither the manufacturer nor the supplier level is `ambiguous`, `unresolved` or `unknown` (`unresolved`: the lot's keys don't settle one company and code; see `bi-049-match-outcome-levels`' "Which company and code a level settles").
  - There is no import-reference hit and no competing lot.
- **(c) Not the operator's.** The question is not `operator_only`, and it is still open.

**One decision core, two narrow entries.** Moving locks is not enough: rebinding needs Capture mutation methods that the write tool doesn't hold, and the agent writer may not insert answer or outcome rows. So the answer path is split by responsibility:

- **Shared decision logic.** `plan`, the answerability check (`questionAnswerableNow`), the binding decision (which Part subject the lot moves to, reused or added, and which observation it keeps; today inside `bindTarget`) and the answer and outcome rows (`recordAnswer`, `settleAnswer`) become functions of explicit inputs. They take a binding port, not a scope type.
- **The operator's entry** stays `applyAnswers`: `lockCaptureForOperatorCommand`, then the shared logic with the `OperatorCommandScope` as its port. Its behaviour is unchanged.
- **The provisional entry** is `provisionalBindAndSettle`, called only by `match_advice` with `answer: true`, inside the tool's transaction. Its port is a `ProvisionalBindPort` built from the tool wrapper's locked Capture, with only what an add-stock decision needs: relink this one lot to the batch's Part subject for the decided InvenTree Part (reused, or added with Match's read as its observation), and commit one `match_provisional_decision` command. It has no quantity, location, context or other-lot method, and it is never an `OperatorCommandScope`.

**Transaction.** The whole call is one transaction in the write-tool lock order: Capture (the tool wrapper's lock), then job, attempt and session, then the lot's Match lock. Under those locks the app re-runs every advice check and conditions (a)–(c), records the advice, and only then calls `provisionalBindAndSettle`, which rebinds and settles. No lock is taken out of order or released between the checks and the write.

**Grants.** `grantAgentWriter` (`processing/grants.ts`) gains exactly what the provisional entry writes:

- `INSERT` on `processing_match_answer`, `processing_match_outcome` and `processing_match_provisional`;
- the Capture columns the bind writes that `grantCaptureAgentWrites` lacks, listed from `bindTarget` in task 1 (such as the Part subject's choice), and nothing else.

A database guard keeps the grant narrow. It checks the decision the row authorises, not only the advice: the answer's decision and Part live in the answer row's own `answer_bytes` (`recordAnswer`, `processing/match/answers.ts`), separate from the advice, so a guard on the advice alone would let a valid add-stock advice row stand beside a different answer, New Part included. The provisional row therefore records the decision it authorises, `decision` (`add_stock` or `fill_gaps`) and `part_pk`. The guard has two parts, because the answer path closes the question in the same transaction (`settleAnswer` inserts the answer and then calls `closeQuestion`), so a check of the question's state at commit would see it closed and refuse a valid answer:

- **At insertion.** `provisionalBindAndSettle` inserts the `processing_match_provisional` row first, before `recordAnswer` and `closeQuestion`, while it holds the Capture, session and Match locks. A row-level trigger that runs at once (not deferred) refuses that row unless its question is open and not `operator_only`, the advice it names chose the option for its `decision` (add stock or fill what's missing), and its `part_pk` is the question's one Part candidate, read from the stored `question_bytes`.
- **At commit.** A deferred constraint trigger checks the pairing and the decision. An answer row inserted by a role in `intake_agent_writer_marker` needs a `processing_match_provisional` row for the same question, and a provisional row needs an answer row for its question, both in the same transaction. The answer's decoded `answer_bytes` must carry the provisional row's `decision` and `part_pk`, with no `text`, and the `processing_match_outcome` row written for that question in the transaction must have the same `target_part_pk`. It reads no question state.
- **Outcome rows too** (plan review round 4, finding 6). The outcome drives the stages through its own `basis.decision` and modes in `outcome_bytes` (`recordOutcome`, `processing/match/settle.ts`; `settleAnswer`, `answers.ts`), so a guard on `target_part_pk` alone lets a paired outcome disagree with its answer. An outcome row inserted by the agent writer needs a provisional row in the same transaction, and its lot, question, revision, decoded decision, target Part and modes must agree with that provisional authority, the modes being those the decision permits. Task 1 decides how the guard derives the permitted modes and records it in `notes.md`.

Both trigger functions are `SECURITY DEFINER` with `search_path=pg_catalog` and schema-qualified names, as `require_session_instruction_binding` is (migration `0030`), so they can read `question_bytes`, `answer_bytes` and the outcome row without granting the agent writer `SELECT` on them. The bytes are canonical JSON (`canonicalRecord`), so the triggers decode them with `convert_from(…, 'UTF8')::jsonb`.

So the agent writer still can't write an ordinary operator answer or an unpaired outcome, can't pair a valid advice with a different decision, Part or modes, and a valid provisional answer commits.

- **Rejected: handing the tool an `OperatorCommandScope`.** It would give the agent every operator Capture command, including quantity, location and other lots.
- **Rejected: a `SECURITY DEFINER` function that records the whole decision.** The outcome bytes and stage modes are built in TypeScript, so the function would either trust them unchecked or duplicate the decision logic in SQL.

If (a)–(c) refuse, the advice is still committed and the result names the refusal; the question stays open for the operator. Any other refusal commits nothing.

**Provenance.** The answer row is inserted as any answer is, with `actor_id` the batch's configured operator, on whose grant the session runs. In the same transaction, an immutable `processing_match_provisional` row keyed by the question records the agent's lineage, attempt and advice, and the decision and Part it authorised. An answer is provisional exactly when that row exists.

The lot settles as for any decision: `decided`, waits cleared, and an outcome written with the decision's modes. Those modes apply at once, so add stock skips Research and starts Images.

- **Already imported** is never provisional (board A's ✕ rows).
- **The two helpers.** `matchSettled` stays `clear || decided`, since a provisional answer is decided. `matchOwningStage` is unchanged.
- **Rejected: a separate `provisional` lot state.** Every hold, count and gate would need it too, which is the rework BI-022 D9 avoids.
- **Rejected: a separate decision path for agent answers.** Two paths would drift on answerability and binding; the two entries share the decision logic and differ only in their locks and Capture port.
- **Rejected: provenance columns updated on the answer row.** The row is immutable by design.

### One transition contract for answers, Change and Confirm

**Lock order.** Every path takes locks in one order:

1. the Capture lock;
2. for an agent call, the job, attempt and session rows;
3. each lot's Match lock, in lot-ID order;
4. the question, answer, provisional and confirmation rows.

The operator's answer, Change and a follow-up reply (once `bi-051-match-something-else-follow-ups` adds it) take Capture because they can rebind. Confirm and Confirm all take Capture with `lockedCapture`, as approval does, then the Match locks in lot-ID order.

**The active answer.** Old answer rows are history. The active answer is the answer whose question is `processing_match_outcome.question_id` at the row's current `outcome_revision`. Nothing else counts as the lot's answer.

**Pins.**

- Confirm pins `(lot_id, question_id, outcome_revision)` as Review › Ready showed them. Under the locks it requires that the row is `decided`, its outcome revision equals the pin, the outcome at that revision names the pinned question, and that question's answer is provisional and unconfirmed. Otherwise it refuses with `match_provisional_changed`.
- Confirm all is all-or-nothing and names every lot that changed.
- Change is `reopenMatch`. It opens a new question and bumps the outcome revision, so any older Confirm pin goes stale.

**Operator-only questions.** `bi-048-match-with-examine` writes `processing_match_question.operator_only` at insert (its design, "Operator-only questions"). An agent `answer: true` on an operator-only question is refused with `operator_only`; advice is still allowed.

**Orderings.**

| First                       | Second                             | Result                                                                                                                              |
| --------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Operator answers            | Agent answers provisionally        | The agent's call fails `questionAnswerableNow`: the question is closed.                                                             |
| Agent answers provisionally | Operator answers the same question | The operator's answer is refused as stale. The drawer keeps the operator's selection and shows the provisional answer, with Change. |
| Operator answers            | Agent advises                      | Refused: the question is closed.                                                                                                    |
| Confirm                     | Change                             | The confirmation stays with the historical answer. The new question is open, and the preparation's outcome pin is stale.            |
| Change                      | Confirm (stale)                    | Refused on the outcome revision.                                                                                                    |
| Change                      | Agent answers the new question     | Refused: the question is operator-only.                                                                                             |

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

| Field                                                                                                    | Meaning                                                             | Set by                                                                                                              | Cleared by                              | Read by                                                                                  | Invariant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing_match_answer` (unchanged, immutable)                                                         | An answer to a question                                             | The shared decision logic, from `applyAnswers` or `provisionalBindAndSettle`                                        | Never                                   | Outcome, Confirm, `provisionalRefusals`                                                  | `actor_id` is an operator: the operator who answered, or the batch's configured operator for a provisional answer                                                                                                                                                                                                                                                                                                                                                                                                       |
| `processing_match_provisional` (question_id, lineage, attempt, advice, decision, part_pk, at), immutable | The answer was recorded by an agent, and the decision it authorised | `provisionalBindAndSettle`, from `match_advice` with `answer: true`, when (a)–(c) hold, in the answer's transaction | Never                                   | `provisionalRefusals`, the Review › Ready notice, Processing › Match, the database guard | Only add stock or fill what's missing, on the question's one Part candidate, matching its advice's option; never on an `operator_only` or closed question, checked when the row is inserted, before the answer closes the question; every answer and outcome the agent writer inserts has one, every provisional row has its answer, and the answer's decision and Part, and the outcome's lot, question, revision, decision, target Part and permitted modes, agree with the row's, checked at commit (database guard) |
| `processing_match_confirmation` (question_id, outcome revision, operator, at), immutable                 | The operator confirmed a provisional answer                         | Confirm or Confirm all                                                                                              | Never; Change makes a new active answer | `provisionalRefusals`, the notice                                                        | References a provisional row; its outcome revision was the lot's when inserted                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Active answer (derived)                                                                                  | The lot's current answer                                            | Derived: the answer of `outcome(row.outcome_revision).question_id`                                                  | —                                       | Confirm, `provisionalRefusals`, the notice                                               | No other answer row counts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

This change also reads `bi-048-match-with-examine`'s `operator_only` and `bi-049-match-outcome-levels`' level and uncoded stock facts; their state tables own those rows.

**Authority.**

- Provisional answers run with the session's tool authority, as the agent writer role, whose grant gains only the provisional entry's inserts and columns, under the database guard above.
- Confirm runs with the authenticated operator's Review grant.
- No agent path writes to InvenTree.

**Failure.**

- A provisional answer refused on (a)–(c) keeps the advice and returns the refusal; any other refusal commits nothing.
- Stale reruns after Change use the existing path.

## Verification strategy

- **Fast tests:** `processing/match` unit tests for the provisional conditions (a)–(c), including a level `unresolved` (a name-only maker, or competing part numbers) refusing eligibility.
- **PG tests:**
  - a provisional answer that rebinds the lot to the decided Part, settling it and applying its modes in one transaction, run as the agent writer role provisioned by `grantAgentWriter` (production-equivalent roles, not the test superuser);
  - the provisional answer's transaction asserted to **commit** as that role, with its answer, provisional and outcome rows read back afterwards, not only its statements succeeding, since the pairing check runs at commit;
  - the same role refused a direct answer insert with no provisional row (at commit), a provisional row with no answer (at commit), and a provisional row on an `operator_only` or closed question, for New Part, or with a Part that isn't the question's candidate (at insertion), by the database guard;
  - the same role, with a valid provisional row and add-stock advice, refused at commit when its answer row says New Part, or add stock to another Part, or when the outcome's target Part differs: the transaction rolls back and no answer, outcome or provisional row remains;
  - the same role refused at commit for an outcome row with no provisional row, and for a paired outcome whose modes differ from those its decision permits (round 4, finding 6);
  - each ordering in the transitions table, and an eligibility refusal committing advice only;
  - Confirm writing a confirmation row, the live notice clearing, approval refused until confirmed and then allowed, and preparation succeeding with unconfirmed answers.
- **Sequence tests:** task 3 extends `bi-048-match-with-examine`'s base generator (its task 4) with provisional answers, Confirm and Confirm all. The generator models the lead's turn as separate tool calls (read the inbox, read the question with `read_match_question` or read evidence, then `match_advice` with or without `answer: true`) and injects Review events in the gaps between them: edits, Undo, removal, Check again (new, equivalent and replacing), Change, operator answers and stale retries of an earlier call. It checks the state table's invariants after every step. The transaction-level scenario tests above stay.
- **Frontend:** the provisional card, and Review › Ready's live confirm notice.
- **Live check:** one VM run on `bench-agent-m1-local` covering a provisional answer and its confirmation (ask Mitch first).

## Migration, rollout and recovery

- **Migrations.** PR-A adds `processing_match_provisional` and `processing_match_confirmation`, both immutable, in one migration numbered from the next free number when it is cut (`0069` is free today). Existing rows need no backfill, and rollback leaves new rows unread.
- **Rollout.** Provisional answers need a lead sealed with tools `/2`, which `bi-048-match-with-examine` ships (its design, "Rollout needs a second stage tool profile"). Leads sealed with `/1` never answer provisionally.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-4 — Provisional answers on by default.**
  - **Recommended:** on for every `/7` batch whose Examine lead was sealed with `native-session-stage-tools/2`. Leads sealed earlier get no advice or provisional answers, and their Something else is held as today.
  - **Alternative:** a per-profile setting, off by default.
- **PM-7 — Provisional New Part.**
  - **Recommended:** defer. Examine may advise New Part but not answer it. The stored candidate facts record positive matches only, the candidate list is capped, and some question kinds offer New Part with no candidates, so "every candidate differs" can't be established.
  - **Alternative:** add explicit mismatch facts (each candidate's MPN, manufacturer and value as read), a complete uncapped candidate read for eligibility, and a rule that a competing lot or import-reference hit refuses.

**Deferred limits.** PM-7, if deferred, becomes a follow-up OpenSpec brief that owns the limit. The plan PR's body lists it.

**Risks.**

- The `header-workflow-status` delta is an added requirement because BI-022 holds a pending modification of "Stage rows in workflow details" until its sync. This change's requirement and `bi-051-match-something-else-follow-ups`' stay added and distinct, so no two changes modify that block.
- Unverified until implementation: whether `fail()` can carry the lot list. It is checked in task 2.
