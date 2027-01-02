# Capability delta

## ADDED Requirements

### Requirement: A lot's pickers search InvenTree

The pickers for a lot's own location and supplier, the existing Part its proposal reuses, and the location for a Part's lots or an evidence group SHALL search the configured InvenTree by name or exact ID, within the bounds of the other pickers. The batch's own records SHALL stay on offer when InvenTree can't be searched.

#### Scenario: Location for a lot in a new batch

- **GIVEN** a batch that has read no locations, and InvenTree has "Shelf 2" at "Lab/Shelf 2"
- **WHEN** the operator types "shelf" in the lot's location picker, picks it and saves
- **THEN** it is listed with its path, is read into the batch, and is the lot's location

#### Scenario: Part found by its IPN

- **GIVEN** InvenTree has an active Part "BC547" with the IPN "TR-9" and an inactive Part "BC548"
- **WHEN** the operator searches the existing Part picker for "tr-9", and then for "bc548"
- **THEN** each is listed, the first with its IPN and the second marked inactive

#### Scenario: Part found by something the page doesn't show

- **GIVEN** InvenTree finds "Fast diode" for the text "1N4148" because of its keywords
- **WHEN** the operator types "1N4148"
- **THEN** "Fast diode" is listed, after any whose name or IPN matches

#### Scenario: Default location found by something the page doesn't show

- **GIVEN** InvenTree finds the location "Shelf 2" for the text "reels" because of a tag
- **WHEN** the operator types "reels" in the batch's default location picker
- **THEN** the new location "reels" is listed first, and "Shelf 2" after it

#### Scenario: InvenTree unavailable

- **GIVEN** a batch that has read one location, and InvenTree unreachable
- **WHEN** the operator opens the lot's location picker
- **THEN** that location can still be chosen, and the picker says InvenTree can't be searched

### Requirement: A lot's pickers tell records of one name apart

A location SHALL be shown with its path, also once the batch holds it. A Part SHALL be shown with its IPN and whether it is inactive or virtual, where InvenTree's record of it is loaded. A virtual Part found in InvenTree SHALL NOT be choosable, since InvenTree keeps no stock of one.

#### Scenario: Two locations of one name, both read

- **GIVEN** a batch that holds "Drawer 1" from "Cabinet A" and "Drawer 1" from "Cabinet B"
- **WHEN** the operator types "drawer 1", whether or not InvenTree can be searched
- **THEN** both are listed with their paths

#### Scenario: Virtual Part

- **GIVEN** InvenTree has a virtual Part "Firmware"
- **WHEN** the operator searches the existing Part picker for "firmware"
- **THEN** it is listed, marked virtual, and can't be chosen

### Requirement: A record chosen for a lot is read into the batch

In those pickers, choosing a record the batch doesn't hold SHALL read it into the batch before it becomes the choice. The form SHALL NOT save while it is being read. When the read fails, the earlier choice SHALL be kept and the picker SHALL say so.

#### Scenario: Location for an evidence group

- **GIVEN** a group with no location
- **WHEN** the operator picks a location found in InvenTree
- **THEN** it is read into the batch and saved for the group, and the page counts it as unsaved until that save is answered

#### Scenario: Batch changed while a group's location is read

- **GIVEN** a group's location being read, when an agent adds a lot to the batch
- **WHEN** the read ends
- **THEN** the location is saved, unless the group's location was itself changed meanwhile

#### Scenario: Read fails

- **GIVEN** a lot with a location chosen
- **WHEN** the operator picks another found in InvenTree and it can't be read
- **THEN** the first location stays chosen, and the picker says the other couldn't be read
