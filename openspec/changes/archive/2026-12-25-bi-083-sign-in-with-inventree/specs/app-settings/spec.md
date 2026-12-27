## MODIFIED Requirements

### Requirement: Settings page and navigation

The masthead SHALL end with an icon-only Settings button (`aria-label` "Settings") that opens Settings. In sign-in mode the Account button follows it.

**Section nav.** Settings SHALL show a section nav: Agents, InvenTree, Batch defaults, Appearance, Developer. Under the Agents link it SHALL list sub-nav links to the Agents subsections:

- Providers
- Sessions
- Provider and model per step
- Instructions
- Descriptions and naming
- Tag suggestions
- Web research

Each subsection link SHALL have its own route, `#settings/agents/<subsection>`. It SHALL open Settings › Agents scrolled to that subsection, with the link marked current. The nav SHALL start with a back link that names the screen Settings was opened from and returns to it, falling back to "Back to Batches" when there is no earlier screen.

**Routes.**

- The existing `#settings` route SHALL open Settings › Agents.
- `#settings/descriptions` SHALL open the Descriptions and naming subsection.
- The Agents page's "Agent settings" action SHALL open Settings › Agents.

#### Scenario: Open and leave Settings

- **GIVEN** the operator is on Review › Records in a batch
- **WHEN** they open Settings from the masthead and then use the back link
- **THEN** the back link read "Back to <batch> › Review" and returns to Review › Records with any unsaved drafts still protected by the existing navigation guard

#### Scenario: Direct link

- **GIVEN** a bookmarked `#settings` link
- **WHEN** it is opened in a new tab
- **THEN** Settings › Agents opens and the back link reads "Back to Batches"

#### Scenario: Agents sub-nav

- **GIVEN** Settings › Agents is open
- **WHEN** the operator activates "Descriptions and naming" under the Agents link
- **THEN** the route becomes `#settings/agents/descriptions`, the page scrolls to that subsection, focus moves to its heading and the sub-nav link is marked current

#### Scenario: Old descriptions link

- **GIVEN** a bookmarked `#settings/descriptions` link
- **WHEN** it is opened
- **THEN** Settings › Agents opens at the Descriptions and naming subsection
