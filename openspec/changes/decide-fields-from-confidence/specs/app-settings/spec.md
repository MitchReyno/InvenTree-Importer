## ADDED Requirements

### Requirement: Settings decide doubtful values

Settings › Agents SHALL offer what an Examine value at Low confidence does, provisional (the default) or holding, and which of quantity, packaging, date code, condition and NOS signals are important (quantity by default). MPN and manufacturer SHALL be shown as always important, and quantity SHALL be described as holding approval only. Both settings SHALL save with the rest of the page, and a saved change SHALL change every value's outcome when it is next read.

#### Scenario: Low values hold

- **GIVEN** a lot whose condition is Low, with an open question, while condition is important
- **WHEN** the operator sets Low values to holding and saves
- **THEN** the condition holds the lot's approval until the question is answered

#### Scenario: Identity cannot be made unimportant

- **GIVEN** Settings › Agents
- **WHEN** the operator looks at the important fields
- **THEN** MPN and manufacturer are shown as always important, with no control to change them
