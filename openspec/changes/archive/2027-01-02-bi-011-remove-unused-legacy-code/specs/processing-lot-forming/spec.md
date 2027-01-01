## MODIFIED Requirements

### Requirement: Agent-attributed lot writes stay within draft authority

The system SHALL record each agent-created observation, lot, observation link and Part link as a capture revision attributed to the agent session. Agent writes MUST NOT set counted quantities or other human-only values, approve anything, or bypass Review before inventory effects. A `/7` estimate SHALL fill Review's quantity by its outcome. It SHALL be planned for import as the lot's quantity only when the app's rule accepts it; a provisional or held estimate SHALL need the operator's confirmation, answer or replacement before approval.

#### Scenario: Estimated count only

- **GIVEN** an Examine lead session that created a lot and published its facts with a quantity of 50 at Medium
- **WHEN** the operator opens the lot in Review
- **THEN** the quantity shows as an estimate attributed to the session, the lot itself still holds no quantity (it reads `inherit`), and nothing is approved.

#### Scenario: Estimate from the typed output

- **GIVEN** a `/7` Examine session
- **WHEN** it proposes a lot with a count, retries without the count, and then publishes the created lot's facts with a quantity of 50 at Medium
- **THEN** the first call is refused naming the count argument, the retry creates the lot, and the estimate of 50 reaches Review attributed to the session as a provisional value that the operator must confirm or replace before approval.

#### Scenario: An accepted estimate

- **GIVEN** a `/7` Examine session that publishes a lot's facts with a quantity of 100 at High from a label photo
- **WHEN** the operator prepares the lot
- **THEN** the quantity of 100 is planned as the lot's, attributed to the session, and the lot's stored quantity is not changed by the agent.

### Requirement: One Examine lead session per batch

When a batch has ready evidence that no observation covers, and no evidence has become ready for a quiet period, the system SHALL queue one Examine lead session for the batch. The default quiet period is 20 seconds. At most one lead session per batch SHALL be active or queued. It SHALL NOT start for an archived batch, or, under a provider profile, when no agent default is saved; a synthetic session needs no saved default. A finished lead session SHALL be resumed, not replaced, when new work arrives for it.

#### Scenario: Photos finish preparing

- **GIVEN** a batch with six ready photos and no lots
- **WHEN** the quiet period passes after the last preview is ready
- **THEN** exactly one Examine lead session is queued for the batch, and Processing and Capture show it.

#### Scenario: More photos arrive during the quiet period

- **GIVEN** a pending quiet period
- **WHEN** another photo becomes ready
- **THEN** the quiet period restarts, and no second lead session is queued.

#### Scenario: Synthetic lead without a saved default

- **GIVEN** the `synthetic-session/1` profile, no saved Agent settings and a batch with ready photos and no lots
- **WHEN** the quiet period passes
- **THEN** one Examine lead session is queued for the batch.
