# Capability delta

## ADDED Requirements

### Requirement: Category pickers search InvenTree

Every control that chooses a category SHALL list the batch's categories and category drafts, and SHALL search the configured InvenTree by name, path or exact ID, within the bounds of the location and supplier pickers. Each InvenTree category SHALL be shown with its path. The batch's own categories SHALL stay on offer when InvenTree can't be searched.

#### Scenario: Same name under two parents

- **GIVEN** InvenTree has "Memory" under "Integrated circuits" and under "Modules"
- **WHEN** the operator searches for "memory"
- **THEN** both are listed, each with its path, and after either is read into the batch the picker still tells them apart

#### Scenario: InvenTree unavailable

- **GIVEN** a batch that holds one category, and InvenTree unreachable
- **WHEN** the operator opens the picker and types
- **THEN** the batch's category can still be chosen, and the picker says InvenTree can't be searched rather than that nothing matches

### Requirement: A chosen category is read into the batch

Choosing an InvenTree category the batch doesn't hold SHALL read it into the batch before it becomes the choice. When that read fails, the earlier choice SHALL be kept and the failure said beside the picker.

#### Scenario: First category in a new batch

- **GIVEN** a new batch with no categories, and an identity answer that starts a Part
- **WHEN** the operator types "diode" under Category and picks "Diodes" at "Semiconductors/Diodes"
- **THEN** the category is read into the batch and chosen, the rest of the answer is kept, and the Part can be started with it

#### Scenario: A later choice overtakes a read

- **GIVEN** a category being read into the batch after the operator picked it
- **WHEN** the operator picks another category before the read finishes
- **THEN** the later pick stands when the first read arrives

### Requirement: Categories that hold only subcategories

A category that InvenTree marks as holding only subcategories SHALL be listed but not selectable for a Part, and SHALL be selectable as a new category's parent.

#### Scenario: Parent-only category

- **GIVEN** InvenTree marks "Semiconductors" as holding only subcategories
- **WHEN** it is found from a Part's category picker, and from a new category's parent picker
- **THEN** the first lists it as unavailable for Parts, and the second lets it be chosen

#### Scenario: Parent-only category already in the batch

- **GIVEN** the operator chose "Semiconductors", which holds only subcategories, as a new category's parent
- **WHEN** they open a Part's category picker, with InvenTree unreachable
- **THEN** "Semiconductors" is listed and can't be chosen

#### Scenario: Category opened to Parts since

- **GIVEN** a batch that read "Semiconductors" while it held only subcategories, and InvenTree now lets Parts in it
- **WHEN** the operator searches for it in a Part's picker
- **THEN** it can be chosen, and choosing it reads it again
