## MODIFIED Requirements

### Requirement: New evidence wakes the lead session

When evidence becomes ready in a batch that already has a lead session, the system SHALL deliver an evidence item to that session, resuming it if it has finished and can run on the actor's current profile. The session SHALL examine only the new evidence and then either add observations to an existing AI lot, form a new draft lot, or record the observation unassigned with a question. Adding an observation to a lot SHALL notify that lot's Research and Images sessions, as defined by the stage pipeline.

A PDF fetched from a lot's datasheet address SHALL NOT be the lead's evidence, nor hold up Start, until the operator links it to a lot or puts it in a group.

After each check for new evidence, every ready file that is the lead's and that nobody has observed SHALL be in the lead's current opening manifest or in a notice sent to it, never told twice by the check. What an earlier attempt's manifest held SHALL NOT count.

#### Scenario: Back of an existing tape

- **GIVEN** an AI-proposed LED lot whose Research has finished
- **WHEN** the operator adds a photo of the back of the same tape
- **THEN** the lead session records an observation on it, adds it to the LED lot, and the lot's Research and Images sessions receive a new-evidence notice, without other lots changing.

#### Scenario: Evidence for a retained `/3` lead

- **GIVEN** a finished lead on the actor's current profile, on a server that has just started
- **WHEN** new evidence becomes ready in its batch
- **THEN** the evidence item is delivered and the lead is resumed. No start setting holds it pending.

#### Scenario: A fetched datasheet

- **GIVEN** a batch with a finished lead and a lot whose Research found a datasheet address
- **WHEN** the operator fetches the PDF, and it becomes ready
- **THEN** the lead isn't resumed, and Capture's Map doesn't count the file as one no lot uses
- **AND** when the operator then links it to a lot, the lead is told of it as of an upload.

#### Scenario: Started fresh while a file was unlinked

- **GIVEN** a lead that started with a linked datasheet, which the operator unlinked before pressing Start fresh
- **WHEN** the operator links it again
- **THEN** the new session is told of it once.
