# Capability delta

## MODIFIED Requirements

### Requirement: Resume idle sessions for pending input

When a waiting, paused or finished session has a pending inbox item, the system SHALL schedule a resume of that session's provider conversation with the queued items, within the concurrency limit.

For `/7` work, an item for a lot that Match holds SHALL NOT wake the session on its own. A current `match` item that ends the wait SHALL wake it and make the lot's earlier contiguous items deliverable in order ahead of it; the lot's stage work stays held until that `match` item is acknowledged.

#### Scenario: Chat with a finished session

- **GIVEN** a finished session that can run on the actor's current profile, with no Match hold applying to it
- **WHEN** the operator sends a chat message
- **THEN** the message is queued, the session's provider conversation is resumed with it, and the agent's reply appears in that session's chat.

#### Scenario: Resume fails

- **GIVEN** a queued inbox item for a finished session whose provider conversation cannot be resumed (for example, a missing transcript or a sign-in failure)
- **WHEN** the resume is attempted
- **THEN** the item stays pending, the session shows a typed waiting-for-login or resume-unavailable state, and the operator can start a fresh session that receives the pending items.

#### Scenario: Chat for a held lot

- **GIVEN** a parked `/7` Research session whose only lot waits on its match question
- **WHEN** the operator sends it a chat message, and later answers the match question
- **THEN** the chat alone doesn't resume the session, and the decision's `match` item resumes it with the chat delivered first.

#### Scenario: Session drawer chat while every group member is held

- **GIVEN** a parked group whose lots all wait on Match
- **WHEN** the operator sends a message from the session drawer
- **THEN** the message stays queued without taking a slot. When a Match decision lets a member run, the session resumes and receives the message.

#### Scenario: The last runnable lot is held during a turn

- **GIVEN** a running group with unread drawer chat when Match holds its last runnable lot
- **WHEN** the turn receives a later hold or departure notice through live steering or `read_inbox`
- **THEN** accepting the notice acknowledges the control independently. The drawer chat stays queued until a member can run. A lost read response redelivers the notice, and a control alone leaves a parked group asleep.

#### Scenario: Chat during the cutover drain

- **GIVEN** a finished lead session on the actor's current profile, on a server that has just started
- **WHEN** the operator sends it a chat message, or new evidence arrives
- **THEN** the session is resumed with the item as in "Chat with a finished session". No start setting holds the item pending, because no drain fence exists.

#### Scenario: Chat after the switch to `/4`

- **GIVEN** an actor that serves `shared-vm-agent/4`, with a finished `/4` lead
- **WHEN** a chat message or new evidence arrives for it
- **THEN** the lead resumes under `/4`. The actor holds no `shared-vm-agent/3` session, and none can be queued.

### Requirement: Web settings sealed per attempt

Each attempt queued for a profile that gives sessions web access SHALL seal "Allow public web pages" and "Prefer manufacturer datasheets" as read from the saved agent settings, with the settings revision it read. Later saves SHALL NOT change a queued or running attempt. Attempts for other profiles SHALL seal both as off, so every session attempt seals both fields.

#### Scenario: Save while queued

- **GIVEN** an attempt queued with public web pages on
- **WHEN** the operator turns the setting off before the attempt gets a slot
- **THEN** the attempt still runs with public web access, and only attempts queued after the save run without it

#### Scenario: Attempt from before the change

- **GIVEN** a sealed session input with no web fields
- **WHEN** it is read or validated
- **THEN** it is refused as an invalid input. No input is read as having both settings off by default.

### Requirement: Answered questions report their answer and delivery

Within the budget of "Answer summaries fit the snapshot", the Processing read SHALL return, with each answered question, when it was answered, a bounded summary of each step's answer, the answer's capture effects and, for a session question, whether the session has acknowledged the answer in its inbox and when. A read time SHALL come from the acknowledgement that first reached the answer; one acknowledged before read times were kept SHALL be read with no time.

#### Scenario: Waiting, then read

- **GIVEN** an answered `/2` question whose answer is above the session's acknowledgement cursor, in a snapshot whose answers all fit in full
- **WHEN** Processing is read, and read again after the session's read_inbox acknowledges past the answer
- **THEN** the first read gives the answer waiting with no read time, and the second gives it read at that acknowledgement's time.

#### Scenario: Earlier runner question

- **GIVEN** any answered question of a batch, in a snapshot whose answers all fit in full
- **WHEN** Processing is read
- **THEN** it is a session question and carries its inbox delivery. No answered question is reported without one, because no profile asks questions outside a session.

### Requirement: Sessions run at the sealed effort

A provider session's attempt SHALL seal its step's effort with its model: the step's own pair, or the provider's default pair when the step uses the provider's default model. With an effort, a Claude turn SHALL pass `--effort <level>` and a Codex turn SHALL send it as `effort` on each `turn/start`. With none, nothing SHALL be sent. A later save SHALL NOT change a sealed attempt. Inputs that seal no selection SHALL carry no effort.

#### Scenario: Claude at High

- **GIVEN** Examine set to Claude Opus 5.5 at High
- **WHEN** an Examine session starts or resumes
- **THEN** the Claude CLI runs with `--model claude-opus-5-5 --effort high`.

#### Scenario: Codex at Default

- **GIVEN** Research set to Codex GPT-6.2-Sol with Effort Default
- **WHEN** its turns start
- **THEN** no `turn/start` carries an `effort` field.

#### Scenario: A step on Default

- **GIVEN** Images on Default and the Codex card's default model and effort set to GPT-6.2-Sol at Medium, with Codex the default provider
- **WHEN** an Images attempt is sealed
- **THEN** its sealed selection is Codex GPT-6.2-Sol at Medium.

#### Scenario: No selection sealed

- **GIVEN** a `synthetic-session/1` attempt, whose input seals no provider selection
- **WHEN** it is sealed and runs
- **THEN** it carries and sends no effort.

#### Scenario: Unaccepted effort is still sent

- **GIVEN** an effort saved that the model's current list doesn't accept
- **WHEN** a session runs
- **THEN** the saved effort is sent as saved, and the provider's answer, accepting or refusing it, is the session's outcome.

#### Scenario: One-turn runner

- **GIVEN** any provider profile the server accepts
- **WHEN** an attempt is sealed for it
- **THEN** the attempt is a session attempt whose input seals the saved effort, or none where none is saved. No input version without an effort field is sealed.

### Requirement: Startup confirms held capacity before releasing it

After taking the per-actor supervisor lock, a starting agent worker SHALL check each held slot. It SHALL release a slot only once confirmed: its turn started nothing outside the worker, or the VM guest confirms removal for the turn's exact command. A released slot's session SHALL then become interrupted through the existing startup recovery. The worker SHALL NOT stop or kill a process to do this.

#### Scenario: VM turn confirmed gone

- **GIVEN** a held slot whose turn dispatched a VM tool command, and a guest whose removal receipt matches that command
- **WHEN** the session worker starts
- **THEN** the slot is released, the session becomes `interrupted`, and the worker serves queued work. The turn keeps its first diagnostic: `agent_reap_pending` when the stopped worker recorded its unconfirmed reap, otherwise `agent_worker_interrupted`

#### Scenario: Turn started nothing outside its worker

- **GIVEN** a held slot whose turn was claimed but started no host process and dispatched no VM command
- **WHEN** a worker starts
- **THEN** the slot is released and the session becomes `interrupted`

### Requirement: Unconfirmed held capacity keeps refusing

When a held slot cannot be confirmed, because its turn's child is unrecorded or a host process, the VM is unreachable or the guest gives no proof, the worker SHALL keep that capacity held and refuse to start with `agent_reap_confirmation_required`. It SHALL log each refused attempt with a fixed reason.

#### Scenario: VM turn not confirmed

- **GIVEN** a held slot whose turn dispatched a VM command, and a guest that is unreachable or has no matching removal receipt within the check's bound
- **WHEN** the session worker starts
- **THEN** the slot stays held, the session keeps its state, the worker exits with `agent_reap_confirmation_required`, and the log names the attempt and the reason

#### Scenario: Unverifiable holder

- **GIVEN** a held slot whose turn started a host process, or a held slot claimed before turns were recorded
- **WHEN** a worker starts
- **THEN** that capacity stays held and the worker refuses with `agent_reap_confirmation_required`, naming the attempt and why it couldn't be confirmed, while any other slot it did confirm is released

#### Scenario: Held by another target or context

- **GIVEN** a held slot whose attempt belongs to another target or context of the same actor
- **WHEN** a worker starts
- **THEN** it keeps that slot for a worker of that scope, which can interrupt its session

#### Scenario: Lock lost during the check

- **GIVEN** a starting worker checking held slots
- **WHEN** its supervisor lock's connection ends before a release
- **THEN** no slot is released and the worker stops

#### Scenario: Another worker holds the actor

- **GIVEN** a running worker holds the actor's supervisor lock
- **WHEN** a second worker starts
- **THEN** it refuses with `agent_supervisor_already_running` and checks or releases nothing

### Requirement: Held capacity writes need the supervisor lock

Before it writes, in the same transaction, a slot claim, a turn child record or the startup interruption of a running session SHALL check that its worker's own supervisor connection holds the actor's supervisor lock, and a turn's settlement SHALL check that no other worker holds it. A write that fails its check SHALL be refused with `agent_supervisor_lock_lost`, changing nothing. Claims SHALL stay serialized per actor.

#### Scenario: Claim after the lock is lost

- **GIVEN** a worker whose supervisor connection has ended, and a replacement worker that has taken the lock and checked held capacity
- **WHEN** the old worker tries to claim a slot for a queued session
- **THEN** the claim is refused with `agent_supervisor_lock_lost`, no slot is held, the session stays queued and no driver runs

#### Scenario: Turn child recorded during the replacement's check

- **GIVEN** a worker holding a slot whose turn recorded nothing outside the worker, and a replacement worker checking held capacity after the first worker lost its lock
- **WHEN** the old worker records a VM command for that turn while the check runs
- **THEN** the record is refused with `agent_supervisor_lock_lost`, the slot keeps its `none` record, and the replacement releases the slot, interrupts the session and starts

#### Scenario: Lane claim after the lock is lost

- **GIVEN** a session worker whose supervisor connection has ended, and a replacement that has taken the lock
- **WHEN** the old worker claims queued work
- **THEN** the only claim it can make is a slot claim, refused as in "Claim after the lock is lost". No worker claims the Processing lane for an attempt.

#### Scenario: Settlement after another worker took the lock

- **GIVEN** a worker whose supervisor connection has ended, and a replacement worker that holds the lock
- **WHEN** the old worker settles a turn
- **THEN** the settlement is refused and changes nothing, and is retried within a 20 s bound; while the replacement still holds the lock the slot keeps its record for a start to check

#### Scenario: Settlement after a replacement refused to start

- **GIVEN** a worker whose supervisor connection has ended, whose settlement was refused while a replacement held the lock
- **WHEN** the replacement refuses to start and releases the lock within the retry bound
- **THEN** the retried settlement commits and releases the slot

#### Scenario: Startup interruption after the lock is lost

- **GIVEN** a worker whose supervisor connection ends while it interrupts sessions left running, and a replacement that took the lock
- **WHEN** the old worker interrupts its next session
- **THEN** the interruption is refused with `agent_supervisor_lock_lost` and the session keeps the state the replacement gave it

#### Scenario: Settlement while no worker holds the lock

- **GIVEN** a worker whose supervisor connection has ended, and no worker holding the lock
- **WHEN** its turn ends with its child confirmed gone and it settles the turn
- **THEN** the settlement commits as before and releases the slot, and a worker that takes the lock afterwards sees it settled

#### Scenario: Writes of the lock holder

- **GIVEN** a worker that holds the actor's supervisor lock
- **WHEN** it claims slots, records turn children and settles turns
- **THEN** each write commits as before, and concurrent turns' writes do not wait for each other beyond the existing per-actor claim serialization

## ADDED Requirements

### Requirement: VM web tool sessions run under the stage profile

VM tool sessions with the web tool surface SHALL run under `shared-vm-agent/4`, the `/7` stage profile, with its own fixed instructions, instruction digest and tool profile version. No attempt SHALL be sealed or run under `shared-vm-agent/2` or `shared-vm-agent/3`, and the server SHALL refuse either as its configured profile.

#### Scenario: Retired VM profile configured

- **GIVEN** `INTAKE_PROCESSING_PROFILE` set to `shared-vm-agent/3`, or to `shared-vm-agent/2` as today
- **WHEN** the web process or the session worker starts
- **THEN** it refuses the profile as unsupported and serves no request and claims no work.

#### Scenario: Web access under the stage profile

- **GIVEN** a new `/7` Research session on `shared-vm-agent/4` with public web pages allowed
- **WHEN** it runs
- **THEN** the new session has the web tool surface under `/4`.

## REMOVED Requirements

### Requirement: Web tools run under a new VM profile version

**Reason**: It described introducing `shared-vm-agent/3` and retiring `shared-vm-agent/2`. Both profiles are removed, with the cutover drain between `/3` and `/4`.

**Migration**: Use `shared-vm-agent/4`, as "VM web tool sessions run under the stage profile" requires. Retained `/2` and `/3` attempts are test data and are removed with their batches.
