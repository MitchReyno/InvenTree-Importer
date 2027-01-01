## ADDED Requirements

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

Wherever the operator can move an observation that is marked the same item as another that shows, by a move, an accepted suggestion, a new lot or a split that sends them to different lots, Review SHALL say which observation it is the same item as, also to assistive technology at that control. It SHALL NOT offer to move or mark an observation on the Map while another of the same item is not drawn there.

#### Scenario: A suggested lot for a marked region

- **GIVEN** region A is marked the same item as region B, and Examine suggests another lot for A
- **WHEN** the operator opens that lot
- **THEN** the suggestion says A is the same item as B and that moving it ends that

#### Scenario: A region with no visible pair

- **GIVEN** region A is marked the same item as region B, and B's photo is deleted
- **WHEN** the operator looks at A
- **THEN** nothing says that moving A ends a mark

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
