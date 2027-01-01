## MODIFIED Requirements

### Requirement: Target writes only to owned or designated targets

The inventory transport SHALL refuse every mutation call unless its profile names a nonempty protected-origin deny set that excludes the destination, and either:

- the profile is `owned-disposable` and targets an HTTP origin on literal `127.0.0.1`; or
- the profile is `designated-inventree` and targets exactly the origin its deployment was designated for.

A designated origin SHALL be either the local development InvenTree origin `http://127.0.0.1:4320` or an HTTPS origin. For a designated profile, the destination and the protected set SHALL be compared by exact origin, never by loopback grouping. A refused mutation MUST fail with `mutation_target_refused` before any request is sent.

#### Scenario: Owned fake accepts one write

- **GIVEN** an `owned-disposable` profile for `http://127.0.0.1:<port>` with a nonempty protected set that does not include it
- **WHEN** the apply process sends one retained stock request
- **THEN** exactly one POST reaches the owned fake.

#### Scenario: Designated server accepts one write

- **GIVEN** a `designated-inventree` profile whose origin equals its deployment's designated HTTPS origin, with a nonempty protected set that does not include it
- **WHEN** the apply process sends one stock create
- **THEN** exactly one POST reaches that origin.

#### Scenario: Protected, DNS or public destination

- **GIVEN** a `protected-read-only` profile, an empty protected set, an undesignated DNS name, LAN or public origin, or a destination grouped with a protected origin
- **WHEN** a stock, Part, parameter, company, location or attachment send is attempted
- **THEN** it fails before the transport is called and the protected endpoint records no request.

#### Scenario: Designated profile aimed elsewhere

- **GIVEN** a `designated-inventree` profile for `https://inventory.example` and a call whose destination is `https://other.example`, an HTTP form of the designated host, or the designated host on another port
- **WHEN** a send is attempted
- **THEN** it fails with `mutation_target_refused` before transport.

#### Scenario: Local designated server beside the app

- **GIVEN** a `designated-inventree` profile for `http://127.0.0.1:4320` whose protected set holds the app's and the fake's loopback origins on other ports
- **WHEN** a send to `http://127.0.0.1:4320` is attempted, and then a send to `http://localhost:4320`
- **THEN** the first reaches the local server, and the second is refused before transport.

### Requirement: Target protected loopback grouping

Protected-host classification SHALL use the WHATWG-canonical hostname without its terminal dot and SHALL group `localhost`, IPv4 `127.0.0.0/8`, IPv6 `::1` and IPv4-mapped IPv6 `127.0.0.0/8` as one host across all ports. It MUST NOT resolve DNS or widen the set of writable destinations.

#### Scenario: Loopback alias of a protected origin

- **GIVEN** a protected origin spelled `localhost.`, `127.0.0.2`, `127.1`, `[::1]` or an IPv4-mapped `[::ffff:127.0.0.1]`, on the destination's port or another port
- **WHEN** an owned-disposable write targets `http://127.0.0.1:<port>`
- **THEN** the write is refused with `mutation_target_refused` before transport, because any protected loopback spelling denies the whole loopback group.

#### Scenario: Loopback alias as the destination

- **GIVEN** an owned-disposable profile whose destination is `localhost.`, `[::1]`, `[::ffff:127.0.0.1]` or `127.0.0.2`
- **WHEN** a write is attempted
- **THEN** it is refused, because only literal `127.0.0.1` HTTP origins are writable.

#### Scenario: Nearby addresses stay distinct

- **GIVEN** a protected loopback origin
- **WHEN** the protected origin is instead `126.255.255.255`, `128.0.0.1`, their IPv4-mapped forms or `localhost.invalid`
- **THEN** it is not treated as a loopback alias, and an owned write to `127.0.0.1` proceeds with exactly one request.
