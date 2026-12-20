# Design assessment

## Context and grounding

[proposal.md](proposal.md) lists the evidence. In short: every agent value has a level and sources since BI-070, but nothing reads them; questions exist only as the agent's own `ask` calls; only Match holds stages; and Review shows every value as proposed until confirmed, while preparation reads capture's rows, not the records projection.

Complexity: high. The rule itself is small; its readers are not. It decides what Research and Images may claim, what Review fills and blocks on, what preparation plans and what the interface shows, and it changes with settings and answers. The plan keeps the rule in one function and makes every reader call it (D1), so no reader stores an outcome.

## Goals and constraints

- The outcomes and holds in the proposal, with the decisions DF-1 to DF-7 Mitch made on 2026-12-20.
- One rule, worked out from current facts each time it is read; only questions, answers and the operator's edits are stored.
- No agent write sets a value the operator must give ("Agent-attributed lot writes stay within draft authority"). Accepting a value is the app's rule, applied when Review reads and when preparation plans, not an agent write.
- Questions open where the field is, before Match starts on the lot, and Examine keeps working without waiting for answers.

## Decisions and alternatives

### D1. One outcome rule, in `contracts`, never stored

`valueOutcome` is a pure function in `contracts`. It takes a value's field, its level or "could not determine", its sources summary (count and conflict, from BI-070's `sourcesSummary`), whether the operator has given the field, whether its field question is answered, and the settings. It returns the outcome and what the value holds:

| Value                                                                                | Level  | Sources                     | Outcome                                    |
| ------------------------------------------------------------------------------------ | ------ | --------------------------- | ------------------------------------------ |
| Operator's own, an answer, or for MPN and manufacturer the operator's Match decision | None   | Operator                    | Accepted                                   |
| Given                                                                                | High   | Some, no conflict           | Accepted                                   |
| Given                                                                                | High   | None, on an important field | Provisional                                |
| Given                                                                                | High   | None, not important         | Accepted                                   |
| Given                                                                                | Medium | Any                         | Provisional                                |
| Given                                                                                | Any    | Conflict                    | Provisional at least, with the warning     |
| Given, Examine field                                                                 | Low    | Any                         | Asked; provisional or holding by setting   |
| Given, any other stage                                                               | Low    | Any                         | Provisional (DF-6)                         |
| Could not determine                                                                  | None   | None                        | Asked; holding when the field is important |

What a holding value holds:

| Field                                        | Holds Research and Images          | Holds approval |
| -------------------------------------------- | ---------------------------------- | -------------- |
| MPN, manufacturer (always important)         | Yes, except identify-mode Research | Yes            |
| Quantity (important by default)              | No                                 | Yes            |
| Packaging, date code, condition, NOS signals | No                                 | Yes            |

A field that is not important never holds; an undetermined one is still asked. Match's search is never held (DF-5): Match searches with the markings and candidates, and its own question can settle the identity first.

Every reader calls `valueOutcome`: the records projection, Processing's projection, Match's gate, Review's material and preparation. The frontend shows what the projections give and does not work outcomes out itself.

Rejected:

- **Storing an outcome on the value.** A setting change or an answer would then need a rewrite of every affected row, and a missed rewrite leaves a wrong outcome. The rule is cheap to rerun.
- **Working it out in the frontend too.** Two copies of the inputs would drift; the projections already carry the level and sources.

### D2. Which values the rule covers

Every agent value of a `/7` batch gets an outcome (DF-6). Only Examine's values can be asked or hold:

- **Identity.** Each field is selected as Review's merged identity selects it, through the same helper (`examineValue` in `contracts/src/records-proposed.ts`): the MPN is the first candidate that has an MPN; the manufacturer is `maker` when it has a name, otherwise the first candidate that has a manufacturer. The level and sources are those of the value selected. A field is undetermined when the identity says so (D4). After a Research amendment the merged value is used, so the rule, the gate and Review always read the same value.
- **Facts.** Quantity, packaging, date code, condition and NOS signals, each as recorded.
- **Research and Images.** Their values are accepted or provisional; a Low one is provisional, since they carry no question material yet.

Earlier pipelines (`/6` and before) keep today's behaviour: every value proposed until confirmed, and the quantity Accept step.

### D3. Two settings, read when the rule runs

`agent_settings` gains `low_confidence` (`provisional` or `holding`, default `provisional`, DF-1) and `important_fields` (any of `quantity`, `packaging`, `date_code`, `condition`, `nos_signals`; default `quantity`, DF-2). MPN and manufacturer are not in the list: they are always important. They save with the rest of Settings › Agents, under the page's revision and advisory lock.

The settings are read whenever the rule runs, not sealed into a session's input, because a changed setting should change outcomes at once. A setting therefore changes nothing a session was told; it changes what the app does with values.

Each operation reads the settings once and passes that value to every rule call it makes, so no two decisions in one operation see different settings. Preparation and approval read them with the existing row lock (`readAgentSettings` with `lock`, which locks the settings row in its own statement), so a save waits until they commit; a save that lands before approval's read makes approval's re-derived plan differ, and approval refuses the stale preparation (D9). Gate checks read once per check, as the claim already does.

Rejected: settings per batch (`capture_settings_intent`). Mitch asked for one operator setting per field, and a per-batch copy would need its own lifecycle.

### D4. Question material rides on the fact (DF-3)

Each field of `examine-facts/1`, a value or "could not determine", gains an optional `question`: a `prompt` (up to 500 characters), up to five `figures` in today's `QuestionFigure` shape, and `free_text` (whether a typed answer makes sense). `examine-identity/2` gains optional `undetermined` (`mpn`, `manufacturer`, each with `why`) and `questions` (`mpn`, `manufacturer`, each that material). The alternatives are the ones the fact already has; for the identity they are the other candidates.

Both kinds keep their versions: they only gain optional fields, which is BI-070's rule for a kind version (its design D5).

The publish check refuses, as correctable, naming each path:

- a Low or undetermined Examine field without question material (`question_material_required`);
- an identity that says the MPN or manufacturer is undetermined while a candidate gives one (`identity_undetermined_contradicted`).

Material on a field that is not doubtful is accepted and unused.

Rejected (from the brief's alternatives): `ask` naming one field. An agent could mark a field Low and never ask, so the app would need a fallback for every field, and the level and the question could disagree.

### D5. The app opens one question for each doubtful field

In the publish transaction, for each Examine field that is Low or undetermined, the app opens a question from the material, attributed to the publishing session and its tool call. It has one step, with the prompt, the figures and an `assumption` in the app's words ("Uses 50 until answered", or "Left blank until answered"). Its answer follows from how many values there are to choose from, within today's step contract (a choice has two to six options; `contracts/src/processing.ts:212-221`):

| Values to choose from                                                          | Step                                                                                                        |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Two to six: the agent's value ("Keep 50") when there is one, then alternatives | A choice, with `other` (a typed answer) when `free_text` is set or the field has no value                   |
| More than six (only an identity, with many candidates)                         | A choice of the first six, with `other`                                                                     |
| One or none                                                                    | A number step for quantity, a text step otherwise; the assumption names the agent's value when there is one |

An option's label is the value's display text, cut to the option's 80 characters. Its detail is the alternative's level and sources summary, and for an identity candidate its `reason` (fact alternatives carry no reason). A quantity's typed answer must be a whole number; any other is refused as invalid, as today's number steps are.

A lot has at most one open question for each field. When the lot's next identity or facts record is published:

- a field still doubtful with the same value and material keeps its question;
- a field still doubtful otherwise gets a new question that replaces the open one;
- a field no longer doubtful has its open question superseded.

An answered question is never reopened: the operator's answer takes precedence ("Human facts take precedence").

The operator can settle a field without answering. An operator's value for the field, from Review's Confirm or replace, a Capture edit of the quantity or the lot's stock fields, or an identity edit, supersedes the field's open question in the same transaction, so a later answer cannot overwrite it. So does the operator's answer to the lot's Match question for MPN and manufacturer: the decision settles the identity, with the chosen Part's MPN and manufacturer, or none for a new Part on what is known, and the fields count as the operator's (D1).

A later stage can settle an identity field too. When Research's identity amendment gives the MPN or manufacturer and the field's outcome becomes accepted, its publish supersedes the open field question in the same transaction, so a question does not outlive the doubt it was about.

Today's dedupe applies across both kinds of question: an `ask` by the session about the same lot and an overlapping coarse field (MPN and manufacturer are `identity`, quantity is `quantity`) is refused while the field question is open, unless it brings new evidence or a conflict.

The question table allows one question per tool-call message (`message_id` is unique). The migration adds `subject_id` and `field` columns, replaces that constraint with a unique index on (`message_id`, `coalesce(field, '')`), so an agent's own `ask` keeps one question per message, and adds a unique index on (`batch_id`, `subject_id`, `field`) for open field questions.

Rejected: one question for each record, with a step for each field. A step cannot be answered or replaced alone, and the facts record has five fields against the four-step limit.

### D6. An answer becomes the accepted value

An answer to a field question sends the same capture edit Review's Confirm sends for that field, attributed to the operator:

- quantity: the lot's quantity;
- packaging, date code, condition and NOS signals: the lot's stock fields;
- MPN and manufacturer: the operator's identity edit, which advances the lot's identity revision and requests Match's search again, as confirming a different MPN does today ("Agent values are proposed until confirmed", scenario "Confirming a different MPN").

"Keep 50" sends the agent's value as the operator's. The answer is stored and delivered to the session as an `answer` item, as today. The field then has an operator value, so its outcome is Accepted with the operator as its source (D1).

### D7. The operator's quantity no longer makes the facts stale

An operator's quantity edit, or an answer that sets the quantity, takes precedence over the facts' quantity and leaves the facts record current. An open question about the quantity no longer makes the facts provisional. The facts keep relying on `quantity`, so the contract is unchanged; `fieldsSuperseded` and the provisional check skip a facts record for the quantity field.

This removes the limit BI-070 left here: correcting the quantity no longer drops the lot's packaging, date code, condition and NOS signals.

What is left, owned by `notify-sessions-of-overrides`: the lead is no longer told by a stale notice that the operator changed the quantity. A field question's answer still reaches it as an `answer` item.

### D8. Holds

- **Research and Images.** `matchGate` gains one more reason to hold a lot's stage: its current identity has an MPN or manufacturer whose outcome holds stages. Identify-mode Research is not held (DF-10): it is how the pipeline identifies a lot with no strong key, and if its amendment gives the field at High with sources, the field question is superseded (D5) and the hold clears. When Match's search after an identify-mode amendment settles with no candidates, full mode continues only once no identity field holds stages; otherwise it waits for the answer (the modified "Identify then continue"). An operator's answer to Match's question settles the identity fields (D5), so "Unresolved identification" never leaves a lot held after the operator has decided. Every reader of the gate already holds on any reason it gives: the claim, the start of a turn, just before a turn is sent, publishing, Start, Start fresh and replacement. The gate reads the settings itself, through the reads those callers already make. When the hold clears (an answer, a newer identity), the lot is claimable at the next sweep, as when Match settles.
- **Match.** Never held by a field (DF-5). An identity answer requests its search again (D6).
- **Approval.** Review's material gains two blocking issues for `/7` lots:

  - `field_question_open`: a field whose outcome holds approval is unanswered ("Answer the question about this lot's quantity before approving it.");
  - `value_unconfirmed`: a provisional value on the lot's selected records ("Confirm or replace the lot's 2 unconfirmed values before approving them."), listing the fields.

  For `/7` lots these replace `quantity_required`: an accepted estimate needs no Accept, and a provisional one is caught by `value_unconfirmed`. A lot with no accepted or operator quantity still raises `quantity_required`, whatever the importance setting, since a stock item needs one.

### D9. Accepted values reach the record and the plan

- **Records projection.** An accepted agent value fills its field, shown with the agent's level and sources. A provisional one fills it marked unconfirmed, with a Confirm action. An asked or holding one does not fill it: the value shows muted, with the question or hold line under its row.
- **Preparation.** `materializeWithMedia` takes the lot's accepted agent values from the same rule, over the lot's current outputs, capture and the settings, and records each in the plan with its stage and proposal as the value's source. Operator values come from capture as today. Because approval blocks on any provisional or held value, the plan holds only accepted and operator values.
- **Approval** re-derives the plan under its lock, as today, and refuses a preparation whose plan changed: a newer output, an answer or a changed setting each produce a different plan.

Rejected: writing accepted values to capture as edits by the app. An outcome would then be stored, and a later setting or output would need to undo the write.

### D10. The display

As Mitch chose on 2026-12-19 (the brief's "Decided"):

- **The chip** is unchanged: confidence and sources only.
- **A provisional value** is italic with a dashed underline and a CSS trailing `?`, and a full row adds "Unconfirmed" after it.
- **A held value** is muted, without the underline.
- **An asked or holding field** gets a tinted line under its row with an icon, a label ("Question", "Holds Research and Images", "Holds approval"), the question on one line and an Answer button that opens the question in place. A compact table shows it as a sub-row with an "Answer ›" pill, reusing the parameter table's conflict sub-rows.
- **The reason** for a provisional value is read in the chip's popover, beside the confidence reason: the agent's `why`, or the app's wording ("High, but no sources for an important field").

Processing › Examine's field list uses the same pieces. Its "Provisional" label, which today means "a question about the record is open", becomes "Question open", so "provisional" has one meaning.

The colours (DF-9) and the drawings still needed (DF-8) are approved in task 7 before the interface PR.

### D11. The Examine pack teaches the material

Examine's pack and guide rows for `shared-vm-agent/4` are replaced in place by a migration, as BI-070 did (its CS-1): give question material for every Low or undetermined field, write the prompt for the operator, add figures that show what is doubtful, and keep working without waiting for answers. The pinned digests in `stage-policy.service.ts` move with them. Research's and Images' packs are unchanged.

## State, authority and failure behavior

| Field                                                                     | Meaning                                         | Set by                                                                                                                                                                                                 | Cleared by                               | Read by                                                                                    | Invariant                                                                                                                                                                                         |
| ------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_settings.low_confidence`                                           | What an Examine Low value does                  | Settings › Agents save                                                                                                                                                                                 | Never; replaced by a save                | `valueOutcome` callers: projections, `matchGate`, Review's material, preparation, approval | One value for the installation; every reader in one transaction reads the same one                                                                                                                |
| `agent_settings.important_fields`                                         | Which optional fields are important             | Settings › Agents save                                                                                                                                                                                 | Never; replaced by a save                | Same                                                                                       | Never names MPN or manufacturer, which are always important                                                                                                                                       |
| `question` on a fact field; `questions` and `undetermined` on an identity | The agent's question material and unread fields | Examine's `publish`                                                                                                                                                                                    | Never; the proposal is immutable         | The field-question opener; projections (the reason, the line under the row)                | Present on every Low or undetermined Examine field; an undetermined identity field has no candidate value                                                                                         |
| `processing_question.subject_id`, `.field`                                | The lot and field a field question is about     | The field-question opener, in the publish transaction                                                                                                                                                  | Never; the row is superseded or answered | The opener, `valueOutcome` (answered or not), Needs you, the answer form                   | At most one open question for each lot and field; null for an agent's own `ask`                                                                                                                   |
| Its `state`                                                               | open, answered or superseded                    | Opened by the opener; answered by `answerSessionQuestion`; superseded by the opener on the lot's next record, by an operator edit or Match decision for the field, or by an accepted later-stage value | Never reopened                           | Same                                                                                       | An answered field question is never superseded; an open one is superseded in the transaction that gives its field an operator value, an operator Match decision, or an accepted later-stage value |
| Pack and guide rows for `shared-vm-agent/4`                               | Examine's instructions                          | The new migration                                                                                                                                                                                      | Never                                    | Sealing, the claim's digest check, `read_guide`                                            | Their digests equal those pinned in `stage-policy.service.ts`                                                                                                                                     |

- **Authority.** Only the lead's `publish` opens field questions, for a live lot of its batch, under the capture lock it already takes. Only the operator answers. No agent write sets a value: accepting one is the app's rule.
- **Ordering.** The record, its field questions and the supersession of the lot's earlier field questions are written in one transaction, so a lot never has a doubtful field without its question, or two open questions for one field.
- **Failure.** A refused record opens no question and supersedes none. An answer that fails its capture edit (a stale lot, a removed observation) is refused whole, as answers are today, and the question stays open.
- **Races.** An answer and a newer record for the same lot both take the capture lock. If the answer lands first, the field has an operator value and the newer record's question is not opened (D5). If the record lands first, the answer meets a superseded question and is refused as superseded, as today, and the operator answers the new one.
- **Removed rows.** Batches and what hangs off them, as in BI-070's cutover. Agent settings (with the two new fields at their defaults), credentials, profiles, packs and the inventory binding stay.

## Verification strategy

- **Contract tests** (`contracts`): `valueOutcome` over every row of both tables, with vectors for operator values, answered questions, conflicts, both settings and each stage; the material and undetermined shapes; the projections' outcome fields.
- **Integration tests** (`intake-server`, PostgreSQL): the two publish refusals; a field question opened, kept, replaced and superseded on the next record; an answered one not reopened; the `ask` dedupe across both kinds; each answer's capture edit; an identity answer requesting the search; the facts staying current after an operator's quantity; `matchGate` holding Research and Images on a doubtful identity and not holding Match; the two approval issues and `quantity_required` kept for `/6`; preparation planning accepted values and approval refusing after a setting change; the settings save and read; the migrated pack digests.
- **Sequence test** (new, seeded): events are publishing an identity or facts record at each level (with and without material), answering a field question, the operator answering Match's question, identify-mode Research publishing an amendment, the operator's quantity edit, confirming a value, saving either setting, Match settling, and claiming or running a Research turn. They are injected between the lead's tool calls as well as between turns. Invariants after every step:
  - each projection's outcome equals a fresh `valueOutcome`;
  - at most one open question for each lot and field, and one exists for every Low or undetermined Examine field without an operator value;
  - no full-mode Research or Images work is claimed or sent for a lot whose identity holds stages, while identify-mode Research may be, and a lot whose hold clears becomes claimable in full mode;
  - Review's blocking issues equal the provisional and approval-holding fields;
  - an answered field is accepted with the operator as source;
  - no field has both an operator value or Match decision and an open field question.
- **Component tests** (`frontend`): the provisional, held, question and hold states in Records, the parameter table's sub-row, the Examine field list, the settings card and the approval check.
- **Live VM check**: one batch on the real VM agents, to see Examine give question material for its doubtful fields and the app ask, hold and accept as planned. It needs Mitch's go-ahead for the run.

Core flows touched:

| Flow                      | What changes                                         | Evidence                                                                                                                        |
| ------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `processing-examine`      | Publishing checks material and opens field questions | `intake-server/src/agents/session/examine-lead.integration.test.ts`, extended                                                   |
| `agent-question-answer`   | Field questions and their answers' edits             | `intake-server/src/agents/session/sessions.service.functional.test.ts`, extended                                                |
| `processing-stages`       | A doubtful identity holds Research and Images        | `intake-server/tests/processing/stage-briefs.functional.test.ts`, extended                                                      |
| `processing-match`        | Match is not held; an identity answer searches again | `intake-server/tests/processing/match.integration.test.ts`, extended                                                            |
| `processing-rework`       | The operator's quantity leaves the facts current     | `intake-server/tests/processing/facts-identity-sequence.integration.test.ts`, updated, and the new sequence test                |
| `capture-proposed-values` | An accepted estimate needs no Accept                 | `intake-server/src/processing/processing-suggestions.functional.test.ts`, updated                                               |
| `review-lots-records`     | Accepted, provisional and asked values               | `intake-server/tests/records/record-edits.integration.test.ts` and `frontend/src/App.capture-review.feature.test.tsx`, extended |
| `approval-prepare`        | The two blocking issues; accepted values in the plan | `intake-server/src/review/manual.functional.test.ts` and `e2e/journeys/review-apply.spec.ts`, extended                          |
| `settings-agents`         | Two new settings                                     | `intake-server/src/agents/settings.service.save-receipts.integration.test.ts` and `e2e/journeys/settings.spec.ts`, extended     |

## Migration, rollout and recovery

- One migration adds the two settings columns with their defaults, the question columns, constraint and index, and replaces Examine's pack and guide rows.
- The pull request that switches the server states that existing batches must be removed first and names the rows above; on a development machine `pnpm dev:wipe-batches` removes them. Nothing is backfilled.
- The server and the frontend ship the contract additions together.
- Rollback is reverting the pull requests and removing batches again.

## Risks and open decisions

- **Decided by Mitch on 2026-12-20:** DF-1 to DF-7 and DF-10, recorded in [notes.md](notes.md).
- **Open, before task 8 (the interface):** DF-8, the drawings for Settings › Agents' card, the approval check and the dark theme; DF-9, the colours of the question and hold lines (recommended: follow the board, with two new status tokens).
- **Decided, DF-10 (2026-12-20): identify-mode Research runs.** An undetermined MPN holds full-mode Research, Images and approval, not identify-mode Research (D8).
- **Risk: answers wake the lead.** An answer item resumes a waiting or finished session, so each field answer resumes the Examine lead, as an agent's own question's answer does today. The live check measures the cost; whether a notice wakes a finished session is an open decision of `notify-sessions-of-overrides`.
- **Risk: agents mark everything High.** An accepted value is now imported without a click. Mitigations: an important field with no sources is capped at provisional; the operator still reviews and approves every lot; the live check measures how many values come back High.
- **Risk: more questions than the operator wants.** Every Low Examine field asks. The live check counts them; the setting cannot turn questions off, only holds.
- **Deferred limit: the lead is not told of an operator's quantity edit** (D7), owned by `notify-sessions-of-overrides`; added to its brief by this plan.
- **Follow-up: BI-050** should build its provisional Match answers on this change's provisional state and Confirm; listed in [notes.md](notes.md) for its next plan update.
