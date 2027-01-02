# Design assessment

## Context and grounding

A small change to existing owners. No new architecture, and nothing new is stored.

## Goals and constraints

See the [proposal](proposal.md). Hiding a round that needs someone is worse than showing one that doesn't, so what the server can't work out counts as different, or as still wanted.

## Decisions and alternatives

DR-1 to DR-4 don't apply to an order's steps or to made-up supplier parts. DR-5 does.

### DR-1. One function says what a step writes, where and for whom

`plannedWrite` (`intake-server/src/review/same-change.ts`) gives each kind of step its place, its value and who it is for. Two steps are the same change only when they would write the same thing to the same place. Both readers use it: whether a later round took a step up, and which lots still want it. Its `switch` and its tests' tables name every kind, so a new kind doesn't compile without an answer. For an order's steps and made-up supplier parts the answer is that it doesn't say (DR-5).

| Kind of step                                                                                                             | The same change when these match                                                                                                                                             | Wanted by                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `create_stock`, `link_stock_barcode`, `stock_tags`, `stock_note`                                                         | The lot                                                                                                                                                                      | That lot                                                                                     |
| `stock_attachment`                                                                                                       | The lot and the file                                                                                                                                                         | That lot, while its chosen file or photos include that one                                   |
| `create_part`                                                                                                            | The new Part's draft                                                                                                                                                         | Every lot of the Part                                                                        |
| `parameter`, `manufacturer`, `supplier`                                                                                  | The new Part's draft and the field, whatever its value; a parameter's field is its template. Once the Part is made, also the existing-Part kind below, for the value planned | Every lot of the Part, until one uses the made Part and chooses otherwise there              |
| `parameter_change`, `parameter_fill`                                                                                     | The Part, the parameter and the value; a fill and a change can match                                                                                                         | The lots whose last confirmation is that value                                               |
| `add_manufacturer_part`                                                                                                  | The Part, the company and the number                                                                                                                                         | The lots whose last confirmation is that company and number                                  |
| `add_supplier_part`                                                                                                      | The Part, the supplier, the SKU and the manufacturer part it is for                                                                                                          | The lots whose last confirmation is that supplier and SKU                                    |
| `part_image`                                                                                                             | The Part and the file version                                                                                                                                                | The lots whose chosen Part image is that version                                             |
| `datasheet_fill`                                                                                                         | The Part and the file; it can match an attachment                                                                                                                            | The lots of each of the batch's Parts, while that Part's chosen file is that one             |
| `manufacturer_datasheet`                                                                                                 | The Part, the manufacturer part, whole or pages, and the file                                                                                                                | The lots of the Part while its chosen file is that one, and that chose the manufacturer part |
| `part_attachment`                                                                                                        | The Part and the file                                                                                                                                                        | The lots of each of the batch's Parts, while that Part's chosen file is that one             |
| `create_location`, `create_company`, `create_manufacturer`, `create_category`, `create_template`, `create_category_link` | The draft                                                                                                                                                                    | The lots that want a step that needs it; for the batch's supplier, every lot                 |

- **Records are compared by InvenTree's number once both have one**, and by draft otherwise. A later plan may name a record only by its number. So a drafted company, a new Part, the manufacturer part made with it and one added to an existing Part each have the number that a round gave them (`madeBy`). Those rounds are the ones that had these lots, or that claimed the same new Part for another lot. A manufacturer part has one name, made of its Part, company and number as they are known by then, whether a round makes it with a new Part or adds it later.
- **Values are compared character for character.** A value is sent exactly as it was approved, and what InvenTree would store for another spelling can't be known. So `1%` and `1 %` are two changes.
- **A file is its bytes**, as preparation has it, so another upload of the same one is the same file. Only a Part's image is compared by version, because preparation takes two crops for two images.
- **Two of the batch's Parts can be one Part in InvenTree.** A round sends their datasheet once when they chose the same bytes. Each lot is then asked by the Part it is of in the batch, and by the one the step was planned from while its own never chose a file. A lot on another Part in InvenTree, or on a new one, goes by the one the step was planned from, whatever its own has. A lot with no Part for now may come back to either, so either file counts.
- **A Part has one image and one datasheet.** Choosing another picture replaces the first, as another value does. Attachments aren't slots in InvenTree, so each file is a change of its own there. The app still keeps one chosen file for a Part and one for a lot, beside the lot's photos.
- **Every file is wanted only while it is chosen**, and asks while the choice can't be read. This replaces the first agreed row, where a Part's or lot's file was always wanted. That gave it no way to end, which is #1505 again.
- **What a choice asks for is what preparation would send for it.** That is the one rule for files, and whole documents are its one exception. A lot's images and photos come from the function preparation uses, `currentImageSelections`.

  - A lot's file and its photos can be the same bytes, as one version, which is attached once, or as two, which are attached twice. Either choice keeps every such step wanted, because a file is its bytes. A photo whose crop isn't made yet may be that file, so it counts as wanted.
  - A PDF's pages bring the whole document they were cut from to a new Part, and beside a manufacturer part's datasheet, unless InvenTree would refuse its size. Then no step is planned for it. A document that was planned is wanted while the chosen file was cut from it, whatever that file is. A picture cropped from a page would not bring it, so this can ask for too much ([#1859](https://github.com/MitchReyno/InvenTree-Importer/issues/1859)), but never for too little. On a new Part the document is also wanted while it is chosen itself. On a manufacturer part it then goes as the datasheet, which is another place.
  - A datasheet for a manufacturer part on an existing Part needs two choices, the file and the part. If the round adds the part, the lot must have chosen that one. If InvenTree has it, the plan keeps only its number there, which can't be matched to a company and number, so any manufacturer part the lot chose on that Part counts. A lot that never chose one didn't ask for its datasheet.
  - A lot made by a split or merge takes over each of these choices by itself.

  Four things can't come from preparation, so they are decided here:

  - Which manufacturer part an existing one is, because the plan keeps only its number.
  - Whether InvenTree already has the image or datasheet, because that needs a new read of InvenTree. The step then asks until its choice is cleared.
  - The bytes of a crop that isn't made yet.
  - Whose file counts for a lot that moved to another Part, because preparation only plans for the Part a lot is on now.
- **A later round is looked for among those of any lot this round had,** whether or not that lot wanted the step, and of the new Part, record or file the step makes. A record the operator kept as found is never offered again, but a later round can still take its step up.
- **A later round that never made the change takes up less** (`takesUp`). It ends the step only for a lot the step was planned for, and only where the rule before this change did (`plansAgain`, kept unchanged): it planned the same operation key, or the same version of a file for the same Part of the batch. The key alone isn't enough, because a new Part's file has its draft in the key, and a datasheet its manufacturer part. Nobody may answer for the step in that later round, so otherwise this round goes on by its own lots and records, and both can ask. Matching more changes must not let more failed rounds end a step. A stock file of a lot split or merged since is the exception (`lotsSentFile`): the later round judges it by those same lots, so it asks whenever this one would.
- **A new Part's field leaves its value out**, because a draft has one value at a time and the field goes again with its Part.
- **Once a new Part is made, its steps are also those of a Part InvenTree has.** A lot can then use it as an existing one, and a later round sends the same thing under another kind: a parameter as a fill or change, a manufacturer or supplier part as an added one, and its PDF as the datasheet. So each new Part's step also matches that kind, with the value planned. Images and manufacturer part datasheets have one kind for both.

  - A file has one place on a Part, because preparation sends one copy of it, whether as the datasheet or as an attachment.
  - A new Part's supplier part is made as one of the manufacturer part the Part is to have, if any. So it matches only an added one that names the same manufacturer part, or none when the Part was to have none.
  - What a lot chose on the made Part replaces what the new Part was to have. A lot of the round that chose nothing there still wants that, and a lot split or merged from another takes over what that one wanted.
  - Once another round has the Part, Added offers none of its steps again, apart from a file of the Part that no round has (DR-4). A lot that uses such a Part as an existing one sends it only the file chosen, without the whole document its pages were cut from, unless it chooses that document itself. A lot that keeps the new Part still sends both.

Rejected: matching by operation key, which is #1717. Also rejected: matching by key and then comparing approved bytes, which would call a fill and a change of one value different.

### DR-2. A lot wants what it last chose

`wantedBy` (`intake-server/src/review/wanted-by.service.ts`) reads the last confirmation itself, not whether it still stands. A proposal gone stale was neither cleared nor replaced, so its value is still wanted.

- A lot of the round that never chose anything for that place didn't ask for the step.

- What a lot wants of a value or company part on a Part InvenTree has follows from two facts, read apart: the Part it uses now, and the last it chose on this one.

  | The lot now uses              | Last choice is this one | Cleared or replaced | Never chose here                      |
  | ----------------------------- | ----------------------- | ------------------- | ------------------------------------- |
  | This Part                     | Wants it                | Doesn't             | Takes what the lot it came from wants |
  | No Part for now               | Wants it: may come back | Doesn't             | Takes what the lot it came from wants |
  | Another Part, existing or new | Doesn't                 | Doesn't             | Doesn't                               |

- A lot that was split or merged hands what it wanted to the lots it went into, and they to theirs. Each lot on the way can choose otherwise or move to another Part, and hands on that instead. Only the lots still in the batch are named.

- The batch's own supplier is wanted by every lot, whatever else names it.

- While no lot has a recorded choice, nobody is known to want the step and it asks.

### DR-3. What ends a step

`nothingLeft` ends a step that no later round took up in this order:

1. A lot that wants it can go into a round: it asks.
2. No lot wants it: it ends.
3. It needed a record the operator kept: it ends.
4. It was to go on something its round made: it asks, since no round can send it while the lot still has the new Part.
5. Otherwise it ends once every lot that wants it is excluded, or went into a later round that was approved without it, or that failed at it too and asks for it itself.

A later round counts as going without a value or company part only if it was approved after that choice was last confirmed. Nothing records when a file was chosen, so a later round without the file ends nothing. Clearing or replacing the file does. A lot made by a split or merge that chose none of what the step was for went in without it, since it has no choice to clear.

"InvenTree had one already" isn't an end of its own. What it has may not be what the operator chose, so the choice is theirs to clear.

A lot made by a split or merge is never offered a step of the round it came from (DR-4). Its stock, tags, note, barcode, files and order line are its own, and never those of the lot it came from. So a later round takes a stock file up only for the lots it sends the file for, and for whatever those are split or merged into (`lotsSentFile`). While another half still wants the file, the step asks and names only that half.

### DR-4. The page reads the lots and guesses nothing

`wanted_by` carries the lots on each step that was never made, was kept as found or was left as it is, even when it is empty. Added names and links only those. Once a lot can take the step into another round, the list has only the lots that could, excluded ones too. It leaves out a lot a round has, and one made by a split or merge. The same list decides `may_prepare_again`, so the two can't disagree. Wanting a step and being able to send it are two questions. Wanting falls back on what a lot had before, so that a round goes on asking. Sending has no fallback (`wouldSend`): for a step on a Part InvenTree has, the lot must use that Part now and have chosen for it all the step would write. A file must be the one of the lot's own Part in the batch. A supplier part needs the manufacturer part it was planned with, or none when it had none. A lot that wants a step it can't send is still asked for, and told to do it in InvenTree.

`wouldSend` reads only what the lots chose for their Parts. Preparation reads two more things, so a step can be offered when no round would send them ([#1874](https://github.com/MitchReyno/InvenTree-Importer/issues/1874)):

- Match's answer. A round fills an empty parameter only for a lot answered Fill gaps.
- Which manufacturer part InvenTree has. The plan keeps its number, so any the lot chose on that Part counts.

Added made those offers before this change too. Reading the two here was rejected, because it would be another copy of preparation's rules. #1874 is to have both ask one function.

Only a lot the round had is offered a step, and only while no other round has the new Part, record or file it is for, as before this change. Nor is one offered once the plan of a later round of this round's lots has the same operation key, or the same file for the same Part of the batch (`plansSameStep`). That covers all that counted as taking the step up before this change (`plansAgain`, which compares a file's version and not its bytes), so every offer is one that was made before.

That check doesn't read what InvenTree has, so it is wrong in both directions at times, as it was before (#1874). The later round may have failed, or its image may have been removed since, and then preparation sends the step though Added doesn't offer it. Or one place may have two keys, and then Added offers what preparation won't send. A fill and a change of one parameter have two, and so do a new company and its record once it is made, and two of the batch's Parts that are one in InvenTree. So the spec lets Added leave an offer out, and doesn't say when it must.

Offering more was tried: a lot made by a split or merge, or on a Part made since, was offered what it chose itself. But whether its round sends that also depends on what other rounds have made by then, and three reviews in a row found another case. Such a lot can still send the step, and a round that does is noticed.

When every lot that could still send a step is excluded, Added says so of those, never of every lot. When one Part in InvenTree is two of the batch's, a change to it links to the Part record of the lot that wants it, not to the one the step was planned from. The field is optional in the contract because the other steps of a run don't have it.

### DR-5. An order's steps are judged as before

An order is issued and completed once for all its lots, lots join and leave it, and its later rounds can have none of this round's lots. Judging its steps by what each lot wants was built and taken out again. Six reviews in a row found faults in it, the last of them a round that went quiet while its order still had to be completed.

`order-step.ts` holds the rule from before this change: a step of an order, or a made-up supplier part, is for every lot of the round that could bring it, whatever they chose or left since. A later round takes it up when its plan has the same step (`plansSameStep`). `wanted_by` names all the lots it could be for. To be done by hand, it goes on the order its own round made or added to, and on none when another round made that. So it can ask for too long, and be offered when no round sends it, as it could before. [#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951) is to have one function that knows an order's lots and rounds.

## State, authority and failure behavior

Nothing new is stored. Each fact is worked out on every read. The table is for every step but an order's and made-up supplier parts, which go by DR-5:

| Field                               | Meaning                                                                              | Worked out from                                                                    | Ends when                                                                                             | Read by              | Invariant                                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `wanted_by` on a step's result      | The lots that still want it; with `may_prepare_again`, only those that could send it | The plan, confirmations, selections, lineage                                       | A lot clears or replaces its choice, moves to another Part, or is split                               | `lotsOf` in Added    | Only lots of the batch; empty while no choice is known                                                                                    |
| `needs_nobody` on a step's result   | No one has anything left to do                                                       | The above, claims, exclusions and the journal                                      | A lot chooses it again, is included again, or its claim is released                                   | `roundNeed`, `wayOn` | Only on a step that was never made; never while a lot that wants it can go into a round                                                   |
| `prepared_again` on a step's result | A later round was approved for the same change                                       | The plans of the later rounds that claimed any of this round's lots, or its record | Never, except that a stock file's ends when another lot split or merged from its own chooses it again | `roundNeed`, `wayOn` | That round's plan has a step for which `sameChange` holds, or sends the stock file for a lot that still wants it, and `takesUp` allows it |

## Risks / Trade-offs

All but the last three, and the three about what Added offers, ask for longer than they must:

- A whole document stays wanted while any file cut from it is chosen, even a picture that wouldn't bring it ([#1859](https://github.com/MitchReyno/InvenTree-Importer/issues/1859)). Clearing the file ends it. Telling the cases apart needed a copy of preparation's rule that reviews kept finding wrong.
- A new Part's whole document that wasn't attached doesn't go with its pages once its lots use that Part as an existing one. While the pages are chosen, the round asks until the document is added by hand and the file is cleared. Choosing the document itself sends it.
- A step on a stock item its round made, such as a barcode, can't be cleared. It asks until the operator can say it was done by hand ([#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702)).
- The batch's own supplier can't be cleared from one round, so a round that added its lots without it asks even after another supplier is chosen. It did before this change too.
- Added can offer a step again for a lot whose Match answer or manufacturer part has changed since, and its round then leaves it out ([#1874](https://github.com/MitchReyno/InvenTree-Importer/issues/1874)). It did before this change too, and the preview shows what will be sent.
- A lot with no Part for now is still offered its stock and what goes on that, such as its photos. It needs a Part before it can be prepared.
- A lot made by a split or merge, or on a new Part made since, isn't offered a step even when its round would send it. The step asks, and may say it won't be sent or to do it by hand. It did before this change too, and a round that sends it is still noticed ([#1874](https://github.com/MitchReyno/InvenTree-Importer/issues/1874)).
- When a lot made by a split or merge goes into a later round that fails as well, both rounds ask for its stock, tags, note and barcode until it is added. They did before this change too.
- An order's steps and made-up supplier parts can ask once they are done or nobody wants them ([#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951)). An order left as it is asks for good. They did before this change too.
- A lot outside the round that makes the same change in its own round isn't noticed. Nor is the number of a manufacturer part it added to an existing Part, so a datasheet sent there later isn't seen as this round's.
- A lot moved to another Part, existing or new, still wants the files it was to send to this one. The file can be cleared.
- A new Part's manufacturer part can be made by a round that had no file. Preparation adds no datasheet to it while the lot still has the new Part, so the first round asks until the file is cleared. Once the lot uses that Part as an existing one and confirms its manufacturer part, a round can add the datasheet, and takes the step up.
- A company the operator retired can't be compared, so a part chosen for it counts as no longer chosen. This ends the step, since no round can add a part for a retired company.
- A file chosen after its lot was added is never sent, and the round stops asking for the first one ([#1842](https://github.com/MitchReyno/InvenTree-Importer/issues/1842)). No round could send it before this change either. Going on asking would have no end until a step can be said to be done by hand (#1702).
- A later round that plans the same step for one of its lots ends it in the earlier round even if it fails too (`takesUp`). Once that later round's lot is excluded, neither asks ([#1952](https://github.com/MitchReyno/InvenTree-Importer/issues/1952)). It was so before this change too.

## Verification strategy

Core flows: None. Only what a page reads of a finished round changes.

- `same-change.test.ts` compares each kind with steps that write something else or somewhere else.
- `wanted-by.service.test.ts` has a row for every kind, in which another lot chose something different, and covers every cell of DR-2's table, for a lot of the round and for one split from it. A second table has every kind of file against chosen, cleared, replaced and unread. Each of the combinations in DR-1 has its own test.
- `wanted-by.service.integration.test.ts` checks DR-4's rule directly. It changes two lots' files, photos and manufacturer parts at random, and after each change compares what Added offers each lot again with what preparing that lot would send, supplier parts included. It also moves lots to another of the batch's Parts for the same Part in InvenTree. The two must match, except that a whole document may be wanted when it wouldn't be sent. It doesn't change Match answers, or manufacturer parts InvenTree has (#1874).
- `order-step.test.ts` covers DR-5's rule, and the `released-orders` and `promised-orders` tests of `prepare-selection.service` are as they were before this change.
- `nothing-left.service.test.ts` covers the order in DR-3.
- `prepare-selection.service.released-kinds.integration.test.ts` checks against real batches that every kind a round can lose is wanted and taken up again.
- `round-outcomes.service.integration.test.ts` checks #1717, and a cleared, replaced, excluded and split choice, files included, in attention, the header and the run.
- `prepare-selection.service.released-sequence.integration.test.ts` clears a change and chooses it again between random rounds, and checks who wants it after every step.
