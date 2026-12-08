# Capability delta

## MODIFIED Requirements

### Requirement: Relays carry concurrent turns

A provider's relay SHALL carry up to its turn capacity (`INTAKE_VM_RELAY_TURNS`, 1–8, default 8) of turn connections at once. A current relay SHALL keep that capacity as open offers, launched lanes and, for a relay that carries tool turns, at most one prepared guest, and SHALL NOT keep a guest connected to the coordinator while idle. An older relay whose connection starts with TLS SHALL still be admitted with its ready lane. The coordinator SHALL admit every relay's turns at full capacity, apart from status and catalogue connections.

#### Scenario: Two turns for one provider

- **GIVEN** a session limit of 2 and one tool-capable Claude relay
- **WHEN** two Claude sessions start turns at about the same time
- **THEN** both turns run at once on separate guest connections, and neither fails

#### Scenario: Idle relay

- **GIVEN** a relay with no turns running
- **WHEN** it has connected
- **THEN** it holds one open offer, at most one prepared guest, and no guest connection

#### Scenario: Capacity reached

- **GIVEN** a relay with turn capacity 1 carrying a running turn
- **WHEN** another turn for the same route needs a connection
- **THEN** the relay opens no second connection and prepares no guest until the running turn's guest exits

#### Scenario: Older guest image

- **GIVEN** an older relay whose connection starts with TLS and keeps a ready guest
- **WHEN** a turn claims that ready connection
- **THEN** the coordinator admits the connection, and the relay keeps serving as before, with its ready lane

#### Scenario: Relay stopped

- **GIVEN** a relay carrying turns and an open offer
- **WHEN** it receives SIGTERM
- **THEN** it closes every connection, ends its prepared guest, opens no new one and exits once their guests have exited

### Requirement: Relays start guests only on demand

A relay lane SHALL offer itself to the coordinator with a plaintext line naming its route, and the relay SHALL keep one offer open while below its turn capacity. The coordinator SHALL ask an offer for a guest only while a turn or terminal probe of its route waits with no idle or starting connection; the relay SHALL then give the offer a guest and, while still below its capacity, open its next offer. A connection that starts with TLS (an older relay) SHALL be admitted as before.

The only guest a relay SHALL start before the coordinator asks is one prepared guest for its open offer, and only when the relay carries tool turns and prepared guests are on, which they are unless the relay's configuration turns them off. A prepared guest SHALL have its containers started and its code loaded, but SHALL hold no pairing identity, credential, turn policy or coordinator connection, and SHALL run no provider. A prepared guest and the guests running turns SHALL together stay within the relay's turn capacity.

When the coordinator asks the offer for a guest, the relay SHALL give it the prepared guest only if that guest is ready and was started from the runner image and launch security profile current at the request. Otherwise the relay SHALL start a guest as it does without prepared guests, but only while the coordinator still waits for it; if too little of that wait remains, the relay SHALL close the connection, and the turn goes back to the queue. A guest SHALL carry at most one turn connection in its life.

A relay SHALL remove a prepared guest that no turn claimed when it loses a container, when it is passed over at a request, when its offer closes, or when the relay stops. A prepared guest's lane SHALL stay taken until its containers are confirmed removed. A relay SHALL remove the prepared guests that a relay which died left behind, and only those no turn claimed. A relay SHALL prepare no guest when the VM's memory cannot hold one beyond the always-on allowance and one turn.

#### Scenario: Unclaimed started guest

- **GIVEN** a guest the coordinator asked for whose waiter has gone
- **WHEN** no turn or probe takes its connection within 30 s
- **THEN** the coordinator closes it and the guest's containers are removed

#### Scenario: Full relay

- **GIVEN** a relay at its turn capacity with every lane busy
- **WHEN** a turn of its route waits out its connection wait
- **THEN** the turn goes back to the queue, as for busy connections

#### Scenario: Idle relay

- **GIVEN** a tool-capable relay with no turns and prepared guests on, on a VM with memory for one
- **WHEN** it has connected to the coordinator
- **THEN** it holds one open offer and one prepared guest, and the coordinator has no guest connection from it

#### Scenario: Idle relay without prepared guests

- **GIVEN** a relay with no turns, configured without prepared guests, a plain-route relay, or a VM without memory for a prepared guest
- **WHEN** it has connected to the coordinator
- **THEN** it holds one open offer and no guest containers

#### Scenario: A turn needs a connection

- **GIVEN** an idle relay with one open offer and a ready prepared guest
- **WHEN** a turn of its route starts
- **THEN** the coordinator asks that offer for a guest, the relay gives it the prepared guest, opens another offer and prepares another guest, and the turn runs on the given guest

#### Scenario: The last free lane

- **GIVEN** a relay with turn capacity 1, no turns and a ready prepared guest
- **WHEN** a turn takes the prepared guest
- **THEN** the relay opens no further offer and prepares no guest until that turn's guest exits

#### Scenario: The prepared guest isn't usable

- **GIVEN** a relay whose prepared guest has exited, lost a container, or was started from a runner image or security profile that has since been replaced
- **WHEN** the coordinator asks its offer for a guest
- **THEN** the relay removes that guest, starts one as it does without prepared guests, and the turn runs on the new one

#### Scenario: Removal not confirmed

- **GIVEN** a prepared guest being removed whose container removal fails
- **WHEN** the relay would open another offer
- **THEN** that guest's lane stays taken until a later removal confirms its containers are gone

#### Scenario: Too little of the wait left

- **GIVEN** a turn whose offer was given a guest that could not be handed over, with too little of the coordinator's wait left for a cold start
- **WHEN** the relay would fall back
- **THEN** it closes the connection without starting a guest, and the turn goes back to the queue

#### Scenario: Credential changed while prepared

- **GIVEN** a prepared Claude guest, and the operator signs out and signs in to another account before a turn claims it
- **WHEN** a turn runs on that guest
- **THEN** the provider runs with the credential current when the turn's manifest arrived, never one read while the guest was prepared

#### Scenario: Relay dies with a prepared guest

- **GIVEN** a relay holding a prepared guest and no turns
- **WHEN** the relay process is killed and a new relay of its route starts
- **THEN** the prepared guest's containers are removed without a coordinator connection, no removal proof or held slot is involved, and a guest that had been claimed is left to the removal-proof rules

#### Scenario: Startup reap check

- **GIVEN** a worker starting with a held slot whose VM turn needs a removal proof
- **WHEN** it checks held capacity
- **THEN** it asks a relay of the turn's route for a guest and asks that guest for the proof
