## ADDED Requirements

### Requirement: Which removals and restores the lead hears of

The Examine lead SHALL be told that a file was removed or restored when the file is its to examine, when its current opening manifest or a notice gave it the file, or when a notice told it the file was removed. A lead whose proposal relied on a removed file SHALL be told that proposal is stale. It SHALL NOT be told of any other file.

#### Scenario: Restored after its group was ungrouped

- **GIVEN** a fetched datasheet in a group, which the lead was given and then told was removed
- **WHEN** the operator ungroups that group and restores the file
- **THEN** the lead is told the file is back, though it is no longer the lead's to examine
- **AND** linking the file to a lot doesn't tell the lead of it again.

#### Scenario: Removed together with a file the lead never had

- **GIVEN** a photo, and a fetched datasheet nobody linked or grouped
- **WHEN** the operator removes both at once
- **THEN** the lead's notice names only the photo.
