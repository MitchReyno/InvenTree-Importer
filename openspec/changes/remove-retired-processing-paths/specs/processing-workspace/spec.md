# Capability delta

## MODIFIED Requirements

### Requirement: Answer kinds in the drawer

A choice step SHALL show each option as a card the operator picks, and picking SHALL NOT send; where the agent allows it, "Something else…" SHALL take text instead. A number step SHALL take the quantity and whether it was counted or estimated, check the value as it is typed with a plain fix, and offer "Answer in words". A text step SHALL take up to 2048 characters.

#### Scenario: Prose in a number step

- **GIVEN** a number step
- **WHEN** the operator types "about 380"
- **THEN** the field shows "Enter just the number, like 380. Choose “Estimated” if it isn't an exact count." before anything is sent, and Next stays unavailable until the value is a number or the step is answered in words.

#### Scenario: Answer in words

- **GIVEN** a number step the operator can't count
- **WHEN** they choose "Answer in words" and write "Still sealed in the reel"
- **THEN** that step sends text, the lot's quantity is unchanged, and the session receives the words.

#### Scenario: Earlier question format

- **GIVEN** an open session question with one quantity or clarification prompt
- **WHEN** the drawer shows it
- **THEN** it is a one-step `/2` number or text question, answered through the same stepped answer as every other question. No other answer format is sent.

## REMOVED Requirements

### Requirement: Works before agent sessions exist

**Reason**: Every profile now runs agent sessions, so there is no profile whose Processing shows only retained single-result jobs.

**Migration**: None. Retained `reading` and `identifying` jobs are test data and are removed with their batches.
