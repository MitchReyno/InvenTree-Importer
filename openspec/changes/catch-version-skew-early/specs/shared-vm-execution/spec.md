## ADDED Requirements

### Requirement: Turn greetings carry a capability map

A guest's turn greeting SHALL carry a `capabilities` object that maps each capability name to a positive integer revision, beside the existing flat fields, which SHALL keep their meaning. A capability absent from the map, or a greeting with no map, SHALL mean the guest supports only the legacy form of that capability, never a refusal on its own. Status and catalogue greetings SHALL stay unchanged.

#### Scenario: A guest from before the map

- **GIVEN** a guest that greets with `bench-vm-turn/1` and only the flat fields
- **WHEN** the coordinator admits it
- **THEN** it is admitted as today, with manifest revision 1 and every other map capability absent

#### Scenario: An older coordinator meets a newer guest

- **GIVEN** a coordinator from before the map and a guest that sends one
- **WHEN** the guest greets
- **THEN** the coordinator admits it from its flat fields as before, and status and catalogue peers are admitted with their two-key greetings

### Requirement: The coordinator reads turn greetings through one parser

The coordinator SHALL read every turn greeting through one parser. It SHALL ignore capability names it does not know, and SHALL refuse at admission a map that is not an object of positive safe integers.

#### Scenario: A capability the coordinator doesn't know

- **GIVEN** a guest whose map names `manifest: 2` and a capability this coordinator has never heard of
- **WHEN** the coordinator admits it
- **THEN** it is admitted with manifest revision 2, and the unknown entry changes nothing

#### Scenario: A malformed map

- **GIVEN** a guest whose `capabilities` is an array, or holds `0`, a fraction, a string or a value above the safe integer range
- **WHEN** it greets
- **THEN** the coordinator refuses the connection at admission and no turn is matched to it

### Requirement: Guests advertise the manifest revision they accept

A guest SHALL advertise in its capability map the highest manifest revision it accepts. Every sealed manifest SHALL need a revision fixed by the fields and schema version it carries: revision 1 for a `/6` manifest with no agent effort and no step instructions, and revision 2 when it carries either. A guest SHALL still refuse a manifest it cannot validate before any effect.

#### Scenario: Required revisions

- **GIVEN** three `/6` manifests: one plain, one with an agent effort and one with step instructions
- **WHEN** their required revisions are computed
- **THEN** they are 1, 2 and 2

#### Scenario: A guest built from this change

- **GIVEN** a runner image built from this change
- **WHEN** its guest greets
- **THEN** its map carries `manifest: 2`

### Requirement: A manifest the guest can't read is refused before dispatch

The coordinator SHALL check a turn's required manifest revision against the guest connection it claims, before it records or sends the command. A turn whose route's guests advertise a lower revision SHALL fail with `agent_vm_outdated`, with no command recorded and no provider started.

#### Scenario: An older guest with the same input identifier

- **GIVEN** a guest that sends no map, and so reads as manifest revision 1, and an attempt whose `bench-intake-input/6` manifest carries step instructions
- **WHEN** the session worker runs the turn
- **THEN** the turn fails with `agent_vm_outdated` before any command is recorded or sent, the guest connection stays available for other turns, and the slot is released

#### Scenario: A manifest within the guest's revision

- **GIVEN** the same older guest and a `/6` manifest with no effort and no step instructions
- **WHEN** the session worker runs the turn
- **THEN** the turn runs as today

#### Scenario: A current guest

- **GIVEN** a guest that advertises `manifest: 2`
- **WHEN** a turn whose manifest carries an effort and step instructions claims it
- **THEN** the command is recorded and sent as today

#### Scenario: A route whose guest hasn't greeted yet

- **GIVEN** a turn on a route with no admitted guest
- **WHEN** a guest of that route greets during the turn's wait with a lower manifest revision than the turn needs
- **THEN** the turn fails with `agent_vm_outdated` when it claims that connection, still before recording the command

#### Scenario: A journal probe after an image rollback

- **GIVEN** a recorded command whose manifest needs revision 2, and only guests that advertise revision 1
- **WHEN** the coordinator needs a terminal probe or a removal proof for that command
- **THEN** it does not send the probe to those guests, and the turn takes the existing path for an unconfirmed outcome
