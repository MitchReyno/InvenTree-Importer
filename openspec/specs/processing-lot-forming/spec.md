# processing-lot-forming Specification

## Purpose

One batch-level Examine lead session turns captured evidence into proposed lots, so the operator no longer enters lots by hand. It finds observations (items seen in regions of photos, or lines of documents), groups them into lots and identifies each lot from all its observations, looping until the lots are stable. A photo can feed several lots, and a lot can draw on several photos. Proposed lots appear live, and the operator keeps control through direct edits.

## Requirements

### Requirement: One Examine lead session per batch

When a batch has ready evidence that no observation covers, and no evidence has become ready for a quiet period, the system SHALL queue one Examine lead session for the batch. The default quiet period is 20 seconds. At most one lead session per batch SHALL be active or queued. It SHALL NOT start for an archived batch, or, under a provider profile, when no agent default is saved; a synthetic session needs no saved default. A finished lead session SHALL be resumed, not replaced, when new work arrives for it.

#### Scenario: Photos finish preparing

- **GIVEN** a batch with six ready photos and no lots
- **WHEN** the quiet period passes after the last preview is ready
- **THEN** exactly one Examine lead session is queued for the batch, and Processing and Capture show it.

#### Scenario: More photos arrive during the quiet period

- **GIVEN** a pending quiet period
- **WHEN** another photo becomes ready
- **THEN** the quiet period restarts, and no second lead session is queued.

#### Scenario: Synthetic lead without a saved default

- **GIVEN** the `synthetic-session/1` profile, no saved Agent settings and a batch with ready photos and no lots
- **WHEN** the quiet period passes
- **THEN** one Examine lead session is queued for the batch.

### Requirement: Observations with regions

The lead session SHALL record each item it sees as an observation. An observation SHALL reference one evidence version and a region: a pixel rectangle on a photo or rendered page, or a line range of a document. It SHALL carry what the region shows: markings and label text with citations, and an optional visible count. In `/7` work its readings SHALL carry a confidence level. Regions SHALL be validated against the evidence version's dimensions, and the region's crop SHALL be retrievable through the media boundary.

#### Scenario: One photo, three items

- **GIVEN** a photo showing a bag of diodes, a crystal and a strip of LEDs
- **WHEN** the lead session examines it
- **THEN** three observations are recorded on that photo, each with its own region and readings.

#### Scenario: Region outside the image

- **GIVEN** a proposed observation whose region extends beyond the evidence version's bounds
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error, and no observation is recorded.

### Requirement: Lots group observations

A lot SHALL be formed from one or more observations of the same physical thing. The lead session SHALL group observations by identity, physical cues (same bag, same date code) and the operator's group and evidence notes. Evidence notes and groups SHALL be treated as hints, not as lot boundaries. A lot's evidence links SHALL be derived from its observations, so one file may support several lots and one lot several files.

#### Scenario: Front and back of one packet

- **GIVEN** two photos showing the front and the back of one resistor packet
- **WHEN** the lead session groups observations
- **THEN** one lot is formed from both observations, and it links both photos.

#### Scenario: Same MPN, different date codes

- **GIVEN** two packets with the same MPN but different date codes
- **WHEN** the lead session groups observations
- **THEN** two lots are formed, and they share one proposed Part.

### Requirement: Quantity without double counting

A lot's quantity proposal SHALL state its basis: the observations or document lines it counted, and any observations it treated as the same physical items. Observations of the same items SHALL NOT be added together. The proposal SHALL remain an estimate, attributed to the session, until the operator accepts or replaces it. In `/7` work it SHALL be the quantity in the lot's facts, with its basis, a confidence level and the observations or document lines it counted as its sources.

#### Scenario: Bag seen in two photos

- **GIVEN** a lot with a packet label reading 500 and a second photo of the same bag
- **WHEN** the quantity is proposed
- **THEN** it is 500 with the basis “label · same bag in two photos”, not 1000.

### Requirement: Live AI-proposed draft lots

Each lot the lead session forms SHALL be created at once as a draft lot labelled AI-proposed, with its observations, an optional estimated quantity and an optional shared Part. Draft lots SHALL appear on Capture and Review while the lead session is still running.

#### Scenario: Watching lots appear

- **GIVEN** a running lead session
- **WHEN** it forms its first two lots
- **THEN** both appear on Review, marked AI-proposed with their observations, before the session finishes.

#### Scenario: Stale revision while forming

- **GIVEN** the operator edited an observation after the lead session last read the batch
- **WHEN** the session proposes a lot using that observation
- **THEN** the tool call returns a stale result with the observation's current state and the new batch revision. The agent re-plans, and no lot is created from the stale view.

#### Scenario: Photo removed while forming

- **GIVEN** the operator removed a photo after the lead session last read the batch
- **WHEN** the session proposes a lot, or a regroup, using an observation on that photo
- **THEN** the tool call returns a stale result naming the observation as missing, and no lot, estimate or membership changes
- **AND** the observation can be used again once the operator restores the photo.

#### Scenario: Unrelated edit does not block forming

- **GIVEN** the operator renamed the batch after the lead session last read it
- **WHEN** the session proposes a lot from observations nobody else changed
- **THEN** the lot is created, and the response carries the new batch revision.

#### Scenario: Operator save after an agent write

- **GIVEN** an operator draft loaded at batch revision R
- **WHEN** the lead session records an observation, advancing the batch to R+1, and the operator then saves
- **THEN** the server refuses it as it does any other edit at an older revision, and nothing is applied
- **AND** the page sends it again on the newer batch only while every value it replaces is as the operator saw it; otherwise it says what changed, and only the operator's next save replaces that.

### Requirement: Agent-attributed lot writes stay within draft authority

The system SHALL record each agent-created observation, lot, observation link and Part link as a capture revision attributed to the agent session. Agent writes MUST NOT set counted quantities or other human-only values, approve anything, or bypass Review before inventory effects. A `/7` estimate SHALL fill Review's quantity by its outcome. It SHALL be planned for import as the lot's quantity only when the app's rule accepts it; a provisional or held estimate SHALL need the operator's confirmation, answer or replacement before approval.

#### Scenario: Estimated count only

- **GIVEN** an Examine lead session that created a lot and published its facts with a quantity of 50 at Medium
- **WHEN** the operator opens the lot in Review
- **THEN** the quantity shows as an estimate attributed to the session, the lot itself still holds no quantity (it reads `inherit`), and nothing is approved.

#### Scenario: Estimate from the typed output

- **GIVEN** a `/7` Examine session
- **WHEN** it proposes a lot with a count, retries without the count, and then publishes the created lot's facts with a quantity of 50 at Medium
- **THEN** the first call is refused naming the count argument, the retry creates the lot, and the estimate of 50 reaches Review attributed to the session as a provisional value that the operator must confirm or replace before approval.

#### Scenario: An accepted estimate

- **GIVEN** a `/7` Examine session that publishes a lot's facts with a quantity of 100 at High from a label photo
- **WHEN** the operator prepares the lot
- **THEN** the quantity of 100 is planned as the lot's, attributed to the session, and the lot's stored quantity is not changed by the agent.

### Requirement: Human edits take precedence

A lot SHALL be marked as edited by the operator once they change its label, observations, Part, quantity or context, or merge, split or retire it. An observation SHALL be marked as edited once the operator moves, adjusts or creates its region. The lead session MUST NOT change, relink or retire an edited lot or observation. It MAY propose adding observations to an edited lot only as a suggestion that the operator accepts. The lot and Part forms SHALL offer a save, and send a field, only when what would be saved of it differs from what the form was opened on or last saved.

#### Scenario: Operator split is kept

- **GIVEN** the operator split an AI-proposed lot into two
- **WHEN** the lead session later handles new evidence
- **THEN** both resulting lots keep their observations, and the session places new observations elsewhere or suggests them for those lots.

#### Scenario: Field put back before saving

- **GIVEN** an AI-proposed lot whose quantity the operator changed and then put back in its form
- **WHEN** they save a new label from the same form
- **THEN** only the label is sent, and with nothing else changed there would be nothing to save.

#### Scenario: Suggestion for an edited lot

- **GIVEN** an operator-edited lot and a new photo of the same packet
- **WHEN** the lead session proposes adding the new observation to that lot
- **THEN** the lot and its active observations are unchanged, a suggestion appears on Review, and accepting it adds the observation as the operator's edit.

#### Scenario: Operator adjusts a region

- **GIVEN** an AI observation whose region the operator has resized
- **WHEN** the lead session revises its readings
- **THEN** the observation is marked edited, keeps the operator's region, and the session's revision is recorded only as a suggestion.

#### Scenario: Operator moves a region

- **GIVEN** the operator moved an observation from one AI lot to another
- **WHEN** the lead session revises its grouping
- **THEN** the observation stays where the operator put it.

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

### Requirement: Accepting a suggestion names its source

An edit that confirms proposed values, one of them or several at once, SHALL say so. Under the edit's locks, it SHALL be refused, applying nothing, unless Records, worked out again, still offers exactly that change. A proposal that is stale, or that a newer one of its kind has replaced, offers nothing; an earlier attempt's SHALL be offered until then. An edit made by hand SHALL be checked against the Capture revision alone.

#### Scenario: Suggestion since replaced

- **GIVEN** a tag suggested by attempt A, and its replacement, attempt B, publishing suggestions without it, while the hint has not reached the browser
- **WHEN** the operator adds A's tag
- **THEN** the edit is refused as changed and the Part's tags are unchanged.

#### Scenario: Evidence removed without a new attempt

- **GIVEN** a proposed value that relies on a photo, and that photo removed without replacing the attempt or changing the Capture revision, with the hint not yet delivered
- **WHEN** the operator confirms the value
- **THEN** the edit is refused as changed.

#### Scenario: What is proposed can't be read

- **GIVEN** a proposed value on screen, and Records on the server now read without Processing, so that it doesn't offer the value
- **WHEN** the operator confirms it
- **THEN** the edit is refused as unavailable, without saying that the proposal changed.

#### Scenario: Tags proposed for a Part

- **GIVEN** suggested tags for Part P, from P's own session or from a lot linked to it
- **WHEN** the operator adds one of them, or all of them, to P
- **THEN** the edit is saved; the same request targeting another Part is refused.

#### Scenario: Suggestion that still counts

- **GIVEN** a proposed value that still counts, from the current attempt or an earlier one
- **WHEN** the operator confirms it
- **THEN** the edit is saved as before.

#### Scenario: Manual edit

- **GIVEN** the same lot after attempt A was replaced
- **WHEN** the operator types a quantity by hand
- **THEN** it is saved under the existing Capture revision check, with no check of what is proposed.
