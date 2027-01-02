# Design assessment

## Context and grounding

Preparation decides what a round sends. It works from five things: what the operator chose, the lots' review state, what earlier rounds did, what Match decided, and what InvenTree has. Other pages need the same decision before anyone prepares. None of them can call preparation, because it takes locks, reads InvenTree for up to 30 seconds and saves its result. So each has rules of its own.

Most of the rules in preparation don't need any of that. `supportedPlan` and `existingPartScope` are pure. So is `planOrder`. `stageScope` mixes its rules with five database reads. Approval already runs all of them from the facts that preparation kept.

This is a large change to existing owners. It adds no dependency and stores nothing new.

### Where this is worked out today

Found by searching `intake-server/src`, `contracts/src` and `frontend/src` at `8b0b564ab`. The search looked for every caller of `supportedPlan`, `stageScope`, `existingPartScope`, `planOrder`, `batchMaterials`, `materializeWithMedia`, `validationStanding`, `preparedAgain` and `roundNeed`. It also looked for every use of `may_prepare_again`, `review_state`, `readyLotIds`, `changes.ready` and the codes `unsupported_capability`, `source_history_unsettled` and `original_contribution_already_approved`.

Preparation and approval are the truth the rest are compared with: `prepare-selection.service.ts` and `approve-preparation.service.ts`, both calling `stage-plan.service.ts`.

| #  | Place                                                                                      | What it answers                                         | What it reads                                                | Where it differs from preparation                                                                                                                                                              |
| -- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | Lots: `operator-review/projection.service.ts`                                              | What blocks each lot                                    | Lot facts, earlier rounds                                    | Knows nothing of Match, images, datasheets or InvenTree (#1492). Leaves out stock detail problems and a target with no deployment. Names an unsettled round only when the lot isn't in a round |
| 2  | Changes: `review/manual.service.ts`                                                        | What blocks each lot, and which preparations still hold | As 1, and the deployment                                     | As 1. Leaves out warnings and stock detail problems. Gives both round codes where 1 gives one                                                                                                  |
| 3  | The count: `attention/projection.ts`                                                       | How many lots are ready to add                          | 1 and 2                                                      | As 2. Still counts a lot that preparing has just stopped (#1437)                                                                                                                               |
| 4  | Ready to add: `readyLotIds` in `frontend/src/changes/model.ts`, and `ManualWorkspace.tsx`  | Which lots can be ticked                                | 2. The last stopped preparation is only in the page's memory | As 2. Reloading the page forgets why preparing stopped                                                                                                                                         |
| 5  | Batches: `inbox/projection.service.ts`                                                     | How many lots are ready or blocked                      | 1                                                            | A third rule for ready: it counts warnings, and not the deployment                                                                                                                             |
| 6  | Mark reviewed: `review/mark-reviewed.service.ts`                                           | Whether a lot may be marked                             | Preparation's first check (`checkedSelection`)               | Doesn't know about images or datasheets. It doesn't have to (the third decision)                                                                                                               |
| 7  | Lots page: `frontend/src/operator/review-model.ts`                                         | Filters, and which lots can be selected                 | 1                                                            | As 1                                                                                                                                                                                           |
| 8  | Still wanted: `review/wanted-by.service.ts`, `same-change.ts`                              | Which lots still want a step a round didn't make        | The lots' choices                                            | Its own rules for files. Counts a picture cropped from a PDF as bringing the PDF (#1859). Says nothing of a file chosen later (#1842)                                                          |
| 9  | Offers: `wouldSend` in `wanted-by.service.ts`, `lotsToSend` in `round-outcomes.service.ts` | Whether preparing again would send it                   | The lots' choices                                            | Doesn't know Match's answer, which manufacturer part InvenTree has, or what other lots' rounds made. Never offers for a split lot (#1874)                                                      |
| 10 | Order steps: `review/order-step.ts`, `needing-lines.ts`                                    | The same two, for a purchase order                      | Which lots a step could be for                               | Doesn't look at which lots the next round would put on the order, or whether a round already issued or completed it (#1951)                                                                    |
| 11 | Taken up: `takesUp`, `plansAgain` and `lastAfter` in `round-outcomes.service.ts`           | Which later round ends a step                           | Later rounds' plans and results                              | A later round that failed it too still ends it, even once that round needs nobody (#1952)                                                                                                      |
| 12 | Records: `contracts/src/records-proposed.ts`                                               | Whether a fill or a file is ready                       | Match's last search, the lots' choices, rounds               | Agrees on fills. Doesn't say a stock image is needed                                                                                                                                           |
| 13 | Records page: `frontend/src/records/round-standing.ts`                                     | Whether a confirmed value can still be sent             | Each value's last round, InvenTree when the page reads it    | Agrees. Says to do it in InvenTree once the lot is added                                                                                                                                       |
| 14 | Bought as: `review/purchase-order/lot-bought-as.service.ts`                                | Which supplier part an order line would use             | Preparation's own functions, and InvenTree for one Part      | Agrees, because it calls the same functions. It is asked for one lot at a time                                                                                                                 |
| 15 | Match: `decisionModes` in `processing/match/outcome.ts`                                    | Which images and research a lot still needs             | Match's candidates                                           | Agrees today, through a separate statement of the same rule on when a Part needs an image                                                                                                      |
| 16 | Capture's list of lots: `lotState` in `frontend/src/processing/proposed-lots.ts`           | Whether a lot is ready, blocked or to review            | 1                                                            | A fourth rule for ready, in the browser. As 1                                                                                                                                                  |

Places 1 to 11 and 16 move to the function. That takes in the helpers each uses: `untickedReason` in `manual.service.ts`, and `readyLotIds`, `claimedLotIds`, `leftOutLots` and `issuesToSettle` in `frontend/src/changes/model.ts`, which go on sorting what the server says but decide nothing. 12 to 15 stay: they agree, and each answers a different question for its own page. The comparison test covers 12 and 15 so that they can't drift.

`frontend/src/changes/way-on.ts` stays too. It turns the server's answers into words, and drops an offer when the batch is archived or every lot is left out. It works out nothing about what would be sent.

Two more stay because they answer something else. `nothing-left.service.ts` says whether anybody can still do anything about a step, from who wants it and what its round made. `step-record.service.ts` says which record a step done by hand goes on. Pages that only show whether a lot was reviewed, such as `LotStatusChips.tsx`, aren't in the table.

Related, and also left: `ContinueCard.tsx` and `batchState.tsx` show place 5's count, and `latestInboxRound` speaks only of a batch's last round. #1706 is fixed apart from this plan, and changes none of it.

## Goals and constraints

See the [proposal](proposal.md). In short:

- One set of rules, with preparation as a caller of it.
- Plans stay byte for byte as they are.
- No page reads InvenTree for a list.
- What can't be told is said as not known. It never hides work.

## Decisions and alternatives

### DR-1. One pure function, preparation included

`nextRound(facts, lotIds)` lives in `intake-server/src/review/next-round/`. It reads nothing and takes no time of its own.

**What it takes.** `NextRoundFacts`, which the caller loads:

| Part        | What it holds                                                                                      | Loaded today by                                                  |
| ----------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `batch`     | The lots, their Parts, their facts and choices, and the warnings                                   | `batchMaterials`                                                 |
| `files`     | Chosen images, fills and attachments, with each file's kind, size and the document it was cut from | The five reads inside `stageScope`, and `selectedPartTransfers`  |
| `reviews`   | Whether each lot and its Part were reviewed as they are now                                        | `currentReviews`                                                 |
| `rounds`    | Which round has each lot, what earlier rounds made, and whether one is unsettled                   | `stockSourceHistory`, `madeByEarlierRounds`, `knownPartBindings` |
| `match`     | For each lot, whether Match has an answer in force, and what it is                                 | `validationStanding`, `batchMatchIn`                             |
| `inventory` | For each lot, what InvenTree has, **and how that is known** (DR-2)                                 | Preparation's reads, its kept facts, or Match's last search      |
| `order`     | What the batch asks of an order, and the order as last read                                        | `askedRound`, `readOrder`                                        |

**What it returns.** For each lot asked about:

```ts
interface LotNextRound {
  lotId: string
  /** What preparing would refuse it for, from facts that are known. */
  stops: Stop[]
  /** Every write its choices ask for, and what the next round would do with each. */
  asks: { write: PlannedWrite; answer: Answer }[]
  /** What would have to be read to be sure, and when InvenTree was last read. */
  notKnown: NotKnown[]
  checkedAt: Date | null
}

type Answer =
  | { kind: 'sends' }
  /** InvenTree has this very thing. */
  | { kind: 'already_there' }
  /** The lot wants it, and the next round would leave it out. */
  | { kind: 'left_out'; because: LeftOutReason }
  | { kind: 'not_known' }
```

`left_out` covers everything the lot wants that preparing it wouldn't send, and says why:

- what preparation quietly doesn't send, such as an image for a Part that has another one, or a fill once Match's answer is add stock;
- what it would stop on, such as a PDF for a Part that has another datasheet (`datasheet_present`). The stop is given too, for a lot no round has;
- what no round can send any more, such as the datasheet of a manufacturer part that an earlier round made with a new Part (`newPartMakers`).

Such a step is never offered again, and it still counts as wanted, so its round goes on asking. The lot shows the reason, also when a round has it.

`asks` is given whatever stops the lot, and for a lot that a round already has. That is what lets Added ask "does this lot still want the step?" (DR-5). `PlannedWrite` is the type #1827 added to say what a step writes and where.

It also returns the pieces `supportedPlan` needs, when nothing stops the round and nothing is unknown. Only preparation and approval use those.

Rejected: a dry preparation from each page, a stored answer for each lot, and keeping the copies with a test between them. The [proposal](proposal.md#reuse-and-dependency-assessment) compares them. Also rejected: putting the function in `contracts` so that the browser can run it. The browser would need every fact in the table above, and the server would still have to check.

### DR-2. Who reads InvenTree, and what happens when that is old or fails

Only preparation reads InvenTree, as now. Every fact about InvenTree says where it came from:

| Caller                                     | Where the facts come from                               | If the read failed                                         | If it is old                                                                            |
| ------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Preparation                                | Its own read, now                                       | The lot is stopped, as now                                 | Can't be                                                                                |
| Approval                                   | What the preparation kept                               | There is no preparation to approve                         | As now: approval trusts the preparation, and the executor reads again before each write |
| Lots, Ready to add, counts, Batches, Added | Match's last finished search for the lot, with its time | The facts are `not_known`. The search before it isn't used | Used, with the time shown. Preparing reads again and has the last word                  |

A preparation that stopped after that search may have seen something newer. DR-8 says when a page uses it.

Five rules follow for the pages:

1. **Not known never stops a lot.** It counts as ready, and the lot says InvenTree hasn't been checked. Preparing reads InvenTree itself, so a lot isn't held back because a page's facts are missing.
2. **Not known never ends a round's step.** The round keeps asking.
3. **An old read never takes the tick away.** Each fact carries where it came from, and the function marks a `Stop` as resting on Match's last search when any fact behind it did. Such a lot leaves the count, but it stays listed, can be ticked and says when InvenTree was last checked. Preparing it finds out. Nobody keeps a list of these stops. Today they would be a missing image or datasheet, a datasheet that is there already, and a fill that is no longer missing. Stops that rest only on the app's own facts do take the tick away, because preparing would say the same.
4. **What a round made since the search counts over the search.** When a lot's round gave the Part its image, the next lot of that Part needs none, whatever Match last saw. Preparation learns it from InvenTree, and the pages learn it from the round's journal.
5. **InvenTree having something never ends a round's step by itself.** The step isn't offered again, and the round keeps asking, as now. Somebody may have set the value by hand, and the operator says so on the round ([Answering a step to do by hand](../../specs/changes-commit/spec.md)).

Which manufacturer part a step goes on needs care, because Match's search keeps only the company and number of each one a Part has (`part_identities`), and whether that is all of them. The function compares what the lot chose with the one in the round's own plan, then with what rounds made since, then with that list. If they differ, the step is `left_out`. Only when none of the three says is it `not_known`.

Match's own state is a different matter, because the app knows it. Preparation stops a lot with an open Match question, a search still to run or no Match answer in force, and so do the pages. Today none of places 1 to 7 does.

Preparation makes that check in `validationStanding`, which locks the lot's Match row. A page can't take locks, so PR-C splits the decision from the lock. Preparation and approval go on locking first. A page reads the row in its own snapshot.

### DR-3. Some checks stay with preparation alone

Match's search doesn't answer everything that preparing reads. These stay in preparation, and a page can say "ready" when one of them will stop the lot:

- whether a new record's name is taken in InvenTree;
- the current value and row behind a confirmed change, and whether the Part is locked;
- whether a file sent earlier is still attached as it was sent;
- a parameter's units and choices;
- the purchase order as it is now;
- a new Part or stock item that Match's last search didn't find;
- the size of the whole plan;
- two ticked lots that choose a different image, datasheet or value for the same Part. Each can go alone, so neither is stopped until they are prepared together.

The list is kept in code as the codes only preparation may raise. The comparison test fails when preparation stops a lot with a code that is neither on the list nor in the function's answer. So the gap can't grow unseen. DR-8 covers the lots that fall in it.

### DR-4. Pages ask about one lot at a time

Preparation is asked about the lots that are ticked. A page is asked about each lot on its own, because nobody has ticked anything yet.

One case needs more. Two lots share a Part that has no image, and only one of them chose one. Alone, the other is stopped. Together, they go. So a `Stop` names the lots that would clear it (`clearedWith`). A lot whose only stops can be cleared by another ready lot counts as ready, and says which lot it has to go with. Sharing a Part means the same Part in InvenTree, as preparation has it, even when the batch has it twice.

Two lots can also clash: each chose a different image, datasheet, value or company part for the same Part. Each can go alone, so a page says nothing of it.

A `Stop` carries four facts about itself, each given separately. Pages read these and decide nothing from the code:

- **Who clears it:** the operator, the app by itself, or nobody, because a round has the lot or the operator left it out.
- **Whether it holds review.** It does exactly when `checkedSelection` raises it, as now. Everything else may still be open when a lot is marked reviewed.
- **What it rests on:** the app's own facts, Match's last search, or a read only preparation makes.
- **Whether it is about the lot,** or about the whole round or app.

| What stops it                                      | Codes today                                                                                                                                                                                            | Cleared by   | Holds review | Rests on                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------ | -------------------------------------------------------------------- |
| The lot's own facts, or a warning still open       | Those of `materialize` and `stock-details.ts`, such as `quantity_required`; `warning_unresolved`; `media_scope_limit`, `media_storage_unavailable` and `company_logo_unavailable` from the lot's media | The operator | Yes          | The app                                                              |
| A photo or file still being made ready             | `media_not_ready` while one is queued or being decoded                                                                                                                                                 | Itself       | Yes          | The app                                                              |
| A photo or file that can't be used                 | `media_not_ready` for one whose decoding ended without a usable result                                                                                                                                 | The operator | Yes          | The app                                                              |
| A chosen image still being cropped                 | `image_not_ready` while its crop or photo is queued or being decoded                                                                                                                                   | Itself       | No           | The app                                                              |
| An image, file or value to choose or clear         | `stock_image_required`, `stock_image_limit`, `image_derivation_failed`, `image_source_outside_lot`, `invalid_parameter_fill`                                                                           | The operator | No           | The app                                                              |
| The same, going by what InvenTree has              | `part_image_required`, `datasheet_file_required`, `datasheet_present`, `parameter_fill_no_longer_missing`                                                                                              | The operator | No           | Match's search for a Part InvenTree has, the app for a new one       |
| Match waits for the operator                       | `match_question_open`, `match_not_searched`, `match_outcome_unsettled`, `match_already_imported`, `match_target_disagrees`                                                                             | The operator | No           | The app                                                              |
| Match is at work                                   | `match_search_pending`, `match_identity_work_pending`, `match_identity_stale`, `match_binding_changed`                                                                                                 | Itself       | No           | The app                                                              |
| New records or the order can't be made as they are | The checks preparation makes after review and before it reads InvenTree, such as `supplier_draft_repeated`, `part_text_unsupported`, `part_parameter_repeated` and `order_supplier_missing`            | The operator | No           | The app. The order's settings and the batch's records aren't one lot |
| The lot is left out                                | `lot_excluded`                                                                                                                                                                                         | Nobody       | Yes          | The app                                                              |
| A round has the lot, or isn't settled              | `original_contribution_already_approved`, `source_history_unsettled`                                                                                                                                   | Nobody       | Yes          | The app                                                              |
| The app can't add stock at all                     | `unsupported_capability`                                                                                                                                                                               | Setup        | Yes          | The app, and not one lot                                             |
| Ticked lots clash                                  | `part_image_choice_required`, `datasheet_choice_required`, `parameter_choice_required`, `company_part_choice_required`                                                                                 | The operator | No           | The selection, and not one lot                                       |
| Found only by preparing                            | DR-3's list                                                                                                                                                                                            | The operator | No           | Preparation's own read                                               |

What each page does follows from those facts:

- **Mark reviewed** is disabled while any stop holds review.
- **Lots' Blocking group and Batches' blocked count** have the lots with a stop that the operator clears and that is about the lot. A lot with only stops that clear by themselves is shown as waiting. A lot left out is shown as left out, and no longer counts as blocked on Batches. A lot a round has is shown with the round.
- **Ready** needs no stop at all, and the lot and its Part reviewed.
- **The tick** is taken away by every stop but one that rests on Match's search or on an earlier preparation.
- **A stop that isn't about one lot** is shown once for the page. With no way to add stock, no lot counts as ready, and none counts as blocked for that.

One code can be raised in different situations. `media_not_ready` covers a photo being decoded and one that never will be, and `media_scope_limit` is about a lot's own media in one place and the whole round in another. So these facts go with the row, not the code. In code, the rows are a closed list, and nothing can raise a stop without naming its row. Two rules settle a doubtful one:

- **A stop clears by itself only while something is known to be at work on it.** Otherwise it waits for the operator, and the lot is blocked.
- **Review is held only by what `checkedSelection` raises.** A test checks each row against it.

The codes named above are where PR-B starts. Task 2.1's list completes them.

### DR-5. Four questions, kept apart

\#1827 took so many reviews because one piece of code answered several questions at once. Each now has one owner:

| Question                              | Answered by                                                              |
| ------------------------------------- | ------------------------------------------------------------------------ |
| What would the lot's next round send? | `asks` with the answer `sends`                                           |
| What would stop it?                   | `stops`                                                                  |
| Does anyone still want a step?        | `asks`, with any answer, and whatever stops the lot                      |
| Has a later round taken the step up?  | What later rounds planned and did (DR-6). The function has no part in it |

What each answer means for each question that reads `asks`:

| Answer          | Offered again in Added                    | Still wanted by the lot | Named as a late file (DR-9) |
| --------------- | ----------------------------------------- | ----------------------- | --------------------------- |
| `sends`         | Yes                                       | Yes                     | Yes                         |
| `not_known`     | Yes, saying InvenTree hasn't been checked | Yes                     | Yes                         |
| `left_out`      | No                                        | Yes                     | No                          |
| `already_there` | No                                        | Yes                     | No                          |
| Not in `asks`   | No                                        | No                      | No                          |

So a step stops being wanted only when the lot's choices no longer ask for it.

The third question keeps some of #1827's code, because preparation has no say in it. A lot made by a split takes over what the first lot wanted. A lot with no Part for now still wants what it chose. Both stay in `wantedBy`. What goes is its separate reading of what each choice means.

A lot moved to another of the batch's Parts also stays as it is, and can ask for too long. That part of #1988 is left, because ending it would hide a file that the first Part still has chosen.

### DR-6. A later round ends a step only while it made it or still asks (#1952)

Today the last later round that planned the same change ends the earlier round's step, even if it failed too. If that later round then needs nobody, because its only lot is excluded, neither asks.

The new rule looks at the later rounds from the newest back. The first of these to hold ends the earlier step:

- it made the change, or its result isn't known yet;
- the operator kept a record there as it was found. That answers for every step of that round which needed the record, but not for a lot that round never had;
- the operator answered for the step there by hand, and the same answer given in the earlier round would count: no lot that isn't excluded can send the earlier step again, and no lot that wants it has chosen it again since;
- it still asks for the step itself, or a still later round took the step up from it.

A later round that never made the change must also have been doing the same step for a lot the earlier step was for, as now.

If none holds, the earlier round's step is judged by its own lots and records, as if there were no later round. The same rule goes for an order's steps, and for each half of a split lot whose stock file a later round sends.

Each round's answer now depends on later ones, so they are worked out newest first and kept for the length of one read. Nothing is stored.

This needs nothing else in the plan. It is PR-A, and should ship first.

Rejected: letting a later round count the records that earlier rounds made. The issue offers that too. It would make the later round ask for a step on a record it never made, and name the wrong round.

### DR-7. An order's steps belong to the order (#1951)

- **A line, or a made-up supplier part,** is wanted by its lot while that lot's next round would put it on this order.
- **The step that makes the order,** and everything else on an order that was never made, is wanted while a lot is still to go on the order. With no such lot, nobody is needed.
- **The note, issue and completion of an order that InvenTree has or may have** belong to the order, not to a lot. Each ends when any round of the batch made it, or when a round has read the order as cancelled, lost, returned or deleted (`hasEnded`, and a read that finds it gone). Reading it as issued or complete also ends the issue, and reading it as complete ends the completion. Neither says anything of the note. All three end when the operator left the order as it is and no lot is still to go on it, which is what the owner chose in the fourth decision. Until then they ask.
- **They are offered again** only while some lot's next round would go on the order.

What the order looks like comes from what a round last read (`round-order.service.ts`). If InvenTree has or may have the order and no round has read it, it isn't known, and the step keeps asking.

Commit `3de1b8e7e` on `feat/same-change-per-step-2` has the earlier attempt and a seeded test of order steps. The test is the starting point, and the rules aren't.

### DR-8. A lot that preparing stopped (#1437)

What stopped a lot is already kept: `manual_prepare_command` has the exact facts it was prepared from, and `manual_prepare_outcome` has the answer. Ready to add uses the newest stopped preparation that covers a lot. What its reason may do depends on what it rests on (DR-4):

- **The app's own facts.** It is never used. The function gives the stop itself, from the facts as they are now. So choosing "No attachment for this Part", or a crop that finishes, clears it at once.
- **What InvenTree has, where Match's search says too.** A preparation newer than that search looked later. The function takes the fact it found, such as that the Part has no image, in place of the older one, and decides again. So the lot is ready once its image is chosen, on it or on another ready lot.
- **Ticked lots that clash.** It is shown once, with the lots it names, and takes none of them out of the count. Each can go alone.
- **What only preparing finds.** It is shown on the lot, with its time, and takes it out of the count.

The last two are dropped when a newer preparation has the lot, its facts or its Part's change, Match's answer for it changes, Match searches for it again, or the batch's settings are saved. The facts don't say when a value or a company part was confirmed, and confirming the same one again is how `made_change_undone` is cleared. So they are also dropped once the operator has confirmed or cleared anything for the lot since (`confirmationTimes`).

Dropping a reason too early only means that preparing finds it again. Keeping it too long tells the operator that what they did didn't work. So when in doubt it is dropped.

The command doesn't keep what the batch asked of its order, which is why any later save of the settings counts. It keeps the facts of the whole selection, so they are compared for each lot and Part, and editing one lot doesn't clear another's reason.

A preparation that is stopped before it reads InvenTree keeps nothing. Everything that stops one there is the app's own fact, such as Match's state or a file sent earlier, so the function gives it by itself. A reason found both ways is shown once. A preparation stopped for more than 100 reasons keeps them in pages, and the reader follows those, or each lot past the first page would count as ready again.

Only a reason that names the lot, or its Part, takes it out of the count. One that stopped the whole round, such as InvenTree not answering, is shown above the list and changes no count. Otherwise one outage would empty it.

The lot stays in the list and can be ticked. The count leaves it out. The owner chose this in the second decision.

Ticking and preparing it again is the only way to find out that something was fixed in InvenTree, so the page says that.

### DR-9. A file chosen after its lot was added (#1842)

For a lot that a round has added, `asks` still says what its choices ask for. A file there that no round sent or has a step for, and that no lot still to be added would send, is one that nobody will send. The function judges it as if the lot were still to be added to its Part as the Part is now. That the lot, or the Part, was made by a round doesn't count against the file. DR-5's table says which answers name it. So:

- A PDF chosen for a lot that only adds stock is named, because it would go as a plain attachment of the Part.
- An image chosen after the Part's first image failed is named, because the Part still has none.
- An image chosen for a Part that has another one is `left_out`, and isn't named. Two lots of one Part may each choose an image, and only the first goes. The lot says why.

It is shown on the lot and on the last round that had the lot, with its name and where to add it in InvenTree. That round asks.

A round that made everything it was approved for can now ask only for such a file. `roundNeed` and `attention/projection.ts` need a word of their own for that, since saying something wasn't made would be wrong.

It stops when a round has sent those bytes to that Part or lot, when the file is cleared, or when the one already sent is chosen again. An answer by hand is kept for a step of a round, and such a file has none, so PR-G decides whether to keep one for it.

The owner chose this in the first decision. Values need no such rule, because Records already says it for them (place 13).

### DR-10. Keeping the pages cheap

Today, counted on a test batch of a few lots with the recorder in `manual.service.read-counts.integration.test.ts`:

| Read                | Statements for the batch | For each extra lot                                                                               |
| ------------------- | ------------------------ | ------------------------------------------------------------------------------------------------ |
| Changes             | 81                       | 1                                                                                                |
| Lots                | 76                       | 0                                                                                                |
| Match, for the page | 37                       | Not counted: these lots had no finished search. From the code, a searched lot takes several each |

Calling Match's page read from Lots would make it slower with every lot. So PR-C adds one read that takes the last search's facts for all of a batch's lots together. The limits, checked by that test on lots that have been searched:

- At most 10 more statements for each of Changes and Lots, however many lots there are.
- Nothing more for each extra lot.
- Batches works out Lots for each batch it lists, at most ten. So its page pays the first limit up to ten times, and the test counts that page too.
- Attention reads Lots and Changes in one snapshot, where a repeated statement is answered from the first. So it pays once.

Two of the reads that preparation makes run once for each lot today: Research's current datasheet, and what `validationStanding` reads of Match. The loader has to make each of them one read for the batch.

The function itself runs once for each lot. A batch has at most 100 Parts and lots.

If the limits can't be met, PR-C stops and the plan is changed first.

## State, authority and failure behavior

**Stored state:** none added or changed, so there is no state table. Everything above is worked out from records that are there already.

**Authority:** only a preparation, approved as it was shown, can lead to a write. What a page says is never used by a command. Preparation and approval load their own facts, under their own locks, in the order they do now.

**Who may see what:** a stop that names an earlier round goes through `redactRuns`, as now.

**When facts can't be read:** a damaged record fails the read, as now. A batch that can't be read is still listed on Batches with no work shown.

**Two reads at once:** each page works from one snapshot, so its own answers agree. A preparation started later can differ, and wins.

## Verification strategy

**The comparison test** is the main evidence. `next-round.parity.integration.test.ts` builds batches from a seed with lots that share Parts, splits, changed choices, excluded lots and earlier rounds that failed. The earlier rounds also include ones that worked, on the same Part. For each lot, and for pairs of lots that share a Part, it takes the page's answer and then really prepares them against the fake InvenTree. It checks that:

- when preparation makes a plan, the page named no stop but one that rests on an older search, and every write in the plan is one the page said `sends` or `not_known`;
- every write the page said `sends` is in the plan, and none it said was `left_out` or `already_there`;
- a lot that preparation makes a plan for could be ticked on the page, whatever changed in InvenTree since the search;
- when preparation stops the lot, the page gave the same code, or the code is on DR-3's list;
- with InvenTree unchanged since Match's search, `not_known` appears only where DR-3 or a missing search explains it. Without this, a function that never knows anything would pass.

Some seeds change the fake InvenTree between the search and the preparation, both adding and removing images, datasheets, values and manufacturer parts. There the page may be wrong only about what changed.

**That a step never goes quiet** is checked by `prepare-selection.service.released-sequence.integration.test.ts`, which gains one rule. After every event, a change that a round planned, that no round made and that nobody answered for is asked for by at least one round, for as long as any round would ask for it alone. It works that out from the rounds' journals, not from the code under test.

**Each issue** gets a regression test from its own examples. Every scenario #1827 added to the spec keeps its test. Where this plan changes what a scenario says, the spec delta shows it.

**Plans stay the same:** PR-B changes no expected value in the existing plan, preview and approval tests.

What this can't show: behaviour against a real InvenTree, and timing on a large real batch.

Core flows touched:

| Flow                   | What changes                                                     | Evidence                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval-prepare`     | The rules move. What it does stays                               | `stage-preparation.integration.test.ts` and `prepare-selection.service.catalogue.integration.test.ts`, unchanged. The comparison test is added |
| `apply-run`            | Nothing in applying. What a round says it still needs            | `prepare-selection.service.integration.test.ts`; `e2e/journeys/review-apply.spec.ts`                                                           |
| `apply-purchase-order` | What a round says of its order's steps                           | `prepare-selection.service.promised-orders.integration.test.ts`, extended; `App.purchase-order.feature.test.tsx`                               |
| `review-lots-records`  | Lots says what would stop a lot                                  | `operator-review.integration.test.ts` and `App.capture-review.feature.test.tsx`, both extended                                                 |
| `batch-navigation`     | The Ready to add count                                           | `App.navigation.feature.test.tsx`, extended                                                                                                    |
| `workflow-status`      | Nothing in the header's code. Which rounds need somebody changes | `ProcessingShell.feature.test.tsx` already covers the header; the rule is covered by `round-outcomes.service.integration.test.ts`              |

## What the operator will see

| Today                                                                            | After                                                                    | PR |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -- |
| A round goes quiet when a later one failed the same step and its lot is excluded | The first round asks again                                               | A  |
| Added offers a step that the next round won't send, or doesn't offer one it will | The offer matches what preparing does, as far as InvenTree was last read | C  |
| A lot with no stock image is ready, then preparing stops it                      | Lots says what is missing, and Ready to add leaves it out                | D  |
| A lot with an open Match question can count as ready, then preparing stops it    | The same                                                                 | D  |
| An excluded lot counts as blocked on Batches                                     | It counts as neither blocked nor ready                                   | D  |
| "Inspect the earlier original run before approving more stock."                  | "Approved in round 2", with a link to the round                          | D  |
| "Ready to add 1" beside "1 lot can't be approved yet"                            | "Ready to add 0". The lot is still listed, with what stopped it and when | E  |
| A round asks for a whole PDF that no round would send                            | It stops asking                                                          | F  |
| A file chosen after its lot was added is never mentioned                         | The lot and its round name it, and say where to add it                   | G  |
| A round asks for an order that is already complete                               | It stops asking                                                          | H  |

## Migration, rollout and recovery

- No migration. No stored row changes, and none has to be removed.
- PR-B keeps plans byte for byte, so a preparation made before it can still be approved.
- New fields on reads are optional, so a tab left open keeps working until it reloads. A lot that a round has keeps its `original_contribution_already_approved` code, with new words, because an open tab tells added lots by it.
- Each PR can be reverted alone, newest first. Nothing it leaves behind depends on it.
- Guides to correct as each part lands: `intake-server/ARCHITECTURE.md` (operator review, and exact approval), `intake-server/src/execution/claims.md` (how a later round counts) and `frontend/ARCHITECTURE.md` (Changes). The new folder gets a short README with DR-2's table and DR-5's.

## Risks and limits

| Risk                                                                  | What limits it                                                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-B changes a plan by accident, in the code that decides every write | It moves code and changes no rule. Existing expected bytes stay as they are. Approval compares bytes, so a difference refuses rather than writes |
| A round goes quiet that shouldn't                                     | DR-2's rules 2 and 5, and the sequence test's new rule. PR-A lands before any other rule changes                                                 |
| PR-A makes rounds ask again that are quiet today                      | That is the fix. It can also bring back a round that nobody needs, which the owner has said is the better mistake                                |
| Pages get slower                                                      | DR-10's limits are in a test. PR-C stops if it can't meet them                                                                                   |
| A page says ready and preparing still stops the lot                   | It can, for DR-3's list and for anything changed in InvenTree since. PR-E then says so                                                           |
| Order rules take another long run of reviews                          | PR-H comes last and alone. If two reviews in a row find the same kind of problem, it stops and #1951 stays open. Nothing else waits for it       |
| Other changes edit the same files                                     | PRs are small and land in order. `bi-049`, `bi-050` and `keep-match-lots-answerable` each add a fact, not a rule in a page                       |

Limits this plan accepts:

- The rest of #1988 stays open: a lot moved to another Part, a batch whose supplier changed, and split lots asked for twice.
- A page can be wrong about InvenTree until Match next searches for the lot, which Check again in Match asks for. Preparing reads InvenTree afresh, but the pages learn from it only what stopped it (DR-8). Neither keeps a lot from being ticked.
- \#1842's file can only be ended by clearing it or choosing the sent one, unless PR-G lets the operator answer for it.

The owner's decisions are in the [proposal](proposal.md#open-decisions-and-assumptions). PR-E to PR-H still need approval.
