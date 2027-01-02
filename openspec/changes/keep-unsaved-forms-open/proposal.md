# Keep a form open exactly while it has unsaved work

## Problem and intended outcome

A form edits something in the batch: a Part's name, a lot's stock details, an agent's question. Another tab, or the agent, can take that away while the form is open. The forms treat this in opposite wrong ways:

- **Records** closes the form at once. Anything typed or chosen in it is lost without a word.
- **Review's answer form** stays, even after the operator discards the answer. It is then an empty form for a question nobody asks.

After this change one rule covers them all. A form whose subject has gone stays only while it holds unsaved work. It says why that can't be saved, and the operator can discard it.

## Change identity and linked items

- Canonical change name: `keep-unsaved-forms-open`.
- Fixes #1427 and #1476.
- Related change: `search-inventree-from-bulk-record-forms` found that the two bulk forms close this way too.

## Current behavior and evidence

- `RecordDetail` draws each form under a condition, such as the Part having a new spec or the lot not being retired. When the condition stops holding, React drops the form and its draft.
- `RecordsStage` keeps a whole record for unsaved work only when Records no longer lists it. Inside a kept record the same conditions still applied, so a retired lot's stock edit was lost there as well.
- `ExistingPartChanges` and `ExistingPartFills` already stay with unsaved work, each in its own way.
- In the session drawer, `nextPins` (`DrawerAnswers.tsx`) already drops a clean form whose question isn't open. `DecisionPanel` didn't.
- Each form of `RecordDetail` was made to lose its draft in a component test before the fix.

## Scope and non-goals

In scope: every form `RecordDetail` draws that can hold unsaved work, a parameter's row in the Part form, and the answer form in Review's lot panel.

Not in scope:

- What any form saves, and when it asks about a value saved elsewhere.
- Questions answered on a record's fields, and the changes and fills of an existing Part. They already stay.
- Which lot Review keeps open. One retired in another tab still closes, with anything unsaved in its panel (#1905).
- A choice made in a form that is still open, such as a drafted template retired elsewhere (#1908).
- Keeping a draft over a page reload.

## Reuse and dependency assessment

No package applies. The rule is one small hook over two that exist: `useDirtySources` knows whether a form has unsaved work, and `useFocusOnLeaving` moves the focus.

Rejected: reusing `useLastShown` for every form. It keeps rows of a list, and most of these are single forms with several inputs. It is used for the parameter rows.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `review-records`
- `review-workspace`

## Impact and dependencies

Frontend only. No stored state.

## Open decisions and assumptions

None.
