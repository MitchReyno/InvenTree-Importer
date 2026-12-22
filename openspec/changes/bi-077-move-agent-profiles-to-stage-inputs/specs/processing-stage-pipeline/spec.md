## MODIFIED Requirements

### Requirement: Examine stage and parallel successors

For work on an earlier session input (`bench-intake-input/6`), which no configuration seals for a new batch, the stage order SHALL be a batch-level Examine lead session (see processing-lot-forming), then per-lot Research and Images in parallel, then per-lot Inventory. For each lot, Examine SHALL propose the markings with citations to its observations, an identity with ranked candidates, and an optional quantity estimate with its basis. Inventory SHALL wait for the lot's current Research and Images proposals.

A batch SHALL follow its Examine lead's sealed input version, or the configuration when it has no lead, at every queueing entry point, including Start and replacement. Every profile a server can be configured with (`native-agent/3`, `shared-vm-agent/4`, and `synthetic-session/1` on the local route or the VM bridge) SHALL seal `bench-intake-input/7` for a batch with no lead. For work whose effective pipeline version is `bench-intake-input/7`, the stage order SHALL be the Examine lead session, then the app's Match step for each lot (see processing-match), then per-lot Research and Images in the modes Match sets; a lot with Examine evidence and no strong key runs identify-mode Research before Match's key search, and an operator-added lot without one goes to an app question. No Inventory agent session SHALL be queued. Examine SHALL publish what Match searches with (the markings verbatim, the ranked candidates, the maker, a visible NSN and its match notes) as one `examine-identity/2` proposal per lot, and its other findings (the quantity estimate, packaging, date code, condition and NOS signals) as one `examine-facts/1` for the lot.

#### Scenario: No Inventory session

- **GIVEN** a lot whose Research and Images outputs are current in a batch whose lead input is `/7`
- **WHEN** processing continues
- **THEN** no Inventory session is queued, and the lot's target comes from its Match decision.

#### Scenario: Legacy batch display

- **GIVEN** a request that names a `reading` or `identifying` job, stage or step
- **WHEN** it reaches the API or the Processing route
- **THEN** the API refuses the stage name, and Processing shows no Reading or Identifying step. Only the Examine pipeline exists.

#### Scenario: Every configuration starts the stage pipeline

- **GIVEN** a new batch with no Examine lead, under each of `native-agent/3`, `shared-vm-agent/4`, `synthetic-session/1` on the local route and `synthetic-session/1` on the VM bridge
- **WHEN** the Examine trigger creates the lead and Start queues the lot stages
- **THEN** every input sealed is `bench-intake-input/7`, and no Inventory job is queued

#### Scenario: Synthetic bridge seals its route

- **GIVEN** `synthetic-session/1` with the synthetic route `bridge` on the web process and the paired session worker
- **WHEN** a `/7` input is sealed
- **THEN** it seals `session_route` `bridge`, the bridge worker claims and runs it on the paired guest, and a worker on the local route, or a host-profile worker whatever its synthetic route setting, leaves it queued

#### Scenario: Synthetic bridge lot group

- **GIVEN** two lots whose Match allows Research, claimed together by one synthetic Research group on the VM bridge, sharing one photo
- **WHEN** the guest runs the turn
- **THEN** it runs the group turn the local driver runs: both lots publish their output, each call on the shared photo names the lot it is for, and the group's inbox items are acknowledged with the read's token
