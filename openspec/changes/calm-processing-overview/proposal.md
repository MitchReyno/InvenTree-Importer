# Change proposal

## Problem and intended outcome

An audit of the batch page found Processing's Overview hard to use. A large instruction box, two disabled buttons and a work picker come before what needs the operator. Four step labels sit under three bar segments. Pause all drops to its own line. Some status pills show a symbol and no word. Recent activity names what an agent did in general terms.

The operator should see first how the work is going and what needs them. The owner approved the design on 2 January 2027.

## Change identity and linked items

- Canonical change name: `calm-processing-overview`.
- Related changes: [calm-agent-sessions](../archive/2027-01-02-calm-agent-sessions/proposal.md) delivered the session page from the same audit.
- Step pages are a separate change.

## Current behavior and evidence

- `frontend/src/components/processing/ProcessingOverview.tsx` puts progress, instructions and the work picker in one card above Needs you.
- `frontend/src/components/processing/InstructionField.tsx` always shows its buttons and a three-line box.
- `frontend/src/components/ui/NeedsYou.tsx` shows a mark's symbol and hides its word.
- `frontend/src/processing/activity-words.ts` says "proposed an identity" without the identity.

## Scope and non-goals

Included: the Overview's layout, its Needs you list and instruction field, the words in Recent activity, and a menu for the batch's rarely used actions.

Excluded: step pages, how counts are worked out, and when "Updating…" shows.

## Reuse and dependency assessment

The existing reads hold everything shown, and the app has the cards and the "⋯" menu. No package is needed, so external research does not apply.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-workspace`

## Impact and dependencies

Frontend only.

## Open decisions and assumptions

None.
