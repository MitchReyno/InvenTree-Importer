## ADDED Requirements

### Requirement: New parameter templates on a designated server

Preparation for a designated server SHALL block a lot whose plan would create a parameter template, naming the template and saying to create it in InvenTree first, because InvenTree lets only staff users create one. The operator SHALL be able to use the template once it exists, without entering the lot's values again. A plan for an owned fake is unaffected.

#### Scenario: Drafted template on a real server

- **GIVEN** a lot that uses a drafted parameter template, and a designated server
- **WHEN** the operator prepares it
- **THEN** approval is blocked with an issue that names the template and says to create it in InvenTree first, and nothing is sent.

#### Scenario: Template created since

- **GIVEN** that lot, and a template of the same name since created in InvenTree
- **WHEN** the operator chooses the existing template for it and prepares again
- **THEN** the issue is gone and the lot's parameter value is unchanged.

### Requirement: Stock notes InvenTree would change

Preparation SHALL block a lot whose stock notes InvenTree would change or remove part of when saving, with `stock_text_unsupported` naming the lot and its notes. Text that InvenTree keeps once it is encoded SHALL NOT be blocked by this rule.

#### Scenario: Ordinary comparison signs

- **GIVEN** a lot whose stock notes are `Leads < 5 mm & bent`
- **WHEN** the operator prepares it
- **THEN** it isn't blocked for its notes.

#### Scenario: Text InvenTree removes

- **GIVEN** a lot whose stock notes hold text InvenTree removes when it saves a note
- **WHEN** the operator prepares it
- **THEN** preparation is blocked with `stock_text_unsupported`, naming the lot and its stock notes.
