# capture-grouped-evidence Specification

## Purpose

Give operators clear evidence entry actions and durable grouping context while preserving original evidence and physical-lot identity.

## Requirements

### Requirement: Three prominent evidence actions

The main evidence panel SHALL show Take photos, Add document and Write a note as three prominent actions at the top, before the evidence groups. Camera/library and document choices SHALL reuse retained upload limits and receipts. Picking files SHALL start uploading them straight away, with no separate retain or discard step. A picker SHALL accept several files, uploaded one after another, each with its own request identity and the media revision current when it starts. Each file SHALL show its own state as a tile in its target group's evidence grid (uploading, preparing, not added with the reason, unconfirmed with Retry, kept but unread with Read again, or kept outside its intended group). Unsupported/unavailable media SHALL be explained without fabricated success. Write a note SHALL support typed or pasted text with human provenance.

#### Scenario: Add a supported original or note

- **GIVEN** an editable batch with media enabled
- **WHEN** a photo/document is chosen or a human note is written
- **THEN** the upload or save starts at once and its receipt/state is shown before success is claimed; original bytes and note provenance remain intact.

#### Scenario: Several files at once

- **GIVEN** an editable batch with media enabled
- **WHEN** three photos are picked together into a group
- **THEN** they upload one after another, the group shows "Uploading 2 of 3" while they run, and each retained file joins the chosen group

#### Scenario: Media unavailable or retention uncertain

- **GIVEN** media is disabled, a file is unsupported or too large, the batch is at capacity, or an upload acknowledgement is lost
- **WHEN** the operator uses an evidence action
- **THEN** the affected file shows "Not added" with the reason and a Dismiss action, or "Upload not confirmed" with a Retry; other files continue, and nothing claims the file was retained.

#### Scenario: Retry an unconfirmed upload

- **GIVEN** an upload whose response was lost while later files kept uploading
- **WHEN** the operator chooses Retry
- **THEN** the identical request (same key, revision, label and bytes) is resent; a returned receipt is adopted, and a revision refusal, which proves the file was not kept, sends it once more as a new upload at the current revision

### Requirement: Durable groups and contextual notes

Capture SHALL display named evidence groups and an ungrouped area, with group/evidence counts, create/rename, group notes, per-evidence notes and add-to-group controls. Notes SHALL retain human provenance/version history and be readable with their evidence in Review/viewer and in subsequent processing input. Group membership SHALL not replace evidence-to-subject links or merge physical lots; one evidence item may still support several subjects.

#### Scenario: Reopen a grouped packet

- **GIVEN** front/back evidence in one named group with group and individual notes
- **WHEN** the page reloads and the evidence opens in Review/viewer
- **THEN** the same evidence IDs, group membership and human notes appear, and each linked physical lot remains distinct.

#### Scenario: Edit group context after preparation

- **GIVEN** retained processing/review input using a group note or membership
- **WHEN** that context changes
- **THEN** subsequent inputs include the new context and affected older inputs/preparations are visibly stale until refreshed rather than silently relabelled current.

### Requirement: Equivalent, atomic evidence movement

Operators SHALL move selected evidence between groups or to ungrouped using explicit selection/move controls and drag interactions with keyboard/touch equivalents. One multi-selection move or ungroup action SHALL commit atomically under revision/idempotency checks. Ungroup SHALL retain every original and note; group history SHALL remain attributable. Invalid/foreign groups or conflicts MUST NOT cause partial movement, duplicate retention or cross-batch access.

#### Scenario: Move several related files

- **GIVEN** selected evidence belonging to the same batch
- **WHEN** it is moved to another valid group by either input method
- **THEN** one acknowledged command changes all requested memberships together and equivalent controls produce the same retained result.

#### Scenario: Revision conflict or foreign destination

- **GIVEN** a stale revision or destination group from another batch
- **WHEN** a multi-file move is submitted
- **THEN** the whole move is refused, originals/membership remain unchanged, and the local selection is preserved for reconciliation.

#### Scenario: Ungroup without deleting evidence

- **GIVEN** a group containing evidence and historical human instructions
- **WHEN** it is ungrouped
- **THEN** current membership moves to ungrouped while original bytes, per-evidence notes and attributable historical group instructions remain retained.

### Requirement: Preserve editing and approval boundaries

Grouped actions SHALL preserve existing archived/frozen restrictions and app dirty-navigation protections; notes and settings keep their explicit save/discard. Live refresh/reflow MUST NOT overwrite drafts. An upload in progress or awaiting retry SHALL count as unsaved work for navigation protection. Grouping, uploading, deleting and note entry SHALL never approve or execute inventory effects.

#### Scenario: Dirty inputs during refresh or navigation

- **GIVEN** an unsaved group note, settings edit, upload in progress or upload awaiting retry
- **WHEN** polling refreshes data, the viewport reflows or navigation is attempted
- **THEN** the draft/request identity remains intact and existing save/discard protection applies without remounting away the edit.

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

### Requirement: Restore deleted evidence

After a delete, a toast SHALL offer Undo, and Capture SHALL keep a "Deleted files" list from which any deleted file can be restored. Restoring SHALL record an append-only event and bring the file back with its notes and links, into its group if that group is still active and otherwise into "Not in a group". Restore SHALL be disabled with the reason and refused by the server when the batch is archived. A cleared attachment selection SHALL stay cleared. The Examine lead SHALL receive the restored file as new evidence. Proposals made stale by the delete SHALL stay stale until their sessions revise them.

#### Scenario: Restore from the list

- **GIVEN** a photo deleted yesterday, whose deletion made two proposals stale
- **WHEN** the operator opens "Deleted files" and chooses Restore
- **THEN** the photo returns to its group, the Examine lead receives it as new evidence, and the two proposals stay stale until revised

#### Scenario: Restore after the group was ungrouped

- **GIVEN** a deleted photo whose group has since been ungrouped
- **WHEN** the operator restores it
- **THEN** it returns to "Not in a group"

### Requirement: Delete refused where history must stay

Delete SHALL be refused when an approval used the file (as an attachment or supporting evidence), or the batch is archived. The menu item SHALL be disabled with the reason ("Used by the approval on 14 Oct. It stays as the record of what was added."). A refusal SHALL leave the evidence unchanged.

#### Scenario: Evidence used by an approval

- **GIVEN** a packet photo attached to a Part by an approval on 14 Oct
- **WHEN** the operator opens its actions menu
- **THEN** Delete is disabled with that reason, and a delete request sent anyway is refused by the server with the file unchanged

### Requirement: Written notes can't be deleted yet

Written batch notes SHALL show Delete disabled with an explanation that deleting notes comes later; an evidence note can still be cleared by saving it empty.

#### Scenario: Note delete is honest

- **GIVEN** a written batch note
- **WHEN** the operator opens its actions
- **THEN** Delete is disabled with the explanation and no request is sent

### Requirement: Several photos from a phone in one go

On iOS Safari and Android Chrome, Take photos SHALL reach both the camera and the photo library, through the system's own sheet or, where that sheet lacks one, a short Camera or Photo library choice inside Take photos. The library SHALL allow picking several JPEG or PNG photos at once. The three evidence actions stay as they are.

#### Scenario: Pick five photos from the library

- **GIVEN** an editable batch opened on a phone
- **WHEN** the operator chooses Take photos, picks the photo library and selects five photos
- **THEN** all five start uploading together into the chosen group, one after another, as for any multi-file pick.

#### Scenario: Camera still available

- **GIVEN** the same phone
- **WHEN** the operator chooses Take photos and picks the camera
- **THEN** the camera opens, and each photo taken uploads like a picked file.

### Requirement: Drop or paste files to add evidence

Files dropped onto the evidence panel or onto one of its groups, or pasted while Capture has focus, SHALL upload exactly as if picked: as one operation for all the files, photos and documents together, into the group they were dropped on (or the batch's ungrouped evidence), under the same limits, states and refusal conditions as the picker. While files are dragged over it, the target SHALL show where they will go.

#### Scenario: Drop three photos and a PDF on a group

- **GIVEN** Capture on a desktop browser with a group "Resistor packets"
- **WHEN** the operator drags three JPEGs and a PDF from the file manager onto that group
- **THEN** the group highlights while they hover, and on drop all four upload into it one after another, showing "Uploading 2 of 4".

#### Scenario: Paste a screenshot

- **GIVEN** Capture with focus outside a text field, and an image on the clipboard
- **WHEN** the operator pastes
- **THEN** the image uploads into the ungrouped evidence; pasting inside a note's text field still pastes text into the note.

#### Scenario: Drop while media is unavailable

- **GIVEN** media disabled, the batch archived, media state not yet current, a command pending or a conflicting draft open
- **WHEN** files are dropped on the panel or pasted
- **THEN** nothing uploads, and the panel says why, as the picker's disabled actions do.

#### Scenario: A drop on a group inside the panel

- **GIVEN** a group inside the evidence panel
- **WHEN** files are dropped on the group
- **THEN** they upload once, into that group, and the panel does not also take them.

### Requirement: Dropped and pasted files use the picker's formats

Dropped and pasted files SHALL be typed by the existing upload validator: JPEG and PNG as photos, PDF as documents. Anything else SHALL show "Not added" with the reason, as for a picked file.

#### Scenario: An unsupported file in a drop

- **GIVEN** a drop of two JPEGs and a ZIP file
- **WHEN** it reaches the panel
- **THEN** the JPEGs upload, and the ZIP shows "Not added" with the reason.

### Requirement: Media edits have no size limit of their own

A media edit SHALL be saved however large the batch's media snapshot is, so an edit that brings a Part or lot back under a limit is never refused for the batch's size. A replay of a saved edit SHALL change nothing and SHALL return the batch's media as it is by then, and the same request key with a different edit SHALL be refused.

#### Scenario: Shorten a note in a batch full of long notes

- **GIVEN** a batch whose photos' notes take its media snapshot past 256 KiB
- **WHEN** the operator shortens one of the notes
- **THEN** the note is saved

#### Scenario: Retry an edit after another was saved

- **GIVEN** a saved edit whose answer was lost, and a later edit to another file of the batch
- **WHEN** the first request is sent again unchanged
- **THEN** nothing is saved again, and the answer shows both edits

### Requirement: A file selection stays at its own edit's revision

A selection of files kept on screen across a retried delete or restore SHALL move to the revision that edit made only if the edit was sent at the selection's own revision, and SHALL otherwise keep its own, so it never takes in a change made by someone else.

#### Scenario: Delete a selection made before another change

- **GIVEN** two selected files, one of them deleted by a request whose answer was lost, and a change made elsewhere since
- **WHEN** the operator retries the delete and then deletes the rest of the selection
- **THEN** the second delete waits until the operator reloads the selection

### Requirement: A file selection belongs to what the operator saw

A selection of files SHALL hold only files in the batch, and SHALL be sent at the revision the operator selected it on, reloaded it on, or made with a command of their own sent at that revision. A reload SHALL count only for the selection it started on. A saved move SHALL clear only the selection it moved.

#### Scenario: A selected file is deleted elsewhere

- **GIVEN** two selected files, one of them deleted by a request whose answer was lost, and the other deleted elsewhere since
- **WHEN** the operator retries the delete
- **THEN** nothing is left selected

#### Scenario: Select while a saved move is read again

- **GIVEN** a move that is saved, and the read after it still running
- **WHEN** the operator selects another file
- **THEN** that file stays selected when the read finishes

#### Scenario: Change the selection during a reload

- **GIVEN** a selection being reloaded after a change made elsewhere
- **WHEN** the operator selects other files before the reload finishes, and then moves them
- **THEN** the move is refused as a conflict, and the files stay selected

### Requirement: Undo of a move never overwrites a later change

After a saved move of files that came from one place, a toast SHALL offer Undo. Undo SHALL be refused, moving nothing, when the batch's media has been edited or added to since the move. The page SHALL then say so and keep those of the files still in the batch selected. If the files are already back, Undo SHALL do nothing. Undo of a move SHALL NOT be offered while files are selected.

#### Scenario: The file was moved again elsewhere

- **GIVEN** a file the operator moved from one group to another, and that someone else has moved to a third since
- **WHEN** the operator chooses Undo
- **THEN** the file stays in the third group, and the page says that files in the batch changed after the move, so it wasn't undone
