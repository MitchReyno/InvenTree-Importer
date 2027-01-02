# Change proposal

## Problem and intended outcome

A round adds a lot, and InvenTree refuses one of its steps, such as the stock item's note. No later round can send it, so Added says to add it in InvenTree. Nothing can record that this was done, so the round asks for ever ([#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702)). The same happens when the item was deleted before its note was sent, where there is nothing to do.

The operator can now answer such a step with "Done in InvenTree" or "Nothing to do". The round then stops asking for that step, and the answer can be taken back.

## Change identity and linked items

- Canonical change name: `record-step-done-by-hand`.
- Related changes: `one-answer-for-next-round` (draft [#1992](https://github.com/MitchReyno/InvenTree-Importer/pull/1992)) plans to name a file chosen after its lot was added. Its PR G can store the same answer for that file.
- Issues: #1702. [#1706](https://github.com/MitchReyno/InvenTree-Importer/issues/1706) is about which rounds the Batches page reads and shares no rule with this, so it gets its own small PR.

## Current behavior and evidence

- `contracts/src/run-outcome.ts` decides what a round needs (`roundNeed`). A step not made asks unless a later round took it up (`prepared_again`) or the server says nobody is needed (`needs_nobody`).
- `intake-server/src/review/step-record.service.ts` gives `goes_on`, the record in InvenTree, for a step no round can send. `frontend/src/changes/way-on.ts` turns that into the advice to do it by hand.
- The operator's existing answers (`create_not_made`, `record_kept_as_found`, `order_left_as_is`) are results in the executor's journal. They settle what became of a request. This answer is about something done outside the app, so it doesn't belong there.

## Scope and non-goals

In scope: the stored answer, the command that gives it and takes it back, its effect on what the round needs, and its place in Added.

Not in scope:

- Anything written to InvenTree, or when. Preparation doesn't read the answer.
- A late file (PR G of `one-answer-for-next-round`), or any other step that is only chosen and in no round.
- A step that was sent and then stopped for what InvenTree had by then, such as tags found changed after a lost update. A lost request may still land, so its result isn't certain. It goes on asking. An issue or completion of an order is the exception: it is only left as it was after a check found the order unchanged, so it can be answered.
- Answering several steps at once.

## Reuse and dependency assessment

No package applies: this is one append-only table and one command. The table follows `capture_bought_as`, whose latest row is the current one. The command follows `record-files.service.ts`: idempotent, under the round's decision lock, and checked against its revision.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `changes-commit`: a step to do by hand can be answered.

## Impact and dependencies

Contracts (two fields on a step, one command, client level 31), the intake server (migration `0136`, one table) and Added. No stored row changes shape, so no data is removed.

## Open decisions and assumptions

- Everyone who signs in acts as the one operator, as for every other answer. The answer keeps that operator's ID, and Added says "you".
