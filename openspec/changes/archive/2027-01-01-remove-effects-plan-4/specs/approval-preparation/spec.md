# Capability delta

## MODIFIED Requirements

### Requirement: Confirmed images and gap fills become effects

For `/7` lots, preparation SHALL include a confirmed Part image as the image of the created Part, or of an existing target Part that has none, every confirmed stock image of the lot, each as its own stock attachment, and, for a lot decided as fill what's missing, update effects for only the existing Part's missing fields.

#### Scenario: Retained `/6` lot on the third effects version

- **GIVEN** a migrated development database, which holds no `/6` batch and no deployment before `/5`
- **WHEN** preparation runs for any lot
- **THEN** it prepares the lot under the rules above, because no lot on an earlier input or an earlier effects version remains.

#### Scenario: Fill what's missing

- **GIVEN** a lot decided as fill what's missing for MCU-0012, whose datasheet was missing, with a confirmed Research datasheet
- **WHEN** preparation runs
- **THEN** the plan adds the datasheet to MCU-0012 and stock for the lot, and changes no other field of MCU-0012.

#### Scenario: Add stock to a Part without an image

- **GIVEN** a lot decided as add stock to RES-0144, which has no image, with a confirmed Part image and stock image
- **WHEN** preparation runs
- **THEN** the plan sets RES-0144's image, adds the stock with its image attached, and changes nothing else on RES-0144.

### Requirement: Attachments within the server's upload limit

Preparation SHALL block any stock attachment, Part attachment, Part image, datasheet or new supplier's logo larger than 10 MiB with `attachment_exceeds_server_limit` naming the file, because InvenTree refuses larger uploads.

#### Scenario: Photo over the limit

- **GIVEN** a lot with a confirmed 12 MiB stock photo
- **WHEN** the lot is prepared
- **THEN** preparation is blocked with `attachment_exceeds_server_limit` naming the photo, and nothing is planned for the lot.

### Requirement: Catalogue text is planned as InvenTree stores it

A drafted name, unit or choice SHALL be planned as InvenTree stores it, with its spaces trimmed and control characters removed. A draft whose text InvenTree would refuse as HTML, or that cleaning leaves empty or with repeated choices, SHALL block its lots with `catalogue_draft_refused`, naming the draft and the reason.

#### Scenario: Manufacturer name read as HTML

- **GIVEN** a manufacturer draft named `A<b>cme`
- **WHEN** a lot that uses it is reviewed
- **THEN** the lot is blocked with `catalogue_draft_refused`, naming the draft and saying its name would be read as HTML.

### Requirement: Parameter values their templates would refuse

A new Part's parameter value SHALL block its lots with `catalogue_value_refused`, naming the value and the template, when the template would refuse or replace it: a value outside its choices, a value with no number where it has units, or a word a checkbox doesn't take. A template InvenTree already has SHALL be judged as preparation's own read shows it, and one whose rules that read doesn't give SHALL count as unread. A changed or filled value on an existing Part that holds no number where its template has units SHALL be blocked with `parameter_value_refused`.
A value that holds a number is left to InvenTree, because only InvenTree knows which units it converts.

#### Scenario: Value outside a drafted template's choices

- **GIVEN** a template draft "Grade" with the choices "Commercial" and "Military", and a Part whose Grade is "Mil"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, naming the value and the draft.

#### Scenario: Value outside an existing template's choices

- **GIVEN** a new Part whose value for InvenTree's template "Range" is "Military", and "Range" takes only "Commercial" and "Industrial"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, naming the value and "Range".

#### Scenario: Value with no number for a template with units

- **GIVEN** a new Part whose "Forward voltage", measured in V, is "typical"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, saying the value has no number.

### Requirement: Changes an earlier round already made

A confirmed change, fill or added part of an existing Part that an earlier settled round of the same lot made, and InvenTree still has, SHALL be left out of the lot's next plan and SHALL NOT block it. If InvenTree no longer has it, preparation SHALL block with `made_change_undone` until the operator confirms it again or clears it.

#### Scenario: Changes made, stock refused

- **GIVEN** round 1 changed a parameter, filled another and added a supplier part to a lot's Part, and InvenTree refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** the plan holds the stock and none of the three changes.

#### Scenario: Fill made on a version without changes

- **GIVEN** round 1 filled a parameter of a lot's Part and was refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** the plan holds the stock and not the fill, and approval accepts it.

#### Scenario: Undone in InvenTree

- **GIVEN** the same round, and someone has since put the parameter's old value back
- **WHEN** the lot is prepared again
- **THEN** it is blocked with `made_change_undone` naming the round, and confirming the value again clears it.

#### Scenario: Datasheet an earlier round put on a manufacturer part

- **GIVEN** a round attached a lot's datasheet to its existing Part's manufacturer part, and its stock was refused
- **WHEN** the lot is prepared again, whether or not InvenTree still has that file
- **THEN** the plan doesn't attach it again, and nothing blocks the lot for it.

#### Scenario: Datasheet a round never attached

- **GIVEN** a settled round made nothing of that datasheet, and its lot can be approved again
- **WHEN** the lot is prepared again and the manufacturer part has no datasheet
- **THEN** the plan attaches it, with the whole document it was cut from.
