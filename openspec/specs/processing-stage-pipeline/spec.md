# processing-stage-pipeline Specification

## Purpose

New native work starts with one Examine lead session for the batch, which finds observations, groups them into lots and identifies each lot. Research and Images then run in parallel for each lot. Questions never stop progress: agents continue on recorded assumptions, answers redo only what they affect, and running agents pick up new observations.

## Requirements

### Requirement: Examine stage and parallel successors

Every profile a server can be configured with (`native-agent/3`, `shared-vm-agent/4` and `synthetic-session/1`, which runs only on the host) SHALL seal `bench-intake-input/7`. The stage order SHALL be the Examine lead session, then the app's Match step for each lot (see processing-match), then per-lot Research and Images in the modes Match sets; a lot with Examine evidence and no strong key runs identify-mode Research before Match's key search, and an operator-added lot without one goes to an app question. No Inventory agent session SHALL be queued. Examine SHALL publish what Match searches with (the markings verbatim, the ranked candidates, the maker, a visible NSN and its match notes) as one `examine-identity/2` proposal per lot, and its other findings (the quantity estimate, packaging, date code, condition and NOS signals) as one `examine-facts/1` for the lot.

#### Scenario: No Inventory session

- **GIVEN** a lot whose Research and Images outputs are current
- **WHEN** processing continues
- **THEN** no Inventory session is queued, and the lot's target comes from its Match decision.

#### Scenario: Legacy batch display

- **GIVEN** a request that names a `reading` or `identifying` job, stage or step
- **WHEN** it reaches the API or the Processing route
- **THEN** the API refuses the stage name, and Processing shows no Reading or Identifying step. Only the Examine pipeline exists.

#### Scenario: Every configuration starts the stage pipeline

- **GIVEN** a new batch with no Examine lead, under each of `native-agent/3`, `shared-vm-agent/4` and `synthetic-session/1`
- **WHEN** the Examine trigger creates the lead and Start queues the lot stages
- **THEN** every input sealed is `bench-intake-input/7`, and no Inventory job is queued

### Requirement: Successors start on a stable identity

Research and Images for a lot SHALL each start as soon as that lot's identity is stable: Examine has published a current identity proposal for it, and the lot's observations have not changed since. For a `/7` lot without evidence for Examine, the operator's confirmed identifiers, kept as a revisioned identity, take the place of Examine's proposal. They SHALL NOT wait for each other or for Examine to finish. They SHALL NOT wait for other lots, except that a `/7` lot waits to be sealed into its lot group as the `processing-agent-sessions` requirement "Lot groups are sealed when a session can start and the queue is still" says: until a session queued now could take a concurrency slot, and until the stage's queue in the batch has been still for the quiet period or can fill a group.

For `/7` work, every lot SHALL also start them only when Match allows them: Match has either found no match or recorded an operator's decision that runs the stage. Only identify mode is exempt from this gate: a lot with Examine evidence and no strong search key SHALL start Research in identify mode before any key search, once Match's import reference lookup has completed without a hit, while Images waits for Match.

Before the first lead on a fresh `/7` batch, Start SHALL wait while any present ready original is awaiting Examine, including during its quiet period. This applies to the whole Start request even if the original is unassigned and Match already allows work on an operator-entered lot.

#### Scenario: Operator lot and an unassigned photo before the lead

- **GIVEN** Match allows Research on an operator-entered lot and a ready original awaits Examine elsewhere in the batch
- **WHEN** Start requests Research before the lead exists, during or after the quiet period
- **THEN** Start queues no work and the original remains available to Examine.

#### Scenario: Photos arrive after evidence-free Match

- **GIVEN** a fresh batch contains only operator-entered lots
- **WHEN** Start requests a stage
- **THEN** their confirmed identifiers supply the identity and Match decides which stages can start. If photos later create an Examine lead, creating that lead preserves the existing Match decisions.

#### Scenario: Parallel start

- **GIVEN** an Examine lead session that has published an identity for one lot and is still grouping other observations
- **WHEN** concurrency slots are free
- **THEN** Research and Images sessions for that lot start, and both appear as running at the same time as the lead session when slots allow. Under the new profiles this needs either Match's settled no-match verdict for the identity's strong key, or a recorded decision that runs both stages, which after an unresolved identification needs no strong key.

#### Scenario: Weak-key lot held until its decision

- **GIVEN** a `/7` lot whose identification was unresolved, with its question open
- **WHEN** the operator answers new Part
- **THEN** Research in full mode and Images start only then, though the lot still has no strong key.

#### Scenario: Lot regrouped before successors start

- **GIVEN** a lot whose identity was published, whose Match found no match and whose Research is queued but not yet started
- **WHEN** the lead session moves one of its observations to another lot
- **THEN** the identity is no longer stable, Research does not start from it, and it starts once Examine republishes an identity for the regrouped lot and Match allows it again.

#### Scenario: Regrouped `/7` lot with a candidate

- **GIVEN** a `/7` lot whose Research is queued but not yet started
- **WHEN** the lead regroups it, and Examine's republished identity has a strong key that finds a candidate
- **THEN** Research and Images stay held through the new search and while the match question is open.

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

### Requirement: Selective rework from answers and edits

An answer, or an operator correction of a proposal, SHALL be delivered to the session that asked and to every session that relies on the changed field. That includes sessions which started from it but have published nothing yet. When an answer changes the identity, Research and Images SHALL receive it through their inbox rather than being cancelled.

For `/7` Research and Images sessions, which serve lot groups, an identity change SHALL keep the lot in its group, whoever made it: the lot waits until its new identity has settled with Match, the session is told what changed and which of its outputs no longer hold, and its other lots continue. Only a Capture binding that Match's settlement cannot continue SHALL requeue the lot as its own job through Match.

#### Scenario: Corrected part number

- **GIVEN** Research running on candidate 74HC00, and Images finished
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

### Requirement: Superseded values invalidate relying proposals immediately

When an answer or correction supersedes a value, proposals relying on the old value SHALL become stale in the same commit, so no later step or approval preparation consumes them. Proposals that do not rely on it SHALL stay current.

#### Scenario: Correction before the first downstream output

- **GIVEN** Research started from identity 74HC00 and has published nothing
- **WHEN** the operator corrects the identity to 74HCT00
- **THEN** Research receives the correction, and only Research and Images proposals for 74HCT00 count as current for the lot.

### Requirement: Evidence-based currentness

Each proposal SHALL record the observations, evidence versions, notes and answers it relies on, including the lot's observation set. It SHALL become stale only when one of those changes or is removed, or, for `/7` work, when one of the pins below or a lot value it names changes.

For `/7` work, outputs that establish the identity and outputs that depend on it SHALL record different pins. An `examine-identity/2` proposal and an `examine-facts/1` have no further pins. A `research-identity/1` amendment SHALL also pin the identity revision it was based on when published (the sealed starting revision, the merged revision a later `match` item delivered, or the applied revision a `revision/2` delivered to the amending session), with the sealed starting revision recorded separately, and SHALL stay current when its own merge, a later amendment of the same session, or Match's decision advances the revision; it becomes stale when a change by anyone else advances it. Each merged field SHALL keep its source amendment. While one of a session's amendments for a lot awaits the app, another for that lot SHALL be refused as correctable. A `research/1` or `images/1` proposal SHALL also pin its lot's Capture binding, the identity revision and the Match outcome revision (a recorded decision, or a clear verdict) and stage mode it was produced under, which an equivalent repeat search keeps, and becomes stale when any of them changes.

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

### Requirement: Lot sessions pick up observation changes

New evidence SHALL go first to the Examine lead session. When an observation is added to or removed from a lot, that lot's running or resumable Research and Images sessions SHALL receive a notice and be able to fetch the observation's crop within the session's media limits. A finished session SHALL be resumed to consider it. For `/7` work, the notice SHALL follow the lot's Match waits and group membership: a held lot's notice stays pending without waking the session, and a released lot's notice moves with it.

#### Scenario: Photo added mid-run

- **GIVEN** a running Research session for a lot
- **WHEN** the lead session adds an observation from a new close-up photo to that lot
- **THEN** the Research session receives a notice, fetches the observation's crop, and its next proposals may cite it, without restarting from scratch.

#### Scenario: Notice for a held `/7` lot

- **GIVEN** a finished `/7` Images session whose lot is held on a late candidate
- **WHEN** an observation is added to that lot
- **THEN** the notice stays pending without resuming the session, and is delivered when the lot's mode arrives.

### Requirement: Unsupported catalogue values are retained

A catalogue value that cannot enter a Part spec as is, such as a new category, a new parameter template, a parameter without an observed category mapping, a new manufacturer or supplier company, or a supplier price, SHALL be retained in the proposal as unsupported with the agent's reason. It SHALL NOT be dropped, and SHALL NOT enter a Part spec.

A description SHALL be applicable when the Part spec supports one, and unsupported otherwise.

#### Scenario: New sub-category proposed

- **GIVEN** Research finds no existing category that fits a lot's Part
- **WHEN** it publishes its proposal
- **THEN** the proposal records a new-category value with its reason and sources, marked unsupported, alongside the nearest existing categories it considered.

### Requirement: Evidence removal and restore notices

When a file is removed, proposals that rely on it SHALL become stale with the reason `evidence_removed`: those citing one of its versions, those citing an observation on one of its versions, and those citing its evidence notes. Proposals that depend on a stale proposal SHALL go stale too, as with other removals. Its notes SHALL leave new inputs. The Examine lead session SHALL receive a batch notice, and the affected lots' running or resumable Research and Images sessions SHALL receive a notice keyed by the removal revision, so a later removal after a restore is delivered again. A restore SHALL append its own evidence notice to the Examine lead, keyed by the restore revision, because the existing trigger skips versions the lead has already seen. The Examine trigger and agent evidence reads SHALL skip removed versions. Publishing a proposal SHALL be refused when it cites a removed version, an observation on one, or an evidence note of a removed item, even if it was delivered before the removal.

#### Scenario: Remove, restore, remove

- **GIVEN** a photo cited by a lot's Research proposal
- **WHEN** the photo is removed, restored and removed again
- **THEN** the proposal is stale after the first removal and stays stale, the Research session receives a notice for each removal, and the lead receives the restored photo as new evidence

#### Scenario: Removed before Examine read it

- **GIVEN** a photo the Examine lead has not read yet
- **WHEN** it is removed
- **THEN** Examine is not woken for it and agent tools can't read it

#### Scenario: Can't cite a removed photo

- **GIVEN** a Research session that was delivered a photo before it was removed
- **WHEN** it publishes a proposal citing the photo, an observation on it or its evidence note
- **THEN** the publication is refused with `media_evidence_removed`

#### Scenario: Stale through an observation

- **GIVEN** an identity proposal citing an observation on a photo, not the photo itself
- **WHEN** the photo is removed
- **THEN** the proposal becomes stale with `evidence_removed`

#### Scenario: Downstream proposal goes stale

- **GIVEN** a proposal built on a Research proposal that cites a photo
- **WHEN** the photo is removed
- **THEN** both proposals become stale

### Requirement: Identify first when nothing can be searched

For `/7` work, a lot with Examine evidence whose identity has no strong search key SHALL start Research in identify mode once Match's import reference lookup has completed without a hit. Research SHALL resolve the canonical MPN, the manufacturer and every alias it can source (house numbers, packaging codes, cross-references, alternate markings), publish them as a `research-identity/1` amendment, and pause until Match has searched with them.

#### Scenario: House-numbered reel

- **GIVEN** a reel whose label carries only the distributor's number TK-1N4148
- **WHEN** Examine publishes its identity and the import reference lookup completes without a hit
- **THEN** Research starts in identify mode, Images waits, and when Research amends the identity with MPN 1N4148W-7-F and the alias TK-1N4148, Match searches with both.

### Requirement: Identify then continue

When Match's search after an identify-mode amendment settles with no candidates, the same Research session SHALL continue that lot in full mode and Images SHALL be queued, with no operator answer, unless an identity field still holds stages; the lot SHALL then wait until the field is settled.

#### Scenario: Clean search after identification

- **GIVEN** a reel identified in identify mode as 1N4148W-7-F
- **WHEN** pass 2 settles with no candidates
- **THEN** the same Research session receives full mode for the lot and Images is queued, without a question.

#### Scenario: The MPN is still doubtful

- **GIVEN** a reel identified in identify mode as 1N4148W-7-F, whose manufacturer Examine gave at Low and the amendment left unchanged, while Low values hold
- **WHEN** pass 2 settles with no candidates
- **THEN** full-mode Research and Images wait until the operator confirms the identity.

### Requirement: Unresolved identification

When identify mode cannot establish a strong key, Research SHALL publish its `research-identity/1` amendment marked unresolved, with what it tried. Match SHALL then ask the operator, offering new Part (Research and Images in full mode on what is known), already imported, or something else, and Images SHALL wait for that answer.

#### Scenario: Nothing found

- **GIVEN** a reel with only an unknown house number
- **WHEN** identify-mode Research finds no MPN or other strong key
- **THEN** it publishes an unresolved amendment, Match asks the operator, and Images starts only after the answer.

### Requirement: Amendments don't change a shared draft Part

While a lot's draft Part is shared with other lots, an amendment's Part values SHALL stay proposals for that lot. On confirmation the operator SHALL either apply them to the shared Part, which advances every sharing lot's identity revision, or relink the lot to its own draft.

#### Scenario: Amendment to one of two lots

- **GIVEN** lots A and B sharing a draft Part
- **WHEN** Research's amendment for A adds a more specific MPN
- **THEN** B's executable Part and Match outcome are unchanged until the operator confirms the value for the shared Part or gives A its own draft.

### Requirement: Identity amendments update the lot

For `/7` work, a lot SHALL have one current identity: Examine's base merged with Research's amendments, each field keeping its stage, proposal and source. An amendment MAY add identifiers and aliases and refine fields, which update an agent-made, unedited lot's proposed label and fill its unshared draft Part by their outcome ("Agent values fill records by their outcome"). It SHALL NOT silently replace Examine's identity or change an operator's value. Successors SHALL pin the merged identity's revision.

#### Scenario: Refined identifiers

- **GIVEN** an agent-made lot labelled "Reel TK-1N4148" that the operator hasn't edited
- **WHEN** Research's amendment adds MPN 1N4148W-7-F and manufacturer Diodes Inc.
- **THEN** the lot's proposed label becomes "1N4148W-7-F diodes (TK-1N4148)", Review shows each field with its source and outcome, and Examine receives a revision naming the added fields.

#### Scenario: A different part

- **GIVEN** Examine's identity 1N4148
- **WHEN** Research's amendment says the markings decode to 1N914
- **THEN** both identities are shown, the lot's identity is not replaced, and the conflict is settled by a question.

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

### Requirement: Long revisions point to the brief

When a revision's values would make its item larger than the session inbox holds, the item SHALL still name its source, the new brief revision and which fields, readings and proposals changed, and SHALL leave a correction's readings and an answer's steps to the brief, where the session reads them at that revision. Every other change SHALL keep its values in the item, as the brief doesn't hold a value that was replaced. An override or value notice still too long SHALL be split into parts.

#### Scenario: Answer too long to carry

- **GIVEN** Research and Images relying on a lot's identity
- **WHEN** the operator answers a question about it with text whose values, with the stale proposals, would pass the inbox's bound
- **THEN** each session receives one item that names the answered fields and the stale proposals, the operator and the new brief revision, without the answer's steps, and the session reads the answer from its brief.

### Requirement: An identity rests on its lot's observation set

A `/7` `examine-identity/2` that gives anything beyond its markings (a candidate, the maker, an NSN, match notes or a field it could not determine), or that names `identity` among the fields it relies on, SHALL rely on `identity` and cite its lot's observation set. One that does not SHALL be refused with a correctable validation result. One that cites an earlier version of the set SHALL be refused as stale. Each figure in its question material SHALL show only evidence given to the session.

#### Scenario: Undetermined identity without its observation set

- **GIVEN** a lot whose MPN the `/7` lead could not read
- **WHEN** the lead publishes the lot's identity with no candidate and the MPN undetermined, relying only on `markings`
- **THEN** the publish is refused with a validation result that says to name `identity` and cite the lot's observation set, nothing is stored, and the lead can publish it again citing the set, which starts the lot's Match search.

### Requirement: One current facts record for each lot

For each lot, the latest `examine-facts/1` that is not stale SHALL be the lot's current facts. Publishing one SHALL make the lot's earlier one stale as superseded. It SHALL rely on its lot's observation set and on the sources its values name, and SHALL become stale when any of them changes or is removed. Each figure in its question material SHALL show only evidence given to the session, whichever field it is for. The estimate Review › Records shows SHALL stand only while the facts record that gave it is current; the lot's stored estimate, shown elsewhere, SHALL be kept.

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

#### Scenario: Question figure of evidence the session never opened

- **GIVEN** a lead session that was never given a photo
- **WHEN** it publishes the lot's facts with that photo as a question figure on any field, NOS signals included
- **THEN** the publish is refused with a correctable result naming the figure and the field, and nothing is stored.

### Requirement: Facts and identities do not rely on each other

An `examine-facts/1` SHALL NOT rely on a proposal, and an `examine-identity/2` SHALL NOT rely on a facts record. The server SHALL refuse either. A facts record whose reliance is not current when it is published SHALL be refused as stale: it SHALL NOT be stored, supersede the earlier record or change the lot's estimate. One that gives a quantity value SHALL also be refused as stale when what its count could rest on differs from the latest current brief the session read (its sealed brief when it has read no other), whether or not the record cites it: the lot's observations at their revisions and their photos, the photos and observations it read that no lot has yet, the operator's notes on any of those photos, on photo groups, on the batch, on the lot and on its Part, the operator's answers about the lot, its Part or the batch, and the operator's instructions. Another lot's photos, observations, notes and answers SHALL NOT refuse it.

#### Scenario: An identity resting on the facts

- **GIVEN** a lead session that has published a lot's facts
- **WHEN** it publishes the lot's identity naming that record among its relied-on sources
- **THEN** the identity is refused with a correctable validation result naming the source.

#### Scenario: Facts published after a regroup

- **GIVEN** a lot whose facts give a quantity of 500, and whose observation set the operator has changed since the lead last read it
- **WHEN** the lead publishes the lot's facts with a quantity of 400, citing the observation set it read
- **THEN** the publish is refused as stale, no record with 400 is stored, and the session is told to read its brief again.

#### Scenario: Count read from a photo removed or a note corrected since

- **GIVEN** a lot on two photos, whose facts the lead is about to publish citing only the first
- **WHEN** the operator removes the second photo, or corrects its note, after the lead last read its brief
- **THEN** facts with a quantity value are refused as stale and the lot's estimate is unchanged
- **AND** once the lead has read its brief again, the lot's facts are accepted.

### Requirement: Quantity questions and corrections reach the facts

An `examine-facts/1` SHALL rely on the quantity field and an `examine-identity/2` SHALL NOT. The operator's quantity, from an edit or an answer, SHALL take precedence over the facts' quantity and SHALL leave the facts current, so the lot keeps its other fields. An open question about the lot's quantity SHALL NOT make the facts provisional. None of these SHALL change the identity's currentness.

#### Scenario: The operator corrects the quantity

- **GIVEN** a lot with a current identity and current facts giving a quantity of 500 and a date code of 2318
- **WHEN** the operator sets the lot's quantity to 480
- **THEN** the lot's quantity is 480 from the operator, the facts stay current with their date code, the identity stays current, and no Match search is requested.

#### Scenario: A question about the quantity

- **GIVEN** the same lot, and an open question from the lead about its quantity
- **WHEN** the operator answers it
- **THEN** the facts stayed current while it was open and after it was answered, the answer's quantity is the lot's, and the identity stayed current throughout.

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

### Requirement: Each agent value's outcome is worked out by the app

For `/7` work the app SHALL work out each agent value's outcome whenever it is read, from the value's confidence or its being undetermined, its sources, whether its field is important, whether the operator has given the field or answered its question, and the settings, and SHALL NOT store it. An operator's value or answer SHALL be accepted, and so SHALL the MPN and manufacturer the operator's Match decision gives. MPN and manufacturer SHALL always be important.

#### Scenario: An operator's value

- **GIVEN** a lot whose quantity Examine gave as 50 at Low, and which the operator set to 48
- **WHEN** Review reads the lot
- **THEN** the quantity 48 is accepted, from the operator

#### Scenario: A batch default

- **GIVEN** a batch whose default packaging is "bag", and a lot inheriting it whose packaging Examine gave at Low
- **WHEN** Review reads the lot
- **THEN** the packaging is "bag" from the operator, and it is not asked, held or blocking

#### Scenario: Cleared on the lot

- **GIVEN** a lot whose date code the operator cleared, and Examine's date code 2318 at High
- **WHEN** Review reads the lot
- **THEN** the date code stays blank as the operator's choice and is not asked

#### Scenario: Identify-mode Research still runs

- **GIVEN** a lot with no strong key whose MPN Examine could not determine, so the MPN is asked
- **WHEN** the lot's identify-mode Research gives the MPN 1N4148W-7-F at High from the datasheet
- **THEN** the identify-mode Research ran, the MPN is no longer asked, and the lot's full-mode Research and Images can be claimed once Match settles

### Requirement: Accepted and provisional values

Among values not settled by the operator, held, or shown only ("Values the app cannot use as given"), these SHALL be provisional: a value that cannot be imported as given, a Medium value, a High value with no sources on an important field, a value whose sources conflict, and a Low value in a field that does not ask, such as a Low Research value. Every other High value SHALL be accepted.

#### Scenario: Accepted

- **GIVEN** a date code 2318 at High, read from one label photo
- **WHEN** Review reads the lot
- **THEN** the date code is accepted

#### Scenario: A High claim with nothing behind it

- **GIVEN** a date code 2318 at High with no sources, while date code is important
- **WHEN** Review reads the lot
- **THEN** the date code is provisional, with the reason that an important field has no sources

#### Scenario: A Low Research value

- **GIVEN** Research proposed a frequency of 16 MHz at Low
- **WHEN** Review reads the Part
- **THEN** the frequency is provisional and no question is opened

### Requirement: Outputs without a level keep today's handling

An agent output without a confidence level SHALL get no outcome and SHALL keep today's handling: Images outputs and Research's datasheet keep their confirmation, and observation readings, which are evidence and not imported values, show their level as today.

#### Scenario: An image stays for the operator

- **GIVEN** a `/7` lot whose Images session gave a stock photo crop
- **WHEN** the operator prepares the lot without confirming it
- **THEN** preparation is blocked for the missing confirmed stock image, as today

#### Scenario: A Low reading

- **GIVEN** a lot whose label reading Examine recorded at Low
- **WHEN** the operator prepares the lot
- **THEN** the reading shows its level as today, has no outcome, and does not block approval

### Requirement: Values the app cannot use as given

A value that cannot be imported as given, or a selected MPN and manufacturer, from any stage, that the lot's latest settled search did not include, SHALL be provisional, with the reason. A Research value, beyond a gap fill, for a lot whose Part Capture maps to an existing Part SHALL be shown only, neither filled, planned, held nor provisional. A held value SHALL stay held whatever else applies.

#### Scenario: A date code too long to import

- **GIVEN** a date code at High from a label photo that is longer than a stock batch code can hold
- **WHEN** Review reads the lot
- **THEN** the date code is provisional, with the reason that it cannot be imported as given

#### Scenario: A Research value with nowhere to go

- **GIVEN** Research's type for a lot at Low, which no Part field takes
- **WHEN** the operator prepares the lot
- **THEN** the type is shown with its level, nothing is planned from it, and approval is not blocked by it

#### Scenario: Research's aliases

- **GIVEN** Research's identity giving an alias 1N4148WS at Medium and a cross-reference at Low
- **WHEN** the operator prepares the lot
- **THEN** both are shown with their levels, nothing is planned from them, and approval is not blocked by them

#### Scenario: A description for an existing Part

- **GIVEN** a lot matched to an existing Part, and Research's description for it at High from the datasheet
- **WHEN** the operator prepares the lot
- **THEN** the description is shown as not supported for an existing Part, and approval is not blocked by it

#### Scenario: A held value meets several rules

- **GIVEN** a condition at Low with conflicting alternatives, while condition is important and Low values hold
- **WHEN** Review reads the lot
- **THEN** the condition is held, not provisional, and asked

#### Scenario: A Research MPN that Match has not searched

- **GIVEN** a lot whose Part is started with no MPN, whose MPN Match searched as 1N4148, and Research's catalogue choice of 1N4148W-7-F at High from the distributor's page
- **WHEN** Review reads the lot
- **THEN** the MPN is provisional until the operator confirms it, which searches again

#### Scenario: Match searched only an NSN

- **GIVEN** a lot whose Part is started with no MPN, which Match searched by its NSN, and Research's catalogue choice of 1N4148W-7-F by Diodes Inc. at High from the datasheet
- **WHEN** Review reads the lot
- **THEN** the MPN is provisional until the operator confirms it, which searches again

#### Scenario: An Examine pair from two candidates

- **GIVEN** an identity whose first candidate gives MPN 1N4148W at High with no manufacturer and whose second gives manufacturer Vishay at High, and a settled search of each candidate's own keys
- **WHEN** Review reads the lot
- **THEN** the MPN is provisional until the operator confirms 1N4148W by Vishay, which searches again (on a Part not yet started, through Confirm all, which searches again)

#### Scenario: A change to a shared draft Part

- **GIVEN** lots A and B sharing a draft Part
- **WHEN** Research's amendment for A gives a more specific MPN at High from the datasheet
- **THEN** A's MPN is provisional until the operator applies it to the shared Part or gives A its own draft

### Requirement: Agent tags are suggestions

An agent's stock tag, NOS from NOS signals or the identity's NSN, SHALL NOT be asked about, held or added automatically, at any level. It SHALL be shown as a suggestion the operator can add, SHALL NOT be imported unless added, and SHALL NOT block approval. A lot whose tags already include it SHALL show no suggestion.

#### Scenario: A doubtful NOS

- **GIVEN** a lot whose NOS signals Examine gave at Low
- **WHEN** the operator prepares the lot without adding the suggestion
- **THEN** the stock item is planned without the NOS tag, and approval is not blocked by it

#### Scenario: A High NOS stays a suggestion

- **GIVEN** a lot whose NOS signals Examine gave at High from a label photo
- **WHEN** the operator prepares the lot without adding the suggestion
- **THEN** the stock item is planned without the NOS tag

#### Scenario: Removing an added NOS

- **GIVEN** a lot whose NOS suggestion the operator added, and then removed from the lot's tags
- **WHEN** the projection is read again and the operator prepares the lot
- **THEN** the suggestion is shown again and the stock item is planned without the NOS tag

#### Scenario: A High NSN removed

- **GIVEN** a lot whose identity gives NSN 5961-01-234-5678 at High, whose tag the operator added and then removed
- **WHEN** the projection is read again and the operator prepares the lot
- **THEN** the NSN is shown again as a suggestion and the stock item is planned without the tag

#### Scenario: Adding the suggestion

- **GIVEN** that lot
- **WHEN** the operator adds the NOS suggestion
- **THEN** the lot's tags include NOS from the operator

### Requirement: The field model chooses each value once

The MPN and manufacturer a lot's outcome, question, hold and plan use SHALL be the values Review fills for its Part: Research's catalogue choice when it applies, otherwise the merged identity. A field whose chosen value is not Examine's SHALL NOT be asked.

#### Scenario: A catalogue choice settles the MPN

- **GIVEN** a lot whose MPN Examine gave as 1N4148W-7-F at Low, asked, which Match searched with, and Research's catalogue choice of the same MPN at High from the distributor's page
- **WHEN** Review reads the lot
- **THEN** the MPN shown, held on and planned is Research's, accepted, and the MPN is not asked

### Requirement: Asked and holding values

The fields that ask are Examine's MPN, manufacturer, quantity, packaging, date code and condition. A Low value in one SHALL be asked about, and SHALL be used as provisional or held by the Low setting. One Examine could not determine SHALL be asked about, and held when important. A field that is not important SHALL NOT be held.

A lot SHALL ask about none of these once a round has been approved for it, because an answer can no longer change what is imported. It SHALL ask again if that round ends without adding it. An answer sent for an approved lot SHALL be refused as no longer asked.

#### Scenario: A setting changes the outcome at once

- **GIVEN** a condition at Low, asked, while Low values are provisional and condition is important
- **WHEN** the operator sets Low values to holding
- **THEN** the next read shows the condition holding approval, with no new question opened

#### Scenario: An undetermined field that is not important

- **GIVEN** a lot whose packaging Examine could not determine, while packaging is not important
- **WHEN** Review reads the lot
- **THEN** the packaging is asked about and holds nothing

#### Scenario: A question left when the lot is approved

- **GIVEN** a lot whose packaging is asked about, and which the operator approves without answering
- **WHEN** the header, the batch's own page or the Batches page is read
- **THEN** none of them says the lot needs an answer, and a page still showing the question has its answer refused

### Requirement: A doubtful identity holds Research and Images, not Match

A lot whose current identity has an MPN or manufacturer that holds work SHALL NOT have Research or Images claimed, started, resumed or sent a turn for it, by the same checks that hold a stage for Match. Match's search and identify-mode Research SHALL NOT be held by a field. When the hold clears, through an answer or a newer identity, the lot's stages SHALL be claimable again.

#### Scenario: An unreadable MPN

- **GIVEN** a lot whose MPN is Low and whose manufacturer is High, while Low values hold
- **WHEN** Match settles the lot
- **THEN** Match searched with the markings, and Research and Images wait until the question is answered

#### Scenario: The answer releases the lot

- **GIVEN** that lot, waiting
- **WHEN** the operator answers the MPN
- **THEN** Match searches again with the answered MPN, and once it settles the lot's Research and Images can be claimed

#### Scenario: A Low MPN under the default setting

- **GIVEN** an identity whose first candidate's MPN is Low, while Low values are provisional
- **WHEN** Match settles the lot
- **THEN** the MPN is provisional and asked, and Research and Images can be claimed

### Requirement: An identity nobody can settle stops holding

Once Match has settled a lot, an MPN or manufacturer that is blank, or whose counterpart is blank, SHALL be neither held nor provisional, whatever its level or stage, and a value SHALL be shown but not imported, since neither can be imported alone. This SHALL take precedence over every outcome rule except the operator's own value. Whether each is asked SHALL follow the asked rule.

#### Scenario: A maker nobody can identify

- **GIVEN** a lot with a readable NSN whose manufacturer Examine could not determine
- **WHEN** Match's search by the NSN settles clear with no candidates
- **THEN** Research and Images can be claimed, approval is not held by the manufacturer, and its question line stays

#### Scenario: Research's MPN without a maker

- **GIVEN** a lot whose MPN Research gave at High from a datasheet and whose manufacturer Examine could not determine
- **WHEN** Match's search settles clear
- **THEN** the MPN is shown but not imported, it is not asked since it is Research's, and the manufacturer is asked

#### Scenario: An MPN whose maker nobody can identify

- **GIVEN** a lot with a readable NSN, an MPN at Low and a manufacturer Examine could not determine, while Low values hold
- **WHEN** Match's search settles clear
- **THEN** neither field holds Research, Images or approval, the MPN is shown but not imported, and both stay asked, being Examine's Low and undetermined fields

### Requirement: Which removals and restores the lead hears of

The Examine lead SHALL be told that a file was removed or restored when the file is its to examine, when its current opening manifest or a notice gave it the file, or when a notice told it the file was removed. A lead whose proposal relied on a removed file SHALL be told that proposal is stale. It SHALL NOT be told of any other file.

#### Scenario: Restored after its group was ungrouped

- **GIVEN** a fetched datasheet in a group, which the lead was given and then told was removed
- **WHEN** the operator ungroups that group and restores the file
- **THEN** the lead is told the file is back, though it is no longer the lead's to examine
- **AND** linking the file to a lot doesn't tell the lead of it again.

#### Scenario: Removed together with a file the lead never had

- **GIVEN** a photo, and a fetched datasheet nobody linked or grouped
- **WHEN** the operator removes both at once
- **THEN** the lead's notice names only the photo.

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
