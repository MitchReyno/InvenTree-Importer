# Capability delta

## ADDED Requirements

### Requirement: A new category says whether InvenTree was checked

When Research publishes a new category, the server SHALL record what the session's own searches established about its name:

- **name taken:** any of them returned a category with that name, in any case;
- **checked:** otherwise, one whose words are all in the proposed name was answered in full;
- **unchecked:** anything else, including no search, no answer or a partial list.

The record SHALL come from the server, never from the agent.

#### Scenario: Searched and absent

- **GIVEN** Research searched for "zener" in full and proposed "Zener diodes"
- **WHEN** the proposal is published
- **THEN** it is recorded as checked

#### Scenario: A quoted search

- **GIVEN** Research's only search was `"zener diodes"`, in quotes, which InvenTree reads as one word
- **WHEN** it publishes a new "Zener diodes"
- **THEN** it is recorded as unchecked

#### Scenario: The agent's word

- **GIVEN** a Research session that made no search
- **WHEN** it publishes a new category whose reason says InvenTree has none
- **THEN** it is recorded as unchecked

### Requirement: Review shows an unchecked new category

Review and Processing SHALL say beside a proposed new category when it is unchecked or its name is taken. This SHALL NOT block a draft, since the check before a plan is prepared still applies.

#### Scenario: InvenTree was unreachable

- **GIVEN** Research proposed "Diodes" as new after its search went unanswered
- **WHEN** the operator opens the Part in Review
- **THEN** the proposed category says it wasn't checked against InvenTree, and the category picker beside it can search

#### Scenario: Checked

- **GIVEN** a new category recorded as checked
- **WHEN** the operator opens the Part
- **THEN** nothing is said beside it

#### Scenario: Name taken elsewhere in the tree

- **GIVEN** Research's search for "module memory" returned "Modules/Memory" and it proposed a new "Memory"
- **WHEN** the operator opens the Part
- **THEN** the proposed category says InvenTree already has one with that name

#### Scenario: A proposal from before this change

- **GIVEN** a retained proposal with a new category and no recorded check
- **WHEN** it is shown
- **THEN** no mark is shown, because nothing is known
