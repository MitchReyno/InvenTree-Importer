## MODIFIED Requirements

### Requirement: Stage sessions get only live groups' instructions

For sessions whose input is `/7`, the batch's saved instructions SHALL reach the session, in its brief and through its inbox, only for the batch and for evidence groups that are not retired. A sealed brief keeps what it sealed; a later ungroup reaches the session through its current view.

#### Scenario: Group ungrouped before a session starts

- **GIVEN** a batch with an instruction saved for an evidence group that the operator then ungroups
- **WHEN** a `/7` Research session is queued or replaced for one of its lots
- **THEN** neither its brief nor its inbox holds the group's instruction, and the batch's own instruction reaches it.

#### Scenario: Earlier attempt's pending instruction

- **GIVEN** an earlier attempt with an unacknowledged instruction for a group the operator has since ungrouped
- **WHEN** a `/7` attempt is queued on the same lineage
- **THEN** that instruction is withdrawn and never given to the `/7` session, and stays in the history if the earlier attempt was given it.

#### Scenario: Pending instruction withdrawn

- **GIVEN** a `/7` session that has not yet read an instruction for an evidence group
- **WHEN** the operator ungroups the group
- **THEN** the session is never given the instruction, isn't woken for it and doesn't show it in its history, while instructions it was already given stay there.

### Requirement: Configurable VM evidence delivery

Tool-capable VM sessions SHALL support `INTAKE_VM_EVIDENCE_DELIVERY` with values `inline` and `file`. Unset or empty SHALL select `file`; any other value SHALL be refused before launching a turn. The development launcher and standalone relay SHALL forward the selected mode to the tool worker. The development launcher SHALL also forward the selected mode to the session coordinator. When that coordinator's mode is `file`, the 8 MiB run image budget SHALL NOT count or withhold images the guest stages as files. When the mode is `inline`, that budget SHALL still apply. A coordinator without a VM bridge SHALL keep the budget. Routes without VM file tools SHALL retain their existing delivery.

#### Scenario: File delivery

- **GIVEN** a tool-capable Claude or Codex VM session configured for file delivery or with an unset or empty setting
- **WHEN** an authorized image fetch succeeds
- **THEN** the guest applies the digest rules in [Guest-staged evidence matches the delivered image](../shared-vm-execution/spec.md#requirement-guest-staged-evidence-matches-the-delivered-image) and saves the delivered bytes in an owner-only temporary file and returns its path, source and rendition metadata, and instructions to open it with the provider's image/file tool, with no inline image bytes.
- **AND** the file is removed when the turn ends, and the response instructs the agent to fetch again on later turns and cite source metadata rather than the temporary path.
- **AND** the image is delivered even when the run's 8 MiB image budget is already spent.

#### Scenario: Inline compatibility

- **GIVEN** a tool-capable VM session with the setting explicitly set to inline
- **WHEN** an image fetch succeeds
- **THEN** its existing inline image and staged-file metadata are returned.
- **AND** an image that would pass the remaining 8 MiB run budget is withheld.

#### Scenario: Refused or unavailable image

- **GIVEN** either delivery mode
- **WHEN** the fetch is refused or returns metadata only
- **THEN** no file is created and the result is unchanged.
- **AND** a digest mismatch or failed file write returns no successful file result.

#### Scenario: Oversized inline image becomes a bounded file result

- **GIVEN** a delivered image whose base64 representation exceeds the Codex frame limit
- **WHEN** file mode stages it
- **THEN** the returned metadata and path fit the existing transport limit without losing the delivered bytes or citation metadata, including across repeated fetches.

#### Scenario: Staging cannot establish a new citation after a failed delivery

- **GIVEN** a tool-capable VM worker fetching a version outside the manifest for the first time, in either delivery mode
- **WHEN** the file write, digest check, provider-facing response write or confirmation of that write fails
- **THEN** a subsequent proposal citing that version is refused even if the prepared photo appears in history.
- **AND** a later confirmed delivery can authorize that version under the existing citation rules; a failed repeat fetch does not revoke an earlier valid delivery.

#### Scenario: Staging a legacy-format preview

- **GIVEN** a pairing that negotiated evidence release confirmation
- **WHEN** a reply's envelope labels its image format `legacy`, or carries a preview without a delivered digest
- **THEN** the guest refuses it before exposing the image or confirming release, and stages nothing.

### Requirement: Typed stage outputs

Each agent stage SHALL publish only its own output kind: `examine-identity/2` and `examine-facts/1` for Examine, `research-identity/1` and `research/1` (each with match notes) for Research, and `images/1` for Images. Research MAY publish `research-identity/1` in identify mode and in any later mode. An `examine-facts/1` SHALL hold any of quantity, packaging, date code, condition and NOS signals, and a quantity with a value SHALL state its basis; a field the identity holds SHALL be refused in it. The server SHALL refuse a proposal of another kind, or carrying fields the stage or its mode may not propose.

#### Scenario: Images can't research

- **GIVEN** an Images session
- **WHEN** it proposes a category or description
- **THEN** the proposal is refused with a correctable validation result naming the disallowed fields.

#### Scenario: An identity field among the facts

- **GIVEN** an Examine session with a lot whose maker it read from a logo
- **WHEN** it publishes the lot's facts with a maker, and then again with only a date code
- **THEN** the first is refused with a correctable validation result naming the field, and the second is accepted.

### Requirement: The server works out how each session continues

The server alone SHALL work out how a session continues, from the runner's own gates (inbox, delivery, wake sweep and claim) with pause, archive and Start fresh's eligibility. The Processing, session list and history reads SHALL carry it as `continuation` for every session. An item of Processing with no session has none. Failure reads SHALL keep their shape and render `recovery` from it.

#### Scenario: A host crash is stored as the writer recorded it

- **GIVEN** a host session whose CLI stops, so the runner settles it `interrupted`
- **WHEN** its failure is recorded
- **THEN** the retained diagnostic keeps the category `interrupted` and the recovery its writer stored, whatever the session does next

#### Scenario: A read projects the crash's advice from the continuation

- **GIVEN** that failure, on a session still current, in a live batch
- **WHEN** its failure is read, as a summary or as its details
- **THEN** the session's continuation is `message`, and the failure's recovery says to send the session a message to continue it, while the retained diagnostic is unchanged

#### Scenario: The same crash on a VM can't resume

- **GIVEN** a VM turn that fails with `agent_turn_failed` caused by `agent_process_failed`, so the session settles `failed`
- **WHEN** its failure is read
- **THEN** it is in the `interrupted` category, its continuation is `fresh` with `failed` as what stopped it, and its recovery says the session can't continue and to start a fresh session

#### Scenario: The continuation follows what happens next

- **GIVEN** an `interrupted` session whose failure is retained
- **WHEN** it is read after a message wakes it, after its turn starts running, after its cancellation commits but before the worker settles its row, or after Start fresh replaces it
- **THEN** its continuation is, in turn, `queued`, `running` (its recovery says to wait until the process is confirmed stopped), `fresh` with `cancelled` as what stopped it, and `replaced`, offering neither a message nor Start fresh

#### Scenario: Pause and archive come first, in order

- **GIVEN** an `interrupted` session in a batch whose agents are paused, in an archived batch, or both
- **WHEN** it is read
- **THEN** its continuation is still `message`, preceded by resuming the batch's agents, pressing Resume archived batch, or both in that order; once the inbox holds a message for it, the continuation is `queued` with the same steps, since the wake sweep continues it when they are cleared; a stopped session in an archived batch needs only Resume archived batch before Start fresh

#### Scenario: A lot back in the queue

- **GIVEN** a session whose job went back to the queue, so no attempt holds it
- **WHEN** its history is read
- **THEN** its continuation is `history`: nothing sent to it is read, and the lot's next session takes it up

#### Scenario: A group lot Match holds, or one that has left

- **GIVEN** a lot group's session waiting for a message, one of whose lots Match holds or has left
- **WHEN** that lot's view of the session is read
- **THEN** its continuation names the lot's standing and a lot still in the session to message instead, or, when no lot can take a message, the action `none`, with any batch step first, until Match clears one

#### Scenario: A message the inbox takes but no turn reads yet

- **GIVEN** an idle session whose lot's identity a Capture edit broke after it ran, or whose claim Match would hold back
- **WHEN** it is read
- **THEN** its continuation is `message` with what it waits for: the message is queued, and no turn reads it until that gate clears

#### Scenario: A queued turn the claim parks

- **GIVEN** a queued lot group whose every lot Match holds, or an idle session the wake sweep queues with no new message
- **WHEN** it is read
- **THEN** its continuation is `queued`, waiting for Match and naming the lot's standing in the first case

#### Scenario: A fresh session refused for another reason

- **GIVEN** an idle session cancelled in an archived batch before the worker settles its row
- **WHEN** it is read
- **THEN** its continuation is `fresh` after Resume archived batch, with the refusal the replacement route gives once the batch is unarchived; the route refuses the archive first

### Requirement: Every surface renders the session's continuation

Every surface that says how a session continues SHALL render only the continuation of its latest read, never working it out from other facts. A send SHALL confirm only that the message is queued. State pills MAY classify the session's state but SHALL NOT contradict the continuation.

#### Scenario: Reads agree

- **GIVEN** a session shown by the Processing read, the Agents list and the history read, pinned or not
- **WHEN** each is read for the same job and attempt
- **THEN** each carries the same continuation

#### Scenario: A build that doesn't read continuations

- **GIVEN** an open tab on a build from before continuations, whose schemas refuse unknown fields
- **WHEN** it reads Processing, the Agents list or a history
- **THEN** each read carries `continuation` as it does for every tab, and the tab can't read it until it is reloaded

#### Scenario: A pill kept as history

- **GIVEN** a session whose continuation is `replaced`, or `history` for an attempt that isn't superseded, or a group lot Match holds
- **WHEN** its header or the lot's pill is shown
- **THEN** it reads Replaced, Ended, or Waiting on Match

#### Scenario: An interrupted session's page

- **GIVEN** an `interrupted` session whose continuation is `message`
- **WHEN** its page, drawer or card is shown
- **THEN** it says to send the session a message to continue it, offers Start a fresh session, and its message box stays open

#### Scenario: A stopped session's page

- **GIVEN** a session whose continuation is `fresh`
- **WHEN** its page is shown
- **THEN** it says what stopped it and to start a fresh session, after any step the continuation lists, and offers Start a fresh session

#### Scenario: Pause or Resume lands after a send

- **GIVEN** a message sent to an interrupted session, confirmed as queued
- **WHEN** a pause lands and then Resume, or Resume and then a pause
- **THEN** the confirmation still says only that it is queued, and the advice above the message box follows the latest read each time

#### Scenario: A pinned session that was replaced

- **GIVEN** a session that Start fresh has replaced, opened from a link pinned to it
- **WHEN** its page or drawer is shown
- **THEN** it renders the pinned attempt's continuation, `replaced`: its header reads Replaced, it offers no Start fresh and no advice to send a message, and its message box is closed

#### Scenario: An answer a stopped session hasn't read

- **GIVEN** an answer the asking session hasn't read
- **WHEN** its job's continuation is `running`, `message` or `queued`, `fresh`, has steps first, names a held or departed lot, or is `replaced` or `history`
- **THEN** the answer's note says, in turn, that the session is reading it, reads it when it resumes, reads it once a fresh session starts (since Start fresh keeps the inbox) or which refusal stops one, reads it once you take those steps and once Match clears the lot or the gate it waits for clears, not while the lot is out, or reads it in the lot's next session; without a continuation, only that it hasn't been read

#### Scenario: A group lot's pill

- **GIVEN** a lot group whose lot Match holds
- **WHEN** the lot's pill is shown from the Processing read and from the session reads
- **THEN** both read Waiting on Match, and the lot's card says to send the message from a lot still in the session

#### Scenario: Every lot of a group held

- **GIVEN** a lot group whose every lot Match holds
- **WHEN** a lot's page or drawer is shown
- **THEN** its message box says only that the session isn't reading this lot's messages, and its advice says no lot can take a message until Match clears one, naming no lot to send from
