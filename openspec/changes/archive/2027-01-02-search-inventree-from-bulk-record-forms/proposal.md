# Let the bulk record forms search InvenTree

## Problem and intended outcome

Records can change a company, or a parameter template, on every Part that uses it. Both forms list only records the batch has read, so in a new batch they are empty until each one is read by its ID.

A record picked from InvenTree is read first, which takes a moment. If another Part starts using the company or template during that read, the save would change that Part too, though the operator never saw it listed. The two category forms have the same gap today: a category or parent saved by someone else during the read is replaced without a question.

After this change both bulk forms search InvenTree, and a pick in any of the four replaces only what was on screen when it was made, or was shown since and kept.

## Change identity and linked items

- Canonical change name: `search-inventree-from-bulk-record-forms`.
- Fixes #1531, #1863 and #1873.
- Related changes: `search-inventree-companies-and-templates` gave the pickers for one Part their search, and left these two forms out because they need this rule.

## Current behavior and evidence

- `CompanyEditor` and `TemplateEditor` list `companiesFor` and `partTemplates`, which hold only the batch's own.
- Each already keeps the Parts a choice was made over (`parts`) and asks about any that joined since (`PartsJoined`). The server refuses a save whose Parts differ (`requireBaseParts`, `contracts/src/records.ts`).
- `CategoryField` (`from`) and `CatalogueDraftEditor` (`bases`) do the same for a category. They take it when the choice arrives, which is after the read.
- `CataloguePicker` tells its form of a read from an effect, after the render that follows the click. A newer batch can arrive in that render.
- The Parts named on a record ("Applies to …") come from the batch the form edits (`scopeText`). The lots after "Used by" come from the Records answer, which is read separately and can be older or newer.

## Scope and non-goals

In scope: the two bulk forms' search; what all four forms take a pick to replace; the two fixtures in #1873.

Not in scope:

- Category parameter mappings, which still have to be read by ID (#1849).
- A lot's own pickers in Capture (#1850).
- Any server or contract change.

## Reuse and dependency assessment

No package applies. `RecordPicker` already searches for both kinds of record, and the forms already hold what they replace and ask about changes. Only the moment it is taken is new.

Rejected:

- **Asking on every save.** It lists exactly what will change, but adds a step when nothing has changed.
- **Reading first and choosing second.** It needs two picks, and would work differently from the seven pickers that already search.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-reference-selection`

## Impact and dependencies

Frontend only. No stored state.

## Open decisions and assumptions

None. This option was chosen on the condition that the starting point is what the operator can see.
