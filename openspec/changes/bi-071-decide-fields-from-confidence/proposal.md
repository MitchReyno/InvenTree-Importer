# Change proposal

## Problem and intended outcome

Every agent value now carries a confidence level and its sources (`bi-070-confidence-and-sources-on-every-value`), but nothing acts on them. Review shows every agent value as proposed until the operator confirms it, whatever its level. A Low quantity and a High one with two label photos are treated the same, and nothing asks the operator about a value the agent doubts or could not read.

After this change the app decides what happens to each agent value from its confidence, its sources, how much the field matters and the operator's settings:

- **Accepted.** A High value with sources and no conflict is used, and fills its record without a Confirm (an agent-made Part is first started with Confirm all, as today). A value that cannot be imported as given is never accepted.
- **Provisional.** A Medium value, a High value with no sources on an important field, or a value whose sources conflict is used with a heads-up. In a field that asks, it is confirmed before approval; in any other field, it is imported only once confirmed (DF-11).
- **Asked.** A Low value or a field Examine could not determine shows a question worked out from the agent's material, never stored: a prompt, figures, the alternatives and whether free text makes sense.
- **Holding.** An asked field that matters also holds work: a doubtful MPN or manufacturer holds Research, Images and approval; a doubtful quantity holds approval only.

An answer becomes the field's accepted value, with the operator as its source. The outcome is worked out from current facts each time it is read, so a new fact, an answer or a changed setting changes it at once.

This is the second of four changes agreed on 2026-12-18. [`bi-070-confidence-and-sources-on-every-value`](../archive/2026-12-20-bi-070-confidence-and-sources-on-every-value/proposal.md) lists all four; [the brief](README.md) keeps the discussion this plan comes from.

## Change identity and linked items

- Change: `bi-071-decide-fields-from-confidence`. Branches `<type>/bi-071-decide-fields-from-confidence-<suffix>`; subjects `type(bi-071-decide-fields-from-confidence): …`.
- Legacy ID: [BI-071](.openspec.yaml).
- Needs [`bi-070-confidence-and-sources-on-every-value`](../archive/2026-12-20-bi-070-confidence-and-sources-on-every-value/) (archived 2026-12-20): the levels, the sources summary, a lot's facts apart from its identity, `alternatives`, `why` and "could not determine".
- [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/) (BI-050) stays a separate change (DF-4). It should build its provisional Match answers on this change's provisional mechanism; [notes.md](notes.md) carries that follow-up.
- [`bi-048-match-with-examine`](../bi-048-match-with-examine/) (BI-048) is independent.
- [`bi-072-notify-sessions-of-overrides`](../bi-072-notify-sessions-of-overrides/) (BI-072) comes next. It tells the session that gave a value when the operator's answer or edit replaces it; this change does not.
- [`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/) (BI-068) exists partly because a field hold makes a lot ready later than its batch.

## Current behavior and evidence

Paths are under `intake-server/src` unless they start with another package. Checked on 2026-12-20.

- **Values and their level.** `examine-identity/2` holds up to eight candidates, most likely first, each with a `confidence` and `sources`, and an optional `maker` with its own level; it has no way to say a field could not be determined. `examine-facts/1` holds quantity, packaging, date code, condition and NOS signals, each a value with `confidence`, optional `sources`, up to four `alternatives` and an optional `why`, or `{determined: false, why}` (`contracts/src/processing.ts:579-661`).
- **Nothing reads the level to decide anything.** No publish check, gate or approval check reads `confidence`. Review's records show every `/7` value as proposed until confirmed ("Agent values are proposed until confirmed" in `review-records`), and Confirm sends the operator's own capture edit (`frontend/src/components/review/records/ProposedValues.tsx:140-151`). An unconfirmed value is not imported.
- **Questions are the agent's own `ask` calls.** A question names coarse `fields` (markings, identity, quantity, research, images), has up to four steps each with a required `assumption`, and up to five figures (`contracts/src/sessions.ts:79-112`, `contracts/src/processing.ts:212-253`). "Questions do not block" (`agents/tools/handlers.service.ts`, the ask handler). A question row belongs to one tool-call message (`processing_question.message_id` is unique, `migrations/0006_processing.sql:81`).
- **Answers.** `answerSessionQuestion` applies the answer's capture edits (a number step sets the lot's quantity; other steps add a note), stores the answer, sends the session an `answer` item and supersedes what relied on the question's fields (`processing/sessions/session-answers.service.ts:156`, `processing/questions/stepped-answers.ts`).
- **What moves a lot to Match.** Only an `examine-identity/2` from the lead: `onLeadIdentity` requests a search (`processing/stable-identity.service.ts:247-253`). A facts record starts nothing (`agents/tools/handlers.service.ts:3080`).
- **Holds.** Only Match holds stages, through its row's `waits` and state, read by `matchGate` (`processing/match/gate.service.ts:50-144`) at the claim, at each turn and just before a turn is sent.
- **Approval.** Review's material raises `quantity_required` when an agent-made lot's quantity is still the estimate (`review/model.ts:403-416`); blocking issues stop approval (`review/approve-preparation.service.ts`). Preparation builds its plan from capture's own rows (`materializeWithMedia`), not from the records projection.
- **A quantity correction makes the whole facts record stale.** Facts rely on `quantity`, so an answer or an operator's edit marks the record stale (`processing/currentness.service.ts:336-392`), and after the lead's session has closed Review shows the other four fields as not given (the limit BI-070 left to this change).
- **Settings.** Agent settings are one object saved with the page under a revision and an advisory lock (`contracts/src/agents.ts:79-123`, `agents/settings.service.ts`). There is no setting for confidence or importance.

## Scope and non-goals

In scope:

1. One field model and one rule, in `contracts`: the model says what each Examine field's value, alternatives and material are, and whether it can be imported as given; the rule works out how each agent value is used (accepted, provisional or held) and whether it is asked about.
2. Two settings: what a Low value does (provisional by default, or holding), and which of quantity, packaging, date code and condition are important (quantity by default). MPN and manufacturer are always important.
3. Question material on Examine's doubtful fields, refused as correctable when missing; the app shows a question for each doubtful field, worked out from the field, and its answer is the operator's edit.
4. Holds: a doubtful identity holds full-mode Research, Images and approval, not Match's search or identify-mode Research; any other important doubtful field holds approval only.
5. Review: accepted values fill the record and reach preparation; provisional values in fields that ask block approval until confirmed or replaced, and other provisional values are imported only once confirmed; asked fields that hold approval block it until answered.
6. The display Mitch chose on 2026-12-19, the settings and the approval check in the interface.
7. The facts record no longer goes stale when the operator sets the quantity (the limit carried from BI-070).
8. A live VM check.

Non-goals:

- Research and Images asking or holding. Their values get accepted or provisional from the rule, but they carry no question material yet (DF-6).
- Provisional Match answers (BI-050, DF-4).
- Telling the session that gave a value that the operator replaced it (BI-072).
- An agent writing the wording for a question the app escalates on its own (a High value with no sources, a conflict). The app uses its own wording.
- Listing provisional values in Needs you (DF-7).

Compatibility: Examine's packs change, so batches sealed before the change are removed at the cutover, as in BI-070 ([AGENTS.md](../../../AGENTS.md#database-contents)). Agent settings rows gain two fields with defaults; configuration is kept.

## Reuse and dependency assessment

No external package applies: the rule reads the app's own facts, settings and questions, and the gates are the app's own.

| Option                                                   | Goal fit and strengths                                                                                                                            | Limitations, risks and total adoption cost                                                                                                                   | Evidence (checked 2026-12-20)                                                                      | Unknowns                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Reuse the question, answer, gate and capture-edit paths  | Questions, steps, figures, answers, Match's gate and Review's Confirm edits exist and are tested; an answer reuses the edit Confirm already sends | Field questions are worked out from the field and never stored, so the question tables are unchanged; an answer is a new route sending Review's Confirm edit | `answerSessionQuestion` (for the dedupe only), `matchGate`, `ProposedValues` Confirm (paths above) | How large the Examine pack's new instructions are; measured in the VM check |
| A separate field-question store beside today's questions | Free of the step format                                                                                                                           | Duplicates delivery, Needs you, the answer form and figures, which questions already have                                                                    | Same                                                                                               | None                                                                        |
| A rules engine package                                   | None: the rule is a small table                                                                                                                   | A dependency for a dozen lines, and the outcome must run in the browser and the server alike                                                                 | Not investigated further: the rule fits one pure function                                          | None                                                                        |

Recommended: reuse. Design D1 to D9 give the detail.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: question material on doubtful Examine fields; the app's field questions; an answer becoming the accepted value.
- `processing-stage-pipeline`: the outcome rule; identity holds; the operator's quantity no longer making the facts stale.
- `processing-lot-forming`: an accepted estimate needs no Accept.
- `review-records`: accepted values fill the record; provisional values fill marked unconfirmed.
- `approval-preparation`: unconfirmed values in fields that ask and open field questions block approval; other unconfirmed values wait for confirmation; accepted values reach the plan.
- `processing-workspace`: Examine's field list shows each field's outcome.
- `app-settings`: the two settings.
- `ui-design-system`: the outcome on the value, and the question or hold line under its row.

## Impact and dependencies

- **contracts:** the outcome rule and its vectors; `CaptureEdit`'s optional `field_basis` and its refusal; question material and an identity's undetermined fields as optional additions to the existing kinds; the settings fields; projection fields for outcomes.
- **intake-server:** publish checks; field questions worked out from the field model, their figures and the answer route; answer effects; the `field_basis` check in the capture service; the facts' currentness; Match's gate; Review's material issues; preparation; the Examine pack and guide rows; the agent settings columns.
- **frontend:** Review › Records (including a new Part-start form for identity answers), Processing › Examine, Settings › Agents and the approval check.
- **Cutover:** existing batches are removed before the server switches to the new packs.

## Open decisions and assumptions

Decided by Mitch on 2026-12-20 (recorded in [notes.md](notes.md)): DF-1 Low is provisional by default; DF-2 importance is a per-field setting, MPN and manufacturer always important, quantity holding approval only; DF-3 question material rides on the fact; DF-4 BI-050 stays separate; DF-5 a doubtful identity does not hold Match's search; DF-6 every agent value shows an outcome, only Examine asks and holds; DF-7 provisional values appear as an approval check, not in Needs you; DF-10 an undetermined MPN does not hold identify-mode Research. On 2026-12-21, DF-11 narrowed DF-7: only provisional values in fields that ask block approval. Other provisional values, such as Research Part values, are planned once confirmed.

Still open:

- **DF-8 (before the interface PR). Drawings for the settings and the approval check.** The board covers the value, the question line and the hold line. Settings › Agents' new card, the approval check's wording and the dark theme still need drawing and Mitch's approval (task 7).
- **DF-9 (before the interface PR). Colours.** The board shows a question in blue and a hold in orange. The design system uses amber for "Needs answer" and blue for interactive controls. Recommended: follow the board on the row's line with two new status tokens, and leave Needs you as it is; task 7 shows both side by side for Mitch.

Assumptions:

- An accepted value is still the agent's: it shows the agent's level and sources, and the operator can override it as any value.
- A provisional value's reason is read in the chip's popover, beside the confidence reason.
