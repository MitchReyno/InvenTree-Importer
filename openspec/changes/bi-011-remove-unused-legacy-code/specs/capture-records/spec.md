## MODIFIED Requirements

### Requirement: Capture selection modes and history

Quantity, location and Part choice selections SHALL distinguish `unset`, `unknown`, `clear`, `inherit` and `set`, and each explicit selection SHALL be retained as a new immutable version with its actor. A batch SHALL hold a default location and no default quantity: a lot's quantity reading `inherit` SHALL mean nobody has given one. An edit that omits a field SHALL insert no selection for it, and every accepted edit SHALL be retained as exact canonical command bytes with their digest.

#### Scenario: Omitted field keeps an explicit clear

- **GIVEN** a lot whose quantity was explicitly cleared
- **WHEN** only its label is edited
- **THEN** its quantity still reads `clear`.

#### Scenario: Inherit follows the default, explicit values do not

- **GIVEN** lot A inheriting location and lot B with an explicit location
- **WHEN** the batch default location changes
- **THEN** A still reads `inherit`, B keeps its explicit location, and the default reads the new value.

#### Scenario: A quantity nobody gave

- **GIVEN** an operator's lot with no quantity of its own
- **WHEN** the operator opens it in Review
- **THEN** its quantity reads "Not given", and approval asks for one.

#### Scenario: A default cannot inherit

- **GIVEN** a batch
- **WHEN** its default location is set to `inherit`
- **THEN** the edit is refused with 400 and the batch revision is unchanged.

#### Scenario: History retained

- **GIVEN** five successive quantity selections on one lot
- **WHEN** the selection table is read
- **THEN** all five versions remain, and update or delete of notes, selections, observations, revisions or sources is refused as immutable authority.
