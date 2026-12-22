## MODIFIED Requirements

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
