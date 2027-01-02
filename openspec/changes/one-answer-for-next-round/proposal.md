# One answer for a lot's next round

## Problem and intended outcome

Preparing a lot decides two things: what the round would send to InvenTree, and what stops it. Other pages need the same two answers before anyone presses Prepare. Each works them out from its own copy of some of the rules, so they disagree:

- Lots counts a lot as ready, then preparing it stops on its datasheet or image (#1492).
- Ready to add counts a lot that preparing has just stopped (#1437).
- Added says a step can be prepared again, and the next round then doesn't send it. Or it says to do a step by hand that the next round would send (#1874).
- A round asks for a whole PDF that no round would send any more (#1859), or for an order step that is done (#1951).
- A file chosen after its lot was added is never sent, and nothing says so (#1842).
- A round stops asking for a step that still has to be done, because a later round failed it too (#1952).

The outcome is one function on the server that gives both answers. Preparation, Lots, Ready to add and its count, the Batches page and Added all ask it. Where it can't tell, it says so, and a round that may need somebody keeps asking.

\#1827 showed the cost of copies. Six of its reviews in a row found one more case where its copy of the order rules was wrong, and that part was taken out again.

## Change identity and linked items

- Canonical change name: `one-answer-for-next-round`, without a BI number.
- Known issues: [#1437](https://github.com/MitchReyno/InvenTree-Importer/issues/1437), [#1492](https://github.com/MitchReyno/InvenTree-Importer/issues/1492), [#1842](https://github.com/MitchReyno/InvenTree-Importer/issues/1842), [#1859](https://github.com/MitchReyno/InvenTree-Importer/issues/1859), [#1874](https://github.com/MitchReyno/InvenTree-Importer/issues/1874), [#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951), [#1952](https://github.com/MitchReyno/InvenTree-Importer/issues/1952) and part of [#1988](https://github.com/MitchReyno/InvenTree-Importer/issues/1988). Their shared cause is the Tech Debt issue [#1990](https://github.com/MitchReyno/InvenTree-Importer/issues/1990).
- Nearby issues this plan doesn't fix: [#1225](https://github.com/MitchReyno/InvenTree-Importer/issues/1225) (`materialize` is one long function), [#1506](https://github.com/MitchReyno/InvenTree-Importer/issues/1506) and [#1706](https://github.com/MitchReyno/InvenTree-Importer/issues/1706) (what the Batches page says of older rounds), and [#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702) (no way to say a step was done by hand).
- Came before: `same-change-per-step` (#1827) and `round-asks-while-needed`.
- Related changes: [`bi-049-match-outcome-levels`](../bi-049-match-outcome-levels/), [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/) and [`keep-match-lots-answerable`](../keep-match-lots-answerable/) change what Match decides or what blocks a preparation. Each becomes one more fact the function reads. [`load-inventory-details-on-demand`](../load-inventory-details-on-demand/) changes when Records reads InvenTree, which this plan doesn't. None has to come first.

## Current behavior and evidence

The [design](design.md#where-this-is-worked-out-today) lists every place found, what it reads and where it differs from preparation. The main facts, read from `main` at `8b0b564ab`:

- **Preparation's rules can already run without InvenTree.** Approval plans the round again from the facts that preparation kept, reads nothing from InvenTree, and compares the result byte for byte (`approve-preparation.service.ts`).
- **Match keeps what its last search found** for each lot, with its time. That says whether the Part has an image, a datasheet and which parameters are missing. It doesn't say what preparing reads for a lot's confirmed changes.
- **No page knows about the image and datasheet stops.** They are decided only in `stage-plan.service.ts`, which only preparation and approval call.

What isn't proved: how long these reads take on a large real batch. The statement counts in the design come from a small test batch whose lots had no finished search. PR-C measures a searched one before it ships.

## Scope and non-goals

In scope: the function, moving each reader to it in PRs that can ship alone, and removing the copy each move replaces.

Not in scope:

- What is written to InvenTree, or when. Plans stay byte for byte the same.
- Reading InvenTree from a page. Lists go by what was last read.
- A round that sends only files for a lot already added (option A of the first decision).
- Recording that a step was done by hand. #1702 added that for a step a round has. A file with no step is left to PR-G.
- Splitting up `materialize` (#1225), or Records' own wording.
- The Python importer.

Rules that every PR keeps:

- A round with something the operator can still recover, answer or queue stays in attention. When the server can't tell, the round asks.
- A lost or uncertain write is never described as made.
- A step to do by hand doesn't go quiet because its lot went into a later round.

## Reuse and dependency assessment

| Option                                                                  | Goal fit and strengths                                                                                  | Limitations, risks and total adoption cost                                                                                                           | Evidence, checked 2027-01-02                                                                           | Unknowns                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| **Take preparation's own rules out as one pure function** (recommended) | One set of rules. Approval already runs them from kept facts, so the seam exists. Nothing new is stored | Preparation and approval are sensitive code. The first move has to leave every plan byte unchanged                                                   | `supportedPlan`, `existingPartScope` and `planOrder` are pure. `stageScope` mixes rules with its reads | Cost of Match's facts for a batch in one read |
| Run a real dry preparation from each page                               | Exactly what preparing would say                                                                        | Reads InvenTree for every lot on each page load, with a budget of 30 s for ten lots. Pages would depend on InvenTree being up                        | `lot-bought-as.service.ts` does this for one lot, when asked                                           | None                                          |
| Store each lot's answer and update it as things change                  | Cheapest pages                                                                                          | A stored copy of facts from Capture, Media, Match, Research and every round. Each writer would have to refresh it, and a missed one is this same bug | The [survey](design.md#where-this-is-worked-out-today) lists the inputs                                | None                                          |
| Keep the copies, and add a test that compares each with preparation     | Smallest change. Finds new differences                                                                  | Every rule change still has to be made in each copy. It finds disagreement but doesn't remove it                                                     | #1827 tested its copy with seeded sequences, and still needed its order rules taken out                | None                                          |

No package was looked for. These are the app's own rules about its own records, and a rules engine wouldn't supply the facts.

The first option wins because it is the only one with a single set of rules and no stored copy. It takes the comparison test from the last one, because that test is what makes each move safe to ship. The [design](design.md#dr-1-one-pure-function-preparation-included) has the details.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `changes-commit`: what every page says of a lot's next round, which rounds still ask, what Ready to add counts, and files chosen after a lot was added.
- `review-workspace`: what Lots says would stop a lot, and what it says of a lot a round has.
- `approval-preparation`: which stops hold review, and which hold only preparation and approval. This follows the answer chosen in the third decision.

## Impact and dependencies

- `intake-server/src/review/`: a new `next-round/` folder. Preparation, approval, Changes and the round outcomes call it.
- `intake-server/src/processing/match/`: one read that gives the last search's facts for all of a batch's lots.
- `intake-server/src/operator-review/`, `attention/` and `inbox/`: take the answer instead of working it out.
- `contracts/`: new fields on two reads. No write changes.
- `frontend/src/`: Lots, Ready to add and Added show what the server says. Their own rules go.
- No migration, no new stored state and no dependency.

## Open decisions and assumptions

None is open. On 2027-01-03 the owner chose the recommended answer to all five, as marked below, and approved PR-A to PR-D. **PR-E to PR-H aren't approved yet.** Work stops after PR-D so that the owner can decide on them.

Each choice belongs to the PR it names.

1. **A file chosen after its lot was added (#1842, PR-G).** No round can send it today.
   - **A.** Let a round send only files for a lot that is already added. This does the work for the operator. It needs its own plan, because approval, claims and the executor all expect a round to add stock.
   - **B (chosen).** Say it on the lot and on its round in Added, with the file's name and where to add it in InvenTree, and keep the round asking. Records already does this for a value confirmed after the lot was added. The file can be cleared, or the earlier one chosen again. #1702 lets the operator say that a step was done by hand, and PR-G can let them say it of the file too.
   - A can still follow B.
2. **A lot that preparing stopped (#1437, PR-E).**
   - **A (chosen).** It stays in Ready to add, where it can be ticked and prepared again, under what stopped it and when. The count leaves it out until the lot changes or preparing it works.
   - **B.** Count it, and rename the count to lots to prepare.
   - It can't simply leave the list, because fixing something in InvenTree changes nothing here. The operator would have no way to try again.
3. **Marking a lot reviewed while its image or datasheet is still to be chosen (#1492, PR-D).**
   - **A (chosen).** Allow it. Lots says what is missing, and Ready to add leaves the lot out until it is chosen. Review is about the facts on the lot, and refusing would stop people who review first and choose images later.
   - **B.** Refuse it, as for a missing quantity.
4. **An order the operator left as it is (#1951, PR-H).**
   - **A (chosen).** Its note, issue and completion stop being asked for once no lot is still to go on it. The operator has already said to leave it.
   - **B.** Keep asking until InvenTree shows that the order is complete or cancelled. Only a round reads the order, so with no lot left that could be never.
5. **When PR-A ships.** Chosen: first, and before the rest is decided. It is the only one of these where work that still has to be done disappears.

Assumed: a batch has at most 100 Parts and lots together, as the contracts limit it.
