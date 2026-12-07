## ADDED Requirements

### Requirement: Turn greetings carry a capability map

A guest's turn greeting SHALL carry a `capabilities` object that maps each capability name to a positive integer revision, beside the existing flat fields, which SHALL keep their meaning. A capability absent from the map, or a greeting with no map, SHALL mean the guest supports only the legacy form of that capability, never a refusal on its own. Status and catalogue greetings SHALL stay unchanged.

#### Scenario: A guest from before the map

- **GIVEN** a guest that greets with `bench-vm-turn/1` and only the flat fields
- **WHEN** the coordinator admits it
- **THEN** it is admitted as today, with manifest revision 1 and every other map capability absent

#### Scenario: An older coordinator meets a newer guest

- **GIVEN** a coordinator from before the map and a guest that sends one
- **WHEN** the guest greets and a turn is claimed on it
- **THEN** the coordinator admits it from its flat fields as before, sends the exact legacy command, and the guest runs it; status and catalogue peers are admitted with their two-key greetings

### Requirement: The coordinator reads turn greetings through one parser

The coordinator SHALL read every turn greeting through one parser. It SHALL ignore capability names it does not know, and SHALL refuse at admission a map that is not an object of positive safe integers. When a capability is sent both as a legacy flat field and in the map, the map's value SHALL win.

#### Scenario: A capability the coordinator doesn't know

- **GIVEN** a guest whose map names `manifest: 2` and a capability this coordinator has never heard of
- **WHEN** the coordinator admits it
- **THEN** it is admitted with manifest revision 2, and the unknown entry changes nothing

#### Scenario: A malformed map

- **GIVEN** a guest whose `capabilities` is an array, or holds `0`, a fraction, a string or a value above the safe integer range
- **WHEN** it greets
- **THEN** the coordinator refuses the connection at admission and no turn is matched to it

#### Scenario: Both forms present

- **GIVEN** a guest that sends a flat `raw_output: 1` and a map without `raw_output`, or with a different value
- **WHEN** the coordinator parses the greeting
- **THEN** the map's value, or its absence, decides

### Requirement: Guests advertise a cumulative manifest revision

A guest SHALL advertise in its capability map the highest manifest revision it accepts, and SHALL accept every manifest that any lower revision accepts. A manifest SHALL need the lowest revision whose frozen validator schema accepts it: revision 1 for a `/6` manifest with no agent effort and no step instructions, and revision 2 when it carries either. A guest SHALL still refuse a manifest it cannot validate before any effect.

#### Scenario: Required revisions

- **GIVEN** three `/6` manifests: one plain, one with an agent effort and one with step instructions
- **WHEN** their required revisions are computed
- **THEN** they are 1, 2 and 2

#### Scenario: The isolated tool worker agrees with the guest

- **GIVEN** a tool-worker turn whose manifest only revision 1's frozen schema accepts
- **WHEN** the guest accepts it and forwards it to the isolated tool worker
- **THEN** the tool worker accepts it too, after its own route checks

#### Scenario: Retained manifests stay readable

- **GIVEN** the retained manifest of each revision so far, for each route and profile the guest serves
- **WHEN** the guest of the current revision checks them as it would a command
- **THEN** it accepts each one

### Requirement: A manifest schema no revision reads is refused as invalid input

A VM turn whose manifest schema no manifest revision reads SHALL fail with `agent_input_invalid` before any guest connection is claimed, not as an outdated guest.

#### Scenario: A schema no guest reads

- **GIVEN** a `/7` manifest before any revision accepts `/7`
- **WHEN** a VM turn is started with it
- **THEN** the turn fails with `agent_input_invalid` before any connection is claimed

### Requirement: A manifest the guest can't read is refused before dispatch

The coordinator SHALL claim only a guest connection whose advertised manifest revision reads the turn's manifest, still starting guests on demand within the turn's connection wait. It SHALL fail the turn with `agent_vm_outdated` before recording any command only when no compatible connection of the route is admitted, idle or busy, and a guest of the route greeted during that wait without meeting a claim requirement. A busy compatible connection SHALL keep today's capacity requeue.

#### Scenario: An older guest with the same input identifier

- **GIVEN** a route whose relay runs an image that sends no map, and an attempt whose `bench-intake-input/6` manifest carries step instructions
- **WHEN** the session worker runs the turn and the relay starts a guest for it
- **THEN** the turn fails with `agent_vm_outdated` before any command is recorded or sent, the guest connection stays available for other turns, and the slot is released

#### Scenario: A manifest within the guest's revision

- **GIVEN** the same older guest and a `/6` manifest with no effort and no step instructions
- **WHEN** the session worker runs the turn
- **THEN** the turn runs as today

#### Scenario: Image refreshed while the coordinator runs

- **GIVEN** a coordinator that has admitted revision-1 guests, and a relay restarted on an image that advertises revision 2
- **WHEN** a turn needing revision 2 waits for a connection
- **THEN** a guest is started on demand, greets with revision 2 and serves the turn, without restarting the coordinator

#### Scenario: A busy compatible guest is capacity, not an outdated VM

- **GIVEN** an admitted revision-2 connection busy with another turn, and a revision-1 guest that greets during a revision-2 turn's wait
- **WHEN** the wait ends
- **THEN** the turn is requeued for capacity as today, not failed with `agent_vm_outdated`

#### Scenario: A pool with mixed revisions

- **GIVEN** an idle revision-1 connection and an idle revision-2 connection of the same route
- **WHEN** a turn needing revision 2 claims a connection
- **THEN** it takes the revision-2 connection, and the revision-1 connection stays idle

### Requirement: Synthetic lead turns claim only guests that handle uncertain outcomes

A synthetic lead turn SHALL be claimed only by a guest connection that advertises `uncertain_outcomes` as well as a manifest revision that reads its manifest. Without one, the turn SHALL requeue or fail with `agent_vm_outdated` as for any incompatible claim, before any command is sent.

#### Scenario: A replacement turn meets only an older guest

- **GIVEN** a synthetic lead whose `propose_lot` committed but was not acknowledged, and a replacement turn when only a guest without `uncertain_outcomes` is available
- **WHEN** the replacement turn claims a connection
- **THEN** no command is dispatched to that guest and no second lot exists

#### Scenario: A fresh guest with the manifest but not the capability

- **GIVEN** a synthetic lead turn and only a guest that greets during its wait with `manifest: 2` and no `uncertain_outcomes`, with no compatible connection busy
- **WHEN** the wait ends
- **THEN** the turn fails with `agent_vm_outdated`

### Requirement: Probes keep reaching guests that can answer them

Probes of a recorded command SHALL keep going to any guest with the needed probe and removal-proof capabilities, whatever manifest revision it advertises. A guest that cannot read the recorded manifest SHALL refuse the probe before any effect.

#### Scenario: Probe answered by a capable guest without a map

- **GIVEN** a recorded command whose manifest needs revision 2, and only guests that send no map but whose image reads that manifest
- **WHEN** the coordinator needs a terminal probe or a removal proof for that command
- **THEN** it sends the bounded read-only probe and accepts the guest's answer

#### Scenario: Probe refused by an incompatible guest

- **GIVEN** the same recorded command and only a guest whose image cannot read its manifest
- **WHEN** the coordinator sends the probe
- **THEN** the guest refuses it before any effect, and the turn takes the existing path for an unconfirmed outcome

## MODIFIED Requirements

### Requirement: Relays start guests only on demand

A relay lane SHALL offer itself to the coordinator with a plaintext line naming its route, without starting a guest, and the relay SHALL keep one offer open while below its turn capacity. The coordinator SHALL ask an offer for a guest only while a turn or terminal probe of its route waits with no idle or starting connection that can serve it: for a turn, one eligible for it (its manifest revision reads the turn's manifest and, for a synthetic lead turn, it advertises `uncertain_outcomes`), the same rule claim, idle eviction and timeout classification use; for a probe, one with the needed probe capabilities. The relay SHALL then start the guest and open its next offer. A connection that starts with TLS (an older relay) SHALL be admitted as before.

#### Scenario: Unclaimed started guest

- **GIVEN** a guest the coordinator asked for whose waiter has gone
- **WHEN** no turn or probe takes its connection within 30 s
- **THEN** the coordinator closes it and the guest's containers are removed

#### Scenario: Full relay

- **GIVEN** a relay at its turn capacity with every lane busy
- **WHEN** a turn of its route waits out its connection wait
- **THEN** the turn goes back to the queue, as for busy connections

#### Scenario: Idle relay

- **GIVEN** a relay with no turns
- **WHEN** it has connected to the coordinator
- **THEN** it holds one open offer and no guest containers

#### Scenario: A turn needs a connection

- **GIVEN** an idle relay with one open offer
- **WHEN** a turn of its route starts
- **THEN** the coordinator asks that offer for a guest, the relay starts one and opens another offer, and the turn runs on the new guest

#### Scenario: Startup reap check

- **GIVEN** a worker starting with a held slot whose VM turn needs a removal proof
- **WHEN** it checks held capacity
- **THEN** it asks a relay of the turn's route for a guest and asks that guest for the proof

#### Scenario: A full relay whose idle guest lacks a capability

- **GIVEN** a full relay whose only idle guest advertises `manifest: 2` but no `uncertain_outcomes`, a synthetic lead turn waiting, and a relay image since refreshed
- **WHEN** the turn waits
- **THEN** the idle guest is closed, a refreshed guest starts and takes the turn

#### Scenario: Only an incompatible connection is idle

- **GIVEN** a relay with a free lane and an idle connection of its route that advertises revision 1
- **WHEN** a turn needing revision 2 waits
- **THEN** the coordinator asks the offer for a guest, and the idle connection stays available for other turns
