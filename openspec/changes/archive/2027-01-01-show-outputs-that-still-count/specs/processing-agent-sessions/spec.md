## ADDED Requirements

### Requirement: Outputs count by lot, not by attempt

The Processing read SHALL show the newest output of each kind for its lot, as current, provisional or stale, whichever of the lot's attempts published it. Newest SHALL mean from the attempt that took the lot last, then published last. An older output, or one of a retired lot, SHALL be shown only while its attempt is the job's current one, and then as stale. Review's values, field questions and plans SHALL use no output shown as stale.

#### Scenario: A lot started fresh

- **GIVEN** a lot whose failed session published a Research output that is not stale
- **WHEN** the operator starts it fresh and no session has claimed it, or the new one has published nothing
- **THEN** Processing lists the lot with that output as it was, and Review still uses its values.

#### Scenario: The new session publishes

- **GIVEN** that lot, whose new session then publishes a Research output
- **WHEN** Processing and Review are read
- **THEN** only the new output counts, and nothing is offered from the earlier one.

#### Scenario: The new session finishes without that kind

- **GIVEN** a lot started fresh, whose new session publishes an identity amendment and finishes with no Research output
- **WHEN** Processing is read
- **THEN** the earlier Research output is still shown beside the amendment
- **AND** it counts until something makes it stale, as the amendment does once Match merges it and the identity changes.

#### Scenario: The newest goes stale

- **GIVEN** a lot with two Research outputs, the newer of which goes stale
- **WHEN** Processing and Review are read
- **THEN** the newer is shown as stale, the older doesn't count, and Review is offered values from neither.

### Requirement: A kept output replaces what it was kept from

An output a session kept SHALL count as the newest of its kind for its lot, and the output it was kept from SHALL NOT be offered beside it. When the newest output of a kind no longer holds, the session SHALL be asked to decide on it even if an older one still holds. Keeping that older output SHALL store a copy.

#### Scenario: An older output still holds

- **GIVEN** a lot whose session published output A and then output B, and what B relies on changes while what A relies on doesn't
- **WHEN** the session keeps A
- **THEN** a copy of A is stored and is the lot's only output of that kind that counts.

### Requirement: An identity amendment counts while Match holds it

Research's identity amendments add to each other. Each SHALL be shown as current or provisional while it is not stale and Match holds it: in the lot's identity, waiting to be applied, or with its question open. One that was refused or dropped SHALL NOT count again.

#### Scenario: An amendment Match dropped

- **GIVEN** an amendment from an earlier attempt that Match merged, and a new Examine identity that replaced what it was merged into
- **WHEN** Processing is read
- **THEN** the amendment is not shown.

### Requirement: A limit never drops an output silently

A limit on how many outputs a job shows SHALL apply only after they are chosen. A job over it SHALL fail the read.

#### Scenario: Many replaced outputs

- **GIVEN** a lot whose sessions published more outputs than the limit, all but a few of them replaced
- **WHEN** Processing is read
- **THEN** the newest of each kind is shown.

### Requirement: A lot whose wait ended stays listed

The Processing read SHALL list a lot job that has no current attempt because its wait for a session ended, when a session took it before and its lot is not retired. It SHALL show the job in its own state, with the outputs that still count and nothing to cancel. A job no session ever took SHALL NOT be listed once its wait ends.

#### Scenario: Cancelled while waiting

- **GIVEN** a lot with a Research output, started fresh and waiting for a session
- **WHEN** the operator cancels the wait
- **THEN** Processing lists the lot as cancelled with its Research output.

#### Scenario: Never had a session

- **GIVEN** a lot waiting for its first session
- **WHEN** the operator cancels the wait
- **THEN** Processing does not list the job.
