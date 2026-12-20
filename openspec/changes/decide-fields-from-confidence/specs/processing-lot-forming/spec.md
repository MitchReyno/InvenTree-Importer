## MODIFIED Requirements

### Requirement: Agent-attributed lot writes stay within draft authority

The system SHALL record each agent-created observation, lot, observation link and Part link as a capture revision attributed to the agent session. Agent writes MUST NOT set counted quantities or other human-only values, approve anything, or bypass Review before inventory effects. A `/7` estimate SHALL fill Review's quantity by its outcome. It SHALL be planned for import as the lot's quantity only when the app's rule accepts it; a provisional or held estimate SHALL need the operator's confirmation, answer or replacement before approval.

#### Scenario: Estimated count only

- **GIVEN** a lead session on an input earlier than `/7` proposes a lot with a count of 50
- **WHEN** the lot is created
- **THEN** its quantity is an estimated suggestion attributed to the session, and Review still requires the operator to accept or replace it before approval.

#### Scenario: Estimate from the typed output

- **GIVEN** a `/7` Examine session
- **WHEN** it proposes a lot with a count, retries without the count, and then publishes the created lot's facts with a quantity of 50 at Medium
- **THEN** the first call is refused naming the count argument, the retry creates the lot, and the estimate of 50 reaches Review attributed to the session as a provisional value that the operator must confirm or replace before approval.

#### Scenario: An accepted estimate

- **GIVEN** a `/7` Examine session that publishes a lot's facts with a quantity of 100 at High from a label photo
- **WHEN** the operator prepares the lot
- **THEN** the quantity of 100 is planned as the lot's, attributed to the session, and the lot's stored quantity is not changed by the agent.
