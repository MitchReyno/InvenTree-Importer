## MODIFIED Requirements

### Requirement: Validation before approval

Preparation SHALL rerun Match's search for each selected lot of a `/7` batch with its final identifiers and import references, measured against its settled Match outcome (a clear verdict or a decision). The Part an earlier run created for the lot's draft SHALL be covered, but not its stock. Any other candidate Part, or a covered Part's stock with the lot's batch code, that the outcome didn't cover, an approval of the lot's original contribution, or a final identity that no longer fits SHALL block until the operator decides again.

#### Scenario: Existing Part newly matching

- **GIVEN** a lot with a clear verdict, and an existing Part that then gains the lot's MPN as a manufacturer Part
- **WHEN** preparation runs
- **THEN** pass 3 reports that Part as a candidate the outcome didn't cover, and the lot is blocked.

#### Scenario: Stock the decision already covered

- **GIVEN** a lot decided as add stock to RES-0144 after the question showed stock with its batch code
- **WHEN** pass 3 finds that same stock unchanged
- **THEN** it is not a finding, while stock with the batch code that appeared after the decision blocks the lot.

#### Scenario: Part appears after a clear verdict

- **GIVEN** a lot whose search found no match, so Research and Images ran in full mode without a question
- **WHEN** a Part with its MPN is added to InvenTree before preparation
- **THEN** pass 3 reports the new Part as a finding against the clear verdict, and approval waits for the operator's decision.

#### Scenario: Part created meanwhile

- **GIVEN** a lot decided as a new Part 1N4148W-7-F
- **WHEN** a Part with that MPN is added to InvenTree before preparation
- **THEN** the Ready view shows a blocking item for the lot, and approval waits until the operator decides again.

#### Scenario: The lot's own Part from an earlier round

- **GIVEN** lots A and B on one draft with clear verdicts, and a round that created their Part and was refused A's stock
- **WHEN** A is corrected, and A and B are prepared
- **THEN** neither is blocked by that Part, and each adds its stock to it.

#### Scenario: Another Part beside the lot's own

- **GIVEN** the same lots, and a second Part that then gains their MPN
- **WHEN** A is prepared
- **THEN** it is blocked by the second Part only.

### Requirement: Validation compares the resolved target

Preparation and approval SHALL compare a lot's Match outcome with the Part its stock would actually go to: the existing Part Capture chose, else the Part an earlier run created for the lot's draft, else a Part the run creates. A decided existing Part SHALL be that Part; a clear verdict and an explicit New Part SHALL each take a new Part or the earlier run's Part for the same draft, but not one the New Part's question showed. Records SHALL apply the same rule.

#### Scenario: New Part against an earlier run's Part

- **GIVEN** lots A and B on one draft, A approved so its run created Part 144, and B then decided New Part with 144 among its candidates
- **WHEN** B is prepared
- **THEN** it is blocked until the operator gives B a draft of its own, while B with a clear verdict would add its stock to 144.

#### Scenario: New Part decided before its Part was made

- **GIVEN** a lot decided New Part with 144 among its candidates, and a round that created Part 200 from its draft and was refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** its stock is added to 200, and no second Part is created.
