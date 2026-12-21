## ADDED Requirements

### Requirement: Agent questions and problems that block approval

A lot with an open question its session marked as blocking approval SHALL raise the blocking issue `question_unanswered`, and a lot with an open problem a session flagged SHALL raise `agent_problem_open`. Approval SHALL refuse a preparation made before either was raised.

#### Scenario: A problem flagged after preparation

- **GIVEN** a prepared lot with no blocking issue
- **WHEN** Research flags a problem on it, and the operator then approves
- **THEN** approval is refused, and preparing again shows `agent_problem_open`

#### Scenario: The question is answered

- **GIVEN** a lot blocked by `question_unanswered`
- **WHEN** the operator answers the question
- **THEN** the issue clears and the lot can be prepared

#### Scenario: A retired lot

- **GIVEN** a lot with an open flagged problem
- **WHEN** the operator retires the lot
- **THEN** the problem blocks nothing

### Requirement: Preparation catches a value change no notice covered

Before deriving its plan, preparation and approval SHALL work out, for the selected `/7` lots, every current output whose named value has changed, make it stale and tell its session, and tell every override no notice has told, so no plan uses an output resting on a changed value, even when the write that changed the value told nobody.

#### Scenario: A missed writer

- **GIVEN** a Research output naming lot A's packaging, and a write that changed the packaging without telling anyone
- **WHEN** the operator prepares lot A
- **THEN** the output is stale before the plan is derived, its session gets one `value` notice, and the plan does not use the output

#### Scenario: An override no writer told

- **GIVEN** a lot whose operator manufacturer differs from the agent manufacturer now in force, and no `override` notice for that pair
- **WHEN** the operator prepares the lot
- **THEN** the originating session gets one `override` notice before the plan is derived
