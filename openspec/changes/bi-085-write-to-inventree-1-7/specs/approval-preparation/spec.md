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
