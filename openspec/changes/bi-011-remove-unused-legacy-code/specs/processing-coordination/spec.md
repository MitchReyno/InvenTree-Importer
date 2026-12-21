## MODIFIED Requirements

### Requirement: Processing start command

Starting Processing SHALL require an idempotency key and the expected capture revision, and SHALL refuse an archived batch, a retired lot, or a selection that names no stage the batch's pipeline starts. A start can name Research and Images.

A start SHALL start only Research and Images, and only the lot stages Match allows, in the mode Match's outcome sets, as processing-match specifies. A lot stage Match holds SHALL be skipped, and when no selected lot stage qualifies the start SHALL fail with `match_waiting` (409). The accepted lot stages SHALL wait unclaimed for a lot group, and the receipt SHALL name their jobs with no attempt IDs.

An attempt MUST NOT be sealed unless a private processing-channel secret is configured, and a command that would seal one, such as starting a fresh session for a job, SHALL fail with `processing_channel_unconfigured` (503).

#### Scenario: Channel secret missing

- **GIVEN** no processing-channel secret of at least 32 bytes is configured, and a Research job of a lot Match allows
- **WHEN** the operator starts a fresh session for the job
- **THEN** the request fails with `processing_channel_unconfigured` (503) and nothing is queued, while retained reads and cancellation still work.

#### Scenario: Start several stages

- **GIVEN** a lot whose Match outcome allows Research and Images
- **WHEN** the operator starts Research and Images for it
- **THEN** two jobs wait unclaimed for a lot group, neither depends on the other's attempt, and the receipt names both jobs with no attempt IDs.

#### Scenario: Start under `/7`

- **GIVEN** a batch with one lot whose Match outcome allows Research and Images, and one lot Match holds
- **WHEN** the operator starts Research and Images for both
- **THEN** the first lot's two jobs wait unclaimed for a lot group, the held lot is skipped, and the receipt names the two jobs with no attempt IDs.

#### Scenario: Match holds every selected lot

- **GIVEN** a batch whose selected lots Match all holds
- **WHEN** the operator starts Research for them
- **THEN** the start fails with `match_waiting` (409) and nothing is queued.

#### Scenario: No stage the pipeline starts

- **GIVEN** any batch
- **WHEN** a start names only Inventory
- **THEN** the request is refused, because no pipeline has an Inventory stage, and nothing is queued.

#### Scenario: Removed stage name

- **GIVEN** any batch
- **WHEN** a start names `reading`, `identifying` or `inventory`
- **THEN** the request is refused and nothing is queued.

#### Scenario: Retired lot in the selection

- **GIVEN** a lot that was split or merged before approval
- **WHEN** a start names it, alone or with an active lot
- **THEN** the start fails with `subject_retired` (409) and nothing is queued.

#### Scenario: Replay after a lost response

- **GIVEN** a start already committed with idempotency key K
- **WHEN** the browser resends the same payload with K
- **THEN** the original receipt is returned; resending a changed payload with K fails with `payload_conflict`.
