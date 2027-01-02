## MODIFIED Requirements

### Requirement: When a round needs the operator

A round SHALL ask for the operator only while they have something left to do about it, and attention, Added and its count, the header and the Batches page SHALL agree on what that is for the same round. The list on the Batches page SHALL say the most pressing of what a batch's rounds need, whichever round it is, and SHALL call a batch complete only when none of them needs anybody. "The Batches page counts every question" in `header-workflow-status` gives the order. Continue, above the list, says nothing of a batch's rounds. A round SHALL ask while it was approved but not queued, while anything can be recovered, while any result is unknown, and while something it didn't make isn't accounted for. When it can't be shown that nothing is left to do, the round SHALL ask. An unfinished round that the runner is working on SHALL NOT ask, since what isn't known yet may still be answered. What a round didn't make SHALL still be said and counted as not made once nobody is needed for it, unless a later round took it up. A record the operator kept as it was found SHALL be said as kept and not counted, while what it ruled out is counted. Added's filter SHALL cover every round, so a page open on one round of several SHALL link to all of them in its place, and say how many need attention when any do.

What a round fell short in SHALL be accounted for when a later round took it up, when it is a record the operator kept as it was found, while the operator's own answer that it was done by hand or needs nothing counts, or when one of these holds:

- no lot wants it any more;
- it needed a record the operator kept, and no lot that wants it can be prepared again;
- every lot that wants it is excluded and in no round, or went into a later round that was approved without it or that asks for it itself, and it wasn't to go on a record this round made.

A later round SHALL take a step up only when it was approved to write the same thing to the same place. One that never made it SHALL take it up only when it was to do the same step for a lot the step was planned for, or send the file of a lot split or merged from that one. For this, sending the same version of a file for the same Part of the batch is the same step, even if the new Part's draft was edited since or InvenTree has the manufacturer part by then. Adding something to a Part InvenTree has is not the same step as making a new Part with it. Values and company numbers SHALL be compared exactly as approved, and files by their bytes, so another upload of one file is the same file. A Part's image is the exception, and is compared by its version. A record SHALL count as the same one however a later round names it, once a round of these lots or of the same new Part made it. The supplier part of another manufacturer part is another change. Setting a parameter that was empty and changing it to the same value are the same change. A field of a new Part is the exception: it goes again with the Part, whatever its value is by then. Once the Part is made, the same value, company number or file set on it as an existing Part SHALL also count as the same change. Added SHALL say a step on a Part InvenTree has can be prepared again only while a lot uses that Part and has chosen all the step would write: the file is the one of the lot's own Part in the batch, and a supplier part has the manufacturer part it was planned with, or none when it had none. Where the plan has only the number of a manufacturer part InvenTree already had, any the lot chose on that Part SHALL count. Added SHALL say so only for a lot the round had, never for one split or merged from it, and not while another round has the new Part, record or file the step is for. Added MAY leave an offer out once a later round of the lots the step was for has been approved. What a new Part is made with SHALL NOT be said to go again for any other lot. Once a lot is split or merged, a later round SHALL take up its own file or photo only for the lots it sends that file for, and for the lots those become. The step SHALL ask while any other of them still wants the file.

A lot SHALL want a step as follows, and as unknown choices can't show that nobody does, the round SHALL ask while none is recorded:

- a parameter's value, or a manufacturer or supplier part, on a Part InvenTree has, only while it is the last the lot confirmed there, and the lot doesn't use another Part, a new one included. A lot with no Part for now still wants it;
- a file, only while it is chosen: a Part's image by the lot, its datasheet or other file for the Part as the batch has it, and a lot's own file or photo by that lot. A lot's file that is also one of its photos is wanted while either is chosen, and a photo that isn't ready yet counts as chosen. A whole document sent beside its pages is wanted while the chosen file was cut from it, and on a new Part also while it is chosen itself. Two of the batch's Parts that are one in InvenTree each choose. A lot moved to another Part still wants the file while the Part it was for has it;
- a datasheet for a manufacturer part on a Part InvenTree has, only while the lot has chosen a manufacturer part there too, and that same one if this round was to add it;
- any record made only for other steps, while it wants a step that needs it. The batch's supplier is for every lot;
- anything else, always: a lot's stock and what goes with it, a new Part and its fields for each lot of the Part, until a lot uses the made Part as an existing one and clears or replaces the field there.

The rules here on what a lot wants, what a later round takes up, what accounts for a step and what Added says can be prepared again SHALL NOT apply to a step of a purchase order or a supplier part with a number the app made up, apart from the operator's own answer. Those SHALL be judged by every lot they could be for. A later round takes one up when its plan has the same step. Otherwise it SHALL ask until each of those lots is excluded and in no round. Even then it goes on asking when it is the note, issue or completion of an order its round made, or a supplier part of a Part its round made. One that needed a record the operator kept asks until each of those lots is excluded or in a round. An issue or completion that the operator left as it was goes on asking until they answer for it. A lot split or merged since SHALL keep it asking until a later round takes it up.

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
- **WHEN** the operator splits its lot, and the halves keep that Part or move to another
- **THEN** Added offers neither the Part nor its fields again for the halves.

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

#### Scenario: Earlier round on the Batches page

- **GIVEN** a batch in the list whose first round added a lot but not its note, which InvenTree refused, and whose second round added its other lot and completed
- **WHEN** the Batches page is opened
- **THEN** its row says some changes weren't made, until the operator answers for the note, and then that it is complete.
