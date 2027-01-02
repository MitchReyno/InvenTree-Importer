# Design assessment

## Context and grounding

Several places in Match ask whether a lot's question still stands, and each asked about a different set of amendments. A lot is stuck when an answer is refused for a reason the sweep doesn't look for. The [notes](notes.md) list every such place.

## Goals and constraints

See the [proposal](proposal.md). An answer against stale evidence must still be refused, and a sweep must not search a lot again while nothing has changed.

## Decisions and alternatives

### DA-1. One rule for the amendments behind a lot

`staleBehind` (`match/amendment-currentness.service.ts`) gives the stale amendments a lot stands on: those merged into its identity, and the one that opened its question. Answers are refused while there is one, Check again searches while there is one, and the sweep requests a search for the same lots, through the same rule in SQL (`AMENDMENTS_BEHIND`). So whatever refuses an answer also brings a new question.

**Rejected:** closing the question in the transaction that marks the amendment stale. An amendment can stop being current with no such write, and those transactions don't hold the locks Match needs.

### DA-2. The sweep acts on a question once

A search that can't read InvenTree leaves the question open and the lot `unavailable`. The sweep counts a question only while the lot's state is `question`, so it doesn't search such a lot again. The operator is shown that InvenTree couldn't be read, and Check again searches. The same condition covers a question asked because a round had added the lot (`contributionReleased`), which was searched again on every pass. Answers now ask the same, so one given after the round is over waits for the search. They ask without the source's guard, which `intake-server/src/execution/claims.md` requires of a writer whose write a release would make wrong, such as an approval. An answer makes no claim and the round's end doesn't read it, so a round that ends between the check and the save leaves what it would if the answer had come just before. A lot answered as already imported while its round ran is asked about again either way (DA-9).

### DA-3. The drop is told as before

Closing a question whose amendment is stale (`closeQuestion`) tells Research and the Examine lead through the existing notice, and the brief lists what it said. It is told there, not where the search is requested, because the amendment can go stale while that search runs. It isn't told when the identity the question was about has been replaced since its search, as for a merged amendment. `baseReplacedSince` asks that of every search since, because a correction made after another lapsed can have the same revision. Without that its finding would disappear, since the session that gave it isn't told when it goes stale. The notice says Match no longer uses the amendment, for the identity or for a question.

### DA-4. What a question rests on follows its search

A question is asked from one search, and everything it rests on is found through that search's generation: the identity, the keys, why it was asked and the amendment that opened it. The amendment was the exception. Its settlement names the question's id, and Decide again asks the same question from the same search under a new id, so nothing found the amendment any more. `selectQuestionProposals`, `AMENDMENTS_BEHIND` and `selectHeldAmendments` now go through the generation.

A question also stops taking answers when Capture binds its lot elsewhere, until Match has searched for the new binding. What happens then depends on where the question came from:

- One a search asked from what it found stays when the new search finds the same. Its candidates have just been checked for the new Part, so an answer to it is current, and the operator keeps the question they were reading.
- One an amendment opened was never found by a search. `openMatchQuestion` stores the binding it is asked under, for Decide again as for the first time, and it is asked anew or closed under another.

Settlement compares the stored binding with the one Match searched under, not with Capture's at that moment. The sweep compares Capture with Match's binding, so a question kept under that one is found as soon as Capture differs from it. Compared with Capture, a draft named back while its lot was being searched kept a question that took no answer once it was renamed again, and no sweep found it.

So each reason an answer is refused has something that moves the lot on. Settlement keeps no question with another pin, another binding or a stale amendment. The sweep finds a lot whose binding, amendment or round has changed since. A pending search settles. Check again covers an unavailable InvenTree, and Examine's next identity a stale one.

Settlement never keeps a question whose amendment is stale (`asking` in `outcome.ts`), even when the search would ask the same. Answers refuse it and the sweep finds it, so keeping it would search the lot for ever. With that, every search the sweep requests for a stale amendment ends with the question replaced or closed, and its sessions told.

Check again is refused for an amendment's question only while that question takes an answer, and it asks `answerRefusal`, as the answer command does. So for every such question either an answer is taken or Check again is, unless Examine's identity is stale and the lot waits for the next one. A list of its own missed a reason each time one was added.

**Rejected:** storing the binding for every question. Each edit of a draft's identifiers would replace a question whose candidates are the same. **Rejected:** copying the settlement to the new question, since a second record of the same fact can miss a later path that asks again.

### DA-5. An operator's identifiers outlive an empty draft

After a New Part decision, the identifiers of a lot the operator added stay the ones Match holds for their identity until its new draft is first given an MPN or a SKU (`keptIdentifiers`). From then on the draft decides, so clearing it clears them.

- Only a decision binds a lot to a Part that no search was asked for, so a lot the operator moves to another empty draft keeps nothing.

- Whether the draft was ever given one is read from Capture's saved versions (`partDraftVersions`), not stored again. The query returns what was typed, and `draftGives` decides what of it counts, as it does for the draft now. A blank, overlong or made-up number gives the draft no identifier.

- A draft's bare name isn't an identifier. It replaces another bare name, and nothing stronger. Once the draft is cleared, so is a name it gave.

- Research's amendments are compared with the identifiers a new Part keeps, as its draft is empty. Otherwise one that repeats the operator's MPN opens the way for a closer one to replace it with no question.

- Whether the operator changed their identifiers is asked of theirs alone (`madeFromOperatorKeys`), not of every key searched. So one they take back stops being theirs at that edit, even when Research read the same one. Without this, what Match holds could be a number the operator had withdrawn, and a new Part would keep it.

- When only who gives an identifier changed, Research's amendments stay (`amendmentsStand`). The identity gets a new revision, which records the new owner, and the amendments still current stay in it. What the lot says is the same, so its decision stands. A draft's bare name isn't counted, nor is whether InvenTree knows the company. When what the lot says did change, the amendments go, as they do today.

- No amendment puts another value over an MPN or manufacturer the operator holds (`mergeIdentity`). Another MPN from Research is then an alias, and another manufacturer stays a search key only. This is checked where the values are merged, so it holds however the amendment came to be there. Manufacturers are compared as two names for one company, not by whether they agree: "National Instruments" agrees with "National Semiconductor". Research's value is used when it is the same, so its evidence is shown with it. A label stored from an amendment is suggested only while the merged identity still gives it.

- Research's findings also go when the operator gives another MPN or manufacturer than the one Research named last, such as an alias or its earlier reading. They would do no harm to the operator's values, but the search would still use Research's MPN, and ask about a Part that only it finds. A reading that goes stale takes no current one with it.

- A lot Examine identified keeps its origin, and an operator's correction of it follows all these rules. While the identity is still Examine's, what the operator confirmed is on the draft alone, so the merge reads it from there (`mergedIdentityOf`).

- None of this depends on whether the lot has photos now. What Match holds as the operator's is only ever theirs (DA-6), so a lot whose photos left follows the same rules.

#### When a correction ends

A correction is an operator identity on a lot Examine identified. `correctionNow` decides what Match searches such a lot with, for an edit, the sweep and Check again alike:

| The operator's identifiers now                     | Examine's identity | Match searches                                                                             |
| -------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------ |
| Some, on the draft, an existing Part or a new Part | Any                | Theirs                                                                                     |
| None                                               | Current            | Examine's, as if they had never corrected it                                               |
| None                                               | Stale or none      | Nothing of theirs. The identity stays the operator's, Research's findings stay, Match asks |

Nothing records that a correction was withdrawn. The last row used to be a state of its own, told by the digest of the last search's keys. It was searched again when Research added a key, and never when its lot moved.

An edit follows the correction of every lot not on an existing Part, also when the whole draft is unset or the lot is taken off it. The sweep can't be left to find the last: Match binds a lot on its own confirmed draft as on no Part, so taking it off changes no binding. The same holds for putting it back. So whatever moves a lot, an edit or a Review command, runs the same two steps in its own transaction (`recordIdentityCorrections`, `followCorrections`). A Match decision moves lots too, but it binds the lot itself. A move changes no draft, in Review or by an edit, so each lot is then compared by itself. An edit that gives a draft another identifier still corrects every lot on it.

#### When a correction begins

An edit records a correction when what the draft confirms says otherwise than the merged identity, or wasn't searched. While they agree, the identity stays Examine's. Examine's side can then change with no edit: it publishes again (#1880), or an amendment the draft agreed with goes stale. So whatever would be searched as Examine's is compared with the draft first, by the same rule (`examineSearch`), for the sweep, Check again and Examine's own output. It is compared with the keys the search will really have: a match note's count only while the note stands (`keysToSearch`).

Research's amendments that say nothing else than the operator stay with a correction, whether an edit, a Review command or a search begins it: Examine's identity becomes the operator's in one place (`correctionOf`). When together they do say something else, each that doesn't by itself stays. A stale one left out is told as dropped, since its base still holds and nobody else tells of it.

Which identity the lot has is decided by whether names agree, as before. "Lite-On" on a draft is no correction of "Lite-On Optoelectronics". So that it still replaces nothing, the merge ends by making the operator's MPN and manufacturer the lot's, whatever Examine and Research name (`withHeld`). An MPN that only an alias of Examine's still gives, once the reading that named it goes stale, therefore stays the lot's too (#1909). A maker that is the same company is shown with its source, before any other Examine names.

A draft that only confirmed Examine's identity holds nothing once the lot leaves it for an existing Part. If Examine then reads the lot as something else, the decision is no longer in force and Match settles the lot again, as before.

Once a lot is corrected, an edit no longer corrects the others on its draft. Each is compared by itself, so one that Examine reads as the draft does keeps its decision.

#### Who has an identifier after each event

This table is for lots the operator added, and a correction follows the same rules. Each cell gives whose the identifiers are afterwards, whether a New Part decision stands, and what stays of Research's findings. "Asks" means Match asks again. "Settles" means the decision goes and the new search finds no Part to ask about. A test asserts every cell.

| Who holds it before                   | Types a SKU as well                    | Confirms it                                 | Takes it back                               | Replaces it (3)                   | Moves the lot to another draft              | Decides again                   | Research reads a closer one                      | Research's reading goes stale |
| ------------------------------------- | -------------------------------------- | ------------------------------------------- | ------------------------------------------- | --------------------------------- | ------------------------------------------- | ------------------------------- | ------------------------------------------------ | ----------------------------- |
| Operator, kept from before            | SKU only, settles                      | Operator, stands                            | Operator, stands                            | The new one, settles              | Nobody, asks                                | Operator, stands                | Operator, asks about the conflict                | No reading, so stands         |
| Operator, on the draft                | Both, settles or asks (1)              | Operator, stands                            | Nobody, asks                                | The new one, settles              | Nobody, asks                                | Operator, stands                | Operator, asks about the conflict                | No reading, so stands         |
| Research                              | SKU only, settles, findings go         | Operator, stands or asks (2), findings stay | Research, stands, findings stay             | The new one, settles, findings go | Research, stands, findings stay             | Research, stands, findings stay | Research, both merged, findings stay             | Nobody, asks                  |
| Both, the operator's kept from before | SKU only, settles, findings go         | Both, stands, findings stay                 | Both, stands, findings stay                 | The new one, settles, findings go | Research, asks (2), findings stay           | Both, stands, findings stay     | Operator, asks about the conflict, findings stay | Operator, asks (1)            |
| Both, the operator's on the draft     | Both, settles or asks (1), findings go | Both, stands, findings stay                 | Research, stands or asks (2), findings stay | The new one, settles, findings go | Research, stands or asks (2), findings stay | Both, stands, findings stay     | Operator, asks about the conflict, findings stay | Operator, settles or asks (1) |
| Nobody                                | SKU, settles                           | Operator, asks (1)                          | Nobody, stands                              | The new one, settles              | Nobody, stands                              | Nobody, stands                  | Research, merged                                 | No reading, so stands         |

1. It asks when InvenTree has a Part with that MPN, and settles when it has none.
2. The decision stands for a drafted manufacturer. For one InvenTree has, its ID joins the identifiers or leaves them, so Match searches for the Part and asks. The findings stay either way.
3. Also with an alias Research gave, or with the MPN it read before.

Giving the draft only a name behaves as taking the identifier back does, and changing the name of a draft that gives one behaves as confirming it does. The test has both, but a name Research never read is a new search key, so the decision goes and the findings stay.

**Rejected:** checking before each step whether a finding would override the operator's value, instead of in the merge. Four review rounds in a row each found a step that had missed it.

**Rejected:** keeping every finding once the merge protects the operator's values. An alias they give would then bring up a question about the Part with Research's MPN, which `main` doesn't ask when InvenTree has the manufacturer.

**Rejected:** copying the identifiers into the new draft. Capture would then hold facts the operator didn't enter for that Part.

### DA-6. Only what the operator gave is theirs

A lot whose identity is still Examine's when it loses its photos has no identifiers of the operator's in Match, so none of that search's keys become theirs. What Match does hold as theirs, a correction included, stays while the photos are away, after they come back and when a lot first gets some. So does an identity with none, or with only a name on an existing Part, until Examine publishes one.

The reproduction showed that taking those keys was also what kept the lot's decision. Without them the operator would be asked about an existing Part they had already put the lot on, in a question that doesn't offer that Part. An add stock decision in force for that Part therefore stays, as the operator's own choice of it. Whether one is in force is settlement's own rule, which both use (`standingOutcome`, `requestNow`). Its Part is still read after the photos come back, until Examine publishes, as Images waits for that.

A decision to fill what's missing doesn't stay, and Match asks again, saying why. A fill needs to know what the Part lacks, which only a search for the lot's identifiers reads, and the lot has none. The question offers add stock to the Part the lot is on (DA-7). Taking the lot off the Part in Capture and putting it back decides it as add stock too, for a lot without photos. The same question can stay open while photos leave or come back, so its words are true either way. Only an edit of that lot or its Part answers it so, not one that adds another lot. With no decision in force, Match asks too.

**Rejected:** keeping a fill decision as the operator's choice of the Part. Preparation then knows neither the Part's datasheet nor its parameters, and the lot can't be prepared until it is decided again.

### DA-7. A question offers the Part the lot is on

Match asks about a lot on an existing Part when its search finds nothing, finds other Parts, or has nothing to search with. Add stock was offered only for Parts that search found, so the operator couldn't keep the Part they had chosen (#1936).

- The search reads the Part the lot is on in Capture when it didn't find it, and keeps it in its result as `capture_part`. The question then offers add stock to it, says the lot is on it and says why Match asks. That comes in the reason's first line, the only one the page shows. The option is first, as it is the operator's own choice. An answer with Something else, a new Part or a found Part works as before.
- A failed read of that Part makes the search unavailable, as any other failed read does.
- Settlement and Decide again drop the Part when Capture has the lot on another by then. An answer is refused once the lot's binding has changed, by the rule every answer follows. A Part chosen in another target context is never read, since its number means another Part here.
- That offer isn't made for a Part that is gone from InvenTree, and the question says so. If that happens after the answer, validation blocks the lot and Check again asks. An inactive Part is offered, by DA-10. It asks too about a Part chosen in Capture for a lot without photos, once that Part is gone. Before, each search of such a lot ended as if InvenTree couldn't be read.
- The answer is the operator's own choice: its Part isn't among those the decision covers, which is also true of a Part chosen in Capture with no search. `operatorsChoice` works that out, so nothing new is stored. Such a decision is kept while the search finds the same, and asked again when it finds more.
- Validation repeats the search as for any decision, and reads the chosen Part by itself, as no search finds it.
- The Part is read for whether it can be used, not for stock that already has the lot's batch code. A Part chosen in Capture isn't either.
- Only adding stock is offered. Filling what's missing needs what the Part lacks, which Match reads for Parts it found.
- A step has room for six options. With two found Parts that both lack something, the option to fill the second goes. The lot can still be added to it.

A Part moved away and back while one search runs would leave a question without it, as the search read the other one. Settlement then asks for another search instead (#1963). Each search reads the Part the lot is on when it runs, so only another move during that one asks for one more.

A kept choice's Images follows whether that Part has an image, which `capture_part` says for every lot (#1972). It was read only for a lot without photos.

A question an amendment opened makes no search, so it reads no Part and offers none.

**Rejected:** taking a Part chosen in Capture as the decision for a lot with photos too. Examine's reading may contradict it, and nobody would be asked.

### DA-8. When Examine's reading confirms the operator's choice (proposed for #1948)

Not built. It takes away questions, so it waits for the operator's agreement.

- **Photos alone ask nothing.** When photos first arrive, what Match holds as the operator's and the decision made on it stand until Examine publishes an identity for the lot.
- **A reading that confirms their Part asks nothing.** Examine's own identity confirms it only when all of these hold. Otherwise Match asks, and offers their Part.
  - One of the manufacturer Parts that InvenTree lists for their Part has both the MPN and the manufacturer Examine reads. The list was read in full.
  - The manufacturer is the same company by the rule of DA-5, two names for one. Names that only agree aren't enough: "National Instruments" agrees with "National Semiconductor". The same MPN by a manufacturer that conflicts asks, and so does one with no manufacturer.
  - Every MPN and manufacturer Examine names as a candidate says the same. A second reading that differs asks.
  - The search by those keys finds no other Part, no lot in another batch and no stock with the lot's batch code.
  - The reading isn't one that Match holds for the operator to settle first, such as a value of low confidence.
- **The reading is compared also where Match doesn't search with it.** A lot with an MPN of the operator's keeps it, and Examine's reading isn't searched. Today the early question hides a reading that contradicts it. So when Examine publishes, its reading is compared with their Part by the same rule. Without this the first point isn't safe and mustn't ship.
- **Nothing is prepared before Examine has read the photos.** The early question holds the lot today. In its place, preparation has to wait while photos that the lot gained are still to be read. When no Examine work that covers them is queued or running, because it failed, was cancelled or was never started, Match asks as it does today. So no lot waits with nothing to move it on.
- **A New Part decision** is confirmed when a search by Examine's keys, read in full, finds nothing. If it finds anything, or Examine reads nothing to search with, Match asks.

### DA-9. A lot left out is never worked on without asking

The operator can leave a lot out as Already imported because an import round has claimed it, or because they know InvenTree has it. Match kept the answer when its reason had gone (#1764, #1817). It also forgot the answer once it was no longer in force, and a search that found nothing then started Research and Images.

So while the last decision recorded for a lot is to leave it out, Match either keeps that answer or asks again. It never goes on by itself. `leftOutChange` says which, and the question says first what changed:

| What changed                                                                               | The answer                  |
| ------------------------------------------------------------------------------------------ | --------------------------- |
| A round claims the lot, and what identifies it is the same                                 | Holds, whatever its stock   |
| The round it was answered for is over and never added the lot                              | Asked again                 |
| A lot the operator added was answered for Examine's identity, and all its photos have left | Asked again                 |
| What identifies the lot is different                                                       | Asked again                 |
| A search finds candidates other than those it was answered for                             | Asked again                 |
| The operator chose Decide again, or held the lot, and hasn't decided since                 | Asked while still undecided |
| None of these                                                                              | Holds                       |

Leaving the lot out again answers for what is known then, so it holds until something else changes. No decision is carried to another identity: the lot is asked about, where it would have been cleared or identified.

`restsOnClaim` works out from what the decision covers that it was for a round. Nothing new is stored. The sweep finds these lots, as nothing else about them changes when a round ends. Like a question, a decision is searched once while InvenTree is away: the lot is then `unavailable`, and the sweep looks only at decided ones.

**Rejected:** a rule for each case, looking only at a decision in force. Asking takes the decision out of force, so Check again then started work on the lot.

### DA-10. An inactive Part is offered, and the operator is told

InvenTree can mark a Part as inactive. Match offered one that it found without saying so, and didn't offer the lot's own (#1962). Preparation stopped only for the second.

InvenTree 1.7.8 takes stock for an inactive Part, both added by itself and received on an order. That was tried on a disposable server with its own database and no network. So the offer can be carried out, and it is the operator's choice.

- Every inactive Part a question offers is offered as one: the option says "Inactive in InvenTree". When the lot is on it in Capture, the question's first line says so too. `inactive` in the search's result lists the Parts found, and `capture_part` has the lot's own.
- A batch answer never takes one, as it wouldn't say that it is inactive. Its option has its own id, which neither the page nor the server takes as the batch's.
- When the Part became inactive after the answer, validation blocks the lot and Check again asks once more. `acceptedInactive` works out what the operator knew from the question they answered, so nothing is stored for it. A decision kept with another Images mode still names its question, and so does one that goes on as the operator's own choice when the lot's photos leave.
- When they knew, nothing blocks or asks again, and the Part's row in Changes says that it is inactive.
- A Part chosen in Capture for a lot without photos is taken as it is, as before: no question was asked. Changes says so of that too.

Not covered: a Part an earlier round made for the lot and someone then made inactive. Its stock goes there by the round's own rule, with no decision on the Part (#1998).

**Rejected:** hiding inactive Parts. The lot may well be that Part, and would become a second one.

## State, authority and failure behavior

Three fields are added to what Match already stores for each search: one to the request and two to the result. A question's content keeps the last two. A preparation's validation gains one. They need no migration, as all are JSON and one without the field reads as before. `chosenPartImage` leaves the result, as `capture_part` says the same.

| Field             | Meaning                                                                                                                                     | Set by                                                                                                                                                                                               | Cleared by                                                                  | Read by                                                                                                                                                                                  | Invariant                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `operator_keys`   | The operator's own identifiers, for a revision made with Research's amendments                                                              | `operatorIdentity`, when a new revision keeps those amendments, and `correctionOf`, when Examine's identity becomes the operator's with some. Every search asked for with that identity carries them | Never. A request isn't changed, and the next revision's request replaces it | `operatorKeysOf`, by `selectRequestOf` for that revision                                                                                                                                 | Every revision of an operator's identity has a request that gives their identifiers apart from Research's |
| `capture_part`    | The Part the lot was on in Capture when it was searched, with its name, whether it has an image, and whether it is active, inactive or gone | The search (`partOnCapture`), for a lot on an existing Part. A question asked from that search copies it                                                                                             | Never. The next search's result has its own                                 | `partInCapture`, for the question's options and words; `nextStep`, for a chosen Part that was lost; `partInactive`; `chosenImages`; the answer that decides it; the name in Match's read | It is used only while Capture still has the lot on that Part (`foundFor`)                                 |
| `inactive`        | The Parts the search found that InvenTree marks as inactive                                                                                 | The search, when there are any. A question asked from it copies it                                                                                                                                   | Never. The next search's result has its own                                 | `partInactive`, for the question's options and words, `targetChanged` and `acceptedInactive`                                                                                             | It lists only Parts among the candidates                                                                  |
| `target.inactive` | InvenTree marked the Part the stock goes to as inactive when the lot was validated                                                          | `stageFactsOf`, with the rest of the lot's validation                                                                                                                                                | Never. Each preparation has its own                                         | The preparation's tree, for the Part's row (`inactiveTargets`)                                                                                                                           | In a validation that passed, it is true only of a Part the operator took as inactive, or chose in Capture |

- **Concurrency:** the sweep, answers and Check again each hold the lot's Match lock and work the rule out from a fresh read.
- **Search in flight:** the sweep leaves the lot alone until that search settles, and the next pass acts.
- **Base stale too:** there is nothing to search with, so the sessions are told and Examine's next identity replaces the question.

## Verification strategy

- Unit: the rule, and which drops are told.
- PostgreSQL: each issue's reproduction, and both loops with InvenTree away.
- Sequence: a seeded harness, `intake/answerable-questions`, runs random orders of amendments that agree or conflict, going stale before, during and after searches, with answers, Check again, Decide again, notes and Examine's next identity. An answer is accepted exactly when nothing behind the question is stale, and once drained no lot waits with nothing to move it on. A second, `intake/operator-lot-questions`, does the same on an operator's lot, whose draft is also renamed: whenever Check again is refused, an answer is taken. A third covers task 2: `intake/operator-identifiers` runs decisions, edits, made-up numbers, notes, amendments and moves on an operator's lot, whose identifiers are always the last the operator gave. It leaves some searches pending when the next event lands. A fourth, `intake/operator-identity`, runs the same rules without PostgreSQL, so it can try many more orders, with aliases, earlier readings, SKUs, IPNs and stale readings. After each event, nothing Match keeps overrides an identifier the operator gave. DA-5's table is tested the same way, and PostgreSQL repeats the cells that turn on what InvenTree has or on stored requests. Task 3 adds one for corrections, and task 4 has photos leave and come back in it. Task 5 checks there that every question Match's search asks of a lot on an existing Part offers that Part. Task 8 has that Part turn inactive there, and checks that the operator is asked before stock goes to it.

Core flows touched: None. No flow in the register covers a stale amendment, and the paths it shares with matching keep their steps.

## Migration, rollout and recovery

None needed. A lot stuck today on a stale amendment or a finished round is released by the first sweep. One whose question was kept under another Capture binding isn't found by the sweep, and Check again releases it.

## Risks and open decisions

- A question replaced because its amendment went stale loses an earlier New Part decision, which is asked again, as Check again does today.
