## ADDED Requirements

### Requirement: A value's outcome shows on the value

An agent's value SHALL keep its chip as it is and show its outcome on the value itself. A provisional value SHALL be italic with a dashed underline and a trailing `?` that is not part of the copied text, and a full row SHALL add "Unconfirmed" after it. A held value SHALL be muted, without the underline. No outcome SHALL rely on colour alone, and the reason a value is provisional SHALL be read in its chip's popover.

#### Scenario: A provisional value

- **GIVEN** a condition "new, unused" at Medium
- **WHEN** the lot's row renders
- **THEN** the condition is italic with a dashed underline and a trailing `?`, copying it gives "new, unused", and its chip's popover gives the reason it is unconfirmed

#### Scenario: A provisional value that does not block

- **GIVEN** a started Part with Research's parameter "Package SOD-123" at Medium
- **WHEN** the operator opens its chip's popover
- **THEN** the popover gives the reason it is unconfirmed and says it is not imported unless confirmed

### Requirement: Questions and holds show under the row

A field that is asked about or holds work SHALL have a line under its row with an icon, a label naming what waits ("Question", "Holds Research and Images", "Holds approval"), the question on one line with the full text in its tooltip, and an Answer button. A question that holds work SHALL show only as the hold. In a compact table the line SHALL be a sub-row with an "Answer ›" pill, and the whole sub-row SHALL open the question.

#### Scenario: A provisional value with a question

- **GIVEN** a quantity of 50 at Low, while Low values are provisional
- **WHEN** the lot's row renders
- **THEN** 50 is italic with a dashed underline and a trailing `?`, "Unconfirmed" follows it, and a question line under the row reads "Question" with the prompt and an Answer button

#### Scenario: A hold in a table

- **GIVEN** a lot whose MPN is Low while Low values hold
- **WHEN** the records table renders
- **THEN** the MPN cell is muted and a sub-row under it reads "Holds Research and Images" with the prompt and an "Answer ›" pill

### Requirement: Questions and holds have their own colours

A question's line SHALL use the accent colour and a hold's the hold colour, a status colour used only for what holds work or approval, in both themes. Their text SHALL meet a contrast of 4.5:1 on its ground.

#### Scenario: A question and a hold in one lot

- **GIVEN** a lot with a question on its quantity and a hold on its MPN
- **WHEN** the lot's rows render
- **THEN** the question's line is blue and the hold's orange, each with its own icon and label
