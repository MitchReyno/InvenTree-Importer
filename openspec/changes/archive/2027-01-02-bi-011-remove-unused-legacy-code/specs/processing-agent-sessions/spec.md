## MODIFIED Requirements

### Requirement: A turn without a free VM connection goes back to the queue

A VM turn whose 45 s wait ends with no free connection for its route while one for that route is busy SHALL go back to the queue: slot and capability released, turn not counted, no diagnostic, turn child still `none`, at the back of the queue. A turn whose route had no connection during the wait SHALL fail with `agent_vm_unavailable`. A turn whose claimed connection closes before its command is sent SHALL fail with `agent_vm_unavailable`.

#### Scenario: All of a provider's connections are busy

- **GIVEN** a relay with turn capacity 1 running one Claude tool turn, and a session limit of 2
- **WHEN** a second Claude tool session claims a slot and its wait ends with no free connection
- **THEN** the second session is `queued` again with its turn count unchanged, holds no slot, has no new failure diagnostic, and later runs once a connection is free

#### Scenario: Another route's session is not held back

- **GIVEN** a session limit of 1, an older Claude session requeued because Claude's connections were busy, and a younger queued Codex session
- **WHEN** the slot is free
- **THEN** the Codex session claims it first

#### Scenario: No relay for the route

- **GIVEN** no Claude relay connected to the coordinator
- **WHEN** a Claude tool turn's wait ends
- **THEN** the session fails with `agent_vm_unavailable`, and its summary and recovery name the agent VM connection rather than the session configuration

#### Scenario: The connection closes before the command is sent

- **GIVEN** a turn that has claimed a guest connection and recorded its command
- **WHEN** the connection closes before the command is sent to the guest
- **THEN** the session fails with `agent_vm_unavailable`, not as an unclassified failure

#### Scenario: Cancelled while waiting

- **GIVEN** a turn waiting for a free connection
- **WHEN** its attempt is cancelled
- **THEN** it settles as cancellation does, sends nothing to any guest and releases its slot

#### Scenario: Supervisor lock lost while waiting

- **GIVEN** a turn waiting for a free connection whose worker has lost its supervisor lock to a replacement
- **WHEN** the wait ends
- **THEN** the requeue's settlement is refused by the fence and changes nothing

### Requirement: Provider credentials never enter raw output

The app SHALL keep text only on these routes: Claude VM subscription, and an API key from the CLI's environment, on the host or in the VM. On the Claude VM route, it SHALL redact the token the turn started with by exact value, and every `sk-ant-` token by pattern. A turn mounts only the token version it started with, which never changes, so a token saved during the turn is covered by the pattern alone. On any other route, including Codex subscription, host subscription and any route it does not recognize, the record SHALL keep only its totals and be marked withheld.

#### Scenario: Supported routes, checked with canaries

- **GIVEN** a fake CLI that prints inert canary credentials on stdout and stderr, run as a Claude VM tool turn with a subscription token, and as a host turn with each provider's API key
- **WHEN** each turn settles and its record is stored, read and downloaded
- **THEN** no canary appears in a worker frame for the VM turn, nor in any stored row, read response or download, and the turns' other text is kept.

#### Scenario: Claude token saved during a turn

- **GIVEN** a Claude VM tool turn during which the operator saves two new `sk-ant-` tokens one after the other, and a CLI that prints both and the token it started with
- **WHEN** the record is finalized, stored and read
- **THEN** none of the three tokens appears in the worker frame, the stored row or the read response.

#### Scenario: Routes without fixed credentials

- **GIVEN** a Codex VM subscription turn whose account file holds an opaque canary token, and a host turn on a subscription route
- **WHEN** each record is finalized, stored and read
- **THEN** each record has no text, keeps its totals and is marked withheld, the canary appears nowhere, and each turn's outcome is unchanged.

### Requirement: VM turns carry their raw output

A VM turn's record SHALL follow its unchanged terminal frame as a separate trailing frame, for finished and failed turns. The outcome SHALL come from the terminal frame alone; each receiver SHALL wait at most 500 ms, and never past the capture cutoff, for the trailing frame, and SHALL drop a late, unreadable, invalid or oversized record, or one with text on a route that keeps none. A record's budgets SHALL keep its serialized size within the 4 MiB frame limit whatever its text. In the scenarios below, a record retained is one that arrived within the wait and that storage accepted. A journal-recovered turn SHALL have no record, nor SHALL a turn whose connection either side closes, or that is lost or cancelled, before the receiver reads its final frame, including a turn the coordinator fails after dispatch.

#### Scenario: A failed VM tool turn

- **GIVEN** a Claude VM tool session whose turn fails because the adapter refuses a frame of a recognized layout that it does not expect at that point
- **WHEN** the coordinator settles it
- **THEN** the turn's failure and its raw output record are both retained, and the record's stdout contains the frame the adapter refused.

#### Scenario: A direct guest turn

- **GIVEN** a VM turn that its tool worker runs to the end and finishes
- **WHEN** the guest relays the worker's outcome and record, and the coordinator settles the turn
- **THEN** its record is retained.

#### Scenario: A record at every limit

- **GIVEN** a Claude VM tool turn whose stdout head, stdout tail and stderr are each filled to their budget with control characters
- **WHEN** the tool worker sends the turn's outcome and record
- **THEN** the record fits the frame and, when it arrives within the receivers' wait, is retained.

#### Scenario: A record that would break the frame

- **GIVEN** a tool worker or guest whose record fails its schema or would exceed the frame limit, and another whose trailing record frame is stalled by the relay until the capture cutoff
- **WHEN** each sends the turn's outcome
- **THEN** each outcome settles from its terminal frame as it would have, and the turn shows no saved output.

#### Scenario: An invalid trailing record

- **GIVEN** a valid terminal frame followed by a trailing record frame whose stdout exceeds its limit, or whose record has an unknown field
- **WHEN** the coordinator reads it
- **THEN** the record is dropped, the outcome and any failure are retained as before, and the turn shows no saved output.

#### Scenario: Mixed versions

- **GIVEN** a guest built before raw output capture with a new coordinator, or a new guest with a coordinator built before it
- **WHEN** one of its turns finishes or fails
- **THEN** the turn settles as before, and the turn shows no saved output.

#### Scenario: Guest and coordinator with different budgets

- **GIVEN** a guest whose record uses the 512 KiB tail, sent to a coordinator that still checks stdout text at 256 KiB of UTF-8, and a guest with the older limit of 256 KiB of UTF-8 stdout text sent to a coordinator with the new budgets
- **WHEN** each turn finishes
- **THEN** the first record is dropped if its stdout passes the older limit and retained otherwise, the second is retained whatever its text, and each turn settles from its terminal frame.

#### Scenario: Cancelled VM turn

- **GIVEN** a VM turn cancelled by the operator, whose connection is closed before the guest's final frame
- **WHEN** the turn settles as cancelled
- **THEN** it has no record.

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
