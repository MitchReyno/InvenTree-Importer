## MODIFIED Requirements

### Requirement: Doubtful values block approval

For a `/7` lot, preparation and approval SHALL raise a blocking issue for each field that asks whose value is provisional on the lot's selected records, naming the fields, and for each asked field whose value is held. An accepted quantity SHALL need nothing more from the operator, and a lot with no accepted or operator quantity SHALL still be blocked.

#### Scenario: An unconfirmed condition

- **GIVEN** a `/7` lot whose condition is "new, unused" at Medium, and condition is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the operator confirms or replaces the condition

#### Scenario: A question that holds approval

- **GIVEN** a `/7` lot whose quantity is asked and held, since it is important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the question is answered

#### Scenario: An accepted estimate

- **GIVEN** a `/7` lot whose quantity is 100 at High from the label photo
- **WHEN** the operator prepares the lot
- **THEN** no issue asks the operator to accept or replace the quantity

#### Scenario: No quantity at all

- **GIVEN** a `/7` lot whose quantity Examine could not determine, while quantity is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the lot has a quantity

#### Scenario: An earlier pipeline

- **GIVEN** a lot whose quantity is an agent's provisional estimate, while quantity is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation requires the operator to confirm or replace it

### Requirement: Confirmed images and gap fills become effects

For `/7` lots, preparation SHALL include a confirmed Part image as the image of the created Part, or of an existing target Part that has none, where the target's capability allows it, every confirmed stock image of the lot, each as its own stock attachment, and, for a lot decided as fill what's missing, update effects for only the existing Part's missing fields.

#### Scenario: Retained `/6` lot on the third effects version

- **GIVEN** a development database after BI-077's wipe and the move to effects plan `/4`, which holds no `/6` batch and no deployment before `/4`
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

### Requirement: Parameter fills create or update

A gaps fill for a key parameter SHALL create the value when the Part has no row for its template, expecting no row, and SHALL update the row when one exists with an empty value, expecting it empty. Both SHALL be gaps fill effects, admitted by every supported capability, and each SHALL re-read its precondition just before the send.

#### Scenario: Value row appears before the send

- **GIVEN** a planned create of MCU-0012's missing tolerance parameter
- **WHEN** someone adds that parameter before the effect runs
- **THEN** the executor's re-read finds the row, refuses the effect as a conflict and records it, and creates nothing.

### Requirement: Changes an earlier round already made

A confirmed change, fill or added part of an existing Part that an earlier settled round of the same lot made, and InvenTree still has, SHALL be left out of the lot's next plan and SHALL NOT block it, on every plan version that made it. If InvenTree no longer has it, preparation SHALL block with `made_change_undone` until the operator confirms it again or clears it.

#### Scenario: Changes made, stock refused

- **GIVEN** round 1 changed a parameter, filled another and added a supplier part to a lot's Part, and InvenTree refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** the plan holds the stock and none of the three changes.

#### Scenario: Fill made on a version without changes

- **GIVEN** a deployment that prepares `/4`, and round 1 filled a parameter of a lot's Part and was refused its stock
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
