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

### D1. One field model and one outcome rule, in `contracts`, never stored

Three pure functions in `contracts` are the only place that says what a field is and what happens to it. `fieldQuestion` (D5) works out an asked field's question from the same model. Every reader calls them: the publish check, the question dedupe, the answer route, the records projection, Processing's projection, Match's gate, Review's material, preparation and the sequence test's invariants. The frontend shows what the projections give and works nothing out itself.

**`lotFields`** takes a lot's current Examine identity and facts, the merged identity after Research's amendments (for MPN and manufacturer), and every value of Research's catalogue output (`ResearchV1` in `contracts/src/processing.ts`) that carries a confidence level (today the category, name, type, manufacturer choice, description and parameters). A value Review turns into a Part candidate (`candidatesOf`) is selected as Review selects it today (`contracts/src/records-proposed.ts`: `applicable` per field, the Part spec's candidates and fills). It returns, for each field D2 lists:

- the selected value, typed as the record holds it (a packaging object, a list of NOS signals), with the stage and proposal that gave it;
- its level and sources summary, or "could not determine" with why;
- its typed alternatives, each with its level, sources and, for an identity candidate, its reason;
- its question material;
- whether it is a field that asks (D2);
- whether it can be imported as given, using the existing mappings Review's Confirm uses today (`contracts/src/records-stock.ts:225-282`: the date-code limit, packaging that fits, a condition that maps).

**`valueOutcome`** takes one field from the model, whether the operator has given the field (an edit, an answer, or for MPN and manufacturer a Match decision) and the settings. Its result has two independent parts: how the value is **used**, and whether it is **asked** about.

"Used" is the first rule that applies, from the top; each rule below the first is stricter than none, so a value that meets several takes the first:

| # | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Used                                                                                                                           |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 1 | The operator gave the field: an edit, an answer, or for MPN and manufacturer a Match decision                                                                                                                                                                                                                                                                                                                                                                                                                                        | Accepted, from the operator                                                                                                    |
| 2 | A value with a level but no import target (D2); an agent's stock tag (NOS, from NOS signals, or `nsn:`, from the identity's NSN), at any level; an unconfirmed gap fill for an existing Part; or a value that cannot take part in the import: an MPN or manufacturer, once Match has settled the lot, that is blank or whose counterpart is blank; or a Research value for an existing Part beyond what a fill applies (`existingPartUnsupported` in `contracts/src/records-proposed.ts`, which Review already shows as unsupported) | Blank when it is blank; otherwise shown only: displayed with its level and sources, but not imported, held or provisional (D2) |
| 3 | Examine could not determine the field                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Held when the field is important, otherwise blank                                                                              |
| 4 | Low, in a field that asks, with the Low setting at hold and the field important                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Held                                                                                                                           |
| 5 | Cannot be imported as given (D2), Low, Medium, conflicting sources, or High with no sources on an important field                                                                                                                                                                                                                                                                                                                                                                                                                    | Provisional, with each reason that applies                                                                                     |
| 6 | Anything else (High, with sources or on a field that is not important, no conflict)                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Accepted                                                                                                                       |

Rule 2 holds whatever the value's level or stage, so a High MPN from Research with no manufacturer is shown only too. Rule 2 is for values no operator action can bring into the import; rule 5's "cannot be imported as given" is for values the operator can confirm or replace into it (an over-long date code, an unsearched MPN, a shared draft Part).

"Asked" is independent of "used": a field is asked when it asks (D2), it is Low or undetermined, and the operator has not given it.

"Used" decides what Review fills (D9): accepted fills; provisional fills marked unconfirmed; held, shown only and blank fill nothing. Of these, only held holds stages; held and provisional both block approval (D8). "Asked" decides whether the field has a question (D5). The two combine: under the default setting a Low quantity is provisional and asked; a Low condition with conflicting alternatives, important, with Low set to hold, is held and asked, so it does not fill its field and has a question line under it.

What a held value holds:

| Field                                | Holds Research and Images          | Holds approval |
| ------------------------------------ | ---------------------------------- | -------------- |
| MPN, manufacturer (always important) | Yes, except identify-mode Research | Yes            |
| Quantity (important by default)      | No                                 | Yes            |
| Packaging, date code, condition      | No                                 | Yes            |

A field that is not important is never held. An MPN or manufacturer Examine could not determine stops being held once Match has settled the lot, as Mitch chose on 2026-12-21: the search has used what is known, and a part nobody can identify (a lot found by its NSN with no readable maker) must still go on. It imports nothing and keeps its question line. Before Match settles, Match's gate already holds full-mode Research and Images, so in practice only a Low identity value held by the Low setting holds stages. Match's search is never held (DF-5): Match searches with the markings and candidates, and its own question can settle the identity first.

Rejected:

- **Storing an outcome on the value.** A setting change or an answer would then need a rewrite of every affected row, and a missed rewrite leaves a wrong outcome. The rule is cheap to rerun.
- **One combined outcome (accepted, provisional, asked, holding).** A Low value under the default setting is both provisional and asked, and one label cannot say both; readers then disagree on whether it fills.
- **Each reader selecting and validating fields itself.** Review rounds found three readers selecting or validating a field differently (the first candidate against the merged identity, a maker the check ignored, a structured value turned into display text). One model removes the class.
- **Working it out in the frontend too.** Two copies of the inputs would drift; the projections already carry the level and sources.

### D2. Which values the rule covers

Every agent value of a `/7` batch that carries a confidence level gets an outcome (DF-6): Examine's and Research's. The fields that ask, and so can be held, are Examine's MPN, manufacturer, quantity, packaging, date code and condition:

- **Identity.** MPN and manufacturer are the values Review fills for the lot's Part, chosen as today (`mpnCandidate` in `contracts/src/records-proposed.ts`): Research's catalogue choice when it applies, otherwise the merged identity, whose Examine values are selected by `examineValue` (the MPN is the first candidate that has one; the manufacturer is `maker` when it has a name, otherwise the first candidate that has one). `lotFields` reuses both, so the value shown, the value held on and the value planned are one value. When the chosen value is not Examine's, the field does not ask.
- **An identity Match has not searched.** The selected MPN, with its selected manufacturer when there is one, from any stage, that the lot's latest settled search did not include cannot be imported as given. Examine's MPN and manufacturer are selected independently (`examineValue`), but Match searches each candidate's own pair (`candidateKeys`), so two High Examine values can form a pair Match never searched. "Included" is today's `confirmedSearched` (`processing/match/correction.service.ts`) over the keys that search requested: the same MPN, with an agreeing manufacturer when the value names one. This covers an MPN Research found where Match searched only an NSN or a SKU, and an Examine pair taken from two candidates. Such a value it stays provisional until the operator confirms it, which advances the identity revision and searches again, as today.
- **An MPN or manufacturer without the other.** The importer records an MPN only with its manufacturer and a manufacturer only with an MPN (`set_mpn` needs both, `contracts/src/records.ts:95-97`), so once Match has settled with one of them still blank, the other cannot be imported or confirmed alone. That one is then shown only (D1 rule 2): not imported, held or provisional, so it does not block approval. Whether it is asked follows the asked rule as for any field. The operator can still give both through Review's confirmation. Before Match settles, the other rules apply.
- **A shared draft Part.** A Research value that would change a draft Part shared with other lots cannot be imported as given (D1): it stays provisional until the operator applies it to the shared Part or gives the lot its own draft, as "Amendments don't change a shared draft Part" requires.
- **Facts.** Quantity, packaging, date code and condition, each as recorded.
- **NOS signals** are a suggestion, not a field that asks, as Mitch chose on 2026-12-21. The rule covers every agent stock tag, the NSN's included, since tags cannot record an operator's removal. Their importable value is the stock item's NOS tag (`examineTags` in `contracts/src/records-stock.ts`), and tags cannot record an operator's "not NOS". At any level they are shown only (rule 2), as a suggestion with an Add action that sends Review's Confirm (`add_tags` with NOS), the way agent tags are suggestions today. They are never added automatically, imported unless added, asked, held or blocking, so the operator's tags stay the operator's: nothing re-derived can add NOS back after the operator removes it. A lot whose effective tags already include NOS shows no suggestion.
- **Research values** are every Research value with a confidence level (its identity amendments and the catalogue output's values above). They are accepted or provisional by rules 5 and 6 and never ask; a Low one is provisional. A value with a level that has no import target (no `candidatesOf` candidate, such as the type today, or `applicable` false for the chosen record) is shown only (rule 2): displayed with its level, never planned, asked, held or blocking. The rule is "has a level", and "has an import target" decides between an outcome and shown only, not a list, so a value Research gains a level for later joins without a change here.
- **Research output without a level** (the datasheet, notes and conflicts) gets no outcome, like Images outputs. The datasheet keeps today's confirmation and the gap-fill rule below.
- **Observation readings** (`EvidenceReadings`, shown by `ReadingMark.tsx`) are evidence for values, not values that are imported, so they get no outcome. They keep showing their level as today, and they never block approval.
- **The NSN** becomes the stock tag `nsn:<value>` (`examineTags`), so it is a tag suggestion like NOS (below): shown with its level and sources, never added automatically.
- **Images outputs** are image recipes with no confidence level (`contracts/src/processing.ts:818-835`), so they get no outcome. They keep today's behaviour: the operator confirms each image, and preparation needs the confirmed images it needs today ("Confirmed images and gap fills become effects" and the image requirement before it in `approval-preparation`).
- **Gap fills for an existing Part** ("fill what's missing": a missing datasheet or key parameter) keep today's confirmation. They write to an existing inventory Part, which "Unsupported record changes are honest" allows only once confirmed. Until the operator confirms one, it is shown only (rule 2): not planned and not blocking, as today.

Earlier pipelines (`/6` and before) keep today's behaviour: every value proposed until confirmed, and the quantity Accept step.

### D3. Two settings, read when the rule runs

`agent_settings` gains `low_confidence` (`provisional` or `holding`, default `provisional`, DF-1) and `important_fields` (any of `quantity`, `packaging`, `date_code`, `condition`; default `quantity`, DF-2). MPN and manufacturer are not in the list: they are always important. They save with the rest of Settings › Agents, under the page's revision and advisory lock.

The settings are read whenever the rule runs, not sealed into a session's input, because a changed setting should change outcomes at once. A setting therefore changes nothing a session was told; it changes what the app does with values.

Each operation reads the settings once and passes that value to every rule call it makes, so no two decisions in one operation see different settings. Preparation and approval read them with the existing row lock (`readAgentSettings` with `lock`, which locks the settings row in its own statement), so a save waits until they commit; a save that lands before approval's read makes approval's re-derived plan differ, and approval refuses the stale preparation (D9). Gate checks read once per check, as the claim already does.

Rejected: settings per batch (`capture_settings_intent`). Mitch asked for one operator setting per field, and a per-batch copy would need its own lifecycle.

### D4. Question material rides on the fact (DF-3)

Each field of `examine-facts/1`, a value or "could not determine", gains an optional `question`: a `prompt` (up to 500 characters), up to five `figures` in today's `QuestionFigure` shape, and `free_text` (whether a typed answer makes sense). `examine-identity/2` gains optional `undetermined` (`mpn`, `manufacturer`, each with `why`) and `questions` (`mpn`, `manufacturer`, each that material). The alternatives are the ones the fact already has; for the identity they are the other candidates.

Both kinds keep their versions: they only gain optional fields, which is BI-070's rule for a kind version (its design D5).

The publish check reads the record through `lotFields` and refuses, as correctable, naming each path:

- a Low or undetermined field that asks, without question material (`question_material_required`);
- an identity that says the MPN or manufacturer is undetermined while the model selects a value for it, from a candidate or from `maker` (`identity_undetermined_contradicted`).

Material on a field that is not doubtful is accepted and unused.

Rejected (from the brief's alternatives): `ask` naming one field. An agent could mark a field Low and never ask, so the app would need a fallback for every field, and the level and the question could disagree.

### D5. A field's question is worked out, not stored

A field question is a view of the field model, like the outcome. For each field `valueOutcome` marks as asked, `fieldQuestion` in `contracts` works out a question from the model each time it is read: the prompt, the figures, an `assumption` in the app's words ("Uses 50 until answered", or "Left blank until answered") and one step. Nothing about it is stored, so it has no lifecycle to keep: a newer record, a Research value, an operator edit or a Match decision changes the model, and the question changes or ends with it.

Its step follows from how many values there are to choose from, within today's step contract (a choice has two to six options; `contracts/src/processing.ts:212-221`):

| Values to choose from                                                          | Step                                                                                                        |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Two to six: the agent's value ("Keep 50") when there is one, then alternatives | A choice, with `other` (a typed answer) when `free_text` is set or the field has no value                   |
| More than six (only an identity, with many candidates)                         | A choice of the first six, with `other`                                                                     |
| One or none                                                                    | A number step for quantity, a text step otherwise; the assumption names the agent's value when there is one |

An option's label is the value's display text, cut to 80 characters, and its detail is the alternative's level and sources summary, with an identity candidate's `reason`, cut to 160 characters with an ellipsis. Each option's ID is its index in the model's list, and an answer applies the model's typed value at that index, never the label, so a packaging object or a list of NOS signals is answered exactly as the record gave it.

Its figures are the material's figure recipes, validated as `ask` validates them. Examine's `publish` queues their renders in the same transaction, as `ask` does (`storeQuestionFigures`), and records each figure in a new reference table, `processing_proposal_figure` (proposal, field, index, batch, media version, page, recipe digest), as Images outputs do in `processing_proposal_image`. The render sweep's reference check and its requeue of removed-photo renders (`VIEW_REFERENCED` in `media/figure-renders/figure-renders.repository.ts`) count this table too, so a field question's figure is kept as long as its proposal is, however long the question waits. A new media route serves the figure by its proposal, field and index: it reads the row and the render by the recipe's digest, under the batch and binding, with the same removal check as the question-figure route. A figure whose observation media is removed is left out of the question.

The question carries a `basis`: the IDs of the proposals the field's value and alternatives came from, and a digest of the step. Every reader that today shows or counts open questions to the operator counts asked fields too: Needs you's list, Review's "Needs answer" count and filter (`lotsNeedingAnswer` in `attention/projection.ts`, and `openQuestionsByLot` behind `ReviewWorkspace.tsx`), the header's count (`header/processing.service.ts`) and Processing's per-lot count (`selectAttemptOpenCounts` in `processing/read.service.ts`). The job and membership counters that supersession and lot groups update (`updateJobOpenQuestions`, `updateMemberOpenQuestions`) stay agent-only, since they track what a session is waiting on. Field questions add to the Processing snapshot, so they are charged where results are charged today. `publish`'s `requireRoom` and the batch's retained-result total (`selectBatchResultBytes` in `processing/sessions/session-attempts.repository.ts`) add, for each field with question material, a fixed `FIELD_QUESTION_PROJECTION_BYTES`: the largest serialized derived question, prompt included, as UTF-8 JSON with escaping (a 500-character prompt, a step of six options at their 80- and 160-character limits, the assumption and the basis), defined in `contracts` beside `fieldQuestion` and checked by a test that serializes a question at every limit with characters that escape and encode longest, and `FIGURE_PROJECTION_BYTES` for each `processing_proposal_figure` row, as for question figures. The charge is for every field with material, whether or not the settings make it asked, so a setting change cannot push a batch over its limit. The proposal's sealed bytes are charged as well, as today, though the question repeats its prompt: the allowance covers the whole projected question on its own. They read the projections' asked fields beside the question rows, so a lot leaves the filter once its fields are answered.

Today's dedupe applies across both kinds: an `ask` by the session about the same lot and an overlapping coarse field (MPN and manufacturer are `identity`, quantity is `quantity`) is refused while the field is asked unless it brings new evidence or a conflict. Once the operator has given the value (rule 1: an answer, Review edit or Match decision), it is refused unless it names a conflict. A derived question leaves no row once answered, so there is no evidence baseline to compare against. The operator's value is the baseline instead: evidence that agrees with it changes nothing the operator must decide, and evidence that disagrees is a conflict. No answer state is stored for this. The check sits inside today's dedupe, so its exceptions are unchanged: a `preview: true` ask and an ask naming the open question it replaces are not checked (`handlers.service.ts`). The dedupe reads the field model for this, beside the question rows it reads today.

Rejected:

- **A stored question row for each field** (the plan until round 3). Agent questions are tied to the session message that asked them, to its continuation attempt, and to the record-wide provisional mark (`attempts.repository.ts:338-345`), and a field question has none of these. Each tie needed its own exception, and each exception was a new way for the stored question to disagree with the field.
- **One question for each record, with a step for each field.** A step cannot be answered alone, and the facts record has five fields against the four-step limit.

### D6. An answer is the operator's edit

An answer to a quantity or stock-field question is sent to a new route, with the lot, the field, the `basis` it was shown with and the chosen option or typed value. Under the capture lock the app works out the field's question again; if the field is no longer asked, or its `basis` differs, the answer is refused as changed and the current question is returned. Otherwise it sends the same capture edit Review's Confirm sends for that field, attributed to the operator:

- quantity: the lot's quantity, validated as Review's quantity edit validates it (the `Quantity` scalar in `contracts/src/scalars.ts`: positive, up to six decimal places, so 2.5 metres of cable is valid); any other is refused as invalid;
- packaging, date code and condition: the lot's stock fields;
- NOS signals: never asked (D2); the suggestion's Add sends Review's Confirm.
- MPN and manufacturer: answered together, through Review's existing identity confirmation, as Mitch chose on 2026-12-21. The question shows Examine's prompt, figures and candidates; choosing a candidate or Answer opens Review's identity edit for the lot's Part, prefilled with the choice. It sends today's `set_mpn` (with a new manufacturer draft when the company is not in the catalogue), which sets both and advances the identity revision; Match searches again unless its latest settled search already included both (`confirmedSearched`), in which case that search stands ("Agent values are proposed until confirmed", scenario "Confirming a different MPN"). Sent from a question, the edit also carries a `basis` covering both MPN and manufacturer, since it writes both, and the record edit refuses it as changed, returning the current question, when either field's sources have changed since the confirmation opened. Review's own `base` check stays as it is; the `basis` check adds what it misses, such as a newer Examine identity. A manufacturer not yet in the catalogue is drafted, as Review does today. For `/7` lots `confirmedIdentifiers` (`processing/match/correction.service.ts`) also takes an MPN key whose manufacturer is a drafted name, which `strongKey` already counts as strong, so the correction is recorded and Match searches with the MPN and the drafted name. An operator who knows neither field answers Match's unresolved question, as today, and that settles both (D1). No new identity edit is added.

"Keep 50" sends the agent's value as the operator's. The edit is the only thing stored; the field then has an operator value, so its outcome is accepted with the operator as its source (D1) and it is no longer asked.

The lead is not sent the answer. Examine does not wait on field questions, and the operator's edit reaches later stages through the records they read, as Review's Confirm does today. Telling the lead what the operator decided is `notify-sessions-of-overrides`' work.

### D7. The operator's quantity no longer makes the facts stale

An operator's quantity edit, or an answer that sets the quantity, takes precedence over the facts' quantity and leaves the facts record current. An agent's own open question about the quantity no longer makes the facts provisional; field questions are not rows and never do. The facts keep relying on `quantity`, so the contract is unchanged; `fieldsSuperseded` and the provisional check skip a facts record for the quantity field.

This removes the limit BI-070 left here: correcting the quantity no longer drops the lot's packaging, date code, condition and NOS signals.

What is left, owned by `notify-sessions-of-overrides`: the lead is no longer told by a stale notice that the operator changed the quantity, nor of a field answer (D6).

### D8. Holds

- **Research and Images.** `matchGate` gains one more reason to hold a lot's stage: its current identity has an MPN or manufacturer whose outcome holds stages. Identify-mode Research is not held (DF-10): it is how the pipeline identifies a lot with no strong key, and its amendment replaces Examine's value in the model (D2), so the field no longer asks and the hold clears. When Match's search after an identify-mode amendment settles with no candidates, full mode continues only once no identity field holds stages; otherwise it waits for the answer (the modified "Identify then continue"). An operator's answer to Match's question settles the identity fields (D1), so "Unresolved identification" never leaves a lot held after the operator has decided. Every reader of the gate already holds on any reason it gives: the claim, the start of a turn, just before a turn is sent, publishing, Start, Start fresh and replacement. The gate reads the settings itself, through the reads those callers already make. When the hold clears (an answer, a newer identity), the lot is claimable at the next sweep, as when Match settles.
- **Match.** Never held by a field (DF-5). An identity answer requests its search again (D6).
- **Approval.** Review's material gains two blocking issues for `/7` lots:

  - `field_unanswered`: a field whose outcome holds approval is asked ("Answer the question about this lot's quantity before approving it.");
  - `value_unconfirmed`: a provisional value on the lot's selected records ("Confirm or replace the lot's 2 unconfirmed values before approving them."), listing the fields.

  For `/7` lots these replace `quantity_required`: an accepted estimate needs no Accept, and a provisional one is caught by `value_unconfirmed`. A lot with no accepted or operator quantity still raises `quantity_required`, whatever the importance setting, since a stock item needs one.

### D9. Accepted values reach the record and the plan

- **Records projection.** By the "used" part of the outcome: an accepted agent value fills its field, shown with the agent's level and sources; a provisional one fills it marked unconfirmed, with a Confirm action; a held, shown-only or blank one does not fill it; a held value shows muted, and a shown-only one shows beside the field with "Not imported without a manufacturer" (or "without an MPN"). By the "asked" part, independently: an asked field has the question or hold line under its row.
- **Preparation.** `materializeWithMedia` takes the lot's accepted agent values from the same model and rule, already mapped to importable values (a value that cannot be imported as given is never accepted, D1), over the lot's current outputs, capture and the settings, and records each in the plan with its stage and proposal as the value's source. Operator values come from capture as today. Because approval blocks on any provisional or held value, the plan holds only accepted and operator values.
- **Stock details** (everything on a stock item but its quantity: packaging, date code, condition, tags) go through preparation by the same path and checks as the operator's confirmed stock details, whatever those checks are when PR-B lands. Today that is the build constant `STOCK_DETAILS_APPLIED` (`contracts/src/capture-stock.ts`, false). `import-parity-with-cli` task 5 replaces it with the deployment's capability and blocks preparation where a deployment cannot apply confirmed details; accepted agent details then block the same way, because they share the path. Until then, Review keeps today's "not applied yet" notice (`stock_details_unapplied`) for agent and operator details alike. Outcomes, questions and holds still apply, so an answer given now is applied once the capability lands. This needs no delivery order between the two changes: whichever lands second adds its tests for the other's state (recorded in both changes' tasks).
- **Review binding.** A lot's review binds to its subject's fact bytes (`retain` in `intake-server/src/review/model.ts`, checked by `currentReviews`). Those bytes hold capture's lot, not agent values. So the lot's and its Part's facts gain the accepted and provisional agent values they use, each with its value and proposal ID, added only when present so other fact bytes are unchanged. A newer output that changes a used value then voids the review, as a capture edit does today.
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

| Field                                                                                                                            | Meaning                                                                                                                                                                                   | Set by                                                            | Cleared by                                                                                                                      | Read by                                                                                       | Invariant                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manual_review.dependency_bytes` and `dependency_digest` for a `/7` lot or Part subject (and the preparation's bindings to them) | The subject's facts a review was given against; now also the accepted and provisional agent values the subject uses, each with its value and proposal ID, present only when there are any | Marking the subject reviewed, from the facts `retain` builds then | Never rewritten; a review stops binding when the current facts differ (a capture edit, or a newer output changing a used value) | `currentReviews`, dismissals and warning dispositions, preparation and approval               | A review binds only while every value it was given against, capture's and the agent's, is unchanged; `/6` subjects and subjects with no used agent value keep today's bytes |
| `agent_settings.low_confidence`                                                                                                  | What an Examine Low value does                                                                                                                                                            | Settings › Agents save                                            | Never; replaced by a save                                                                                                       | `valueOutcome` callers: projections, `matchGate`, Review's material, preparation, approval    | One value for the installation; every reader in one transaction reads the same one                                                                                          |
| `agent_settings.important_fields`                                                                                                | Which optional fields are important                                                                                                                                                       | Settings › Agents save                                            | Never; replaced by a save                                                                                                       | Same                                                                                          | Never names MPN or manufacturer, which are always important                                                                                                                 |
| `question` on a fact field; `questions` and `undetermined` on an identity                                                        | The agent's question material and unread fields                                                                                                                                           | Examine's `publish`                                               | Never; the proposal is immutable                                                                                                | `lotFields`, and through it `fieldQuestion`, the projections, the dedupe and the answer route | Present on every Low or undetermined field that asks; an undetermined identity field has no value selected by the model                                                     |
| `processing_proposal_figure` rows                                                                                                | Each field-question figure of an Examine proposal, with its recipe digest                                                                                                                 | Examine's `publish`, in its transaction                           | Removed with the proposal or the batch, as `processing_proposal_image`                                                          | The field-question figure route; the render sweep's reference check and requeue               | One row for each figure in the proposal's material; a render referenced by one is never swept while the row exists                                                          |
| Pack and guide rows for `shared-vm-agent/4`                                                                                      | Examine's instructions                                                                                                                                                                    | The new migration                                                 | Never                                                                                                                           | Sealing, the claim's digest check, `read_guide`                                               | Their digests equal those pinned in `stage-policy.service.ts`                                                                                                               |

- **No stored question.** A field question is worked out from the model on every read (D5), so no row records it and nothing opens, replaces or supersedes one. The only write is the operator's edit (D6), which existing capture rows hold.
- **Authority.** Only the operator answers. No agent write sets a value: accepting one is the app's rule.
- **Failure.** An answer that fails its capture edit (a stale lot, a removed observation) is refused whole, as answers are today, and the field is still asked.
- **Races.** An answer, quantity, stock field or identity, and a newer record for the same lot both take the capture lock. If the record lands first, the answer's `basis` no longer matches and it is refused as changed, with the current question. If the answer lands first, the field has an operator value, which takes precedence over the newer record.
- **Removed rows.** Batches and what hangs off them, as in BI-070's cutover. Agent settings (with the two new fields at their defaults), credentials, profiles, packs and the inventory binding stay.

## Verification strategy

- **Contract tests** (`contracts`): `lotFields` (merged-identity selection, `maker`, typed alternatives, the import mappings, which fields ask) and `valueOutcome` over every row of both tables, including the used and asked parts together, with vectors for operator values, answered questions, conflicts, both settings and each stage; the material and undetermined shapes; the projections' outcome fields.
- **Integration tests** (`intake-server`, PostgreSQL): the two publish refusals; a field's question changing and ending with a newer record, a Research value, an operator edit and a Match decision; an answer refused as changed; the `ask` dedupe across both kinds; each answer's capture edit; an identity answer requesting the search; the facts staying current after an operator's quantity; `matchGate` holding Research and Images on a doubtful identity and not holding Match; the two approval issues and `quantity_required` kept for `/6`; preparation planning accepted values and approval refusing after a setting change; the settings save and read; the migrated pack digests.
- **Sequence test** (new, seeded): events are publishing an identity or facts record at each level (with and without material), answering a field question with a current or an old `basis`, the operator answering Match's question, identify-mode Research publishing an amendment, the operator's quantity edit, confirming a value, saving either setting, Match settling, and claiming or running a Research turn. They are injected between the lead's tool calls as well as between turns. Invariants after every step:
  - each projection's outcome equals a fresh `valueOutcome` over a fresh `lotFields`;
  - the questions shown equal `fieldQuestion` over a fresh model, and an answer is applied only when its `basis` matches;
  - no full-mode Research or Images work is claimed or sent for a lot whose identity holds stages, while identify-mode Research may be, and a lot whose hold clears becomes claimable in full mode;
  - Review's blocking issues equal the provisional and approval-holding fields;
  - an answered field is accepted with the operator as source;
  - no field with an operator value or Match decision is asked.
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

- One migration adds the two settings columns with their defaults, the `processing_proposal_figure` table with its grants, and replaces Examine's pack and guide rows. The question tables are unchanged.
- The pull request that switches the server states that existing batches must be removed first and names the rows above; on a development machine `pnpm dev:wipe-batches` removes them. Nothing is backfilled.
- The server and the frontend ship the contract additions together.
- Rollback is reverting the pull requests and removing batches again.

## Risks and open decisions

- **Decided by Mitch on 2026-12-20:** DF-1 to DF-7 and DF-10, recorded in [notes.md](notes.md).
- **Open, before task 8 (the interface):** DF-8, the drawings for Settings › Agents' card, the approval check and the dark theme; DF-9, the colours of the question and hold lines (recommended: follow the board, with two new status tokens).
- **Decided, DF-10 (2026-12-20): identify-mode Research runs.** A held identity field holds full-mode Research, Images and approval, not identify-mode Research (D8). Refined on 2026-12-21: an undetermined MPN or manufacturer stops being held once Match settles (D1).
- **Limit: the lead is not told of a field answer** (D6). Examine does not wait on field questions, and the answer reaches later stages through the records; telling the lead is owned by `notify-sessions-of-overrides`, added to its brief by this plan.
- **Risk: agents mark everything High.** An accepted value is now imported without a click. Mitigations: an important field with no sources is capped at provisional; the operator still reviews and approves every lot; the live check measures how many values come back High.
- **Risk: more questions than the operator wants.** Every Low Examine field asks. The live check counts them; the setting cannot turn questions off, only holds.
- **Deferred limit: the lead is not told of an operator's quantity edit** (D7), owned by `notify-sessions-of-overrides`; added to its brief by this plan.
- **Follow-up: BI-050** should build its provisional Match answers on this change's provisional state and Confirm; listed in [notes.md](notes.md) for its next plan update.
