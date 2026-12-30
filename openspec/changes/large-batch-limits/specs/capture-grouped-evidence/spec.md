# Capability delta

## MODIFIED Requirements

### Requirement: Delete evidence

Each photo or document SHALL offer Delete from its actions menu, and a multi-selection SHALL offer "Delete N files". Delete SHALL ask first, naming the lots that use the file, any lot left with no other evidence, and any attachment selection the delete will clear. A confirmed delete SHALL record an append-only removal under the media revision and an idempotency key, and the file and its notes SHALL leave Capture, Review and the viewer. The same command SHALL clear any attachment selection on the file. Original bytes and history SHALL be kept.

#### Scenario: Delete a photo used by three lots

- **GIVEN** a photo linked to three lots, one of which has no other linked evidence or notes, and whose observations feed those lots
- **WHEN** the operator deletes it and confirms
- **THEN** the photo disappears from Capture, proposals citing it become stale, the Examine lead and the three lots' Research and Images sessions are told, and the lot without other evidence shows the existing "no supporting evidence" warning rather than being excluded

#### Scenario: Delete a selected attachment

- **GIVEN** a photo selected as a Part's attachment
- **WHEN** the operator deletes it and confirms
- **THEN** the confirmation named the selection, the selection is cleared in the same command, and the Part shows no attachment until another is chosen

#### Scenario: Stale or repeated delete

- **GIVEN** a delete request whose media revision is stale, or a replay of an acknowledged delete
- **WHEN** it reaches the server
- **THEN** the stale request is refused with nothing removed, and the replay removes nothing more and returns the batch's media as it is by then

## ADDED Requirements

### Requirement: Media edits have no size limit of their own

A media edit SHALL be saved however large the batch's media snapshot is, so an edit that brings a Part or lot back under a limit is never refused for the batch's size. A replay of a saved edit SHALL change nothing and SHALL return the batch's media as it is by then, and the same request key with a different edit SHALL be refused.

#### Scenario: Shorten a note in a batch full of long notes

- **GIVEN** a batch whose photos' notes take its media snapshot past 256 KiB
- **WHEN** the operator shortens one of the notes
- **THEN** the note is saved

#### Scenario: Retry an edit after another was saved

- **GIVEN** a saved edit whose answer was lost, and a later edit to the same batch
- **WHEN** the first request is sent again unchanged
- **THEN** nothing is saved again, and the answer shows both edits

### Requirement: A file selection follows the batch

A selection of files kept on screen across a retried delete or restore SHALL stay at the revision that edit made, so it never takes in a change made by someone else. A selected file that the batch no longer has SHALL leave the selection.

#### Scenario: Delete a selection made before another change

- **GIVEN** two selected files, one of them deleted by a request whose answer was lost, and a change made elsewhere since
- **WHEN** the operator retries the delete and then deletes the rest of the selection
- **THEN** the second delete waits until the operator reloads the selection

#### Scenario: A selected file is deleted elsewhere

- **GIVEN** two selected files, one of them deleted by a request whose answer was lost, and the other deleted elsewhere since
- **WHEN** the operator retries the delete
- **THEN** the same request is sent again, and nothing is left selected
