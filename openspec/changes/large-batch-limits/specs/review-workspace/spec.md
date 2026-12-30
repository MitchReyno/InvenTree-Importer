# Capability delta

## ADDED Requirements

### Requirement: A limit one Part or lot passes blocks only that one

When a Part or lot has more photos, documents or note text than one can take, Review SHALL still open. Each lot it affects SHALL show a blocking problem that names the Part or lot, says how to bring it back under the limit and links to Capture. Such a lot SHALL NOT be reviewed, prepared or approved until it is under the limit again. Every other lot SHALL read and prepare as usual. A database failure SHALL still fail the read.

#### Scenario: One lot with too many photos

- **GIVEN** a batch of two lots, one of them linked to 65 photos
- **WHEN** the operator opens Review
- **THEN** that lot shows that it has too many files and can't be prepared, and the other can be prepared

#### Scenario: Back under the limit

- **GIVEN** the lot with 65 photos
- **WHEN** the operator unlinks one of them
- **THEN** the problem is gone and the lot can be prepared

#### Scenario: A shared Part with too many photos

- **GIVEN** two lots of one Part, which is itself linked to 65 photos
- **WHEN** the operator opens Review
- **THEN** both lots show a problem that names the Part

### Requirement: A file being prepared never hides a limit

Files still being prepared SHALL count towards the media limits, and Review SHALL show both that a limit is passed and that it waits for a file.

#### Scenario: Another file is still being prepared

- **GIVEN** a shared Part with 65 photos, and a photo of one of its lots that isn't decoded yet
- **WHEN** the operator opens Review
- **THEN** that lot shows both problems, and the Part's other lot shows only the Part's

#### Scenario: One of too many photos is still being prepared

- **GIVEN** a lot with 66 photos, one of which isn't decoded yet
- **WHEN** the operator opens Review
- **THEN** the lot shows that it has too many files and that one is still being prepared

### Requirement: Review opens at any size a batch allows

Review SHALL open, and dismissing a warning and saving an instruction SHALL work, for any number of lots a batch can hold. A replay of either SHALL change nothing and SHALL return the review as it is by then.

#### Scenario: As many lots as a batch takes

- **GIVEN** a batch of 99 lots that share one Part
- **WHEN** the operator opens Review and dismisses a warning
- **THEN** all the lots are shown and the dismissal is saved
