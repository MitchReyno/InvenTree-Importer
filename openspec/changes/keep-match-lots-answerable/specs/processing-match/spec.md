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
- **WHEN** the first goes stale and is dropped, and the new match lets Research run
- **THEN** Research starts again on the new identity, once.
- **AND** the same holds when its session had failed after finishing, whichever of the drop and the recovery comes first.

#### Scenario: Check again before the drop

- **GIVEN** a lot with a merged amendment, and an open question about a second one that contradicts it
- **WHEN** the first goes stale and the operator uses Check again before Match has dropped it
- **THEN** the lot is searched without the first, and the old question is replaced.

### Requirement: An operator's identifiers stay their own

On a lot the operator added, Match SHALL keep the identifiers they confirmed apart from the keys Research adds. Once a decision puts the lot on an existing Part, those identifiers SHALL stay the lot's core keys, and a note's key SHALL NOT become the operator's. After a New Part decision moves the lot to a new Part, they SHALL stay its core keys until that Part is first given an identifier.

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

#### Scenario: Identifiers cleared on the new Part

- **GIVEN** that lot, once its new Part has confirmed another MPN
- **WHEN** the operator clears it
- **THEN** the lot has no identifiers.

## ADDED Requirements

### Requirement: An operator's correction outlives the draft that made it

When an operator corrects the identifiers of a lot Examine identified, the correction SHALL stand after a decision puts the lot on an existing Part or on a new, empty one. It SHALL also stand while the lot's photos are away and after they come back. On the new Part it SHALL follow that Part's identifiers once it is first given one, and lapse when they are cleared.

#### Scenario: The whole draft is cleared

- **GIVEN** a lot whose MPN the operator corrected on a new Part, with a match question open
- **WHEN** they unset that Part's choice
- **THEN** the correction lapses, the lot is searched again, and the question takes no answer.

#### Scenario: A corrected lot's photos leave and come back

- **GIVEN** a lot whose MPN the operator corrected, decided as add stock
- **WHEN** they move all its photos away and back, and Examine reads another MPN
- **THEN** the lot keeps the operator's MPN and the decision.

### Requirement: A lot that loses its photos keeps its decision and none of Examine's keys

When a lot the operator added loses the photos Examine identified it from, Examine's identifiers and keys from Research's notes SHALL NOT become the operator's. On an existing Part, a decision in force for that Part SHALL stay. With none in force, Match SHALL ask, as when the operator never decided, decided something else since, was deciding again or held the lot, or Examine has since identified it as something else.

#### Scenario: All photos moved away

- **GIVEN** a lot Examine identified, with a cross-reference from Research, on an existing Part
- **WHEN** the operator moves all its photos to another lot
- **THEN** neither Examine's identifiers nor the cross-reference become the operator's
- **AND** the lot stays add stock, or fill what's missing, on that Part as they decided it.

#### Scenario: All photos moved away from a lot left out

- **GIVEN** a lot Examine identified on an existing Part, which the operator then answered was already imported
- **WHEN** they move all its photos to another lot
- **THEN** Match asks about the lot.

#### Scenario: Examine reads something else, and then the photos leave

- **GIVEN** a lot Examine identified, decided as fill what's missing on an existing Part
- **WHEN** Examine identifies it as another part, and the operator moves its photos away before Match has searched
- **THEN** Match asks about the lot.

#### Scenario: All photos moved away while deciding again

- **GIVEN** a lot Examine identified, decided as fill what's missing, which the operator then chose to decide again
- **WHEN** they move all its photos to another lot before answering, or after answering Something else
- **THEN** Match asks about the lot and records no decision of its own.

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
