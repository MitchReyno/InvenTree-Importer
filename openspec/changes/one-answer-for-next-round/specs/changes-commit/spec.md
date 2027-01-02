# Capability delta

## ADDED Requirements

### Requirement: One answer for a lot's next round

Capture, Lots, Ready to add and its count, the Batches page and Added SHALL give the same answer, for the same lot at the same moment, on what its next round would send and what would stop it. It SHALL be the answer preparing that lot would give, from what InvenTree had when the app last looked. A page SHALL NOT read InvenTree to give it.

#### Scenario: Stock image missing

- **GIVEN** a reviewed lot that adds stock to a Part InvenTree has, with no stock image chosen
- **WHEN** the operator opens Capture, Lots, Ready to add and Batches
- **THEN** Lots says the stock image is missing, and none of them counts the lot as ready.

### Requirement: Which lots count as ready to add

A lot SHALL count as ready to add when it and its Part are reviewed as they are now, no round has it, it isn't excluded and nothing known would stop it. A lot that only needs something another ready lot of its Part has chosen SHALL count as ready, and say which lot it has to go with.

#### Scenario: Open Match question

- **GIVEN** a reviewed lot with an open Match question
- **WHEN** Ready to add renders
- **THEN** the lot isn't counted as ready, and Lots names the question as what stops it.

#### Scenario: Match still searching

- **GIVEN** a new batch whose lots Match is still searching for
- **WHEN** the operator opens Lots and Batches
- **THEN** no lot counts as ready, Lots says each is waiting for Match, and Batches counts none of them as blocked for it.

#### Scenario: Image chosen on another lot

- **GIVEN** two ready lots of one Part that has no image, of which one chose the Part's image
- **WHEN** Ready to add renders
- **THEN** both count as ready, and the lot without an image says it has to go with the other.

### Requirement: What isn't known about InvenTree

What isn't known about InvenTree SHALL NOT stop a lot or end a round's step. A lot where that matters SHALL say that InvenTree hasn't been checked, and otherwise when it was last checked. Preparing SHALL read InvenTree again and decide.

#### Scenario: InvenTree never answered

- **GIVEN** a reviewed lot whose Match answer stands, and whose last search of InvenTree failed
- **WHEN** Ready to add renders
- **THEN** the lot counts as ready and says that InvenTree hasn't been checked.

#### Scenario: InvenTree changed since

- **GIVEN** a ready lot whose Part had an image when the app last looked, and has lost it since
- **WHEN** the operator prepares the lot
- **THEN** preparing stops and says the Part needs an image, and no page had said the lot was checked any later than it was.

### Requirement: A lot stopped by an older look at InvenTree

A lot that is stopped only by what InvenTree had or lacked when the app last looked SHALL be left out of the count of lots ready to add, and SHALL stay listed and able to be ticked and prepared. It SHALL say what stopped it and when InvenTree was last checked. What a round has made since that look SHALL count as there.

#### Scenario: Image added by an earlier round

- **GIVEN** two lots that add stock to one Part with no image, of which the first chose the Part's image, and a round that added the first lot and the image
- **WHEN** Ready to add renders before Match searches again
- **THEN** the second lot counts as ready, and nothing says the Part needs an image.

#### Scenario: Datasheet removed by hand

- **GIVEN** a lot that fills what's missing, left out of the count because its Part had a datasheet already, and a person who has since deleted that datasheet in InvenTree
- **WHEN** the operator ticks the lot and prepares it
- **THEN** it is prepared, with the PDF the operator chose.

#### Scenario: Image added by hand

- **GIVEN** a lot left out of the count because its Part had no image, and a person who has since added one in InvenTree
- **WHEN** the operator ticks the lot and prepares it
- **THEN** it is prepared.

### Requirement: A file chosen after its lot was added

When no round will send a file chosen for a lot that a round has added, or for its Part, the lot and the last round that had it SHALL name the file and say where to add it in InvenTree, and that round SHALL ask. This holds while adding the lot to the Part as it is now would send the file, or that isn't known, no round sent it or has a step for it, and no lot still to be added would send it. Files SHALL be compared by their bytes.

#### Scenario: Another datasheet

- **GIVEN** a round that made a Part and added its only lot, but whose datasheet InvenTree refused
- **WHEN** the operator chooses another PDF for the Part
- **THEN** the round asks, names the new PDF, and says to add it to the Part in InvenTree.

#### Scenario: Another image after the first failed

- **GIVEN** a round that made a Part and added its only lot, but whose image InvenTree refused
- **WHEN** the operator chooses another image for the Part
- **THEN** the round asks, names the new image, and says to add it to the Part in InvenTree.

#### Scenario: Two lots chose different images

- **GIVEN** a round that added one lot and its Part's image, and a later round that added another lot of the Part, which had chosen a different image
- **WHEN** Added renders
- **THEN** neither round asks for the second image, and the second lot says that the Part already has an image.

#### Scenario: Part already has a datasheet

- **GIVEN** a round that added a lot and filled its Part's missing datasheet
- **WHEN** the operator chooses another PDF for the Part
- **THEN** no round asks for it, and the lot says that the Part already has a datasheet.

#### Scenario: Nothing else left

- **GIVEN** a round that made everything it was approved for, and a PDF chosen for its Part since
- **WHEN** attention renders
- **THEN** it says the round has a file to add by hand, and not that anything wasn't made or isn't known.

#### Scenario: Another lot would take it

- **GIVEN** that Part and its new PDF
- **WHEN** another lot of the Part is still to be added, and its next round would send the PDF
- **THEN** the first round doesn't ask for it, and asks again if that lot is excluded before it is added.

#### Scenario: PDF for a lot that only added stock

- **GIVEN** a lot whose round added its stock to a Part InvenTree already had
- **WHEN** the operator then chooses a PDF for that Part, and no other lot of it is still to be added
- **THEN** the round asks, and names the PDF.

#### Scenario: The same file again

- **GIVEN** a lot added with its photo
- **WHEN** the operator chooses another upload of the same photo
- **THEN** nothing asks for it.

## MODIFIED Requirements

### Requirement: Ready to add

Changes › Ready to add SHALL list the lots "Which lots count as ready to add" gives, each with a tick (the shown preparation's lots, or up to 10 ready lots before one is prepared), lots left out with links to the matching Review filter, and “What will change in InvenTree”. The approval action SHALL name its scope (“Approve 5 lots and add to InvenTree”) and freeze exactly the shown preparation, as the current approval does. When the target is a designated server, the action SHALL also name that server ("Approve 5 lots and add to Workshop InvenTree"). Until the server has said where approvals write, the action SHALL read "InvenTree" and stay disabled, and while a preparation is shown the page SHALL say approval waits for the connection check. Values SHALL NOT be edited here; in By type, each Part, stock item, attachment or parameter row SHALL link to its Part record or lot in Review.

A lot that the last preparation stopped SHALL stay listed and can be ticked again, with what stopped it and when. When only preparing can find the reason and it names the lot or its Part, the count of lots ready to add SHALL leave it out until its facts, its Match answer or the batch's settings change, a value or company part is confirmed or cleared for it, Match searches for it again, or a newer preparation has it. Any other reason SHALL hold only while what the app knows now still gives it. A reason that stopped the whole preparation, or a clash between ticked lots that could each go alone, SHALL be shown once and change no count. When the reason is something in InvenTree, the page SHALL say that preparing again checks it.

#### Scenario: Stopped by a value that moved

- **GIVEN** one ready lot, whose preparation stopped because a value in InvenTree had changed
- **WHEN** the operator reloads Ready to add
- **THEN** the count is 0, and the lot is listed with that reason and its time, and can be ticked and prepared again.

#### Scenario: InvenTree didn't answer

- **GIVEN** three ready lots, whose preparation stopped because InvenTree couldn't be read
- **WHEN** the operator reloads Ready to add
- **THEN** the count is still 3, and the page says what stopped the preparation and when.

#### Scenario: Stopped lot edited

- **GIVEN** a lot that the last preparation stopped
- **WHEN** the operator confirms the value again in Records and reviews the lot
- **THEN** it counts as ready to add, and the old reason is gone.

#### Scenario: Same value confirmed again

- **GIVEN** a lot that the last preparation stopped because a value an earlier round set is gone from InvenTree
- **WHEN** the operator confirms the same value again in Records
- **THEN** the old reason is gone, and the lot counts as ready to add.

#### Scenario: No attachment chosen after the stop

- **GIVEN** a lot that the last preparation stopped for a datasheet still to be chosen
- **WHEN** the operator chooses "No attachment for this Part"
- **THEN** the old reason is gone, and the lot counts as ready to add.

#### Scenario: Two ticked lots clashed

- **GIVEN** two ready lots of one Part that chose different images, and a preparation of both that stopped for it
- **WHEN** the operator reloads Ready to add
- **THEN** the count is still 2, and the page says once which lots clash.

#### Scenario: Untick a lot

- **GIVEN** a current preparation of six lots
- **WHEN** the operator unticks one
- **THEN** a new preparation is made for five lots, the summary and button update, and approval stays disabled until that preparation is current.

#### Scenario: Approval names a designated server

- **GIVEN** five ready lots on a target designated as "Workshop InvenTree"
- **WHEN** Ready to add renders
- **THEN** the approval action reads "Approve 5 lots and add to Workshop InvenTree", and the footer shows no test-target note.

#### Scenario: Where approvals write is not known yet

- **GIVEN** a current preparation of five lots that nothing else holds from approval, and a connection read that has not answered or has failed without an earlier answer
- **WHEN** Ready to add renders
- **THEN** the approval action is disabled and the page says approval waits until the connection check says where approvals write; once a read answers, the action becomes available, naming a designated server by its label.

### Requirement: Preparing again what a round never made

Added, Records, the lot page and Ready to add SHALL say, from one claim, what a round did with a lot and its changes, name that round, and give the same way on. A lot whose claim was released SHALL be listed in Ready to add as any other lot is, marked with the round and the reason. It SHALL be counted as ready only when "Which lots count as ready to add" says so. A lot whose claim is live SHALL NOT be listed there.

#### Scenario: Refused lot listed again

- **GIVEN** round 2 settled with a lot's stock refused for its currency
- **WHEN** the operator opens Ready to add
- **THEN** the lot is listed with "Not added in round 2" and the refused currency as the reason.

#### Scenario: Prepared again since

- **GIVEN** the lot was then approved in round 3
- **WHEN** the operator opens round 2 in Added
- **THEN** the refused line says it was prepared again in round 3, links to it, and gives no other way on.

#### Scenario: Round still running its other lots

- **GIVEN** round 2 never added a lot and still has other lots to settle
- **WHEN** the operator opens the lot
- **THEN** it says round 2 didn't add it but isn't finished, and doesn't say it can be prepared again now.

#### Scenario: Excluded lot

- **GIVEN** a refused lot the operator has since excluded
- **WHEN** Added renders
- **THEN** its refused line says the lot is excluded, and not to prepare it again.

#### Scenario: InvenTree can't be read

- **GIVEN** a confirmed change in Records
- **WHEN** the page's read of InvenTree fails
- **THEN** the change says it wasn't checked, and not that it is confirmed.

### Requirement: When a round needs the operator

A round SHALL ask for the operator only while they have something left to do about it, and attention, Added and its count, the header and the Batches page SHALL agree on what that is for the same round. The Batches page speaks only of a batch's latest round. A round SHALL ask while it was approved but not queued, while anything can be recovered, while any result is unknown, and while something it didn't make isn't accounted for. When it can't be shown that nothing is left to do, the round SHALL ask. An unfinished round that the runner is working on SHALL NOT ask, since what isn't known yet may still be answered. What a round didn't make SHALL still be said and counted as not made once nobody is needed for it, unless a later round took it up. A record the operator kept as it was found SHALL be said as kept and not counted, while what it ruled out is counted. Added's filter SHALL cover every round, so a page open on one round of several SHALL link to all of them in its place, and say how many need attention when any do.

What a round fell short in SHALL be accounted for when a later round took it up, when it is a record the operator kept as it was found, while the operator's own answer that it was done by hand or needs nothing counts, or when one of these holds:

- no lot wants it any more;
- it needed a record the operator kept, and no lot that wants it can be prepared again;
- every lot that wants it is excluded and in no round, or went into a later round that was approved without it or that asks for it itself, and it wasn't to go on a record this round made.

A later round SHALL take a step up only when it was approved to write the same thing to the same place. One that never made it SHALL take it up only while it still asks for the step itself or a still later round took the step up from it, once the operator kept the record there as it was found and that round had every lot that still wants the step, or while the operator's own answer to the step there would count for the earlier round too. Otherwise the step SHALL be judged by the earlier round's own lots and records. Even then a round that never made it SHALL take it up only when it was to do the same step for a lot the step was planned for, or send the file of a lot split or merged from that one. For this, sending the same version of a file for the same Part of the batch is the same step, even if the new Part's draft was edited since or InvenTree has the manufacturer part by then. Adding something to a Part InvenTree has is not the same step as making a new Part with it. Values and company numbers SHALL be compared exactly as approved, and files by their bytes, so another upload of one file is the same file. A Part's image is the exception, and is compared by its version. A record SHALL count as the same one however a later round names it, once a round of these lots or of the same new Part made it. The supplier part of another manufacturer part is another change. Setting a parameter that was empty and changing it to the same value are the same change. A field of a new Part is the exception: it goes again with the Part, whatever its value is by then. Once the Part is made, the same value, company number or file set on it as an existing Part SHALL also count as the same change. Added SHALL say a step can be prepared again only for a lot whose next round would send it, as "One answer for a lot's next round" gives it, or where that isn't known. That includes a lot split or merged from one the round had. It SHALL NOT say so while another round has the new Part, record or file the step is for. A round that made the change SHALL take the step up whichever of the batch's lots it had. Once a lot is split or merged, a later round SHALL take up its own file or photo only for the lots it sends that file for, and for the lots those become. The step SHALL ask while any other of them still wants the file.

A lot SHALL want a step as follows, and as unknown choices can't show that nobody does, the round SHALL ask while none is recorded:

- a parameter's value, or a manufacturer or supplier part, on a Part InvenTree has, only while it is the last the lot confirmed there, and the lot doesn't use another Part, a new one included. A lot with no Part for now still wants it;
- a file, only while it is chosen: a Part's image by the lot, its datasheet or other file for the Part as the batch has it, and a lot's own file or photo by that lot. A lot's file that is also one of its photos is wanted while either is chosen, and a photo that isn't ready yet counts as chosen. A whole document sent beside its pages is wanted while the chosen file is pages cut from it, also when no round can send it any more, and on a new Part also while it is chosen itself. Two of the batch's Parts that are one in InvenTree each choose. A lot moved to another Part still wants the file while the Part it was for has it;
- a datasheet for a manufacturer part on a Part InvenTree has, only while the lot has chosen a manufacturer part there too, and that same one if this round was to add it;
- any record made only for other steps, while it wants a step that needs it. The batch's supplier is for every lot;
- anything else, always: a lot's stock and what goes with it, a new Part and its fields for each lot of the Part, until a lot uses the made Part as an existing one and clears or replaces the field there.

A purchase order's steps SHALL go by the order. A line, or a supplier part with a number the app made up, is wanted by its lot while that lot's next round would put it on this order. The step that makes the order, and every other step of an order that was never made, is wanted while a lot is still to go on the order. The note, issue and completion of an order that InvenTree has or may have SHALL each ask until any round of the batch made it, or a round has read the order as cancelled, lost, returned or deleted, or the operator left the order as it was and no lot is still to go on it, or while the operator's own answer counts. The issue also ends once a round has read the order as issued or complete, and the completion once it has read it as complete. While no round has read such an order, they SHALL ask. Added SHALL say an order's step can be prepared again only while a lot's next round would go on that order.

The lots a lot was split or merged into SHALL want what it wanted, unless they chose otherwise, and hand on the same way what they want when they are split or merged themselves. A later round SHALL count as approved without a value or company part only when the lot hadn't confirmed it again since, and never as approved without a file, which the operator clears or replaces instead. A lot that was split or merged into and has chosen none of what the step was for SHALL count as having gone in without it.

#### Scenario: Kept as found

- **GIVEN** a settled round that fell short only in a record the operator kept as it was found
- **WHEN** the batch's attention is read
- **THEN** the round isn't listed and doesn't count as failed.

#### Scenario: Cleared change

- **GIVEN** a settled round that added its lot but not a value change
- **WHEN** the operator clears that change in Records, or confirms another value
- **THEN** the round stops asking.

#### Scenario: Another lot's value

- **GIVEN** a round that added one lot but couldn't make the 1% that lot confirmed
- **WHEN** a later round adds another lot of the same Part, which confirmed 3% for the same parameter
- **THEN** the first round still asks for the 1%, and names the lot that wants it.

#### Scenario: Another file while the first is still chosen

- **GIVEN** a round that couldn't add the image a lot chose for its Part
- **WHEN** a later round adds another lot with a different image for that Part
- **THEN** the first round still asks, until its lot's image is cleared or replaced.

#### Scenario: Part given another image

- **GIVEN** a round that added neither of two lots of one of the batch's Parts, nor the image one of them chose for it
- **WHEN** a later round of the other lot gives that Part a different image
- **THEN** the first round still asks for its image, and Added doesn't say it can be prepared again.

#### Scenario: File cleared once its lot is added

- **GIVEN** a round that added a lot but not the file chosen for its new Part
- **WHEN** the operator chooses no file for that Part, or another one
- **THEN** the round stops asking for the first file.

#### Scenario: Cleared on the made Part, then split

- **GIVEN** a round that made a new Part but not one of its parameters, and whose lot now uses that Part as an existing one
- **WHEN** the operator clears that parameter there and then splits the lot
- **THEN** the round doesn't ask for it, for the lot or its halves.

#### Scenario: File of the Part a lot has left

- **GIVEN** a round that added neither a lot nor its Part's datasheet
- **WHEN** the operator moves the lot to another of the batch's Parts that is the same one in InvenTree and has no file
- **THEN** the round still asks for the datasheet, and Added doesn't say it can be prepared again.

#### Scenario: Photo chosen again

- **GIVEN** a round that added neither a lot nor its photo, and a later round that added the lot with another photo
- **WHEN** the operator chooses the first photo for the lot again
- **THEN** the first round asks for it again.

#### Scenario: One file chosen twice for a lot

- **GIVEN** a round that added neither a lot nor the photo chosen both as its file and for its stock
- **WHEN** the operator clears only the file
- **THEN** the round still asks for the photo.

#### Scenario: Datasheet for another lot's manufacturer part

- **GIVEN** two lots of one Part with a datasheet, of which only one chose a manufacturer part, and a round that added neither that part nor its datasheet
- **WHEN** the operator clears that lot's manufacturer part
- **THEN** the round asks for neither, whatever the other lot has.

#### Scenario: Split lot

- **GIVEN** a settled round that made neither a lot nor the value it confirmed
- **WHEN** the operator splits the lot and excludes one of the halves, then the other
- **THEN** the round asks until both are excluded.

#### Scenario: The same file uploaded again

- **GIVEN** a round that made neither a new Part nor the file it was to have
- **WHEN** a later round makes the Part with another upload of the same file
- **THEN** the first round stops asking for the file.

#### Scenario: Two of the batch's Parts are one in InvenTree

- **GIVEN** a round that couldn't add the datasheet chosen for two of the batch's Parts, which are one Part in InvenTree
- **WHEN** the operator clears it for one of them
- **THEN** the round still asks, and names the lots of the other.

#### Scenario: Split lot chose the same value

- **GIVEN** a settled round that made neither a lot nor the value it confirmed
- **WHEN** the operator splits the lot and confirms that value for one half
- **THEN** the round still asks for the change and names both halves, and stops once a round approved to make it has that half.

#### Scenario: Made Part's manufacturer part fails again

- **GIVEN** a round that made a new Part but neither its manufacturer part nor its lot, and a later round that failed to add both while the lot used that Part as an existing one
- **WHEN** the operator excludes the lot
- **THEN** the first round still asks for the manufacturer part.

#### Scenario: New Part's file fails again

- **GIVEN** a round that made neither a lot's new Part nor the file chosen for it
- **WHEN** the operator edits the new Part, keeps the file, and a later round of the lot makes neither too
- **THEN** the first round says the later one took the file up, and only the later one says it can be prepared again.

#### Scenario: Split lot's photo

- **GIVEN** a settled round that added neither a lot nor its photo, and a split that left both halves with the photo
- **WHEN** a later round adds one half with that photo
- **THEN** the first round still asks for it and names only the other half, and stops once a round has sent it for that half too or that half has another photo.

#### Scenario: Split lot chose another manufacturer part

- **GIVEN** a settled round that added neither a lot nor its supplier part of a manufacturer part InvenTree already had
- **WHEN** the operator splits the lot, and one half chooses that supplier part with another manufacturer part
- **THEN** the round still asks for the supplier part and names that half, and Added doesn't say it can be prepared again.

#### Scenario: New Part's lot split

- **GIVEN** a settled round whose new Part InvenTree refused
- **WHEN** the operator splits its lot, one half keeps that Part and the other moves to another
- **THEN** Added says the Part can be prepared again for the half that keeps it, and not for the other.

#### Scenario: Later round failed too and its lot is excluded

- **GIVEN** a round that made an order but couldn't complete it, and a later round whose only lot InvenTree refused again, so it didn't complete it either
- **WHEN** the operator excludes that lot
- **THEN** the first round asks for the completion again.

#### Scenario: Later round failed a value two lots confirmed

- **GIVEN** a round that added one lot but not the value it and another lot confirmed, and a later round of the other lot that couldn't set the value either
- **WHEN** the operator excludes the other lot
- **THEN** the first round asks for the value again, and names its own lot.

#### Scenario: Later round failed but still asks

- **GIVEN** a round that didn't make a value, and a later round of the same lot that didn't either
- **WHEN** the lot can still be prepared again
- **THEN** only the later round asks.

#### Scenario: Later round's step answered by hand

- **GIVEN** a round that added one lot but not the value it confirmed, and a later round that added another lot of the same Part and failed the same value again
- **WHEN** the operator says of the later round's step that it was done in InvenTree
- **THEN** neither round asks for the value, and the later one asks again once the answer is taken back.

#### Scenario: Record kept in a round that had only one of the lots

- **GIVEN** a round that set a value for neither of two lots that confirmed it, and a later round of only the first lot, where the operator kept as found the parameter template the value needed
- **WHEN** Added renders
- **THEN** the first round still asks for the value, and names the second lot.

#### Scenario: Picture chosen instead of the pages

- **GIVEN** a round that attached pages cut from a PDF but not the whole PDF
- **WHEN** the operator chooses a picture cropped from one of those pages as the Part's file instead
- **THEN** the round stops asking for the PDF.

#### Scenario: Made manufacturer part without its whole PDF

- **GIVEN** a round that made a new Part and its manufacturer part, and attached pages cut from a PDF there but not the whole PDF
- **WHEN** the lot still has those pages chosen
- **THEN** the round asks for the whole PDF, and Added doesn't say it can be prepared again.

#### Scenario: Order finished by another lot's round

- **GIVEN** a round that made an order but couldn't complete it
- **WHEN** a later round of lots the first never had completes the order
- **THEN** the first round stops asking for the completion.

#### Scenario: Order refused and its lots excluded

- **GIVEN** a round whose order InvenTree refused, so nothing else of the order was sent
- **WHEN** the operator excludes every lot that was to go on it
- **THEN** the round needs nobody.

#### Scenario: Order complete without its note

- **GIVEN** a round that made an order and lost its note, and a later round that read the order as complete
- **WHEN** Added renders
- **THEN** the round still asks for the note, and not for the issue or the completion.

#### Scenario: Order nobody has read

- **GIVEN** a round that lost an order's issue, and no round that has read the order since
- **WHEN** every lot on the order is excluded
- **THEN** the round still asks for the issue.

#### Scenario: Value set by hand

- **GIVEN** a round that added a lot but not a value it confirmed
- **WHEN** a person sets that value in InvenTree and Match searches again
- **THEN** the round still asks for the value, until the lot no longer asks for it.

#### Scenario: Part has another image

- **GIVEN** a round that didn't send a Part's image, and a lot of it still to be added with that image chosen
- **WHEN** a person adds a different image to the Part in InvenTree and Match searches again
- **THEN** Added doesn't say the image can be prepared again, and the round still asks for it.

#### Scenario: Fill answered as add stock

- **GIVEN** a round that didn't fill an empty parameter, and a lot of it still to be added
- **WHEN** the operator changes the lot's Match answer from fill what's missing to add stock
- **THEN** Added doesn't say the fill can be prepared again, and the round still asks for it.

#### Scenario: Lot added without the manufacturer part its datasheet goes on

- **GIVEN** a round that made neither a new Part nor its manufacturer part's datasheet, and a later one that made both records without the file
- **WHEN** the lot uses that Part as an existing one, still has the file, and is added with no manufacturer part chosen
- **THEN** the first round still asks for the datasheet, until the file is cleared.

#### Scenario: Lot with no Part for now

- **GIVEN** a settled round that made neither a lot nor the value it confirmed for a Part InvenTree has
- **WHEN** the operator sets the lot to have no Part
- **THEN** the round still asks for the value, and Added doesn't say it can be prepared again.

#### Scenario: Only the half that chose the value is excluded

- **GIVEN** a split lot whose value a round never made, and one half that confirmed that value for itself
- **WHEN** the operator excludes that half and not the other
- **THEN** the round still asks, until the other half is excluded too.

#### Scenario: Datasheet once the lot uses the Part made since

- **GIVEN** a round that made neither a new Part nor the datasheet of its manufacturer part, and a later one that made both records without the file
- **WHEN** the lot uses that Part as an existing one, and a round attaches the file to its manufacturer part
- **THEN** the first round stops asking for the datasheet.

#### Scenario: New Part's file fills the datasheet

- **GIVEN** a round that made neither a new Part nor its PDF, and a later one that made the Part without it
- **WHEN** the lot uses that Part as an existing one and fills what is missing with the same PDF
- **THEN** the first round stops asking for the file once that round is approved.

#### Scenario: Excluded lot

- **GIVEN** a settled round whose only unmade lot was refused
- **WHEN** the operator excludes the lot, then includes it again
- **THEN** the round stops asking, then asks again.

#### Scenario: File missing from a new Part

- **GIVEN** a round that made a new Part but neither its file nor its lot
- **WHEN** the operator excludes the lot
- **THEN** the round still asks, because the Part is there without its file.

#### Scenario: Only by hand

- **GIVEN** a round that made a new Part but not one of its parameters, nor its lot
- **WHEN** a later round adds the lot to the Part without confirming that value
- **THEN** the first round still asks, because no round is left to add the parameter.
