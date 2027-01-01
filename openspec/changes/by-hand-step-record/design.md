# Design assessment

## Context and grounding

A small change to existing owners. No new architecture.

## Goals and constraints

See the [proposal](proposal.md). Advice to do something in InvenTree must be true of the record as it was last seen, and every part of a step's row must agree about it.

## Decisions and alternatives

### DR-1. The server answers which record, once

`goesOn` (`intake-server/src/review/step-record.service.ts`) gives the kind of record, its number and whether it was last found deleted, and the run's result carries that as `goes_on`. One exhaustive table says what each kind of step goes on, so a new kind doesn't compile without an answer. The page reads only that field, for the advice, the link beside it and the row's "On" link.

Rejected: a mark that only says the record was deleted. The page would still work out which record it is, in as many places as it needs one.

### DR-2. Only a step no round can send has one

A step has `goes_on` when its round made nothing of it and never will, no later round took it up and no lot can be prepared again for it. That covers more than `neverMade`: an order the operator left as it is was sent, so a later round may not take it up, but it can be completed by hand.

Any other step keeps the links it has. What sent it may still change, and the page that sets its value is the place to go.

### DR-3. A number counts only once its create is confirmed

A create whose reply was lost may have made another record than the one it names, so what goes on it has no `goes_on` and no advice. The same holds for a create that made nothing.

### DR-4. A record goes with its Part

InvenTree deletes a stock item and a manufacturer part with their Part, and a round that looks may ask only for the Part. So a stock step's record is also deleted when its line's Part is, and a manufacturer part's file when its manufacturer part's Part is.
InvenTree also deletes a company's manufacturer parts with it, so that file's record is deleted when the company the plan added it for is. A plan that uses a manufacturer part InvenTree already had doesn't name its company, so that one isn't followed.
Deleting a category or a location takes what is in it only when asked to, and a round can't tell which was chosen, so neither counts.

This reads what was last found of the Part or the company, not of the record. One moved to another Part in InvenTree before its old Part was deleted is taken for deleted too. See [the open items](#risks-and-open-items).

### DR-5. Archiving changes nothing

What is done in InvenTree isn't done in the batch, so an archived batch says and links the same. Advice to prepare again still goes.

### DR-6. Nothing is added to what is said already

A step ruled out by a deleted record says so itself, and that may be another record than the one it goes on, such as a template. It gets no advice, as before. Nor does a step that needs nobody.

## State, authority and failure behavior

Nothing new is stored. The fact is worked out on every read:

| Field                        | Meaning                                                                         | Worked out from                                                  | Ends when                                                                                                               | Read by                         | Invariant                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------- |
| `goes_on` on a step's result | The record in InvenTree the step goes on, and whether it was last found deleted | The plan, the round's confirmed creates, every round's last look | A lot can be prepared again for the step, or a later round takes it up. `deleted` ends when a later read has the record | `wayOn`, `fixPlace`, `recordOf` | Never beside `may_prepare_again` or `prepared_again`; absent while not known |

A deletion no round has looked for isn't known, so the link may open a page InvenTree says is gone. Reading InvenTree for each page view is out of proportion to that.

`goes_on` is optional, since most steps have none.

## Verification strategy

- `step-record.service.test.ts` has a row for every kind of step: its record there, deleted and not known.
- `way-on.test.ts` has a row for every kind too: what is said, when there is nothing to say, and the same once archived.
- `Added.test.tsx` checks each row's links: one to the record, and none once it is deleted.
- `round-outcomes.service.integration.test.ts` checks the field on a real round whose value no round can send, before and after another lot's round finds the Part deleted.

The core flow is approving and adding a round. Its flow tests don't change, since nothing sent does.

## Risks and open items

- **A record moved before its Part was deleted reads as deleted.** Somebody has to move it in InvenTree, then delete the Part it was on, and a round has to look for that Part. The row then gives no advice where there was some. It errs towards not sending anyone to a record that is gone.
  A later read of the record itself could correct it, but few rounds make one, so most cases would stay. The same rule on `main` marks a file a round did upload (`ownerOfTarget`), so one fix belongs to both. #1803 owns it.
- **The company of a manufacturer part InvenTree already had isn't followed.** The plan doesn't name it. #1459 owns it, with the files a round did upload.
