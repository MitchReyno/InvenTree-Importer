## REMOVED Requirements

### Requirement: Structured catalogue proposals

**Reason**: It describes `native-agent/2` work, whose `/6` Examine and Research proposals (`bench-intake-proposal/5` and `/6`) no configuration publishes once BI-077 seals `/7` for every profile. `/7` stages carry their catalogue values in their typed stage outputs, which "Typed stage outputs" in processing-agent-sessions specifies.

**Migration**: None. The development databases hold no `/6` proposal after BI-077's wipe; nothing reads the shape.

## MODIFIED Requirements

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

### Requirement: Superseded values invalidate relying proposals immediately

When an answer or correction supersedes a value, proposals relying on the old value SHALL become stale in the same commit, so no later step or approval preparation consumes them. Proposals that do not rely on it SHALL stay current.

#### Scenario: Correction before the first downstream output

- **GIVEN** Research started from identity 74HC00 and has published nothing
- **WHEN** the operator corrects the identity to 74HCT00
- **THEN** Research receives the correction, and only Research and Images proposals for 74HCT00 count as current for the lot.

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
