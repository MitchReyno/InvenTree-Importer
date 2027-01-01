## MODIFIED Requirements

### Requirement: Ready to add

Changes › Ready to add SHALL list reviewed lots, each with a tick (the shown preparation's lots, or up to 10 ready lots before one is prepared), lots left out with links to the matching Review filter, and “What will change in InvenTree”. The approval action SHALL name its scope (“Approve 5 lots and add to InvenTree”) and freeze exactly the shown preparation, as the current approval does. When the target is a designated server, the action SHALL also name that server ("Approve 5 lots and add to Workshop InvenTree"). Until the server has said where approvals write, the action reads "InvenTree". Values SHALL NOT be edited here; in By type, each Part, stock item, attachment or parameter row SHALL link to its Part record or lot in Review.

#### Scenario: Untick a lot

- **GIVEN** a current preparation of six lots
- **WHEN** the operator unticks one
- **THEN** a new preparation is made for five lots, the summary and button update, and approval stays disabled until that preparation is current.

#### Scenario: Approval names a designated server

- **GIVEN** five ready lots on a target designated as "Workshop InvenTree"
- **WHEN** Ready to add renders
- **THEN** the approval action reads "Approve 5 lots and add to Workshop InvenTree", and the footer shows no test-target note.

### Requirement: Added

Changes › Added SHALL show:

- an outcome strip;
- each approval run's records, linking its stock items and ready Parts into InvenTree when the connection gives an InvenTree address;
- failures with their own fix: retry attachment; for an uncertain stock result, never a plain retry that could duplicate stock, and a check chosen by the run's own plan rather than the current connection: by import reference under a plan before `/4`, and under `/4`, whose stock create carries no import reference, that the result isn't known yet when a record is matched, or which Part and location to inspect in InvenTree when none is; for a create with no retained record, which records to inspect in InvenTree; for a stock item left without its intake barcode, that it was not linked and that a lost link may still put the barcode on it, so its barcode should be checked in InvenTree; a value InvenTree rejected is named and linked to where it is set: its Part record or lot in Review, or its draft in Capture for a new location or supplier (re-sending a corrected value waits until the executor can settle a refused create);
- lots not included;
- new pending changes;
- an activity log.

The test-target note SHALL appear here and in the Ready to add footer only when approvals write to the owned test inventory.

#### Scenario: Uncertain stock result

- **GIVEN** a stock item, under a plan before `/4`, whose create result is unknown
- **WHEN** Added renders
- **THEN** it says the item's result isn't known yet and is checked by its import reference, offers no create-again action, and updates once the result is known.

#### Scenario: Lost create under the `/4` plan

- **GIVEN** a stock create under a `/4` plan, on the owned test inventory or a designated server, whose response was lost before any primary key was retained
- **WHEN** Added renders, whatever the connection now says about where approvals write, including after a read-only restart or before the connection is read
- **THEN** it says it isn't known whether the lot was added to where approvals now write (a designated server by its label; otherwise, or before the connection is read, InvenTree), names the Part and location to inspect there, never mentions an import reference, offers no create-again action, and keeps the lot's later rounds blocked.

#### Scenario: Matched stock under the `/4` plan

- **GIVEN** a stock create under a `/4` plan whose result is unknown but whose primary key was retained
- **WHEN** Added renders
- **THEN** it says the lot's result isn't known yet and names the matched stock item, never mentions an import reference, and offers no create-again action.

#### Scenario: Run that names no plan

- **GIVEN** a run read without its plan's capability and a stock create whose result is unknown
- **WHEN** Added renders
- **THEN** it makes no import-reference claim and uses the `/4` wording: the result isn't known yet when a record is matched, otherwise which Part and location to inspect.
