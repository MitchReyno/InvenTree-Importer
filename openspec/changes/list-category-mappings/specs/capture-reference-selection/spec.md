# Capability delta

## ADDED Requirements

### Requirement: Mapping pickers list InvenTree's mappings

Where a form asks for the mapping between a category and a parameter template, the picker SHALL list InvenTree's mapping for the two when both are chosen and the batch has read none. It SHALL list no mapping of another category or template. That includes those of parent categories, which a Part in the category can't use. It SHALL NOT choose one by itself.

#### Scenario: Adding a parameter in a new batch

- **GIVEN** a Part in the category "Resistors", a batch that has read no mappings, and InvenTree maps "Resistors" to "Tolerance"
- **WHEN** the operator adds the parameter "Tolerance" and opens the mapping picker
- **THEN** the mapping is listed, and picking it reads it into the batch and makes it the choice

#### Scenario: No mapping in InvenTree

- **GIVEN** InvenTree maps only the parent of "Resistors" to "Tolerance"
- **WHEN** the operator chooses "Tolerance" for a Part in "Resistors"
- **THEN** the picker says InvenTree has no mapping for the template in this category

#### Scenario: InvenTree can't be read

- **GIVEN** a form that offers a mapping drafted in this batch
- **WHEN** InvenTree's mappings can't be read
- **THEN** the picker says so, and the drafted one can still be chosen

### Requirement: A mapping that stops fitting holds the save

A form SHALL save a chosen mapping only while the batch's latest read of it maps the chosen category and template. Otherwise the picker SHALL say so, and the form SHALL NOT save until the operator chooses again or removes what needed the mapping.

#### Scenario: Mapping read again for another template

- **GIVEN** the "Use another template" form with a mapping chosen for each category
- **WHEN** the batch reads one of those mappings again, and InvenTree has since given it another template
- **THEN** its picker says it no longer fits, and the form can't be saved until another choice is made there

#### Scenario: Moving a Part to another category

- **GIVEN** a Part with one parameter, and InvenTree maps the new category to the parameter's template
- **WHEN** the operator chooses the category under "Move to category" in a batch that has read no mappings
- **THEN** the mapping is listed for the parameter, and the move can be saved once it is picked and read

### Requirement: A chosen mapping is read into the batch

Picking a mapping found in InvenTree SHALL read it into the batch. It becomes the choice only if it still maps the chosen category and template. Otherwise the earlier choice SHALL be kept and the picker SHALL say why.

#### Scenario: Template changed during the read

- **GIVEN** a mapping being read for one template
- **WHEN** the operator chooses another template before the read ends
- **THEN** the mapping doesn't become the choice

#### Scenario: Mapping changed since the list was loaded

- **GIVEN** a listed mapping that InvenTree has since given another template
- **WHEN** the operator picks it
- **THEN** the earlier choice is kept, and the picker says it now maps another category or template

## MODIFIED Requirements

### Requirement: Forms that change several Parts search InvenTree

The forms that replace a company, or a parameter template, on the Parts using it SHALL search InvenTree as the pickers for one Part do. They SHALL NOT offer the record being replaced.

#### Scenario: Replacing a supplier in a new batch

- **GIVEN** a batch that has read one supplier, used by two Parts, and InvenTree has the supplier "Mouser"
- **WHEN** the operator searches for "mouser" in the supplier's "Use another supplier" picker, picks it and saves
- **THEN** it is read into the batch, and both Parts use it

#### Scenario: Replacing a template

- **GIVEN** a batch that has read one parameter template, and InvenTree has an enabled template "Tolerance" for Parts
- **WHEN** the operator picks "Tolerance" in the template's "Use another template" picker
- **THEN** it is read into the batch and becomes the choice, and the form asks for a mapping in each InvenTree category its Parts use
