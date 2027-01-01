# Changes commit delta

## ADDED Requirements

### Requirement: When a round needs the operator

A round SHALL ask for the operator only while they have something left to do about it, and attention, Added and its count, the header and the Batches page SHALL agree on what that is for the same round. The Batches page speaks only of a batch's latest round. A round SHALL ask while it was approved but not queued, while anything can be recovered, while any result is unknown, and while something it didn't make isn't accounted for. When it can't be shown that nothing is left to do, the round SHALL ask. An unfinished round that the runner is working on SHALL NOT ask, since what isn't known yet may still be answered. What a round didn't make SHALL still be said and counted as not made once nobody is needed for it, unless a later round took it up. A record the operator kept as it was found SHALL be said as kept and not counted, while what it ruled out is counted. Added's filter SHALL cover every round, so a page open on one round of several SHALL link to all of them in its place, and say how many need attention when any do.

What a round fell short in SHALL be accounted for when a later round took it up, when it is a record the operator kept as it was found, or when one of these holds:

- it needed a record the operator kept, and no lot it could be for can be prepared again;
- every lot it could be for is excluded and in no round, and it wasn't to go on a record this round made.

Every lot that uses the same Part or record SHALL count as one a step could be for. A step for a lot that was since split or merged SHALL keep asking.

#### Scenario: Kept as found

- **GIVEN** a settled round that fell short only in a record the operator kept as it was found
- **WHEN** the batch's attention is read
- **THEN** the round isn't listed and doesn't count as failed.

#### Scenario: Cleared change

- **GIVEN** a settled round that added its lot but not a value change
- **WHEN** the operator clears that change in Records
- **THEN** the round still asks.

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
- **WHEN** a later round adds the lot
- **THEN** the first round still asks, because no round can add the parameter.
