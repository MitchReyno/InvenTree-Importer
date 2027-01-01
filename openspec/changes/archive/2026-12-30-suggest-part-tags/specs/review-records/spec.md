# Capability delta

## ADDED Requirements

### Requirement: Suggested Part tags

While Auto tags is on, a new Part's record SHALL list each tag Research suggested that the Part doesn't have, as a suggestion with its confidence and sources. It SHALL say when a tag would be new to InvenTree and when InvenTree wasn't checked for it. The suggestions SHALL come from one current output for the Part, however many of its lots were researched. An existing Part SHALL be offered none, nor SHALL a new Part that an import round made or may have made.

The operator SHALL be able to add one suggested tag, or all of them when there are several and the Part has room for every one, keeping the Part's own tags. Confirm all SHALL leave them out. A suggested tag SHALL NOT be planned until added, and SHALL NOT block approval. A Part already holding 32 tags SHALL say so in place of offering more.

#### Scenario: Adding a suggested tag

- **GIVEN** a new Part with the tag `spares` and the suggestions `audio` and `germanium`, the second not in InvenTree
- **WHEN** the operator opens its record
- **THEN** both are listed, with `germanium` marked as a new tag
- **WHEN** they add `audio`
- **THEN** the Part's tags are `spares` and `audio`, and only `germanium` is still suggested.

#### Scenario: Confirm all leaves suggestions out

- **GIVEN** a Part with a proposed description and the suggested tag `audio`
- **WHEN** the operator chooses Confirm all
- **THEN** the description is saved and the Part has no tag `audio`.

#### Scenario: Two lots share a Part

- **GIVEN** lots A and B sharing a new Part, whose Research suggested `audio` for A and `Audio` and `hi-fi` for B
- **WHEN** the operator opens the Part's record
- **THEN** it lists the suggestions of one of the two outputs, each tag once.

#### Scenario: A Part an earlier round made

- **GIVEN** a new Part with an unaccepted suggestion, made in InvenTree with the first of its two lots
- **WHEN** the operator opens its record to add the second lot
- **THEN** no tag is suggested, and the tags it was made with keep their source.

#### Scenario: A removed tag

- **GIVEN** a suggested tag the operator added and then removed
- **WHEN** the records are read again
- **THEN** it is listed as a suggestion again, and the Part is planned without it.

#### Scenario: The Part's tags changed meanwhile

- **GIVEN** a suggestion shown while the Part had no tags, and the tag `spares` added in another tab
- **WHEN** the operator adds the suggestion
- **THEN** the edit is refused, and `spares` is kept.
