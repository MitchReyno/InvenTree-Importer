## MODIFIED Requirements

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
