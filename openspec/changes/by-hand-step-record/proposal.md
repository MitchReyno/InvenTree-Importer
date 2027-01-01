# Change proposal

## Problem and intended outcome

Some steps can't be sent by any round once their own round is over, such as a stock item's note that InvenTree refused. Added says to do such a step by hand in InvenTree, but links to Records, which says nothing of it ([#1518](https://github.com/MitchReyno/InvenTree-Importer/issues/1518)). It also says so when the record the step goes on has since been deleted.

Each such step should link to its record in InvenTree, or say that the record is gone.

## Change identity and linked items

- Canonical change name: `by-hand-step-record`.
- Related changes: `round-asks-while-needed`, which decides when a round asks and leaves where a step links to this one, and `same-change-per-step`, which owns the rest of [#1505](https://github.com/MitchReyno/InvenTree-Importer/issues/1505).

## Current behavior and evidence

- `BY_HAND` in `frontend/src/changes/way-on.ts` names the record, and `fixPlace` in `RoundOutcome.tsx` links the page in the app that set the value.
- The page works out the record itself, in `hasTarget` for the advice and again in `recordOf` for the row's "On" link. Neither knows that a later round found it deleted.
- An earlier attempt added the link and a `destination_deleted` mark. Review found the page then worked the record out in a third place, still linked a deleted Part, told the operator to put a barcode on a deleted item, and lost the explanation once the batch was archived.

## Scope and non-goals

In scope: what Added says of a step no round can send, and every link in that step's row.

Out of scope: which steps can be sent, when a round asks, what is written to InvenTree or when, and an answer that a step was done by hand ([#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702)). Also what Records says of a change to make by hand, and the deletion marks of a step a round did make ([#1458](https://github.com/MitchReyno/InvenTree-Importer/issues/1458), [#1459](https://github.com/MitchReyno/InvenTree-Importer/issues/1459)).

## Reuse and dependency assessment

External packages don't apply. The server already knows the record each effect is written to (`writtenTo`) and what any round of a source last found deleted (`lastFoundDeleted`). The page takes its record names and addresses from the table its provenance files use.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `changes-commit`: what a failure in Added says and links to once no round can send it.

## Impact and dependencies

Contracts, intake server and frontend. No migration and no change to a write. One new optional response field, `goes_on`, takes read level 31. The client level stays. It builds on `round-asks-while-needed`, so it merges after that one.

## Open decisions and assumptions

None.
