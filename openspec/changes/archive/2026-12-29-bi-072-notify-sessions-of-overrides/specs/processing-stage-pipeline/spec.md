## ADDED Requirements

### Requirement: Research relies on lot values by reference

For `/7` work, a Research output SHALL name each of its lot's quantity, packaging, date code and condition it used, with the reference its brief gave for that value. A value's reference SHALL change only when the value changes: not when the same value is published again, and not when the operator confirms the agent's value.

#### Scenario: A description built on the quantity

- **GIVEN** Research's brief gives lot A's quantity as 5000 with reference R1
- **WHEN** Research publishes a description "Reel of 5000" naming the quantity with R1
- **THEN** the output is accepted and relies on that value

#### Scenario: The same value again

- **GIVEN** that output
- **WHEN** Examine publishes lot A's facts again with 5000, and the operator then confirms 5000
- **THEN** the quantity's reference is still R1 and the output stays current

#### Scenario: A count correction, then the same facts

- **GIVEN** that output, and lot A's facts record citing an observation with a visible count of 10
- **WHEN** the operator corrects the count to 12, which makes the facts record stale, and Examine then publishes the facts again with 5000
- **THEN** the quantity's reference is R1 throughout, the output stays current, and Research gets no `value` notice

### Requirement: Publishing checks the values relied on

A `/7` Research output SHALL be refused as stale when a value it names has changed since the reference it cites. It SHALL be refused as correctable when it names `quantity` among its fields without naming a value, names another lot's value, or cites a facts record as a source. No other output, an identity amendment included, SHALL name values.

#### Scenario: Changed between a read and a publish

- **GIVEN** Research read lot A's quantity of 500 with reference R1
- **WHEN** the operator sets the quantity to 480, and Research then publishes naming R1
- **THEN** the output is refused as stale and nothing is stored, and the same output naming the reference its next read gives is accepted

#### Scenario: The quantity without a value

- **GIVEN** a Research session serving lot A
- **WHEN** it publishes an output whose fields include `quantity` and which names no value
- **THEN** it is refused with a correctable result naming the missing values

#### Scenario: Citing the facts record

- **GIVEN** lot A's current facts record F
- **WHEN** Research publishes an output citing F as a source
- **THEN** it is refused with a correctable result naming F, and the same output naming the values it used instead is accepted

#### Scenario: Images names a value

- **GIVEN** an Images session serving lot A
- **WHEN** it publishes an output naming lot A's quantity
- **THEN** it is refused with a correctable result

### Requirement: A changed value stales the outputs that used it

When a lot's quantity, packaging, date code or condition changes, every current `/7` output that named the earlier value SHALL become stale in the same commit, whoever made the change: the operator, an answer, or Examine. Its session SHALL get one `value` notice naming the new value and its reference. The lot SHALL stay in its sessions.

#### Scenario: The operator changes the packaging

- **GIVEN** a Research session serving lot A, with one output naming A's packaging "cut tape" and another naming only A's quantity
- **WHEN** the operator sets A's packaging to a sealed reel
- **THEN** the first output is stale, the second stays current, the session gets one `value` notice naming "reel, sealed" and its reference with the operator as its source, and A stays in its Research and Images groups

#### Scenario: Examine publishes a new quantity

- **GIVEN** a Research output naming lot A's quantity of 500 from Examine's facts
- **WHEN** Examine publishes A's facts with a quantity of 480
- **THEN** the output is stale and its session gets one `value` notice naming 480 and its reference, with Examine as its source

#### Scenario: The operator's value stands

- **GIVEN** the operator set lot A's quantity to 480, and a Research output names 480
- **WHEN** Examine publishes A's facts with a quantity of 500
- **THEN** the output stays current and no `value` notice is sent

#### Scenario: The answer reaches the asker

- **GIVEN** a Research session that asked about lot A's quantity, with an output naming 500
- **WHEN** the operator answers 480
- **THEN** the output is stale, and the session gets the answer and no separate `value` notice

#### Scenario: A same-item mark moves a confirmed quantity

- **GIVEN** a lot whose operator quantity 10 was confirmed from the lead's facts and equals its count, and a Research output naming the quantity
- **WHEN** the operator marks two of its observations as the same item
- **THEN** the operator's quantity follows to 9, the lead gets an `override` (10, 9), and the Research output goes stale with one `value` notice, in that write

#### Scenario: The output also cites the marked observation

- **GIVEN** the same lot, and a Research output naming the quantity that also relies on one of the two observations
- **WHEN** the operator marks them as the same item
- **THEN** its session still gets one `value` notice naming 9, and had the operator's quantity not followed the count, the output would be stale for the observation, with no `value` notice

### Requirement: A corrected count reaches the facts, not the identity

A count or same-item correction to one of a lot's observations SHALL leave the lot's identity and Research's amendments to it current. It SHALL make every other `/7` output resting on the observation stale, one whose match note gave a search key included. It SHALL be told to the lead, and to the lot's Research and Images sessions only where it made their work stale.

#### Scenario: A count correction tells only what it staled

- **GIVEN** a lot with a Research session whose outputs do not cite the lot's observations, and an Images session whose crop cites one
- **WHEN** the operator corrects that observation's visible count
- **THEN** the lead and the Images session are told, naming the quantity, and the Research session is not

#### Scenario: A count corrected under a match note

- **GIVEN** a cleared lot with a Research output that cites its observation and whose match note gave a search key, merged after an amendment that cites the observation too
- **WHEN** the operator corrects that observation's visible count
- **THEN** the output is stale and its session is told, the amendment stays current, and Research and Images may still run

## MODIFIED Requirements

### Requirement: Evidence-based currentness

Each proposal SHALL record the observations, evidence versions, notes and answers it relies on, including the lot's observation set. It SHALL become stale only when one of those changes or is removed, or, for `/7` work, when one of the pins below or a lot value it names changes.

For `/7` work, outputs that establish the identity and outputs that depend on it SHALL record different pins. An `examine-identity/2` proposal and an `examine-facts/1` have no further pins. A `research-identity/1` amendment SHALL also pin the identity revision it was based on when published (the sealed starting revision, the merged revision a later `match` item delivered, or the applied revision a `revision/2` delivered to the amending session), with the sealed starting revision recorded separately, and SHALL stay current when its own merge, a later amendment of the same session, or Match's decision advances the revision; it becomes stale when a change by anyone else advances it. Each merged field SHALL keep its source amendment. While one of a session's amendments for a lot awaits the app, another for that lot SHALL be refused as correctable. A `research/1` or `images/1` proposal SHALL also pin the identity revision and the Match outcome revision (a recorded decision, or a clear verdict) and stage mode it was produced under, which an equivalent repeat search keeps, and becomes stale when any of them changes.

Every `/7` `examine-identity/2` SHALL keep, when published, its lot as it was: each active member with what it reads and its region, and the same for each observation it cites. When a successor pinned to it is claimed, and when Review reads it, the app SHALL check it against Capture: every observation it cites is active and has the readings and region it had, every observation set it cites is at the version cited, and its lot's members and their readings and regions match what it kept. A corrected count or same-item mark SHALL NOT fail the check; a corrected reading or region SHALL. An identity that fails is stale: Review shows it as stale, and a claimed successor does not start from it but waits for a fresh identity, as for any stale pin, while the session that published it is told to publish the lot's identity again. The check is a backstop; each change still makes stale, when it is made, what relied on it.

#### Scenario: Identity changes during a running lot’s turn

- **WHEN** a reading correction invalidates the Examine identity sealed for a running Research or Images lot, and the lot publishes using only an unchanged photo
- **THEN** the app SHALL refuse publication as stale until a fresh identity is available, and a peer whose own identity is current MAY still publish.

#### Scenario: Edit no stale write covers, caught at claim

- **GIVEN** a stable `/7` identity for a lot with Research queued and not started
- **WHEN** an observation of the lot gets a new reading by a path that marks nothing stale, and then Research is claimed
- **THEN** Review shows the identity as stale before the claim, the claim does not start Research, the identity is stale with what was built on it, and the lead session is told to publish the lot's identity again.

#### Scenario: A corrected count leaves the identity

- **GIVEN** a stable `/7` identity for a lot whose Research session is running, citing an observation with a visible count of 10
- **WHEN** the operator corrects that count to 12
- **THEN** the identity stays current, the lot stays in its Research session, the lot's facts relying on the observation are stale, and the lead session is told to publish the lot's facts again

#### Scenario: A moved region stales the identity

- **GIVEN** a stable `/7` identity for a lot whose Research session has run, citing an observation
- **WHEN** the operator moves that observation's region
- **THEN** the identity is stale, and the lead session is told to look at the lot again
- **AND** when the lead publishes the identity again, the lot is released from its Research session and queued again

#### Scenario: Unchanged lot passes the gate

- **GIVEN** a stable `/7` identity for a lot with Research queued and not started
- **WHEN** the operator edits only another lot, and then Research is claimed
- **THEN** Research starts from the identity.

#### Scenario: Evidence removed

- **GIVEN** a current proposal citing an observation
- **WHEN** that observation is moved out of the lot
- **THEN** the proposal is shown as stale, and the owning session is notified to revise it.

#### Scenario: Unrelated edit keeps a proposal current

- **GIVEN** a current identity proposal for lot A
- **WHEN** the operator edits lot B and a note that the proposal does not cite
- **THEN** the proposal for lot A stays current.

#### Scenario: Mode changed by a new decision

- **GIVEN** a Research proposal produced in full mode
- **WHEN** a late match is decided as add stock
- **THEN** the proposal is shown as stale.

### Requirement: Changed facts leave the identity alone

Publishing an `examine-facts/1` SHALL NOT retire or replace the lot's identity, request a Match search, or stop, release or supersede the lot's Research or Images work. A Research session working on the lot SHALL see the lot's current facts in its brief's current view, and SHALL be told when a value it used changes ("A changed value stales the outputs that used it"). Of the corrections to one of the lot's observations, only a change to what it reads or to its region SHALL make the identity stale, and such a change SHALL still release the lot's Research and Images work that has run.

#### Scenario: Quantity corrected while Research runs

- **GIVEN** a lot with a stable identity whose Research session is running
- **WHEN** Examine publishes the lot's facts with a new quantity
- **THEN** the identity stays current, no Match search is requested, the lot stays in its Research session, and that session's current view shows the new quantity.

#### Scenario: The identity is republished

- **GIVEN** the same lot
- **WHEN** Examine publishes a new `examine-identity/2` for it
- **THEN** the earlier identity is retired and Match searches again, as before, and the lot's facts stay current.

#### Scenario: A reading is corrected

- **GIVEN** the same lot, whose identity cites an observation reading "74HC00"
- **WHEN** the operator corrects that reading to "74HCT00"
- **THEN** the identity is stale, and the lead session is told of both readings and to look at the lot again

### Requirement: Revisions carry the change

A revision delivered to a `/7` session SHALL name each change with its previous and new value (a field, a reading, a proposal, a match decision, or a value the operator overrode), who made it (the operator, a session or Match), and the new brief revision. A changed value that outputs relied on SHALL be named with its new value and reference. An answer SHALL be named as an answer change carrying its steps as the operator gave them; a field change SHALL accompany it only where the answer changed Capture.

#### Scenario: Quantity answered in words

- **GIVEN** Research relying on a lot's quantity question asked by Images
- **WHEN** the operator answers its number step in words instead of a number
- **THEN** Research receives the answer with that text as its step's value and no quantity change, since the lot's quantity is unchanged.

#### Scenario: Reading corrected by the operator

- **GIVEN** Research and Images relying on an observation
- **WHEN** the operator corrects its reading
- **THEN** both receive one item naming the observation, the old and new reading and the operator as its source, and their relying proposals are stale.

#### Scenario: An overridden value

- **GIVEN** the lead gave lot A a date code of 2318
- **WHEN** the operator sets it to 2407
- **THEN** the lead receives one item naming lot A's date code, its value 2318, the operator's 2407 and the operator as its source

### Requirement: Non-blocking questions with assumptions

An agent question SHALL name the field or fields it affects and, for each of its steps, the assumption the agent is using. After asking, the agent SHALL keep working. An app-owned Match question SHALL hold the affected lot’s Research and Images until the operator decides. Other lots MAY continue.

- A session question SHALL ask one thing. It has one step, or up to four related steps that are answered together. Each step SHALL have one answer kind: a choice among 2–6 options the agent offers, a number that is a lot's quantity, or text.
- Proposals that rely on an open question SHALL show that dependency and be labelled provisional until the question is answered, except a `/7` lot's facts, which an open quantity question leaves current ("Quantity questions and corrections reach the facts").
- An agent MAY enter waiting-for-input only when no useful work remains without an answer, and SHALL say so in its status line.
- Every open question in a batch SHALL appear once in one Needs you list, ordered by the time it was asked, except that a session's questions marked as blocking approval come before its unmarked ones, showing its answer kind or step count and the agent's assumptions.

#### Scenario: Unclear quantity

- **GIVEN** the Examine lead session cannot tell whether a reel holds 10 or 12 parts
- **WHEN** it asks a one-step number question assuming an estimated 10
- **THEN** the question appears in Needs you as a number question assuming 10, Examine continues on its assumption, and the quantity proposal shows as provisional on 10, except a `/7` lot's facts, which stay current. For a `/7` lot, Research SHALL wait until Match permits it.

#### Scenario: Related steps in one question

- **GIVEN** the lead session is unsure whether two packets are one Part, how many are left in one, and where it goes
- **WHEN** it asks one question with three steps: a choice, a number and a choice, each with its assumption
- **THEN** one question is stored with the three steps and their assumptions, and Needs you shows one row, "3 steps", with the three assumptions.

#### Scenario: Agent asks without an assumption

- **GIVEN** a question submitted without affected fields, or with a step that has no assumption
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error, so the agent cannot block silently.

#### Scenario: Malformed steps

- **GIVEN** a question with five steps, a choice step with one option, or a number step about no live lot
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error naming the affected field or step, and no question is stored.

#### Scenario: A question that holds approval

- **GIVEN** an older question asked on an assumption, and a newer one its session marked as blocking approval
- **WHEN** Needs you lists them
- **THEN** the one that holds approval comes first, and each appears once.

### Requirement: Long revisions point to the brief

When a revision's values would make its item larger than the session inbox holds, the item SHALL still name its source, the new brief revision and which fields, readings and proposals changed, and SHALL leave a correction's readings and an answer's steps to the brief, where the session reads them at that revision. Every other change SHALL keep its values in the item, as the brief doesn't hold a value that was replaced. An override or value notice still too long SHALL be split into parts.

#### Scenario: Answer too long to carry

- **GIVEN** Research and Images relying on a lot's identity
- **WHEN** the operator answers a question about it with text whose values, with the stale proposals, would pass the inbox's bound
- **THEN** each session receives one item that names the answered fields and the stale proposals, the operator and the new brief revision, without the answer's steps, and the session reads the answer from its brief.
