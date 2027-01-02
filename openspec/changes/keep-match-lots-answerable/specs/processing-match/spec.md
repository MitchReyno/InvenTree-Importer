# Capability delta

## MODIFIED Requirements

### Requirement: A lot waits until it is matched without its stale amendment

From when a merged amendment goes stale until the lot has been matched again without it, the lot's Research and Images SHALL wait, its match question SHALL NOT be answered and validation SHALL refuse it. Where the new match lets Research run, it SHALL then be able to amend the identity again. Check again SHALL search such a lot, also while a question about another amendment is open.

#### Scenario: An amendment waiting to be applied

- **GIVEN** a lot whose amendment gave an MPN that Examine's identity didn't, and a second amendment from its Research that isn't applied yet
- **WHEN** the first goes stale and is dropped, which changes what the identity says
- **THEN** the second is superseded, and Research can publish it again on the new identity.

#### Scenario: An amendment waiting while what the identity says stays the same

- **GIVEN** a lot with two merged amendments giving the same identifiers, and a third that isn't applied yet
- **WHEN** the first alone goes stale, and is dropped before the third is reached
- **THEN** the third is still applied, because the identity it was built on says the same.

#### Scenario: A waiting amendment reached before the drop

- **GIVEN** that lot, with the first stale but not dropped yet
- **WHEN** the server comes to apply the third
- **THEN** the third is superseded, and Research is told in a turn that it wasn't applied, even when its work had finished
- **AND** the first is still dropped, and Research can publish the third again.

#### Scenario: Research that began with the dropped amendment had finished

- **GIVEN** a lot with two merged amendments giving the same identifiers, whose Research began with both and has finished
- **WHEN** the first goes stale and is dropped
- **THEN** Research stays finished with its output, in the same session, and is told of the drop there
- **AND** when its group had failed after it finished, its output still counts, whichever of the drop and the recovery comes first.

#### Scenario: Check again before the drop

- **GIVEN** a lot with a merged amendment, and an open question about a second one that contradicts it
- **WHEN** the first goes stale and the operator uses Check again before Match has dropped it
- **THEN** the lot is searched without the first, and the old question is replaced.

### Requirement: An operator's identifiers stay their own

On a lot the operator added, Match SHALL keep the identifiers they confirmed apart from the keys Research adds. Once a decision puts the lot on an existing Part, those SHALL stay its core keys. After a New Part decision they SHALL stay so until the new Part is first given an identifier. No finding SHALL replace an MPN or manufacturer the operator confirmed. A note's key, or one from Examine's identity when the lot loses its photos, SHALL NOT become the operator's.

#### Scenario: A note while filling what's missing

- **GIVEN** an operator's lot decided as add stock and fill what's missing on the Part its MPN found
- **WHEN** Research publishes a note with a cross-reference that finds nothing
- **THEN** the decision stays in force, and Check again keeps it.

#### Scenario: Decided again as New Part

- **GIVEN** a lot the operator added with an MPN and decided as add stock
- **WHEN** they decide it again as New Part, and then edit something else in the batch
- **THEN** the lot keeps the MPN and the decision stays in force.

#### Scenario: Moved to another empty draft

- **GIVEN** that lot on its new Part
- **WHEN** the operator moves it to another Part that gives no identifier
- **THEN** the lot has no identifiers, and Match asks what it is.

#### Scenario: An identifier taken back that Research read too

- **GIVEN** a lot the operator added and decided is a New Part, whose draft gives an MPN that Research has read as well
- **WHEN** the operator clears that draft
- **THEN** the MPN is Research's finding and no longer the operator's, and what else Research found stays
- **AND** Match asks again only if its search now finds a Part.

#### Scenario: An identifier confirmed that Research read

- **GIVEN** a lot the operator added, whose MPN and IPN only Research has read
- **WHEN** the operator gives the lot's draft that MPN
- **THEN** the MPN is the operator's, and the IPN stays as Research's finding.

#### Scenario: A closer MPN for a drafted manufacturer

- **GIVEN** a lot the operator added, with an MPN by a manufacturer they drafted, which Research has read as well
- **WHEN** Research reads a more specific MPN
- **THEN** Match asks the operator about it, and the lot's MPN stays theirs.

#### Scenario: A manufacturer whose name only agrees

- **GIVEN** a lot the operator added, with an MPN by National Instruments
- **WHEN** Research reads the same MPN and names National Semiconductor
- **THEN** the lot's manufacturer stays the one the operator gave.

#### Scenario: An alias given that Research read

- **GIVEN** a lot the operator added, for which Research read an MPN and another number as its alias

- **WHEN** the operator gives the alias as the lot's MPN

- **THEN** the lot's MPN is the one the operator gave, and Research's reading no longer applies.

#### Scenario: A made-up number on the new Part

- **GIVEN** that lot on its new Part
- **WHEN** the operator gives that Part only a made-up SKU, such as NO-SKU-1A2B3C4D, and later clears it
- **THEN** the lot keeps the MPN and the decision throughout.

#### Scenario: Identifiers cleared on the new Part

- **GIVEN** that lot, once its new Part has confirmed another MPN
- **WHEN** the operator clears it
- **THEN** the lot has no identifiers.

#### Scenario: All photos moved away

- **GIVEN** a lot Examine identified, with a cross-reference from Research, on an existing Part
- **WHEN** the operator moves all its photos to another lot
- **THEN** neither Examine's identifiers nor the cross-reference become the operator's.

### Requirement: Add stock needs an InvenTree Part

The match question SHALL offer add stock, and add stock and fill what's missing, only for a candidate with an InvenTree Part. It SHALL also offer add stock to the Part the lot is on, as "A question offers the Part the lot is on" says. A candidate that is only another unapproved lot SHALL be shown as a competing lot, with the other options.

#### Scenario: Candidate only in another batch

- **GIVEN** a lot on no existing Part, whose only candidate is an unapproved lot in another batch, with no InvenTree Part
- **WHEN** the match question is asked
- **THEN** it shows the other lot as competing and offers new Part, already imported and something else, but not add stock.

### Requirement: The match question

A lot with candidates SHALL get one app-owned question, listed in Needs you, quoting the candidates, the keys that matched, the agents' match notes and what the Part is missing. Its options SHALL be add stock, add stock and fill what's missing (only when a fillable field is missing), new Part, already imported (leave the lot out) and something else. Research and Images for the lot SHALL NOT start while it is open. Several lots with exact matches MAY be offered as one batch question listing each.

#### Scenario: Waiting for the decision

- **GIVEN** a lot with an exact candidate
- **WHEN** the match question is open
- **THEN** Research and Images for that lot stay unstarted, and other lots continue.

#### Scenario: No room to fill the second candidate

- **GIVEN** a lot on RES-0144 whose identifiers find two other Parts, each without a datasheet
- **WHEN** Match asks about it
- **THEN** the question offers add stock to all three and filling only the first one found
- **AND** once the lot is added to the second, Decide again offers to fill it.

### Requirement: Already imported is a Match decision

Already imported on an original-contribution hit SHALL be recorded on the Match decision, not as a Capture exclusion, and Review and Changes SHALL show the contribution as already approved. The answer SHALL hold until what it was given for changes. Match SHALL then ask again, say what changed, and start no work on the lot until the operator answers.

#### Scenario: Answered already imported with no stock

- **GIVEN** that question, where the earlier approval created no stock
- **WHEN** the operator answers already imported
- **THEN** the answer is recorded on the Match decision, Review shows the contribution as already approved, and the Capture exclusion guard and approval history are unchanged.

#### Scenario: The round ends without adding the lot

- **GIVEN** a lot answered as already imported while an earlier round claimed it
- **WHEN** that round ends without adding it
- **THEN** Match asks about the lot with no action from the operator, and says that the round never added it
- **AND** an answer of already imported to that question stays, also after Check again.

#### Scenario: The photos it was answered for leave

- **GIVEN** a lot the operator added, which Examine could only describe, answered as already imported
- **WHEN** the operator moves all its photos to another lot
- **THEN** Match asks about the lot, says that the photos have moved away, and Check again leaves the question open.

#### Scenario: What identifies a lot left out changes

- **GIVEN** a lot left out as already imported
- **WHEN** Examine reads another MPN for it, which finds nothing
- **THEN** Match asks about it and says what changed, and no Research or Images starts
- **AND** leaving it out again holds until something else changes.

### Requirement: No outcome carries across identities

When the identity core changes, settlement SHALL decide afresh among identify, unresolved, clear and a candidates question, always asking about a lot last left out. A decision SHALL carry forward only within the same identity revision. Research match notes SHALL expire when the identity revision changes, or when Capture rebinds the lot other than by an answer to its match question. The next search SHALL use the new core keys. Decisions, answers and stage starts SHALL use only unexpired notes.

#### Scenario: New Part, then a new weak identity

- **GIVEN** a lot decided as New Part
- **WHEN** Examine publishes a new identity for it with no strong key
- **THEN** Research starts in identify mode and Images waits, rather than both running in full under the earlier decision.

#### Scenario: A note from an earlier identity

- **GIVEN** a cleared lot whose full-mode Research note named the cross-reference TK-OLD, and whose search on it found nothing
- **WHEN** an amendment that doesn't cite the note refines the MPN, and InvenTree now has a Part found only by TK-OLD
- **THEN** the new identity's search leaves TK-OLD out, and no question about that Part is asked.

#### Scenario: New operator identifiers

- **GIVEN** an operator lot decided as add stock on its confirmed MPN
- **WHEN** the operator confirms another MPN that finds the same Part
- **THEN** Match asks again rather than recording the earlier decision for the new identifiers.

#### Scenario: Accepting the Part a note found

- **GIVEN** a match question on a Part found only by a Research note's key
- **WHEN** the operator answers add stock, or add stock and fill what's missing
- **THEN** the note stands, the stages that answer runs may start, and Check again searches the note's key and keeps the decision.

#### Scenario: Unlinked after accepting

- **GIVEN** that decision
- **WHEN** the operator moves the lot to another Part, or off every Part
- **THEN** the lot's stages wait, and its next search leaves the note's key out.

## ADDED Requirements

### Requirement: A question offers the Part the lot is on

When a search leads Match to ask about a lot that is on an existing InvenTree Part in Capture, and no import round claims it, the question SHALL offer to add its stock to that Part, and say why Match asks, also when the search didn't find it. It SHALL NOT add that offer for a Part that is gone from InvenTree, and SHALL say so. That answer SHALL stand while later searches find nothing more. Validation SHALL read the Part, and SHALL block when it is gone.

#### Scenario: Nothing to search with

- **GIVEN** a lot with photos for which Examine reads only a description
- **WHEN** the operator puts it on an existing Part and Match asks about it
- **THEN** the question offers add stock to that Part
- **AND** once answered so, the lot can be prepared, and Check again keeps the decision.

#### Scenario: Another Part found

- **GIVEN** a lot the operator put on RES-0144, whose photos Examine then reads as the MPN of RES-0201
- **WHEN** Match asks about it
- **THEN** the question offers add stock to both, and says the lot is on RES-0144.

#### Scenario: The Part changed in Capture before the answer

- **GIVEN** that question, open
- **WHEN** the operator moves the lot to another Part or takes it off, and then answers with the Part it was on
- **THEN** the answer is refused.

#### Scenario: The Part goes from InvenTree after the answer

- **GIVEN** a lot answered as add stock to the Part it is on
- **WHEN** that Part is deleted in InvenTree
- **THEN** preparation blocks the lot, and Check again asks about it without offering that Part.

#### Scenario: Moved away and back while Match searches

- **GIVEN** a lot on RES-0144 that Match is searching
- **WHEN** the operator moves it to another Part before the search reads Capture, and back before it settles
- **THEN** Match searches again by itself, and its question offers RES-0144.

#### Scenario: The Part's image is removed after the answer

- **GIVEN** a lot answered as add stock to the Part it is on, which had an image
- **WHEN** the image is removed in InvenTree and Match searches the lot again
- **THEN** the decision stays, and Images is asked for a Part image too.

#### Scenario: The Part of a lot without photos goes from InvenTree

- **GIVEN** a lot without photos that the operator put on an existing Part
- **WHEN** that Part is deleted in InvenTree and Match searches the lot again
- **THEN** Match asks what the lot is, says the Part is gone, and takes an answer.

### Requirement: An inactive Part is offered as one

A question SHALL offer a Part that InvenTree marks as inactive as it would an active one, and SHALL say that it is inactive. A batch answer SHALL NOT take it. When the Part a lot's stock goes to became inactive after the operator answered, preparation SHALL block the lot, and Match SHALL ask once more when it next searches. When they knew, neither SHALL happen, and Changes SHALL say that the Part is inactive.

#### Scenario: Match finds an inactive Part

- **GIVEN** a lot whose MPN is that of an inactive Part
- **WHEN** Match asks about it
- **THEN** each option for that Part says it is inactive, and the lot isn't in a batch question
- **AND** once answered as add stock, the lot can be prepared, and Changes says that the Part is inactive.

#### Scenario: Made inactive after the answer

- **GIVEN** a lot answered as add stock to an active Part
- **WHEN** that Part is made inactive in InvenTree
- **THEN** preparation blocks the lot, and Check again asks about it and says that the Part is inactive
- **AND** the same answer given again stays, also after another Check again
- **AND** all of this holds too once the lot's photos have left it.

### Requirement: A lot that loses its photos can still be decided

When a lot the operator added loses the photos Examine identified it from, and it is on an existing Part, an add stock decision in force for that Part SHALL stay. A decision to fill what's missing SHALL NOT, and with no decision in force Match SHALL ask what the lot is. That question SHALL say that the lot has nothing left to search with, and how to add its stock to the Part.

#### Scenario: Add stock decided before the photos left

- **GIVEN** a lot Examine identified, decided as add stock on an existing Part
- **WHEN** the operator moves all its photos to another lot
- **THEN** it stays add stock on that Part, also after Check again.

#### Scenario: Fill what's missing decided before the photos left

- **GIVEN** a lot Examine identified, decided as fill what's missing on an existing Part
- **WHEN** the operator moves all its photos to another lot
- **THEN** Match asks about the lot and says why
- **AND** the question offers add stock to the Part, and taking the lot off it and choosing it again decides the same
- **AND** adding another lot to the batch leaves the question open.

#### Scenario: Being decided again when the photos left

- **GIVEN** a lot Examine identified, decided as add stock, which the operator then chose to decide again
- **WHEN** they move all its photos to another lot before answering
- **THEN** Match asks about the lot and records no decision of its own.

### Requirement: A correction stands until it is withdrawn

An operator's correction of a lot Examine identified SHALL stand until they withdraw it, also after a New Part decision, without the lot's photos and when Examine publishes again. Once withdrawn, Examine's identity SHALL apply. While none is current, Match SHALL ask what the lot is, SHALL keep what Research finds, and SHALL take an answer or search again wherever the lot moves. No finding, and no later identity from Examine, SHALL replace an MPN or manufacturer confirmed on such a lot's draft.

#### Scenario: Decided again as New Part after a correction

- **GIVEN** a lot whose MPN the operator corrected, decided as add stock
- **WHEN** they decide it again as New Part, and Examine then publishes again or they use Check again
- **THEN** the lot keeps the corrected MPN and the decision stays in force.

#### Scenario: Photos that leave and come back

- **GIVEN** a lot whose MPN the operator corrected, decided as add stock
- **WHEN** they move all its photos away and back, and Examine reads another MPN
- **THEN** the lot keeps the operator's MPN and the decision.

#### Scenario: Withdrawn, then moved

- **GIVEN** a lot whose corrected MPN the operator cleared, with Examine's identity no longer current
- **WHEN** they move it to another named draft that gives no identifier
- **THEN** the lot is searched again, and its question takes an answer.

#### Scenario: Withdrawn, then read by Research

- **GIVEN** that lot, for which Research has since read an MPN
- **WHEN** the operator edits something else in the batch
- **THEN** Research's MPN stays and nothing is searched again.

#### Scenario: The whole draft unset

- **GIVEN** a lot whose MPN the operator corrected, with an open question about a Part that MPN found
- **WHEN** they unset the whole draft
- **THEN** the corrected MPN is no longer used, and an answer to that question is refused.

#### Scenario: A corrected MPN taken back that Research read too

- **GIVEN** a lot whose draft gives a corrected MPN and a SKU, and Research has read the same MPN
- **WHEN** the operator clears the MPN alone
- **THEN** only the SKU is still the operator's.

#### Scenario: Examine reads the lot as another part than its draft

- **GIVEN** a lot whose draft confirmed the MPN Examine read
- **WHEN** Examine publishes another MPN for it
- **THEN** Match searches with the draft's MPN, with no edit from the operator.

#### Scenario: The reading the draft agreed with goes stale

- **GIVEN** a lot whose draft confirmed an MPN that only Research had read
- **WHEN** Research's amendment goes stale
- **THEN** the lot is searched again with that MPN as the operator's, and Research and the Examine lead are told what was dropped.

#### Scenario: A confirmed MPN that only an alias still gives

- **GIVEN** a lot for which Examine read a manufacturer and a number as an alias, and Research named that number as its MPN
- **WHEN** the operator confirms the MPN on the lot's draft, and Research's amendment goes stale
- **THEN** it stays the lot's MPN.

#### Scenario: A manufacturer that only agrees with the draft's

- **GIVEN** a lot Examine identified as made by National Instruments, which the operator confirmed on its draft
- **WHEN** Research reads the same MPN and names National Semiconductor
- **THEN** the lot's manufacturer stays National Instruments.

### Requirement: A question goes with the amendment that opened it

When the amendment that opened a lot's match question goes stale, Match SHALL search the lot again with no action from the operator, and the question SHALL be replaced or closed by what that search finds. Until then an answer to it SHALL be refused. The same SHALL hold when Decide again asks that question again. When the lot's base identity is stale too, Match SHALL wait for the next one instead.

#### Scenario: A conflicting amendment goes stale

- **GIVEN** a lot identified as 1N4148W-7-F, and an open question because Research then read BC547B
- **WHEN** the operator answers another question the second reading relied on, which makes it stale
- **THEN** the lot is matched again as 1N4148W-7-F, the question is gone without an answer, and Research can go on.

#### Scenario: Decided again, then stale

- **GIVEN** that question answered as a new Part, and asked again by Decide again
- **WHEN** the amendment behind it goes stale
- **THEN** an answer is refused, and the lot is matched again without the amendment.

### Requirement: A question goes when what it asks about is over

A question SHALL stop taking answers once the round that claimed its lot is over without adding it, or once Capture binds the lot to another Part. Match SHALL then search the lot again with no action from the operator. The question SHALL stay only when that search finds the same again, which a question opened by an amendment never is.

#### Scenario: Answered after the round ended

- **GIVEN** a lot asked about as already added by a round, which then ends without adding it
- **WHEN** the operator answers that it was already imported, before Match has searched it again
- **THEN** the answer is refused, and the next search replaces or closes the question.

#### Scenario: Moved to another Part with nothing to search with

- **GIVEN** a lot the operator added with no identifiers, and an open question because Research couldn't settle what it is
- **WHEN** the operator moves it to another draft Part that confirms none either
- **THEN** the question is asked again for that Part, and takes an answer.

### Requirement: A question is searched again once

When Match searches a lot again because its question no longer holds, and InvenTree can't be read, the lot SHALL show that InvenTree is unavailable. Match SHALL NOT search it again by itself while nothing about the lot has changed. Check again SHALL search it. On a lot with an amendment's question and a current base identity, Check again SHALL be refused only while an answer to that question is taken.

#### Scenario: InvenTree is away when a round ends

- **GIVEN** a lot asked about as already added by a round that ended without adding it, while InvenTree can't be read
- **WHEN** Match has searched it once
- **THEN** it isn't searched again until the operator uses Check again.

#### Scenario: A draft named back while InvenTree is away

- **GIVEN** an operator's lot with an open question an amendment opened, whose draft was renamed and then given its first name again while InvenTree couldn't be read
- **WHEN** InvenTree is back and the operator uses Check again
- **THEN** the lot is searched, and its question takes an answer.
