## MODIFIED Requirements

### Requirement: Added

Changes › Added SHALL show:

- an outcome strip;
- each approval run's records, linking its stock items and ready Parts into InvenTree when the connection gives an InvenTree address;
- failures with their own fix, as "Added failures" describes;
- lots not included;
- new pending changes;
- an activity log.

The test-target note SHALL appear here and in the Ready to add footer only when approvals write to the owned test inventory.

#### Scenario: Uncertain stock result

- **GIVEN** a stock item whose create result is unknown
- **WHEN** Added renders
- **THEN** it says the item's result isn't known, offers no create-again action, and updates once the result is known.

#### Scenario: Lost create under the `/4` plan

- **GIVEN** a stock create under a `/4` plan, on the owned test inventory or a designated server, whose response was lost before any primary key was retained
- **WHEN** Added renders, whatever the connection now says about where approvals write, including after a read-only restart or before the connection is read
- **THEN** it says it isn't known whether the lot was added to where approvals now write (a designated server by its label; otherwise, or before the connection is read, InvenTree), names the Part and location to inspect there, takes the operator's answer, never mentions an import reference, offers no create-again action, and keeps the lot's later rounds blocked until an answer settles it.

#### Scenario: Matched stock under the `/4` plan

- **GIVEN** a stock create under a `/4` plan whose result is unknown but whose primary key was retained
- **WHEN** Added renders
- **THEN** it says the lot's result isn't known yet and names the matched stock item, never mentions an import reference, and offers no create-again action.

#### Scenario: Run that names no plan

- **GIVEN** a run read without its plan's capability and a stock create whose result is unknown
- **WHEN** Added renders
- **THEN** it says the same as for any other run: the result isn't known yet when a record is matched, otherwise which Part and location to inspect.

### Requirement: Added stock checks follow the run's plan

A stock create carries no import reference, so nothing looks an uncertain one up by it. Whatever the current connection, Added SHALL say the result isn't known yet when a record is matched, and otherwise which Part and location to look in.

#### Scenario: Fifth plan version

- **GIVEN** a stock create under a `/5` plan whose response was lost before any primary key was retained
- **WHEN** Added renders
- **THEN** it names the Part and location to look in, and never mentions an import reference.
