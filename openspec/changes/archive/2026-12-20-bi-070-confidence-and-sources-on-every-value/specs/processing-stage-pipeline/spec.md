## ADDED Requirements

### Requirement: One current facts record for each lot

For each lot, the latest `examine-facts/1` that is not stale SHALL be the lot's current facts. Publishing one SHALL make the lot's earlier one stale as superseded. It SHALL rely on its lot's observation set and on the sources its values name, and SHALL become stale when any of them changes or is removed. The estimate Review › Records shows SHALL stand only while the facts record that gave it is current; the lot's stored estimate, shown elsewhere, SHALL be kept.

#### Scenario: A corrected date code

- **GIVEN** a lot whose current facts give a date code of 2341 and a quantity of 500
- **WHEN** Examine publishes the lot's facts with a date code of 2407 and the same quantity
- **THEN** 2407 is the lot's current date code, the quantity is still 500, and the earlier record is stale as superseded.

#### Scenario: Quantity no longer determined

- **GIVEN** a lot whose estimate of 500 came from its facts
- **WHEN** Examine publishes the lot's facts saying the quantity could not be determined
- **THEN** Review › Records shows the lot's estimate as withdrawn and the quantity as not determined.

#### Scenario: The lot is regrouped

- **GIVEN** a lot with current facts
- **WHEN** an observation is moved out of the lot
- **THEN** the facts are stale, and the lead session is told to examine the lot again.

### Requirement: Facts and identities do not rely on each other

An `examine-facts/1` SHALL NOT rely on a proposal, and an `examine-identity/2` SHALL NOT rely on a facts record. The server SHALL refuse either. A facts record whose reliance is not current when it is published SHALL be refused as stale: it SHALL NOT be stored, supersede the earlier record or change the lot's estimate.

#### Scenario: An identity resting on the facts

- **GIVEN** a lead session that has published a lot's facts
- **WHEN** it publishes the lot's identity naming that record among its relied-on sources
- **THEN** the identity is refused with a correctable validation result naming the source.

#### Scenario: Facts published after a regroup

- **GIVEN** a lot whose facts give a quantity of 500, and whose observation set the operator has changed since the lead last read it
- **WHEN** the lead publishes the lot's facts with a quantity of 400, citing the observation set it read
- **THEN** the publish is refused as stale, no record with 400 is stored, and the session is told to read its brief again.

### Requirement: Quantity questions and corrections reach the facts

An `examine-facts/1` SHALL rely on the quantity field and an `examine-identity/2` SHALL NOT. An open question about a lot's quantity SHALL make the lot's facts provisional, and its answer, or the operator's correction of the quantity, SHALL make them stale. None of these SHALL change the identity's currentness.

#### Scenario: The operator corrects the quantity

- **GIVEN** a lot with a current identity and current facts giving a quantity of 500
- **WHEN** the operator sets the lot's quantity to 480
- **THEN** the facts are stale, the identity stays current, and no Match search is requested.

#### Scenario: A question about the quantity

- **GIVEN** the same lot, and an open question from the lead about its quantity
- **WHEN** the operator answers it
- **THEN** the facts were provisional while it was open and are stale once it is answered, and the identity stayed current throughout.

### Requirement: Changed facts leave the identity alone

Publishing an `examine-facts/1` SHALL NOT retire or replace the lot's identity, request a Match search, or stop, release or supersede the lot's Research or Images work. A Research session working on the lot SHALL see the lot's current facts in its brief's current view. An edit to one of the lot's observations SHALL still make the identity stale, as before.

#### Scenario: Quantity corrected while Research runs

- **GIVEN** a lot with a stable identity whose Research session is running
- **WHEN** Examine publishes the lot's facts with a new quantity
- **THEN** the identity stays current, no Match search is requested, the lot stays in its Research session, and that session's current view shows the new quantity.

#### Scenario: The identity is republished

- **GIVEN** the same lot
- **WHEN** Examine publishes a new `examine-identity/2` for it
- **THEN** the earlier identity is retired and Match searches again, as before, and the lot's facts stay current.

## MODIFIED Requirements

### Requirement: Examine stage and parallel successors

For `native-agent/2` work under the earlier session profiles, the stage order SHALL be a batch-level Examine lead session (see processing-lot-forming), then per-lot Research and Images in parallel, then per-lot Inventory. For each lot, Examine SHALL propose the markings with citations to its observations, an identity with ranked candidates, and an optional quantity estimate with its basis. Inventory SHALL wait for the lot's current Research and Images proposals.

A batch SHALL follow its Examine lead's sealed input version, or the configuration when it has no lead, at every queueing entry point, including Start and replacement. For work whose effective pipeline version is `bench-intake-input/7` (`shared-vm-agent/4` and `synthetic-session/1`), the stage order SHALL be the Examine lead session, then the app's Match step for each lot (see processing-match), then per-lot Research and Images in the modes Match sets; a lot with Examine evidence and no strong key runs identify-mode Research before Match's key search, and an operator-added lot without one goes to an app question. No Inventory agent session SHALL be queued. Examine SHALL publish what Match searches with (the markings verbatim, the ranked candidates, the maker, a visible NSN and its match notes) as one `examine-identity/2` proposal per lot, and its other findings (the quantity estimate, packaging, date code, condition and NOS signals) as one `examine-facts/1` for the lot.

#### Scenario: No Inventory session

- **GIVEN** a lot whose Research and Images outputs are current in a batch whose lead input is `/7`
- **WHEN** processing continues
- **THEN** no Inventory session is queued, and the lot's target comes from its Match decision.

#### Scenario: Legacy batch display

- **GIVEN** a request that names a `reading` or `identifying` job, stage or step
- **WHEN** it reaches the API or the Processing route
- **THEN** the API refuses the stage name, and Processing shows no Reading or Identifying step. Only the Examine pipeline exists.

### Requirement: Evidence-based currentness

Each proposal SHALL record the observations, evidence versions, notes and answers it relies on, including the lot's observation set. It SHALL become stale only when one of those changes or is removed, or, for `/7` work, when one of the pins below changes.

For `/7` work, outputs that establish the identity and outputs that depend on it SHALL record different pins. An `examine-identity/2` proposal and an `examine-facts/1` have no further pins. A `research-identity/1` amendment SHALL also pin the identity revision it was based on when published (the sealed starting revision, the merged revision a later `match` item delivered, or the applied revision a `revision/2` delivered to the amending session), with the sealed starting revision recorded separately, and SHALL stay current when its own merge, a later amendment of the same session, or Match's decision advances the revision; it becomes stale when a change by anyone else advances it. Each merged field SHALL keep its source amendment. While one of a session's amendments for a lot awaits the app, another for that lot SHALL be refused as correctable. A `research/1` or `images/1` proposal SHALL also pin the identity revision and the Match outcome revision (a recorded decision, or a clear verdict) and stage mode it was produced under, which an equivalent repeat search keeps, and becomes stale when any of them changes.

Every `/7` `examine-identity/2` SHALL keep, when published, its lot as it was: each active member's revision and same-item mark. When a successor pinned to it is claimed, and when Review reads it, the app SHALL check it against Capture: every observation it cites is active and at the revision cited, every observation set it cites is at the version cited, and its lot's members, their revisions and their same-item marks match what it kept. An identity that fails is stale: Review shows it as stale, and a claimed successor does not start from it but waits for a fresh identity, as for any stale pin, while the session that published it is told to publish the lot's identity again. The check is a backstop; each change still makes stale, when it is made, what relied on it.

#### Scenario: Identity changes during a running lot’s turn

- **WHEN** a count correction invalidates the Examine identity sealed for a running Research or Images lot, and the lot publishes using only an unchanged photo
- **THEN** the app SHALL refuse publication as stale until a fresh identity is available, and a peer whose own identity is current MAY still publish.

#### Scenario: Edit no stale write covers, caught at claim

- **GIVEN** a stable `/7` identity for a lot with Research queued and not started
- **WHEN** an observation of the lot gets a new visible count by a path that marks nothing stale, and then Research is claimed
- **THEN** Review shows the identity as stale before the claim, the claim does not start Research, the identity is stale with what was built on it, and the lead session is told to publish the lot's identity again.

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
