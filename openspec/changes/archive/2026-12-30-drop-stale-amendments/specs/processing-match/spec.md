# Capability delta

## REMOVED Requirements

### Requirement: A stale amendment holds the lot

**Reason**: Nothing asked anyone to release the lot, and neither Check again nor a new amendment could.

**Migration**: None. "A stale amendment leaves the identity" replaces it, and a lot held today is released by the next sweep.

## ADDED Requirements

### Requirement: A stale amendment leaves the identity

When an amendment merged into a lot's identity goes stale while the identity it was merged into is current, Match SHALL drop it from the identity and search again without it, with no action from the operator. Check again, and a correction by the operator that still stands, SHALL also leave it out. Amendments that are current SHALL stay. When the identity it was merged into is stale too, the identity published next SHALL start without it, and Match SHALL NOT start a search on its own before then.

#### Scenario: Evidence behind an amendment deleted

- **GIVEN** a cleared lot whose merged amendment cites a document that Examine's identity doesn't
- **WHEN** the operator deletes that document
- **THEN** the lot is matched again on Examine's identity alone, and its stages then follow that match.

#### Scenario: One of two amendments goes stale

- **GIVEN** a lot whose identity has two amendments, neither relying on the other
- **WHEN** the first alone goes stale
- **THEN** the lot is matched again with the second still merged.

#### Scenario: Stale during a search

- **GIVEN** a Check again in flight on a lot
- **WHEN** its amendment alone goes stale before the search settles
- **THEN** the lot is matched again without the amendment.

### Requirement: A lot waits until it is matched without its stale amendment

From when a merged amendment goes stale until the lot has been matched again without it, the lot's Research and Images SHALL wait, its match question SHALL NOT be answered and validation SHALL refuse it. Where the new match lets Research run, it SHALL then be able to amend the identity again.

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
