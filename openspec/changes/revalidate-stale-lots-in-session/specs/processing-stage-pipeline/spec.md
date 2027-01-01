## ADDED Requirements

### Requirement: An identity published again unchanged changes nothing

A `/7` Examine identity identical to the lot's current identity, while that identity is current, SHALL NOT be stored: no search is requested, nothing goes stale, no session is told, and the lead is told nothing was stored. An identity with the same content that differs in anything else SHALL be stored and SHALL keep the lot's identity revision; outputs citing the identity it replaced SHALL go stale and their sessions SHALL be asked to decide.

#### Scenario: The lead publishes the same identity

- **GIVEN** a lot whose current identity gives MPN 74HC00 by Texas Instruments at High, and whose Research and Images have published current outputs
- **WHEN** the lead publishes an identical identity for the lot
- **THEN** the tool returns the current identity with `unchanged`, no proposal or search is added, every output stays current and no session is told

#### Scenario: The same MPN at a higher confidence

- **GIVEN** a lot at identity revision 3 whose current identity gives MPN 74HC00 at Low, which BI-071 asks the operator about, and a current Research output citing that identity
- **WHEN** the lead re-reads the lot and publishes the same MPN, manufacturer and aliases with the MPN at High
- **THEN** it is stored and replaces the current one, the lot stays at revision 3 and its outcome stays in force, the MPN is no longer asked, the Research output is stale, and the Research session is told to decide on it with no hold

#### Scenario: Equal content after a reading correction

- **GIVEN** a lot at identity revision 3 whose identity went stale when the operator corrected a reading
- **WHEN** the lead publishes an identity with the same MPN, manufacturer and aliases
- **THEN** it is stored and replaces the stale one, the lot stays at revision 3, and its outcome stays in force

## MODIFIED Requirements

### Requirement: Selective rework from answers and edits

An answer, or an operator correction of a proposal, SHALL be delivered to the session that asked and to every session that relies on the changed field. That includes sessions which started from it but have published nothing yet. When an answer changes the identity, Research and Images SHALL receive it through their inbox rather than being cancelled.

For `/7` Research and Images sessions, which serve lot groups, an identity change SHALL keep the lot in its group, whoever made it: the lot waits until its new identity has settled with Match, the session is told what changed and which of its outputs no longer hold, and its other lots continue. Only a Capture binding that Match's settlement cannot continue SHALL requeue the lot as its own job through Match.

#### Scenario: Corrected part number

- **GIVEN** Research running on candidate 74HC00 under an input earlier than `/7`, and Images finished
- **WHEN** the operator answers the identity question with 74HCT00
- **THEN** both sessions receive the answer, their old proposals are stale at once and replaced when revised, and the quantity proposal stays current.

#### Scenario: Correction and own amendment in one group

- **GIVEN** a `/7` Research session serving lots A and B
- **WHEN** the operator corrects lot A's identity, and the session's own amendment refines lot B's identity
- **THEN** lot A stays in the group, waiting until Match settles its new identity, with the session told; and lot B stays in the group.

#### Scenario: Moved to a draft with other identifiers

- **GIVEN** a `/7` Research session serving lots A and B, A on draft Part X
- **WHEN** the operator moves A to draft Part Y confirming other identifiers, and Match's settlement cannot continue the session's binding
- **THEN** lot A is requeued through Match as its own job with the session told, and lot B stays in the group.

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
- **THEN** the identity is stale, the lot stays in its Research session and waits for its identity, the session is told to stop work on the lot, and the lead session is told to publish the lot's identity again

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

Publishing an `examine-facts/1` SHALL NOT retire or replace the lot's identity, request a Match search, or stop, release or supersede the lot's Research or Images work. A Research session working on the lot SHALL see the lot's current facts in its brief's current view, and SHALL be told when a value it used changes ("A changed value stales the outputs that used it"). Of the corrections to one of the lot's observations, only a change to what it reads or to its region SHALL make the identity stale, and such a change SHALL hold the lot in its Research and Images sessions until its identity is current again, as "A lot stays in its sessions when its identity changes" says. A count or same-item correction SHALL be told to the lot's Research and Images sessions only where it made their work stale.

#### Scenario: Quantity corrected while Research runs

- **GIVEN** a lot with a stable identity whose Research session is running
- **WHEN** Examine publishes the lot's facts with a new quantity
- **THEN** the identity stays current, no Match search is requested, the lot stays in its Research session, and that session's current view shows the new quantity.

#### Scenario: The identity is republished

- **GIVEN** the same lot
- **WHEN** Examine publishes a new `examine-identity/2` for it with a different MPN
- **THEN** the earlier identity is retired and Match searches again, the lot stays in its Research session and waits for the search, and the lot's facts stay current.

#### Scenario: A count correction tells only what it staled

- **GIVEN** a lot with a Research session whose outputs do not cite the lot's observations, and an Images session whose crop cites one
- **WHEN** the operator corrects that observation's visible count
- **THEN** the lead and the Images session are told, naming the quantity, and the Research session is not

#### Scenario: A reading is corrected

- **GIVEN** the same lot, whose identity cites an observation reading "74HC00"
- **WHEN** the operator corrects that reading to "74HCT00"
- **THEN** the identity is stale, the lot stays in its Research and Images sessions, and the lead session is told to publish the lot's identity again
