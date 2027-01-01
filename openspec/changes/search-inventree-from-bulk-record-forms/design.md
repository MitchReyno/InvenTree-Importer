# Design assessment

## Context and grounding

[The proposal](proposal.md) has the evidence. The change is small: one picker, one hook and four forms, with no stored state. What matters is the order of events, so that is where the tests are.

## Goals and constraints

- What a save replaces was on screen when the operator picked, or was shown since in the question and kept.
- A form with nothing chosen asks nothing.
- What a form shows follows what is saved. Nothing on screen is held back during a read.

## Decisions and alternatives

### D1. The picker reports a pick in the click

`CataloguePicker` calls `onReading(true)` from the handler that starts the read, with the props of the render the operator clicked. Before, an effect called it one render later, by when a newer batch may have arrived. The end of a read stays in the effect, so the choice reaches the form first.

It is called once however many picks follow while reading, because `PartCreationFields` counts the reads.

This also corrects the company forms for one Part, which take their value from the same call (`useFieldDraft`).

### D2. One hook holds what the form showed

`useShownAtPick(shown, setReading)` gives `shown` as it is, except during a read, when it gives what it was at the pick. Each form takes what its draft replaces from it, when the draft has none yet:

| Form                   | What it holds          | Where the draft keeps it |
| ---------------------- | ---------------------- | ------------------------ |
| `CompanyEditor`        | The Parts listed       | `parts`                  |
| `TemplateEditor`       | The Parts it can reach | `parts`                  |
| `CategoryField`        | The Part's category    | `from`                   |
| `CatalogueDraftEditor` | The draft as saved     | `bases.parent`           |

A second pick during a read keeps the first one's, which can only ask more. When a read ends with no choice, nothing is kept.

It holds only what a save is made over, never what is displayed. An earlier version in #1853 held both, and then dropped a later choice equal to the value it was still showing.

### D3. The Parts listed are the batch's

The record names its Parts from the same batch the form edits, so the two can't differ within a render. The lots after "Used by" can, and nothing is taken from them.

### D4. Controls during a read

As in the other forms, saving and answering the question wait for the read to end. Leaving Parts out stays live in the template form, since the pick doesn't replace it.

### D5. One hook tells the page of unsaved changes

Leaving a record is held back while it has an edit or a pick being read. `useUnsaved(edited, report)` owns both halves: an edit and the start of a read are told in the event that makes them, always as "edited or reading". Before, two hooks each worked this out in several places, and two gaps in a row were found in them.

The end of a read is told after the render that has its choice, so an edit it leaves is never let go in between. `CataloguePicker` ends each read it reported exactly once: when it succeeds, fails or is given up for another choice, or when the picker goes. A newer pick of an unread record carries the same report on.

`useFieldDraft`, the catalogue draft form and the identity answer use the hook, so the pickers for one Part get it with no other change. Capture's Part form isn't closed by a refresh and keeps its own draft.

### D6. A draft remembers what it sent only while that may have been saved

A draft notes the value it last sent, so the operator's own save whose answer was lost isn't taken for someone else's change. That note also stayed after a save that was certainly not applied. Someone else saving the same value then looked like the operator's own save, and the next pick replaced it unasked.

`sentAfter` now decides the note from how the save ended: kept when the answer was lost, otherwise only what an earlier lost save may have left. It serves every field draft, the category move and the new parameter. Each save resolves its own result through the batch's `editOrUnknown` command: the saved batch, `false` when it applied nothing, or `null` when that isn't known. Only a definite refusal gives `false`; anything else is unknown. Asking the batch afterwards whether anything is unconfirmed was tried and rejected, because an earlier save could answer for a later one. `edit` still gives `false` for both, because about ten other callers treat anything else as saved.

## State, authority and failure behavior

Nothing is stored. The server still refuses a save whose Parts or category differ from what it names, so a change the page hasn't read yet is refused, not overwritten.

## Verification strategy

- **Component:** each form finds a record in a batch that holds none to choose, asks about a change made during the read, and asks nothing when the read fails. `CataloguePicker` reports the pick with the render that was clicked.
- **Sequence:** the real `RecordDetail` over random orders of picks, reads ending or failing, other operators' changes, the batch and Records answers arriving separately and late, changes that arrive with the click, Keep mine, taking the new value and saves. Records can drop the open record with the click. A save may only change what was on screen at the pick, or in a question that was kept, and a record with an edit or a read stays open.
- **Browser:** both bulk forms by keyboard in a headless browser against the mock, in an isolated setup.

Core flows touched: None. What is stored and how it is saved don't change, only when a form asks.

## Migration, rollout and recovery

None needed.

## Risks and open decisions

- **A template still needs a mapping in each category**, which has to be read by its ID. That is #1849.
- Open decisions: none.
