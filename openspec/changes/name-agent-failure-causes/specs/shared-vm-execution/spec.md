## MODIFIED Requirements

### Requirement: Guest-reported provider error

A guest turn that ends with a provider error SHALL send the provider's error kind, result type and HTTP status with its failure outcome, using the same fixed list as the session failure. In a tool session the provider runs in the tool worker, which passes the error to its supervisor; the supervisor and the host each accept only listed values. A turn settled from the guest journal after a lost connection SHALL settle with the provider error the guest journalled beside its outcome, checked against the same fixed list, when that record is present and usable for the entry at the time it is read, even if the record's cause is dropped. Each field is kept or dropped on its own: a dropped provider error leaves a usable cause. Without a usable record the turn SHALL settle with its outcome alone.

#### Scenario: Failed provider turn in the guest

- **GIVEN** a VM turn whose Claude result fails with the error kind `invalid_request`
- **WHEN** the guest sends its failure outcome
- **THEN** the host retains `agent_turn_failed` with that provider error kind.

#### Scenario: Unlisted value from the guest

- **GIVEN** a guest frame whose provider error kind is not on the fixed list
- **WHEN** the host settles the turn
- **THEN** the failure is retained with the provider error kind `unknown`.

#### Scenario: Settled from the journal with a provider error

- **GIVEN** a turn whose connection was lost, and whose guest journalled the provider error kind `rate_limit` in a valid record beside its outcome
- **WHEN** the host settles it from the journal probe
- **THEN** it retains `agent_turn_failed` with that provider error kind, as it would have from the final report.

#### Scenario: Settled from the journal

- **GIVEN** a turn whose connection was lost, and either a journal entry with no valid record beside its outcome (journalled by a guest from before this change, with a record that couldn't be written, read or used, removed before the record was renamed to its final name, or read before the guest published its record) or a coordinator from before this change that reads only the outcome
- **WHEN** the host settles it
- **THEN** it settles with the journaled outcome and no provider error, as before.

#### Scenario: A journalled provider error beside a dropped cause

- **GIVEN** a turn whose connection was lost, and whose guest's record holds the provider error kind `rate_limit` and a cause the host doesn't register
- **WHEN** the host settles it from the journal probe
- **THEN** it retains `agent_turn_failed` with that provider error kind and without the cause, and the dropped cause is logged without its value.

#### Scenario: A journalled cause beside a dropped provider error

- **GIVEN** a turn whose connection was lost, and whose guest's record holds a registered cause and a provider error that isn't an object
- **WHEN** the host settles it from the journal probe
- **THEN** it retains `agent_turn_failed` with that cause and no provider error, and the dropped provider error is logged without its value.
