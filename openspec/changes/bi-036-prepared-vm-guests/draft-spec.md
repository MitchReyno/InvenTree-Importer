# Draft spec delta (not reviewed)

Moved unchanged from `bi-038-faster-vm-agent-turns`. When this change is planned, it becomes `specs/shared-vm-execution/spec.md`.


## MODIFIED Requirements

### Requirement: Relays carry concurrent turns

A provider's relay SHALL carry up to its turn capacity (`INTAKE_VM_RELAY_TURNS`, 1–8, default 8) of turn connections at once. A current relay SHALL keep that capacity as open offers and launched lanes. While no turn runs, it SHALL keep a guest only when the coordinator asked for it, as its route's prepared guest or for a waiter, and the coordinator SHALL close a guest asked for a waiter that has gone within 30 s. An older relay whose connection starts with TLS SHALL still be admitted with its ready lane. The coordinator SHALL admit every relay's turns at full capacity, apart from status and catalogue connections.

#### Scenario: Two turns for one provider

- **GIVEN** a session limit of 2 and one tool-capable Claude relay
- **WHEN** two Claude sessions start turns at about the same time
- **THEN** both turns run at once on separate guest connections, and neither fails

#### Scenario: Idle relay

- **GIVEN** a relay with no turns running
- **WHEN** it has connected
- **THEN** it holds one open offer while below its capacity, and no guest containers other than its route's prepared guest, if the coordinator asked for one

#### Scenario: Capacity reached

- **GIVEN** a relay with turn capacity 1 carrying a running turn
- **WHEN** another turn for the same route needs a connection
- **THEN** the relay opens no second connection until the running turn's guest exits

#### Scenario: Older guest image

- **GIVEN** an older relay whose connection starts with TLS and keeps a ready guest
- **WHEN** a turn claims that ready connection
- **THEN** the coordinator admits the connection, and the relay keeps serving as before, with its ready lane

#### Scenario: Relay stopped

- **GIVEN** a relay carrying turns and an open offer
- **WHEN** it receives SIGTERM
- **THEN** it closes every connection, opens no new one and exits once their guests have exited

### Requirement: Relays start guests only on demand

A relay lane SHALL offer itself to the coordinator with a plaintext line naming its route, without starting a guest, and the relay SHALL keep one offer open while below its turn capacity. The coordinator SHALL ask an offer for a guest only while a turn or terminal probe of its route waits with no idle or starting connection, or to keep its route's prepared guest; the relay SHALL then start the guest and open its next offer. A connection that starts with TLS (an older relay) SHALL be admitted as before.

For each route whose guests carry tool turns, the coordinator SHALL keep at most one prepared guest: one asked for with no waiter, which connects and waits idle until a turn of its route takes it. A terminal probe SHALL NOT take a prepared guest. It SHALL ask for one only when all of these hold: the route has no prepared guest starting or idle; the VM's latest memory report holds the always-on allowance and one turn; no hold or backoff applies; and prepared guests are on, which they are unless the worker's configuration turns them off. A turn arriving while the prepared guest starts SHALL wait for it as for any starting guest. A turn that leaves SHALL NOT stop the prepared guest. A prepared guest SHALL hold no credential or turn policy before a turn takes it, SHALL be taken like any idle connection, and SHALL carry at most one turn in its life. Before a turn takes a prepared guest, the coordinator SHALL check that the VM's runner image and seccomp profile have not been refreshed since it asked for that guest, and SHALL close the guest instead if they have. The coordinator SHALL close a prepared guest that has been idle for 10 minutes. After closing a prepared guest, or seeing one close, the coordinator SHALL NOT ask for another for that route until the relay's teardown bound has passed. A turn that finds no offer for its route during that wait SHALL be requeued, not failed as unavailable. After a prepared guest fails to start, the coordinator SHALL NOT ask for one for that route for 5 minutes.

#### Scenario: Unclaimed started guest

- **GIVEN** a guest the coordinator asked for whose waiter has gone
- **WHEN** no turn or probe takes its connection within 30 s
- **THEN** the coordinator closes it and the guest's containers are removed

#### Scenario: Full relay

- **GIVEN** a relay at its turn capacity with every lane busy
- **WHEN** a turn of its route waits out its connection wait
- **THEN** the turn goes back to the queue, as for busy connections

#### Scenario: Idle relay

- **GIVEN** a tool-capable relay with no turns, prepared guests on, and a VM whose memory report holds a prepared guest
- **WHEN** it has connected to the coordinator
- **THEN** the coordinator asks one of its offers for a guest, the guest connects and waits idle, and the relay holds one further open offer

#### Scenario: Idle relay without a prepared guest

- **GIVEN** a relay with no turns that is plain-route, or whose worker has prepared guests off, or whose VM has not reported memory that holds one
- **WHEN** it has connected to the coordinator
- **THEN** it holds one open offer and no guest containers

#### Scenario: A turn needs a connection

- **GIVEN** an idle relay with one open offer and no prepared guest
- **WHEN** a turn of its route starts
- **THEN** the coordinator asks that offer for a guest, the relay starts one and opens another offer, and the turn runs on the new guest

#### Scenario: A turn takes the prepared guest

- **GIVEN** a tool route with an idle prepared guest
- **WHEN** a turn of its route starts
- **THEN** the turn runs on the prepared guest without asking for another, and the coordinator then asks for a new prepared guest for the route

#### Scenario: A turn arrives while the prepared guest starts

- **GIVEN** a tool route whose prepared guest has been asked for and has not yet connected
- **WHEN** a turn of its route starts and then gives up before the guest connects
- **THEN** no second guest is started while the prepared guest is starting, and the prepared guest is not stopped when the turn gives up

#### Scenario: Prepared guest idle too long

- **GIVEN** a prepared guest that no turn or probe has taken for 10 minutes
- **WHEN** the time passes
- **THEN** the coordinator closes it, its containers are removed, and a new prepared guest is asked for only after the relay's teardown bound

#### Scenario: Turn while the prepared guest drains

- **GIVEN** a relay with turn capacity 1 whose prepared guest has just closed and is still being removed
- **WHEN** a turn of its route waits out its connection wait
- **THEN** the turn goes back to the queue, and does not fail as unavailable

#### Scenario: Runner or profile refreshed while prepared

- **GIVEN** an idle prepared guest, and `pnpm vm:setup` then replaces the runner image or the browser seccomp profile while `pnpm dev` runs
- **WHEN** a turn of its route starts
- **THEN** the coordinator closes the prepared guest, and the turn runs on a guest started after the refresh

#### Scenario: Probe with a prepared guest

- **GIVEN** a tool route with an idle prepared guest
- **WHEN** a terminal probe of that route needs a connection
- **THEN** the probe gets a guest of its own, and the prepared guest stays idle

#### Scenario: Prepared guest fails to start

- **GIVEN** a prepared guest that closes before it connects
- **WHEN** the coordinator next considers its route
- **THEN** it applies today's failed-start hold, and asks for no prepared guest for that route for 5 minutes

#### Scenario: Credential changed while prepared

- **GIVEN** an idle prepared Claude guest, and the operator signs out and signs in to another account before a turn takes it
- **WHEN** a turn runs on that guest
- **THEN** the provider runs with the credential current at the turn's credential read, after its manifest, never one read while the guest was idle

#### Scenario: Startup reap check

- **GIVEN** a worker starting with a held slot whose VM turn needs a removal proof
- **WHEN** it checks held capacity
- **THEN** it asks a relay of the turn's route for a guest and asks that guest for the proof
