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
