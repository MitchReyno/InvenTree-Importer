# Implementation notes

PR-A delivers #1717 and the rest of #1505. PR-Z archives the change.

## Decisions made during implementation

- **2027-01-01T23:47+11:00, task 1, scope and bar:** the scope is when a round asks about a step it never made, and which lots Added names for it, for these events: confirm, clear, replace, move to another Part, split, merge, exclude, include, a later round and an order left as it is. Non-goals are in the proposal. A finding blocks when an operator can reach it in normal use and a round that needs someone goes quiet, a step nobody wants asks with no way to end it that the design doesn't list, or two places disagree about the same step.

- **2027-01-01T23:47+11:00, task 1, an order left as it is:** the first rule let any step on such an order end with its lots, and the test of a real run showed that completing the order still asked, because only the step that was left carries the answer. Issuing and completing now don't count as going on the order. Its note does, because leaving the order says nothing of it.

- **2027-01-01T23:47+11:00, task 1, "InvenTree had one already" dropped:** an early draft ended such a step by itself. What InvenTree has may not be what the operator chose, so they clear the choice instead.

- **2027-01-01T23:47+11:00, task 1, the guidelines were read late:** part of this work was written before the guidelines were reread in that session. They were then read in full and the work checked against them. That found the missing notes and one sentence in the design that was wider than the code.

## Before review round 1, impact and adversarial pass

- **2027-01-01T23:47+11:00, readers:** `git grep -nE "needs_nobody|prepared_again|wanted_by|lotsOf\(|openLots\("` over the three packages. `roundNeed` (contracts), `wayOn`, `wayOnNow` and `fixPlace` (Added) read them, and attention and the header read `roundNeed`. None works out a step's lots for itself any more.
- **2027-01-01T23:47+11:00, siblings:** every kind of step has a row in `same-change.test.ts` and `wanted-by.service.test.ts`, which don't compile with one missing. `released-kinds` checks each against a real batch.
- **2027-01-01T23:47+11:00, order:** the seeded sequence now clears a change and chooses it again between rounds, and between a round's settling and the next approval.
- **2027-01-01T23:47+11:00, tried:** the same value as a fill and as a change; `1%` against `1 %`; two lots with two values, two company numbers and two images; a supplier part on another manufacturer part; a value chosen again after the later round was approved; a lot with no Part; a company drafted only for a cleared part; a split lot, a split of a split and a merged lot; each file cleared while a round holds its lot, which the media commands allow.
- **2027-01-01T23:47+11:00, found and fixed:** the order's completion, above. A lot with no Part for now counted as having declined, so a round went quiet when a Match answer was reset.

## Review rounds

- **2027-01-02T00:11+11:00, round 1 (`43a5ba475`, Codex `gpt-6.3-astra`), three blocking and one not, all Introduced and fixed:**
  - Clearing a supplier part also dropped its lot from the batch's own supplier, when they were the same draft. That supplier is now every lot's first, by the rule that plans it (`isBatchSupplier`).
  - A lot split from one that wanted a change still wanted it after moving to another Part, because its Part was read only once it had chosen something.
  - A lot split twice took its first lot's choice, and lost the choice and the rounds of the lot between. One walk down the lineage now decides, and every lot on the way is read.
  - Not blocking: an order line was matched without its order. It now names it.
  - **Pass over the fixes:** searched every reader of a step's lots (`git grep -nE "everyLotOf|linesNeeding|lotSuccessors|onlyForParts"`). The lots between are read for choices and claims, and never offered for a new round. **Tried:** a value chosen back after a replacement, a lot between moved to another Part, a merge of one lot that wants it with one that doesn't, and a lot between whose own round was refused.

- **2027-01-02T00:31+11:00, round 2 (`4e16fb11f`, Codex `gpt-6.3-astra`), three blocking and one not, all Introduced and fixed:**
  - A company part that was cleared came back once its lot had no Part, because choices were read through the Part in use.
  - A lot moved to a new Part still counted as on the old one, because only existing Parts were read.
  - A drafted company and the record it became counted as two companies.
  - Not blocking: lots split and merged again and again were followed once for every path between them.
  - **Shared rule:** the first two, like two of round 1's, are one class: a lot's Part and its last choice read through each other. DR-2 now states both as a table, one function applies it to values and company parts, and one test covers every cell.
  - **Pass over the fixes:** searched `git grep -nE "lastCompanyPartChoices|partsInUse|lotTargets|companyPartChoices\("`. Preparation, Records and the order still read only choices for the Part in use, through the same functions as before. **Tried:** a draft made by another round than this one, a draft whose create is still unknown (that create keeps its own round asking), one lot reached both wanting and not through a merge, and a real lot taken to no Part, a new Part and back.
  - The guidelines were again read after the first of these edits, then the edits checked against them.

- **2027-01-02T00:52+11:00, round 3 (`586dad1b2`, same reviewer), two blocking and one not, all fixed:**
  - Introduced: two of the batch's Parts can be one in InvenTree, and their one datasheet step was asked of only the first. Clearing it there ended the step while the other still wanted it.
  - Pre-existing: Added said a change couldn't be sent again although a lot split from its own had confirmed it.
  - Introduced, not blocking: issuing and completing an order left out a lot only linked to it.
  - **Pass over the fixes:** searched how a plan joins lots' choices into one step (`stage-plan.service.ts`). Images join by version and values by text, as they are compared here. Datasheets join by bytes, so they are now compared by bytes too. Only `wanted-by.service.ts` reads `linesNeeding` outside tests. **Tried:** one Part cleared, then the other, one that never chose, two uploads of one file, and a split half's stock.

- **2027-01-02T01:16+11:00, round 4 (`a3caa8ca3`, same reviewer), two blocking and one not, all fixed:**
  - Pre-existing: a Part's attachment was compared by upload, so the same PDF uploaded again left the first round asking for good.
  - Introduced: the spec still said files are compared by version, which round 3 had changed for datasheets.
  - Pre-existing, not blocking, orders are off: completing an order left as it is still asked when this round had added its lots.
  - **Shared rule:** like round 3's datasheets, the first is a file compared otherwise than preparation does. Every kind of file is now its bytes, as in `plannedPartTransfers`, except the Part's image, which preparation compares by version. The design says so once.
  - **Pass over the fixes:** read every `versionId` left in `same-change.ts` and `wanted-by.service.ts`: only the image's. **Tried:** each file kind with a second upload of the same bytes and with other bytes, and an order left after its lots were received, and before.

- **2027-01-02T02:00+11:00, round 5 (`b0628eed5`, same reviewer), two blocking and one not, all Introduced and fixed:**
  - Clearing a Part's file never ended the asking, although the spec said it did.
  - A later round with another photo settled the first one, although the operator had chosen it again.
  - Not blocking: a test helper took its type from another function's parameters.
  - **Departure, agreed with the coordinator:** the table first agreed had a Part's and a lot's file always wanted. Each is now wanted only while it is chosen, by the function that already served datasheets, and the design and spec say so.
  - **Pass over the fixes:** searched every reader of what a file step wants (`git grep -nE "plannedWrite|standingOf|saidSince|chosenFiles"`) and every place a plan gets a file from (`selectedAttachments`, `selectedPartTransfers`, `stage-plan.service.ts`). **Tried:** every file kind chosen, cleared, replaced and unread, each for a split half too; a whole document beside its pages; a file whose manufacturer part was cleared; and a file replaced after its lot was added.
  - **Found, Introduced in part:** in that last case no round can send the new file, as before, but now nothing asks either. Filed as #1842.
  - The guidelines were once more read after the first of these edits, then the edits checked against them.

- **2027-01-02T02:25+11:00, round 6 (`0d8470e09`, same reviewer), two blocking, both Introduced and fixed:**
  - A photo chosen both as a lot's file and for its stock is one attachment, and clearing one choice ended the step while the other stood. Photos were also compared by version.
  - A datasheet for an added manufacturer part named a lot that had only the file and never chose the part.
  - **Shared rule:** like rounds 3 to 5, this is a file's choice read otherwise than preparation reads it. Checking one case at a time didn't converge, so DR-1 now states how preparation turns choices into files. A step says which choices it needs, all or any, and each is followed through splits by itself.
  - **Pass over the fixes:** read every place a plan gets a file from (`selectedAttachments`, `stage-plan.service.ts` for images and fills, `placedFiles`, `plannedPartTransfers`, `manufacturerDatasheets`) against the rule. **Found and fixed:** choosing the whole PDF after its pages, or the pages after the PDF, dropped a new Part's document although it would still be sent. **Tried:** each choice cleared by itself, a crop not made yet, a split half of a lot with both choices, and other pages of one book.

- **2027-01-02T02:50+11:00, round 7 (`27e7ff940`, same reviewer), two blocking, both fixed:**
  - Introduced: the design said a lot's file and photo with the same bytes are always attached once. Preparation does that only for one version. The code already treats both as one file, so only the sentence changed.
  - Pre-existing, since #1500: with one Part in InvenTree as two of the batch's, Added linked a change to the Part that had cleared it.
  - **Pass over the fixes:** searched `git grep -nE "part_subject_id" -- frontend/src/changes frontend/src/components/changes`. The other uses name a new Part's record or group steps, where the planned subject is right. **Tried:** a lot with no Part, no lot at all, and a new Part's step whose lot moved.

- **2027-01-02T02:54+11:00, round 8 (`f6dbf7f61`, same reviewer), three blocking, all Introduced and fixed:**
  - A datasheet for a manufacturer part InvenTree already had named a lot that never chose one.
  - Moving a lot to another Part with another file, or none, ended the first Part's step.
  - The design said pages always bring the whole document, which a size limit prevents.
  - **Shared rule not converging:** the first is round 6's class again. Instead of one more case, a seeded test now compares the answer with real preparation after every change. Putting the first defect back fails it.
  - **Found by that test, Introduced and fixed:** a whole document beside a manufacturer part's pages stayed wanted once it was chosen itself, although it would then go as the datasheet.
  - **Pass over the fixes:** searched `git grep -nE "sentAs|by: 'file'|by: 'maker'|filesFor|overInvenTreeLimit"`. Only `standingOf` reads how a file is sent. **Found and fixed:** a lot whose Match answer was reset went by the first Part's cleared file and went quiet, although its own Part had the file. **Tried:** a lot on another Part, a new one and none, each with its own file chosen and declined; a document too large to send; and photos and files chosen both ways.
  - **Not covered by the seeded test:** new Parts, moves and splits, which the unit tests cover.
  - The guidelines were read only after these edits had begun, for the fourth time. Editing then stopped until all were read, and the edits were checked against them: the seed count moved to the run profile.

- **2027-01-02T03:26+11:00, round 9 (`274334e29`, same reviewer), two blocking and one not, all Introduced and fixed:**
  - A PDF replaced by a picture cropped from it stayed wanted as the picture's whole document.
  - A new Part's file was asked for after a later round attached it, when a round between had made the Part.
  - Not blocking: the seeded test cut the same pages twice with different bytes, and had no cropped picture.
  - **Design changed, agreed with the coordinator:** the first is the class of rounds 6 and 8. What preparation sends is no longer worked out again here. It comes from preparation's own functions, and DR-1 lists the four things that can't. If the class comes back, a document will count as wanted while any file cut from it is chosen, filed as a known limit.
  - **Shared rule for the second:** a record has the number any round gave it. That held for companies only, and a manufacturer part added in a round between had the same gap.
  - **Pass over the fixes:** searched `git grep -nE "wholeDocument\(|currentImageSelections\(|partRef\(|makerRef\(|companyRef\("`. Each `plannedWrite` of a round and of a later one now gets the same made records. Every reader of `currentImageSelections` ignores the added digest. A new supplier's logo goes in the request that creates it, and that step is compared by the company's draft, so nothing here works the logo out. **Tried:** a picture, pages, other pages, the whole PDF and one too large; a crop not made; a Part and a manufacturer part made in the first, a middle and the last round. Each defect put back fails its test.

- **2027-01-02T04:15+11:00, round 10 (`2a9109f3c`, same reviewer), two blocking and one not, all Introduced and fixed:**
  - Added could say to prepare a split half that only inherits the want, which can't send it, while the half that chose it was excluded.
  - A manufacturer part made with a new Part wasn't recognised once the lot used that Part as an existing one. The design also said, wrongly, that no later round could add its datasheet.
  - Not blocking, orders are off: no lot confirms a placeholder supplier part, so its step could never end.
  - **Shared rule:** the second is round 9's again, a record has the number a round gave it. So every kind of record a step is compared by was listed from the code: Parts, companies and manufacturer parts, made or added. The rest are compared by draft or lot. **Found and fixed:** a new Part that another lot's round made wasn't recognised either.
  - **Pass over the fixes:** searched `git grep -nE "wanted_by|lotsOf\(|openLots\(|madeBy\(|makerRef\(|isPlaceholderSku\("`. Added reads the lots only through `lotsOf` and `openLots`. A record kept as found can't go again, so it still names them all. **Tried:** the half that chose it excluded and included again, neither half having chosen, a manufacturer part renumbered between rounds, which still asks, and a datasheet sent after another lot's round made the Part. Putting back each of the four defects failed its test.

- **2027-01-02T04:41+11:00, round 11 (`8e8cbaed3`, same reviewer), two blocking and two not, all fixed:**
  - Introduced: a manufacturer part added once its Part was made had another name than the one the new Part was to have, so its datasheet was still asked for.
  - Introduced: with `may_prepare_again`, `wanted_by` still listed a lot a round had, which the contract said it didn't.
  - Pre-existing, not blocking: a new Part's value for a template made since was matched by key, so it didn't match.
  - Introduced, not blocking, orders are off: the design gave a placeholder to every lot on the order, not every lot of its Part.
  - **Rounds 9 to 11 each found a record losing its identity.** So one function now names a manufacturer part however a plan makes it, and templates resolve like companies. Drafts named by the later rounds' plans are looked up too, not only this round's. For the second, one list of lots now decides both facts.
  - **Changed words:** Added says "The only lot that could still send it is excluded" where it said "Its lot is excluded". The old words were false when another lot had been added or only inherits the want.
  - **Pass over the fixes:** searched `git grep -nE "catalogueRef\(|plannedMakers\(|makerName\(|lotsToSend\(|lot_included"`, and read each record a case of `plannedWrite` names. **Tried:** a manufacturer part added in a later round than its Part, rounds read in either order, a template unmade and made, and two lots that chose one change of which a round has one. Putting back three of the defects failed its test. A fourth try, naming manufacturer parts before every round's Parts were known, failed nothing and can't matter, so that pass was removed.

- **2027-01-02T05:19+11:00, round 12 (`e3d6f648e`, same reviewer), two blocking and one not, all fixed:**
  - Pre-existing: Added said a new Part's datasheet would never be sent, although a round could send it once the lot used the made Part as an existing one.
  - Pre-existing: a new Part's PDF and the datasheet fill that later sent the same bytes weren't the same change.
  - Introduced, not blocking: a test took a type from another function's parameters.
  - **Shared rule, the cause of rounds 9 to 12:** once a new Part is made, its steps are also those of a Part InvenTree has. Each new Part's kind was listed against the kind preparation uses then, and now matches it. So a new Part's parameter, manufacturer part and supplier part match as well, and what the lot chose on the made Part decides whether it still wants them.
  - **Departure:** the agreed table said a new Part's fields go again only with the Part. That still holds while the lot has the new Part.
  - **Pass over the fixes:** searched `git grep -nE "onceMade|fileOn\(|choseOnPart|ofNewMaker|OF_NEW_PART"` and read each kind in `OF_NEW_PART`. **Found and fixed:** with the first fix alone, a lot's image was said to go again although the other lot's round had given the Part one. **Tried:** a value with another spelling, another supplier number or manufacturer part, a lot that chose nothing, cleared it, or has another or a new Part, and the Part's own step. Putting back each of five defects failed its test.
  - **Merge of main:** #1854 left one plan version. Its key matching in `round-outcomes.service.ts` was dropped again, since `sameChange` replaces it.

- **2027-01-02T05:55+11:00, round 13 (`c6727ea06`, same reviewer), four blocking, all Introduced, all fixed:**
  - A new Part's supplier part matched one added without a manufacturer part. It is made as one of the Part's own.
  - Splitting a lot brought back a field it had cleared on the made Part.
  - Added offered a new Part's whole document again, which no round sends to a Part InvenTree has.
  - A new Part's parameter, manufacturer part and supplier part linked to the Part record first planned, not the lot's own.
  - **Shared rule:** the first, third and fourth each read a new Part's step one way in one place and another elsewhere. So `onceMade` now says once what a round writes then, and what the lot must have chosen for it.
  - **Departure, agreed beforehand with the coordinator:** the third is the class of rounds 6, 8 and 9. So the special handling of whole documents is gone, and one counts as wanted while any file cut from it is chosen. Filed as #1859.
  - **Pass over the fixes:** searched `git grep -nE "onceMade|sendsToMade|subjectFor\(|cutFrom|ChosenFile|newMakerThere"` and read every match. **Found and fixed:** the new link could open an unrelated Part's record for a lot moved there, so it now needs the server to say the step can go again. **Tried:** a half that chose nothing, chose again or cleared; a supplier part without its manufacturer part; whole documents on a Part, on its manufacturer part and once replaced. Putting back five defects failed their tests. The seeded test now lets a whole document be wanted when it wouldn't be sent, and nothing else.

- **2027-01-02T06:34+11:00, round 14 (`5df4347cb`, same reviewer), two blocking and one not, all Introduced, all fixed:**
  - Added offered a supplier part again although the lot had since chosen a manufacturer part it was planned without.
  - It offered a file again for a lot moved to another of the batch's Parts, for the same one in InvenTree, that has no file.
  - Not blocking: a unit test's fake still gave the old file columns. It failed after the merge, which the files run for round 13 didn't include.
  - **Not converging, so the design changed:** rounds 13 and 14 found one class, that a lot still wanting a step was taken to mean its next round would send it. DR-4 now has two questions. Wanting falls back so that a round keeps asking, and sending (`wouldSend`) has no fallback. It covers steps on existing Parts too, which no round had found. The coordinator was told.
  - **Pass over the fixes:** searched `git grep -nE "wouldSend|sentFor|bringsFile|filesFor\("` and compared each kind of step on a Part with the plan code that builds it. **Tried:** a supplier part with and without its manufacturer part, a lot on another Part, on a new one, and on a duplicate with no file, the same file or none chosen. The seeded test now compares every offer with the plan that preparing the lot gives, and always moves a lot. Putting back three defects failed the unit tests, and the file one failed both seeds too.
  - **Not covered by the seeded test:** a lot that uses a Part its batch's own round made. Unit tests and one PostgreSQL scenario cover that.

- **2027-01-02T07:58+11:00, round 15 (`50e4cd45a`, same reviewer), four blocking, two fixed and two filed as #1874 with the coordinator's agreement:**
  - Pre-existing, filed: a supplier part was offered again after the lot chose another manufacturer part, where InvenTree already had the first.
  - Pre-existing, filed: a fill was offered again after the lot's Match answer changed from Fill gaps to Add stock.
  - Pre-existing, fixed: a change to a Part was offered again for a lot with no Part for now.
  - Pre-existing, fixed: a step to do by hand named no record when another round had made it. The record is now looked up as `sameChange` does, and so is a stock item another round added.
  - The reviewer called the first three Introduced. Before this change a step was offered for every lot of its Part still to be added, whatever it chose, so those offers were already made. They need what preparation reads, so the choice was one function shared with preparation (#1874) rather than a third copy of its rules here.
  - **Found in my own pass and fixed, Introduced:** this change also offers steps to lots that were never offered any, those split or merged and those on a new Part made since. For them the first two would be new false offers. They are now left out.
  - **Pass over the fixes:** searched `git grep -nE "wouldSend\(|isSettledByChoices|madeAnywhere\(|stepRecords\(|preparedAgain\("` and read every match. **Tried:** random files, manufacturer and supplier parts, values, Match answers, moves, splits and lots with no Part, each offer compared with the plan that preparing the lot gives and with the offer of the old rule. No offer was false where the old rule made none. Without the guard there were three, all for split lots. Putting back each fixed defect failed its test.
  - **Not covered by that comparison:** a new Part made since. The guard and unit tests cover it.

- **2027-01-02T08:40+11:00, round 16 (`523f44f2e`, same reviewer), three blocking, all Introduced, all fixed:**
  - A datasheet stopped being asked for once its lot was added with no manufacturer part chosen, although the lot still had the file.
  - A half of a split lot was offered a new Part it no longer used.
  - A half was offered its new Part, but not that Part's fields, which go with it.
  - **Shared rule for the last two:** both come from offering steps to lots that were never offered any, which round 15's fix only narrowed. So `surelySends` turns it round: such a lot is offered a step only when its own choices show its round would send it, and with it the records that step needs. Nothing shows that for a new Part, so neither it nor its fields are offered, as before this change.
  - **Pass over the fixes:** searched `git grep -nE "surelySends|hasChoice|lotsToSend\(|FOR_OTHERS"` and read every match. **Found and fixed:** a company another round is making could have been offered again. **Tried:** each kind of step for a lot that chose it and one that chose otherwise, and round 15's comparison with the old rule again, with the same result. Putting back the datasheet and new Part defects failed their tests.

- **2027-01-02T09:15+11:00, round 17 (`0b69d2f6e`, same reviewer), three blocking, all Introduced, all fixed by one change:**
  - A half of a split lot was offered a supplier part that the other half had since added with a manufacturer part.
  - A lot on a new Part made since was offered a datasheet, although that Part's manufacturer part had another by then.
  - A half was offered a Part's image after the other half had given the Part one.
  - **Not converging, so the design changed:** rounds 15 to 17 found one class, offers to lots that were offered nothing before this change. Their choices don't say what other rounds have made since. So `surelySends`, `gaveImage`, the sending half of `onceMade` and the page's link for such a lot are gone, and those lots are offered nothing, as before (DR-4). This gives up what round 3 and round 12 added for them, which is now part of #1874. Who wants a step, and which later round took it up, still count them.
  - **Also fixed:** two tests read the mock's old tables, which main had replaced.
  - **Pass over the fixes:** searched `git grep -nE "lotsToSend|wouldSend\(|hasChoice|ownClaims\(|may_prepare_again" -- intake-server/src frontend/src` and read every match. **Tried:** each finding's events against the new rule, a half that chose the change and then sent it, a lot on a Part made since with its own file unsent, and round 15's comparison with the old rule again: no offer was false where the old rule made none, and it offered every step that was sent and that the old rule offered.

- **2027-01-02T09:56+11:00, round 18 (`ad6ecdf37`, same reviewer), three blocking, all Introduced, all fixed:**
  - A Part's image was offered again after another lot's round gave the Part a different one. Before this change that round wrongly counted as having sent the first image, which also kept it from being offered.
  - A scenario still said to include an excluded half again.
  - The design left out the size limit on whole documents. Round 8 had found that, and a later rewrite dropped it.
  - **Pass over the fixes:** read each kind's key with `git grep -nE "function (partImageKey|gapsFillKey|existingPartChangeKey|partTransferKey)"` against what preparation does once the place is filled. **Found and fixed:** the first finding also holds for a datasheet, a fill and a company's part, so the rule is on the key and not on images. **Tried:** a round that failed at the same place, which leaves the step offered, and one whose result isn't known, which doesn't. Putting the defect back failed the new test.

- **2027-01-02T10:37+11:00, round 19 (`3bdb1fe67`, same reviewer), three blocking, all Introduced, all fixed:**
  - Round 18's rule missed a later round that stopped because the Part already had an image, and the same datasheet on another manufacturer part. Both let Added make an offer it didn't make before this change. That made four rounds in a row with one more false offer, so no more cases were added.
  - **Design change:** what counted as taking a step up before this change is now a condition for any offer (`plansSameStep`), beside what the lot chose (`wouldSend`). No offer can be new, whatever the events, except that a lot only linked to an order now counts for issuing and completing it (an earlier round's fix). Whether a later round made the *same* change is still `sameChange`, so what Added says of that round doesn't change.
  - **Cost:** a lot isn't offered a step once a later round planned another value there, even if that round failed. It wasn't before either. Added to #1874.
  - The guide and the design said preparation always leaves such a step out. It sends an image again once the first is removed, so both now call the rule cautious.
  - **Pass over the change:** compared the conditions with those before this change, one by one: a claim on what the step makes, pages already attached, a later round of the step's lots or its own claim, and a lot that is free and not split. **Tried:** each of round 16 to 19's cases, and files on another Part or manufacturer part. Files are compared by their bytes, as preparation does, where they were by version.

- **2027-01-02T11:08+11:00, round 20 (`29b74f6ff`, same reviewer), one blocking, Introduced, fixed:** the new sentences said a later round at the same place on a Part in InvenTree stops the offer. The rule goes by the batch's Part, and two of those can be one in InvenTree. Each place now says so, and the offer, which was made before this change too, is in #1874. The reviewer compared every condition with those before and found no other new offer.
  - **Pass over the fix:** searched the spec, design, guide and comments for `same place` and `later round` and read each against `partImageKey`, `gapsFillKey`, `existingPartChangeKey` and `partTransferKey`, which all start from the batch's Part.

- **2027-01-02T11:18+11:00, round 21 (`0e3106621`, same reviewer), two blocking, both Introduced and only in the docs, both fixed:** a scenario still left out that both lots are of one of the batch's Parts. And "the same place" took in a fill and a change of one parameter, which are two kinds of step with two keys. The rule is now stated once as the keys have it: the same kind of step, place and Part of the batch, or the same file. The function is named for that (`plansSameStep`). The offer this leaves was made before this change too, and is in #1874.
  - **Pass over the fix:** searched the plan, spec, guide and code for `same place`, `later round` and the function's name, and read each match against the keys. The other uses are of `sameChange`, which does treat a fill and a change as one and compares Parts in InvenTree.

- **2027-01-02T11:31+11:00, round 22 (`8381b20f8`, same reviewer), two blocking, both Introduced and only in the docs, both fixed.** No fault in the code was found in rounds 20 to 22.
  - A new company and its record are one place with two keys. That was the third round in a row to find a case the rule's wording promised and the keys don't give. The spec no longer promises when an offer is left out, only that it may be. The design and guide say what is compared and name the exceptions.
  - The design said no lot can send a new Part's whole document once the Part is made. A lot can, by choosing that document itself.
  - **Pass over the fix:** read every sentence in the plan, spec and guide that says an offer is or isn't made, and checked that the code does at least that. Choosing the whole document for an existing Part was checked in `placedFiles` and `plannedWrite`.

- **2027-01-02T11:50+11:00, round 23 (`758f29f5b`, same reviewer), three blocking, all Introduced, all fixed.** #1721 turned purchase orders on while this change was in review. So what earlier rounds set aside because orders were off is now in scope.
  - A new Part's made-up supplier part has a key of its own, which the comparison didn't look up. So a later round that made it again wasn't named.
  - A made-up supplier part was for every lot of its Part, the ones from another supplier too. They kept the round asking once the lot on the order was excluded.
  - The design said a made Part gets no whole document beside its pages. That holds only for a lot that uses the Part as an existing one.
  - **Pass over the fixes:** searched `git grep -n "laceholder" -- intake-server/src` and read how each is planned. **Found and fixed:** a made-up number on a Part InvenTree has was offered only to lots without a manufacturer part, though preparation makes it whatever they chose. And the number made up for a new Part isn't the one made up once InvenTree has it, so the two weren't the same change. Then read the other order steps again with orders on: each is keyed by the order or the lot, and counts only the lots on the order. **Tried:** two lots of one Part with one on the order, for a new Part and an existing one, and a real number after a made-up one. In PostgreSQL, a made-up number that was never made, and then the next round. Putting the first defect back failed that test.

- **2027-01-02T12:20+11:00, round 24 (`21e7d5d8f`, same reviewer), two blocking, both fixed.** My pass over the order steps in round 23 missed both.
  - Introduced: issuing and completing an order were offered for a lot only linked to it, which no round of that lot alone does. Such a lot still keeps the round asking. So the one exception to "no new offers" from round 19 is gone.
  - Pre-existing, and the wording promised more: an order made by a later round was missing from `goes_on`, so Added couldn't say which order to finish by hand. The order is now found like every other record a round makes.
  - **Pass over the fixes:** searched `git grep -nE "madeDrafts|madeAnywhere|isReceivedLot|isOrderAction|lotsToSend" -- intake-server/src`. Every kind of record in `GOES_ON` (`step-record.service.ts`) can now come from another round. A line is its own lot's, and a linked lot can still bring the order itself. **Tried:** a round with a received and a linked lot whose order was never made, its note removed, then the received lot added alone. Putting back either defect failed that test.

- **2027-01-02T12:54+11:00, round 25 (`80b1b3963`, same reviewer), one blocking, Pre-existing, fixed.** An order left as it was, then issued by a later round, still said that it isn't sent again. A test in `prepare-selection.service.released-orders` had that as the expected result.
  - **The shared rule:** rounds 23 to 25 each found an order step judged as if it were one lot's. So I checked every order step against who it is for. The order and its note follow the order's own claim. A line and a made-up supplier part are for their lots. Issue and completion are for the whole order, and were looked for only in later rounds of the same lots.
  - **Found and fixed by that check:** a completion done by a later round of another lot wasn't noticed either, so a round whose completion failed could ask for ever.
  - **Tried:** each order step lost in turn, then the next round. Two rounds of different lots that both failed to complete the order: only the first says that a later one took it up. Without the check that the other round is later, five cases failed.

- **2027-01-02T13:22+11:00, round 26 (`970c47f71`, same reviewer), two blocking and one not, all Introduced by round 25's fix, all fixed.**
  - A step taken up by a later round of another lot named only the lots that could be offered it, though nothing is offered then. A lot linked to the order was left out. The list is now cut down only when there is an offer.
  - The design's state table still had the old search.
  - Not blocking: each round on the activity page read the batch's earlier rounds anew. The three reads that go through many rounds now share one `claimsReader`, as preparation does.
  - **Pass over the fixes:** searched `git grep -n "manualRunSnapshot(\|preparedAgain(" -- intake-server/src` and every reader of `wanted_by`. Each loop is in one transaction, which the reader needs. **Tried:** a received, a linked and a later third lot on one order. Putting the first defect back failed that test.

- **2027-01-02T14:15+11:00, round 27 (`45ed720dc`, same reviewer), one blocking, Introduced by round 23's fix, fixed.** A made-up supplier part was offered again although the round's other lot, off the order at first, had since gone in with it.
  - **The shared cause of rounds 23 to 27:** one set of lots answered both who wants a step and which later rounds may have taken it up. Each time the first was made right, the second moved with it. They are now separate. `linesNeeding` says who wants a step. Later rounds are looked for among all of this round's lots, and for an order's issue and completion among all the batch's. A wider search can't match a round wrongly, because a plan counts only for the same operation key, file or change.
  - **Pass over the fix:** searched `git grep -n "everyLotOf\|linesNeeding\|laterClaims\|chainOf" -- intake-server/src`. `everyLotOf` now serves only who wants a step and who can send it. **Tried:** the reported case in PostgreSQL. Putting the defect back failed that test.
  - Later reviews are by Claude Opus 5.6, each by a new agent, as the owner asked.

- **2027-01-02T16:12+11:00, a seeded test of an order's steps (`wanted-by.service.orders.integration.test.ts`), instead of another case by case fix.** After each event it checks who wants a step and which later round took it up as two questions, and that no step still to be done goes quiet. Its events are lots that leave the order and come back, changed settings, lost sends and replies, and later rounds of any of the batch's lots. Three seeds run in CI, opening with the cases of rounds 25 to 27.
  - **Pass over it:** 24 seeds passed. Putting back the defects of rounds 25 and 27 each failed a CI seed, and so did letting a step end for nobody too early. Three seeds reached the two-minute limit on a busy machine and passed alone in about a minute, so a case has five minutes.
  - **Against main's rule** in the same 24 seeds and 901 comparisons, main's offers were wrong 171 times and these 152, and each of the 152 is one main makes too. Most are for a lot that has left the order, now listed in DR-4.
  - The first version claimed too much twice: a lot counts only for steps planned for it, and a lot preparation refuses sends nothing for now.

- **2027-01-02T17:20+11:00, round 28 (`d8849f871`, a new agent on Claude Opus 5.6), one blocking and one not.**
  - Blocking: round 1 made an order and couldn't complete it, round 2 planned the completion and failed too, and round 2's lot was then excluded. Neither round asked. With the same lot in both rounds this is Pre-existing ([#1952](https://github.com/MitchReyno/InvenTree-Importer/issues/1952)). With another lot in round 2 it was Introduced, by looking for an order's later rounds among all the batch's lots.
  - Not blocking, Pre-existing: an order never issued can ask for good after its setting changes to link. It is in [#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951).
  - **Decision:** rounds 23 to 28 all found faults in order steps, so they are no longer part of this change. They are judged exactly as before it (DR-5), and #1951 has what was learnt. The code taken out is in commit `3de1b8e7e`. The committed seeded test of order steps went with it.
  - **Departure:** the plan also ended an order left as it is, which #1505 doesn't ask for. That moves to #1951.
  - **Is it as before?** The seeded test ran once more, changed to compare each order step with the code on `main`. Over 24 seeds and 259 order steps that were never made, every answer was the same: taken up, offered again and needing nobody. Of the other steps, 11 answers differ, all for one cause: a lot first linked to the order and then received on it. A receipt brings the barcode, so the earlier round no longer asks for one.
  - **#1952 before this change:** a new Part's file and a value two lots confirmed were lost in two rounds each, and the last lot excluded. The code on `main` also left both rounds quiet.
  - **Pass over the change:** searched `git grep -nE "isOrderStepKind|isOrderAction|isReceivedLot|orderCreateKey|isPlaceholderSku|purchaseOrder" -- intake-server/src/review` and read each match that this change touches. `wanted_by`, `goes_on`, a later round and the end of a step each go by `isOfOrder` now. **Found and fixed:** the new sentence in the spec said an order's line also goes on asking once the order is made. It ends with its lot.
  - Edits to code were made before the guidelines were reread in that session. They were then read in full and the code checked against them, with nothing to change.

- **2027-01-02T18:35+11:00, round 29 (`6088d6868`, a new agent on Claude Opus 5.6), one blocking and one not, both Introduced by round 28's change and only in the docs, both fixed.** No fault in the code.
  - The claims guide said by-hand advice names a record from any round, and the design's state table gave its rules for every step. Neither holds for an order's step.
  - **Pass over the fix:** searched the guides, plan, spec, contract comments and Review's comments for `goes_on`, `wanted_by`, `prepared_again`, `may_prepare_again`, `needs_nobody`, `sameChange`, `wantedBy` and `plansSameStep`, and read each against `isOfOrder`. **Found and fixed:** DR-2 to DR-4 and the spec's general rules left the exception out too. The spec also said any step on an order left as it was goes on asking, but that holds only for the step that was left.

- **2027-01-02T18:12+11:00, round 30 (`b95e826d1`, a new agent on Claude Opus 5.6), one blocking, fixed.** A lot's own photo or file, never made, asked for good once the lot was split or merged and a later round had added the new lot with the same file. The asking is Pre-existing, and part of #1505. The design's claim that such a round is noticed was Introduced and false.
  - **Cause:** a stock file's place names its lot, so the new lot's file never matched. Files also never count as left out of a later round, so nothing else ended the step.
  - **Fix:** `lotsSentFile` matches the file for each lot made from the first one. One half's file says nothing of the other's, so only the lots still without it are asked for.
  - **Pass over the fix:** read each step in `same-change.ts` that goes by its lot. Stock, barcode, tags and note already end once a later round has the new lot, because they aren't files. Files on a Part have the Part as their place, so a new lot's round matches. Read every use of `prepared_again`. **Tried:** both halves with the photo, one with another, one choosing it again after it was added, two lots merged, and a later round that failed too and whose lot was then split. Taking the match out failed both new tests. Letting one half's round answer for the other failed the split one.
  - Left: while a split or merged lot's later round has failed, both rounds ask for its stock, tags, note and barcode. There is still something to do, and adding the lot ends both. Pre-existing.

- **2027-01-02T18:58+11:00, round 31 (`a79f89cb0`, a new agent on Claude Opus 5.6), one blocking, Introduced, fixed.** A round made a new Part without its manufacturer part, a later round failed to add it to the Part as an existing one, and the lot was then excluded. Neither round asked. `main` goes on asking in the first.
  - **Cause:** #1952 ends a step in the earlier round although the later one failed. This change recognises more later rounds as the same change, so it let more of them do that. Round 28 found the same for orders.
  - **Fix:** `takesUp`. A later round that never made the change ends the step only where `main` would: the same operation key, for a lot the step was planned for. What is left of #1952 is then no more than on `main`.
  - **Pass over the fix:** compared each way `sameChange` matches more than `main`: another kind once the Part is made, a fill and a change, two of the batch's Parts that are one, the same bytes uploaded again, and a round of a half only. A failed round now ends none of them. **Found and fixed:** the last one, which the review didn't list. `lotsSentFile` keeps matching a failed round, because that round judges the file by the same lots. **Tried:** the reported case and the half, in PostgreSQL. Without the rule both tests fail, and with only the key compared the half's fails.
  - Both rounds can now ask for one change after the second failed under another key, as on `main`.

- **2027-01-02T19:45+11:00, round 32 (`d8660beeb`, a new agent on Claude Opus 5.6), one blocking, Introduced, fixed.** Round 31's rule compared only the operation key. `main` also counts the same version of a file for the same Part of the batch, because a datasheet's key has its manufacturer part in it and a new Part's file its draft. So once both rounds had failed, the first said to add the file by hand, or that it never would be sent, while the second offered it. Round 31's notes on `main` are wrong about files.
  - **Fix:** `plansAgain` is `main`'s own function, put back unchanged, and `takesUp` asks it. It isn't restated anywhere. Both reported cases failed as PostgreSQL tests first, and pass now.
  - **Pass over the fix:** a temporary seeded test, for existing and new Parts, with failed and refused steps, edited drafts, the same bytes uploaded again, splits, exclusions, and other files, photos and manufacturer parts. It compared 6,621 answers over 26 seeds with `main`'s code. `main` also ended every step that a failed later round ends here (2,918), and every one that `main` ends by a failed round of the same change ends here too (2,887). With the key-only rule put back, the comparison failed on both file cases (29 answers over two seeds).
  - **Every other difference is one this change is for.** A step is quieter than on `main` only where a later round made the change (82), or where nobody has wanted it since a choice changed (162). It asks, or names another round, where the round `main` names wrote something else (75, #1717). In 6 more both are quiet, and this names the round that made the change. The exception for a split or merged lot's own photo never came up in those seeds. It has its own tests.
  - **Not blocking, fixed in the wording:** a lot in a later round that failed at the change under another key leaves the earlier round with nobody to ask. The spec, design and contract comment said that round went without it. It asks for the change itself.

- **2027-01-02T20:50+11:00, round 33 (`f72e2f810`, a new agent on Claude Opus 5.6), clean.** It left out the changes to the `released-sequence` test and the later half of `round-outcomes.service.test.ts`, so a second new agent read those on the same commit. That one found nothing blocking and six faults in the tests, all Introduced and all fixed in the tests alone:
  - Two let a fault through. The test of a book whose pages were attached passed without the rule it is for. The sequence test's model accepted a change going quiet after it was chosen again. Each now fails when its rule is taken out.
  - Four were weaker than they looked: a change chosen again that InvenTree already had, a test that compared a plan with its own copy, an exclusion left on for the next part of a test, and a title that said more than its test.
  - **The 244 answers quieter than on `main` were first sorted with this change's own code, which proves little.** A separate script sorted them again without it, from what InvenTree held before and after each round, the requests sent, each round's plan and what each lot chooses now. All 244 held, over 39 steps of 7 kinds: 82 times InvenTree got that exact thing in the round named, and 162 times no lot of the step chose it any more. Given spoiled records, the script refused all but 6 of the 197 it had by then. Those 6 are datasheets whose manufacturer part was still cleared.

- **2027-01-02T21:20+11:00, round 34 (`d40961d45`, a new agent on Claude Opus 5.6), clean.** It read the three files changed since round 33 in full and checked that the rest of the patch was the same. #1827 merged at that commit.

- **2027-01-02, archive ([#1989](https://github.com/MitchReyno/InvenTree-Importer/pull/1989)).** Only the synced requirement, the moved records and one `TODO(#1988)` comment change, so no behaviour does.
  - **Impact check:** no active change has an operation on the same requirement, the synced text is the delta's own, and no link to the old folder is left.
  - **Review (`e759ccb03`, a new agent on Claude Opus 5.6), one blocking, Introduced, fixed.** The delivery record left out Coveralls' overall drop of 0.3%. Not blocking: #1874 now lists the lot with no Part that is still offered its stock and photos, and #1988 says how likely its cases are.

## Remaining limits

- Pre-existing: #1874, what Added offers again can differ from what a lot's next round sends, either way.
- Pre-existing: #1951, an order's steps and made-up supplier parts can ask once they are done or nobody wants them.
- Pre-existing: #1952, a later round that fails too ends the earlier round's step, and can then go quiet itself.
- Pre-existing: #1988, the other cases the design lists where a round asks for longer than it must.
- Pre-existing: #1859, a whole document still wanted once a picture cropped from it is chosen instead.
- Introduced in part: #1842, a file chosen after its lot was added.
- Pre-existing: #1702, no way to say a step was done by hand.

The design lists the rest under risks.
