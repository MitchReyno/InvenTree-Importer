## MODIFIED Requirements

### Requirement: Failed rows offer recovery

A session row whose current attempt failed SHALL offer Start fresh, Open session, Failure details, Raw output and, for a lot session, Open lot in Review. Start fresh SHALL run only under a current read of the batch and SHALL show as unavailable, with the reason, where the batch can't start the session again, such as an archived batch or a retired lot. Opening failure details or raw output SHALL NOT start a retry.

#### Scenario: Failed row recovery

- **GIVEN** a Research session whose latest attempt failed
- **WHEN** its row is shown
- **THEN** it offers Start fresh, Open session, Failure details, Raw output and Open lot in Review, and its title opens the session.
