## MODIFIED Requirements

### Requirement: Structured session questions

The `ask` tool SHALL take one question: its subject, its reason, the fields it affects and 1–4 steps. Each step SHALL carry a prompt, an answer kind (choice, number or text) and the assumption the agent continues with. A choice step SHALL carry 2–6 options, each with a stable ID, a label of up to 80 characters and an optional detail of up to 160, and whether "Something else" is allowed. A number step SHALL be about one live lot and MAY suggest 1–5 different quantities, most likely first, each with an optional reason of up to 160 characters.

#### Scenario: Valid choice question

- **GIVEN** a Research session unsure between ATmega328P-AU and ATmega328PB-AU
- **WHEN** it calls ask with one choice step offering both, assuming ATmega328P-AU
- **THEN** the question is stored open, the tool returns its ID, and the session keeps working.

#### Scenario: Invalid structure

- **GIVEN** an ask with duplicate option IDs or suggested quantities, an option label over 80 characters, or a step without an assumption
- **WHEN** the tool server validates it
- **THEN** it returns a correctable validation result with issues naming the step and field, and nothing is stored.

### Requirement: A field question's step

A field question's values to choose from SHALL be those the field's operator edit accepts: the agent's value as "Keep" when it does, then the alternatives it accepts. With two to six it SHALL be a choice of them, taking a typed answer when the field is the quantity, the material allows one or the field has no value. One with more than six SHALL offer the first six and a typed answer. One with one value or none SHALL be a typed answer, a number for quantity.

#### Scenario: Nothing to choose from

- **GIVEN** a lot whose date code Examine could not determine, with no alternatives
- **WHEN** the lead publishes the lot's facts with a prompt and a figure of the label
- **THEN** the lot shows a question asking for the date code as typed text, with the figure

#### Scenario: Figures

- **GIVEN** a lot whose date code Examine could not determine, with a figure of the label in its material
- **WHEN** the operator opens the question
- **THEN** the figure is shown, rendered from the proposal's recipe

#### Scenario: A figure outlasts the render sweep

- **GIVEN** a lot's date code question with a figure, unanswered for two days
- **WHEN** the render sweep runs
- **THEN** the figure's render is kept, and the question still shows it

#### Scenario: Options carry their evidence

- **GIVEN** an identity with three MPN candidates, the first at Low
- **WHEN** the lot's MPN question is shown
- **THEN** each option gives its candidate's level, sources and reason

#### Scenario: One value only

- **GIVEN** a lead that gives a quantity of 50 at Low with no alternatives
- **WHEN** it publishes the lot's facts
- **THEN** the question asks for a number, and its assumption says 50 is used until it is answered
