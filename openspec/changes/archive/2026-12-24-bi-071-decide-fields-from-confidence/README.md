# bi-071-decide-fields-from-confidence

Status: delivered. The [proposal](proposal.md), [design](design.md), [delta specs](specs/) and [tasks](tasks.md) take over from this brief, which keeps the discussion they come from. It is the second of four changes agreed on 2026-12-18; [`bi-070-confidence-and-sources-on-every-value`](../2026-12-20-bi-070-confidence-and-sources-on-every-value/proposal.md) lists all four. Legacy ID: [BI-071](.openspec.yaml).

## Intended outcome

The app decides what happens to each agent value from its confidence level, its sources, how much the field matters and the operator's settings. Agents supply the material for a question or a warning; they never say whether to ask or to hold.

## Where this came from

Mitch's notes of 2026-12-18 described five levels. The parts this change answers, in his words:

> - "Confident" or "Inferred" facts or fields should be accepted by default, but can be overturned or overridden by the operator.
> - "Guessed" facts or fields should be treated as provisionally-accepted, and should provide a heads up to the operator that it may be incorrect, and would allow the operator to overturn or override it.
> - "Unknown" should be treated as something which the agent was not able to figure out and did not provide a value for, and should present a question to the user to determine. If the type of information this relates to is important (especially for other agent stages which may depend on it), then it should treat it as a blocker until the operator resolves it.
> - "Unsure" facts or fields are ones where the agent has provided a value, but has low confidence. It should present a question to the operator to confirm the value is correct, or to select a different value. If there are other values the agent has identified it could be, these should be presented to the user. There should also be an option for the user to provide a free text answer. Whether the uncertain value an agent has given for an "Unsure" fact or field can be treated as provisionally-accepted or blocking should be configurable.

The five names were then reduced to the one scale `bi-070-confidence-and-sources-on-every-value` adds: Confident and Inferred became High, Guessed became Medium, Unsure became Low, and Unknown became "could not determine". Mitch then clarified that agents still decide a question's text and some of its options, while the app decides things such as whether it blocks.

## What was agreed

- **Outcomes.** A value is accepted, provisional (used, with a heads-up), asked about, or holding.

- **First version of the rule.**

  | Value               | Confidence | Sources                     | Outcome                                         |
  | ------------------- | ---------- | --------------------------- | ----------------------------------------------- |
  | Given               | High       | Some, no conflict           | Accepted                                        |
  | Given               | High       | None, on an important field | Provisional                                     |
  | Given               | Medium     | Any                         | Provisional                                     |
  | Given               | Any        | Conflict                    | Provisional at least, with the conflict warning |
  | Given               | Low        | Any                         | Asked; provisional or holding by setting        |
  | Could not determine | None       | None                        | Asked; holding if the field is important        |

- **The app caps a claim it cannot back.** High with no sources on an important field is the case to distrust most, so it is provisional, not accepted.

- **A hold has a scope.** A field holds later stages, approval, or both. Mitch's example: a doubtful quantity should stop the lot being imported and should not stop Research or Images, which do not use it.

  | Field                           | Holds later stages           | Holds approval             |
  | ------------------------------- | ---------------------------- | -------------------------- |
  | Identity (MPN, manufacturer)    | Yes: Match, Research, Images | Yes                        |
  | Quantity                        | No                           | Yes                        |
  | Condition, packaging, date code | No                           | Yes, when marked important |

- **Agents write the question.** For a Low or undetermined field the agent gives a prompt, alternative values each with a reason and sources, marked-up figures, and whether free text makes sense. The app adds "keep the agent's value" and free text, and decides whether the question holds anything.

- **What the operator sees, by outcome.**

  | Outcome     | Shown                                                                                                             |
  | ----------- | ----------------------------------------------------------------------------------------------------------------- |
  | Accepted    | Confidence and sources only; the agent's reason on demand                                                         |
  | Provisional | Marked unconfirmed on the value (see Decided); the reason is the agent's, or the app's wording when there is none |
  | Asked       | The agent's prompt, alternatives and figures, plus the app's standard options                                     |
  | Holding     | The same question, plus which stages are waiting                                                                  |

- **A Low or undetermined field with no question material is refused** as correctable, so a question is well worded wherever one is expected.

- **The app has fallback wording** for a value it escalates that the agent did not write a question for, such as a High value with no sources or a conflict with another stage. Asking the agent to write that question instead was left out of the first version.

- **The outcome is worked out from current facts, not stored.** A new fact, an answer, a newly found conflict or a changed setting each change it at once. Only questions and answers are stored.

- **Examine asks early and keeps working.** It does not wait for an answer: it is one session for the whole batch, and the operator may be away. The app's hold does the waiting, and only for fields later stages depend on.

- **The lot must exist before its question**, so the operator sees the question in context. Examine already forms the draft lot (`propose_lot`) before it publishes the identity that starts Match; questions belong between those two steps.

- **The app decides when a lot moves on to Match**: once its identity is recorded and nothing that holds stages is unresolved. There is no "mark as proposed" step for an agent to forget.

- **An answer becomes the accepted value**, with the operator as its source.

- **Provisional values are confirmed before approval.**

A worked example from the discussion: Examine records quantity 50 at Low with one photo, and its question material is "How many resistors are in the bag?" with 50 (estimated from how full the bag is) and 100 (printed on the label, but the bag is opened). Quantity holds approval only. With Low set to provisional, the question is shown without holding anything and Research carries on. The operator answers 100, which becomes the accepted quantity.

## What exists today that this builds on

Paths are under `intake-server/src` unless they start with another package. Checked on 2026-12-18.

- **The `ask` tool** (`contracts/src/sessions.ts`, `SessionAskArgsV2`; steps in `contracts/src/processing.ts`). An agent already writes a title, up to four steps each with a prompt and a choice of two to six options, a number or text, whether "Something else" takes words, and up to five figures with a view and marks. Every step has a required `assumption`: what the agent keeps working on until it is answered. That is the provisional value, written as prose.
- **What `ask` lacks.** A question names only coarse `fields` (`markings`, `identity`, `quantity`, `research`, `images`), not one field and its candidate values. Nothing decides whether it holds anything. An answer does not become a field's accepted value by rule.
- **Asking twice is already refused** for the same subject and overlapping fields ("Questions are not asked twice" in `processing-agent-sessions`), and a question can name the one it replaces.
- **Holds.** Only Match holds stages today, per lot and stage, through the `waits` on a lot's Match row (`processing/match/gate.service.ts`, `matchGate`). The claim and every turn read that gate. A field hold on later stages can reuse it; a hold on approval belongs with Review's preparation checks.
- **Approval already has an operator step for quantity.** Examine's estimate reaches Review as a suggestion the operator must accept or replace ("Agent-attributed lot writes stay within draft authority" in `processing-lot-forming`).
- **Human facts already outrank agent readings** ("Human facts take precedence" in `processing-agent-sessions`): a session uses the operator's value or asks once, citing the conflict.

## Alternatives considered

- **Questions stay separate `ask` calls that name a field.** Smallest change. An agent can then mark a field Low and never ask, so the app would need a fallback for every such field.
- **The question rides on the field.** The Low or undetermined fact carries its own prompt and alternatives, and the app turns that into the question. The level and the question cannot disagree. A question's life is then tied to its fact, so a revised fact replaces its question. This was the preferred shape in the discussion; the choice is still open below.
- **Levels for display only, with a field's state read from its questions.** An open question with an assumed value is provisional, one without is unknown. It reuses `ask` almost as it is, but a heads-up with no question needs a new non-blocking notice.

## Relation to other work

- Needs `bi-070-confidence-and-sources-on-every-value`: the levels, the sources summary, a lot's facts apart from its identity, optional `why` and `alternatives` on each field, and "could not determine".
- [`bi-050-match-provisional-answers`](../../bi-050-match-provisional-answers/) (BI-050) plans a provisional answer and a confirm gate in Review › Ready for Match questions only. It should be built on this change's mechanism, so there is one. Whether it folds into this change is open.
- [`bi-048-match-with-examine`](../../bi-048-match-with-examine/) (BI-048) has Examine mark one option of a Match question "Examine suggests" with its reasons. That is the same idea as a Low value with alternatives, for one kind of question. It is independent and can go ahead.
- Every field that holds later stages makes its lot ready later than the rest of its batch. That is the case [`bi-068-join-running-lot-group-sessions`](../../bi-068-join-running-lot-group-sessions/) exists for.

## Open decisions

All settled on 2026-12-20 apart from where a provisional value's reason is read, which the proposal settles by assumption; [notes.md](notes.md) records the decisions (DF-1 to DF-7 and DF-10, and DF-11 decided on 2026-12-21). The list stays as the discussion recorded it.

- Whether Low defaults to provisional or holding.
- Which fields are important by default, and whether that is a setting. The plan for `bi-070-confidence-and-sources-on-every-value` already requires sources on identity values and quantity.
- Whether BI-050 folds into this change.
- How a field question relates to today's `ask` tool: a new argument naming the field, or question material carried on the fact itself.
- Whether Needs you also lists provisional values. Where the value itself shows it is decided below.
- Where a provisional value's reason is read: in the chip's popover beside the confidence reason, or in a tooltip on the unconfirmed value.

## Decided

- **How an outcome shows, "unconfirmed on the value, questions below it".** Mitch chose on 2026-12-19, from options on the Bench Intake Redesign board (section "Confidence and sources on every value"):
  - **The chip.** It shows confidence and sources only, never an outcome segment or border.
  - **A provisional value.** It is in use until it is confirmed at approval (in a field that does not ask, it is imported only once confirmed, DF-11). The value is italic with a dashed underline, and CSS adds a muted trailing `?`, so the `?` is not part of a copied value. A full row adds a light italic "Unconfirmed" after it; in a table the value alone carries it.
  - **A held value**, not yet used, shows as muted text without the dashed underline.
  - **A field that is asked about or holding work** gets a line under its row: a tinted box, blue for a question and orange for a hold. The box holds:

    - an icon and a label naming what waits: "Question", "Holds Match" or "Holds approval";
    - the question as a small faded italic quote, one line with an ellipsis, with the full text in its tooltip;
    - an Answer button.

    In a compact table the same strip sits in a sub-row under the row, with a filled "Answer ›" pill, and the whole strip can be clicked.
  - **A question that holds work** shows only as a hold, with no separate question state.
  - **A provisional value with a question** shows both: the dashed italic `?` on the value and the blue question line.
  - **Not chosen:** a pill beside the chip, an outline on the chip, a third segment on the chip, or a tint on the value with labelled icons.
  - **What it settles.** This answers where the heads-up for a provisional value appears: on the value, with any question or hold in a line under its row. Whether Needs you also lists provisional values is still open, above.

## Limit carried from BI-070

`bi-070-confidence-and-sources-on-every-value` publishes a lot's quantity, packaging, date code, condition and NOS signals as one `examine-facts/1` record that relies on the quantity field. An operator's quantity correction, or an answer to a quantity question, makes the whole record stale. When the lead's session has closed, Review then shows the other four fields as not given. This change decides what a stale field means field by field, so it either keeps the untouched four or opens a known issue for it.
