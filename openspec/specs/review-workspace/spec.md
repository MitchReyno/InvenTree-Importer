# review-workspace Specification

## Purpose

Review is where the operator checks and corrects lots. Each lot is shown beside its own evidence, its problems are routed to the screen that can fix them, and a map shows how the evidence became lots.

## Requirements

### Requirement: Lots workspace and table

Review › Lots SHALL offer a Workspace view and a Table view of the same list, sharing selection and filters. Filters SHALL cover needs review, needs answer, blocking, warnings, changed since review, reviewed and excluded. Table bulk edits SHALL name their scope.

#### Scenario: Switch lens keeps place

- **GIVEN** three lots selected in the Workspace with the Warnings filter on
- **WHEN** the operator switches to Table
- **THEN** the same three lots are selected under the same filter.

### Requirement: Lot details

The Workspace SHALL have three panes: a lot list grouped by state, the lot's evidence, and details. Details SHALL show the record chain, problems, values with source chips, the lot's agent line, Exclude, and Mark reviewed, which is disabled with a stated reason while blocking problems remain.

#### Scenario: Blocked lot

- **GIVEN** a lot with two blocking problems
- **WHEN** it is selected
- **THEN** Mark reviewed is disabled with “Fix 2 blocking problems first”, and each problem shows its fix actions.

#### Scenario: Lot details with the agent line

- **GIVEN** a lot that a Research session is working on
- **WHEN** it is selected
- **THEN** details show “Research ·” with the session's latest status line and state, and a link to Research in Processing; a lot no session works on shows no agent line.

### Requirement: Evidence pane shows the lot's own evidence

The evidence pane SHALL show the evidence that supports the selected lot. Where observations with regions exist, it SHALL show the lot's crops from each file. Otherwise it SHALL show the lot's linked files. Group and photo notes SHALL appear beside the evidence.

#### Scenario: Lot drawn from two files

- **GIVEN** a lot supported by a close-up photo and a packing-slip line
- **WHEN** it is selected
- **THEN** both are shown with labels saying what each shows, without the operator pressing Inspect first.

#### Scenario: Evidence pane with region crops

- **GIVEN** a lot formed from two regions of one photo and one region of another
- **WHEN** it is selected
- **THEN** the pane shows its three crops, each with its reading, without opening the files.

### Requirement: Problems route to their owner

Each problem SHALL carry fix actions that go to the screen owning the fix:

- an inline answer for the lot's open question;
- Resolve on the lot, for a problem an agent flagged;
- a value edit on the lot itself;
- a record decision in Review › Records;
- a reading in Processing › Examine;
- a crop in Processing › Images.

#### Scenario: Part not chosen

- **GIVEN** a lot blocked by “Part not chosen”
- **WHEN** the operator chooses “Answer here”
- **THEN** the answer is queued to the asking session and the problem updates when the answer is accepted.

### Requirement: Review map

Review › Map SHALL show how evidence became lots:

- evidence on one side and lots on the other, with links between them;
- flags for evidence used by no lot and for lots resting on a single piece of evidence;
- direct edits: merge, split, move evidence to a lot, and create a lot from evidence;
- a free-text instruction sent to the lot-forming agent, shown while the batch's Examine lead session exists and is not cancelled.

Links SHALL be drawn at region level when observations exist, and at file level until then.

#### Scenario: Unused evidence

- **GIVEN** a photo that supports no lot
- **WHEN** the Map opens
- **THEN** that photo is flagged, and “New lot from this” creates a draft lot attributed to the operator.

#### Scenario: Map at region level with its instruction field

- **GIVEN** observations on the batch's photos and a running Examine lead session
- **WHEN** the Map opens
- **THEN** each file lists its regions with the lot each supports, a file that supports a lot only through a region is not flagged as unused, and an instruction field sends free text to the Examine lead session.

#### Scenario: Map before agent sessions

- **GIVEN** a batch with no observations and no Examine lead session yet
- **WHEN** the Map opens
- **THEN** it shows file-level links and the direct edits, and no instruction field appears.

### Requirement: Map drawing and region edits

The Map SHALL draw its links as connectors between evidence and lot cards: solid where a region or file shows the lot, dotted where a document line or an inherited link supports it, and highlighted for the selected photo. Each link SHALL also be available as text. At region level, moving evidence and creating a lot from it SHALL act on a region, and the operator SHALL be able to adjust or add a region on the selected photo.

#### Scenario: Links drawn between evidence and lots

- **GIVEN** a photo with three regions supporting three lots, and a packing-slip line supporting one of them
- **WHEN** the operator selects that photo on the Map
- **THEN** a solid connector joins each region to its lot and a dotted one joins the slip line to its lot, the photo's three connectors and lot cards are highlighted, and a caption explains the line styles.

#### Scenario: Move a region to another lot

- **GIVEN** a region linked to the wrong lot
- **WHEN** the operator moves that region to another lot
- **THEN** only that region's link changes, the photo's other regions keep their lots, and both lots show the change.

### Requirement: Same physical item

On the Map, the operator SHALL be able to mark an observation as the same physical item as another, such as one bag photographed twice. The two observations SHALL then count once towards their lot's quantity, both SHALL stay linked as evidence, and the mark SHALL be removable. Marking observations of different lots SHALL be refused with the reason.

#### Scenario: One bag seen twice

- **GIVEN** a lot whose quantity counts two observations that show the same bag of 200
- **WHEN** the operator marks the second as the same item as the first
- **THEN** the lot's quantity counts the bag once, both photos stay linked to the lot, and removing the mark restores the earlier count.

### Requirement: Exclude a lot

The operator SHALL be able to exclude a lot from the batch with a reason, and include it again. An excluded lot SHALL show the Excluded state and its reason in Lots and the Table, SHALL appear under the Excluded filter, SHALL NOT be offered in Ready to add, and SHALL be listed under Not included in Changes with its reason. Excluding SHALL keep the lot's evidence and values unchanged.

#### Scenario: Exclude and include again

- **GIVEN** a lot of salvaged resistors the operator does not want in InvenTree
- **WHEN** the operator excludes it with the reason "Salvage, not stocked"
- **THEN** it shows Excluded with that reason, is not offered in Ready to add and is listed under Not included; including it again restores its earlier state, values and evidence.

### Requirement: Review shows what sessions flagged

Review SHALL show each open flag on its lot, with the raising stage, its fields and its text. A problem SHALL offer Resolve, which needs a reason, and a suggestion SHALL offer Dismiss. Resolved, dismissed and withdrawn flags SHALL no longer be shown as open.

#### Scenario: Resolving a problem

- **GIVEN** an open problem flagged by Research on lot A
- **WHEN** the operator resolves it with the reason "reel of 500 is fine, extra goes to stock"
- **THEN** the problem is no longer open, and lot A's approval is no longer blocked by it

#### Scenario: Resolve without a reason

- **GIVEN** the same problem
- **WHEN** the operator tries to resolve it with an empty reason
- **THEN** Resolve stays unavailable

### Requirement: An open problem needs the operator

Needs you SHALL list each open problem on a live lot that is neither excluded nor approved, with the problem's text and its lot, and following it SHALL open the lot at the problem. It SHALL NOT list a suggestion. When more items wait than the list holds, every kind of item SHALL keep a share of it, and no lot's second problem SHALL come before another lot's first.

#### Scenario: A problem is all that waits

- **GIVEN** a batch where nothing waits on the operator but one flagged problem
- **WHEN** the batch header shows
- **THEN** it says "1 need you", and following the item opens that lot at the problem

#### Scenario: The problem no longer waits

- **GIVEN** that problem
- **WHEN** it is resolved or withdrawn, or its lot is excluded, approved or retired
- **THEN** Needs you no longer lists it

#### Scenario: Many problems

- **GIVEN** 40 lots with 8 open problems each, two failed attempts and a run that needs recovery
- **WHEN** Needs you lists the first 200 items
- **THEN** both attempts, the run and a problem from every lot are among them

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

### Requirement: A Map alert ends once its change shows

When the Map has said that a region could not be moved or marked, and the batch then shows the region where the command asked, the Map SHALL stop saying so, and SHALL NOT say it again when the region changes later.

#### Scenario: The save's answer was lost

- **GIVEN** the operator moved a region, the server saved it, and the answer was lost
- **WHEN** a live update shows the region in its new lot
- **THEN** the Map no longer says the region could not be moved

#### Scenario: The command did not take effect

- **GIVEN** the Map says a region could not be marked the same item as another
- **WHEN** a live update shows the two still unmarked
- **THEN** the Map still says so

### Requirement: A same-item mark outlasts its photo

Observations marked as one item SHALL still show and count as one item when the photo of any of them is deleted. Moving or marking an observation that shows SHALL NOT end the mark of one on a deleted photo: that one SHALL go along with the observation the others show as the same item as. An observation that shows SHALL stay in its lot when another is moved.

#### Scenario: The other photo is deleted when the region moves

- **GIVEN** region B is marked the same item as region A, and B's photo is deleted
- **WHEN** the operator moves A to another lot, and B's photo is then restored
- **THEN** B is in that lot and still marked the same item as A

#### Scenario: The other region shows when the region moves

- **GIVEN** region B is marked the same item as region A, and both show
- **WHEN** the operator moves A to another lot
- **THEN** B stays in its lot and is no longer marked

#### Scenario: The photo of the first region is deleted

- **GIVEN** regions B and C are marked the same item as region A
- **WHEN** A's photo is deleted
- **THEN** B and C still show as one item, and the lot counts it once

### Requirement: A move says which mark it ends

Wherever the operator can move an observation away from another it is marked the same item as, Review SHALL say which one, also to assistive technology at that control. This covers a move, an accepted suggestion, a new lot, the offer to finish a new lot's move that failed, and a split that sends them to different lots. The control that removes the mark SHALL tell assistive technology which one too, whenever it can be used.

#### Scenario: A suggested lot for a marked region

- **GIVEN** region A is marked the same item as region B, and Examine suggests another lot for A
- **WHEN** the operator opens that lot
- **THEN** the suggestion says A is the same item as B and that moving it ends that

#### Scenario: A region with no visible pair

- **GIVEN** region A is marked the same item as region B, and B's photo is deleted
- **WHEN** the operator looks at A
- **THEN** nothing says that moving A ends a mark

#### Scenario: The mark itself is removed

- **GIVEN** region A is marked the same item as region B, and both show
- **WHEN** someone using a screen reader reaches A's "Not the same item" on the Map
- **THEN** it is described as being about B

### Requirement: An accepted suggestion says which lot it takes from

When Examine suggests an observation for a lot and the observation is in another current lot, the suggestion SHALL say which lot that is and that adding it moves it, also to assistive technology at that control.

#### Scenario: A suggested region was moved elsewhere

- **GIVEN** Examine suggests a region for lot B, and the region was moved to lot C
- **WHEN** the operator opens lot B
- **THEN** the suggestion says the region is now in C and that adding it moves it to B

#### Scenario: A suggested region in no lot

- **GIVEN** Examine suggests a region for lot B, and the region is in no lot
- **WHEN** the operator opens lot B
- **THEN** the suggestion names no other lot

### Requirement: Observations of one item are told apart and all in view

Controls that move or mark observations SHALL give each observation a name that no other has, also when their readings are the same. The Map SHALL NOT offer to move or mark an observation while another of the same item is not drawn on it.

#### Scenario: Two pairs with the same reading

- **GIVEN** four regions of a lot have the same reading, and two pairs of them are each marked the same item
- **WHEN** the operator is about to move one of them
- **THEN** the region it is the same item as has a name that no other region has

#### Scenario: A restored photo is not drawn yet

- **GIVEN** region A is marked the same item as region B, whose photo was just restored
- **WHEN** the Map has read the batch but not yet the photo
- **THEN** A cannot be moved or marked until B is drawn

### Requirement: A changed region is not moved or marked

A move or a same-item mark SHALL be refused, changing nothing, when the lot of an observation it is about, or the observations shown as the same item, changed since the operator chose. Deleting or restoring a photo counts as such a change. Review SHALL say so and let the operator choose again.

#### Scenario: A photo is restored between the choice and the save

- **GIVEN** region B is marked the same item as region A, B's photo is deleted, and the operator has chosen a lot for A
- **WHEN** another client restores B's photo and the operator presses Move
- **THEN** nothing moves, B keeps its mark, and Review says the region changed and to choose again

#### Scenario: A photo is restored before the region is marked

- **GIVEN** the same regions, and the operator has chosen C as the same item as A
- **WHEN** another client restores B's photo and the operator presses Mark
- **THEN** no mark changes, and Review says to choose again

#### Scenario: A photo is restored while a lot is being split

- **GIVEN** region B is marked the same item as region A, B's photo is deleted, and the operator has previewed a split that gives A to a new lot
- **WHEN** another client restores B's photo and the operator applies the split
- **THEN** nothing is split, and Review asks which new lot each observation goes to

#### Scenario: The restored region shows after the refusal

- **GIVEN** a move of region A was refused because B's photo was restored
- **WHEN** Review has read the batch again
- **THEN** it shows B as the same item as A, and a move of A chosen then is saved

### Requirement: An answer form goes with its question

In the panel of the lot open in Review, an answer form SHALL stay while it holds an unsaved answer. With none, it SHALL go once Processing reads that its question is no longer open, and the focus, if it was in the form, SHALL go to the lot's heading.

This holds until Review takes a newer batch, which waits while an answer is unsaved. The lot is then opened again, without the form.

#### Scenario: Discarding an answer to a closed question

- **GIVEN** an answer typed for a question that has since closed, and no newer batch waiting
- **WHEN** the operator discards it
- **THEN** the form goes, and the focus is on the lot's heading

#### Scenario: Discarding an answer to an open question

- **GIVEN** an answer typed for a question that is still open, and no newer batch waiting
- **WHEN** the operator discards it
- **THEN** the form stays, empty and ready for another answer

#### Scenario: Processing can't be read

- **GIVEN** an answer form with nothing typed
- **WHEN** no Processing read is available
- **THEN** the form stays
