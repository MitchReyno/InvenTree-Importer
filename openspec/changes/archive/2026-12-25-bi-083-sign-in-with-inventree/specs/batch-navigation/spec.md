## MODIFIED Requirements

### Requirement: Phone header

At phone width the masthead SHALL hold the brand, the Dev mode badge in development-key mode, an agents status button and a menu button carrying a connection status dot, each with at least a 40px target. The agents status button shows the AI mark, a spinner while work runs and one segment per step, and opens the activity details. The menu holds Agents, Settings, the server details with Open InvenTree, theme and, in sign-in mode, the account. When the page scrolls, the batch title SHALL condense to one sticky row (back, title, need-you count, compact status button, menu), with the sub-tabs kept below it.

#### Scenario: Status stays reachable while scrolled

- **GIVEN** a 390px viewport on Processing with agents running
- **WHEN** the operator scrolls down the page
- **THEN** the condensed row shows the status button and need-you count, both operable, with no horizontal page scroll
