# Capability delta

## MODIFIED Requirements

### Requirement: Target effect capability gating

Each effects send and each read-back of one SHALL require a capability held by the kind of profile that sends it. A capability admits every kind of effect.

- `owned-fake-effects/5` SHALL be held only by `owned-disposable` profiles.
- `inventree-effects/2` SHALL be held only by `designated-inventree` profiles.

A missing capability, or a capability held by the wrong profile kind, MUST refuse the send before transport.

#### Scenario: Record create under the first effects version

- **GIVEN** an owned loopback profile configured with `owned-fake-effects/1`, which is not a capability
- **WHEN** a location or company create is attempted
- **THEN** it is refused before transport and no request reaches any target.

#### Scenario: Gaps fill without the third effects version

- **GIVEN** an owned loopback profile with no capability
- **WHEN** a gaps fill or Part image effect is attempted
- **THEN** it is refused before transport and no request reaches any target.

#### Scenario: Owned-fake capability on a designated profile

- **GIVEN** a `designated-inventree` profile configured with `owned-fake-effects/5`
- **WHEN** any send is attempted
- **THEN** it is refused before transport, because an owned-fake capability never authorizes a write to a designated server.

#### Scenario: Barcode link before the fourth effects version

- **GIVEN** an owned loopback profile configured with `owned-fake-effects/3`, which is not a capability
- **WHEN** a stock barcode link is attempted
- **THEN** it is refused before transport.

#### Scenario: Category create on the first designated version

- **GIVEN** a `designated-inventree` profile configured with `inventree-effects/1`, which is not a capability
- **WHEN** a category create or a stock tags update is attempted
- **THEN** it is refused before transport.

#### Scenario: Company attachment without the fifth version

- **GIVEN** a `designated-inventree` profile with no capability
- **WHEN** a provenance upload to a company is attempted
- **THEN** it is refused before transport.

### Requirement: Designation on the fifth version

Designation SHALL provision an `inventree-effects/2` deployment for a target with no designation. A database that still holds a designation on `inventree-effects/1` SHALL refuse the migration that ends that version, changing nothing, so a designated server is never moved to another version or forgotten in place.

#### Scenario: New designation on the fifth version

- **GIVEN** a target with no designation and a server that passes designation's checks
- **WHEN** the operator designates it
- **THEN** one `inventree-effects/2` deployment and its designation row are created.

#### Scenario: Target designated on the fourth version

- **GIVEN** an intake database whose target is designated on `inventree-effects/1`
- **WHEN** the intake server's migrations run
- **THEN** they fail, and the deployment, its designation and every other row stay as they were.

### Requirement: Stock item notes are created and read back only

The transport SHALL accept one read of a note by its ID, bounded like the other record reads, and one send that creates a note on one stock item. The send SHALL need the capability its profile's kind holds. No other note request SHALL be accepted, including one that changes or deletes a note.

#### Scenario: Note create under the fourth version

- **GIVEN** a designated profile with no capability
- **WHEN** a note create is attempted
- **THEN** it is refused before transport.

#### Scenario: Note change

- **GIVEN** any profile
- **WHEN** a change to an existing note is attempted
- **THEN** it is refused before transport.
