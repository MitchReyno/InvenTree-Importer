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

A guest SHALL advertise in its capability map the highest manifest revision it accepts, and SHALL accept every manifest that any lower revision accepts. A manifest SHALL need the lowest revision whose frozen validator schema accepts it: revision 1's frozen schema is the oldest `/6` schema any admissible guest validates, and revision 2's is today's `/6`. A guest SHALL still refuse a manifest it cannot validate before any effect.

#### Scenario: Required revisions

- **GIVEN** `/6` manifests: one the first paired guest's schema accepts, and ones with `web`, `part_description_style`, an agent effort or step instructions
- **WHEN** their required revisions are computed
- **THEN** the first needs 1 and the others need 2

#### Scenario: The oldest plain guest

- **GIVEN** a plain-route guest with no map whose validator is the first paired guest's, and a manifest carrying `web`
- **WHEN** a turn is started
- **THEN** no command is recorded and the guest receives nothing

#### Scenario: Cumulative fallback on the plain route

- **GIVEN** a plain-route manifest that revision 1's frozen schema accepts, and a guest whose latest schema is a test-only narrowed copy of revision 2 that refuses it
- **WHEN** the guest checks it
- **THEN** it accepts it

#### Scenario: The isolated tool worker agrees with the guest

- **GIVEN** a tool-worker turn with a revision-2 `shared-vm-agent/3` manifest, both readers given a newer test-only schema that refuses it, and separately a turn with a wrong profile
- **WHEN** the guest checks each and forwards the first to the isolated tool worker
- **THEN** both accept the first through revision 2 after their own route checks, and the wrong profile is refused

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

The coordinator SHALL claim only a guest connection whose advertised manifest revision reads the turn's manifest, still starting guests on demand within the turn's connection wait. It SHALL fail the turn with `agent_vm_outdated` before recording any command only when no compatible connection of the route is admitted and a guest of the route greeted during that wait with a lower manifest revision. A compatible connection that belongs to another turn or probe SHALL keep today's capacity requeue.

#### Scenario: An older guest with the same input identifier

- **GIVEN** a route whose relay runs an image that sends no map, and an attempt whose `bench-intake-input/6` manifest carries step instructions
- **WHEN** the session worker runs the turn and the relay starts a guest for it
- **THEN** the turn fails with `agent_vm_outdated` before any command is recorded or sent, no guest was started after that guest's greeting, that guest is closed, and the slot is released

#### Scenario: A manifest within the guest's revision

- **GIVEN** an older plain-route guest with no map and a plain-route `/6` manifest that revision 1's frozen validator accepts
- **WHEN** the session worker runs the turn
- **THEN** the turn runs as today

#### Scenario: Image refreshed while the coordinator runs

- **GIVEN** a coordinator that has admitted revision-1 guests, and a relay restarted on an image that advertises revision 2
- **WHEN** a turn needing revision 2 waits for a connection
- **THEN** a guest is started on demand, greets with revision 2 and serves the turn, without restarting the coordinator

#### Scenario: A busy compatible guest is capacity, not an outdated VM

- **GIVEN** an admitted revision-2 connection that is busy with another turn, or idle and started for another waiter, and a revision-1 guest that greets during a revision-2 turn's wait
- **WHEN** the wait ends
- **THEN** the turn is requeued for capacity as today, not failed with `agent_vm_outdated`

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

A relay lane SHALL offer itself to the coordinator with a plaintext line naming its route, without starting a guest, and the relay SHALL keep one offer open while below its turn capacity. The coordinator SHALL ask an offer for a guest only for one waiting turn or terminal probe of its route, with a start line naming the credential version the turn needs, the guest default, or a probe that mounts no credential. The guest SHALL greet with the start line it was started for, the version it mounted and its run, and only the waiter it was started for SHALL use it. A turn SHALL use that guest only when the guest's advertised manifest revision reads the turn's manifest; a probe needs only the probe capabilities it asks for. Once a guest started for a turn has greeted with a lower revision, the coordinator SHALL ask for no other guest during that turn's wait. The relay SHALL then open its next offer.

#### Scenario: Unclaimed started guest

- **GIVEN** a guest that has greeted and that its waiter has not used
- **WHEN** its waiter stops waiting, or 30 s pass after it greeted, whichever is first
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
- **THEN** the coordinator asks that offer for a guest for that turn, the relay starts one and opens another offer, and the turn runs on the new guest

#### Scenario: Two turns across a credential change

- **GIVEN** two waiting turns of one route, and a credential save between their starts
- **WHEN** each turn's guest greets
- **THEN** each turn runs on the guest started for it, with the version its start line named, and neither takes the other's guest

#### Scenario: The started version is missing

- **GIVEN** a turn whose start line names a version the guest no longer has, or a default of none
- **WHEN** its guest greets that its credential is missing
- **THEN** the turn sends nothing and waits for login

#### Scenario: A journal probe disconnects while the intake worker is still running

- **GIVEN** a turn with a recorded command and a lost terminal reply
- **WHEN** a probe disconnects before answering
- **THEN** the coordinator retries the same recorded command on another available probe within the original 45-second budget, subject to the cleanup hold below, and starts no provider
- **AND** an exact terminal journal settles the turn as recorded, while a removal record without a terminal result confirms interruption
- **AND** if the budget expires without an answer, the existing interruption and reap checks apply

#### Scenario: A probe disconnects before greeting

- **GIVEN** a live coordinator checking a lost terminal result with another relay offer available
- **WHEN** its probe disconnects before the guest greets
- **THEN** the coordinator holds new guest starts on all routes for 30 seconds to allow cleanup, counting that time against the original 45-second budget
- **AND** if time remains after cleanup, it requests a replacement probe for the same command
- **AND** if the budget expires during cleanup, it starts no replacement for that check and follows the existing pending-reap path

#### Scenario: Startup reap check

- **GIVEN** a worker starting with a held slot whose VM turn needs a removal proof
- **WHEN** it checks held capacity
- **THEN** it asks a relay of the turn's route for a probe guest, which mounts no credential, and that guest answers from the turn keeper's removal record of the turn's run, so a reap works after a sign-out or a deleted version

#### Scenario: The guest started for a turn can't read its manifest

- **GIVEN** a turn needing manifest revision 2, and a relay whose image advertises revision 1
- **WHEN** the guest started for that turn greets
- **THEN** the turn does not use it, no other guest is started during that turn's wait, and the unused guest is closed by the time the wait ends
