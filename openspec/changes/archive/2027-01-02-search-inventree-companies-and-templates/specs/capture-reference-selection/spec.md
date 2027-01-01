# Capability delta

## ADDED Requirements

### Requirement: Company and template pickers search InvenTree

Every control that chooses an existing manufacturer, supplier or parameter template for one Part, other than the one that asks which of several manufacturers with the same name was meant, SHALL list the batch's own that fit, other than one whose ID is typed and which InvenTree says it can't offer, and its drafts where the control takes them. It SHALL search the configured InvenTree by name or exact ID, within the bounds of the category pickers. An InvenTree record SHALL be offered only if the picker or the batch has read it as one that fits: a company with the role asked for, or a template that is enabled and applies to Parts. What is offered can therefore be out of date, and one the batch doesn't hold is checked again when it is chosen. The batch's own SHALL stay on offer when InvenTree can't be searched.

#### Scenario: First manufacturer in a new batch

- **GIVEN** a batch that has read no companies, and InvenTree has the manufacturer "Nexperia"
- **WHEN** the operator types "nexp" in a Part's manufacturer picker
- **THEN** "Nexperia" is listed with its ID and can be chosen

#### Scenario: Company without the role

- **GIVEN** "Acme" is only a supplier in InvenTree, and neither the picker nor the batch has read it as a manufacturer
- **WHEN** the operator searches for "acme", or its ID, in a manufacturer picker
- **THEN** it isn't offered

#### Scenario: Template that Parts can't use

- **GIVEN** InvenTree has a disabled template "Tolerance" and a template "Lead time" for companies only, and neither the picker nor the batch has read either as one Parts can use
- **WHEN** the operator searches for either in a template picker
- **THEN** neither is offered

#### Scenario: InvenTree unavailable

- **GIVEN** a batch that has read one supplier, and InvenTree unreachable
- **WHEN** the operator opens a supplier picker and types part of that supplier's name
- **THEN** the batch's supplier can still be chosen, and the picker says InvenTree can't be searched

### Requirement: A chosen company or template is read into the batch

Choosing an InvenTree company or template the batch doesn't hold SHALL read it into the batch before it becomes the choice, and the form SHALL NOT save while the latest pick is being read. When that read fails, or finds that the record no longer fits, the earlier choice SHALL be kept and the picker SHALL say so. In a form that replaces the company saved for a Part, one saved by someone else during the read SHALL be shown once the page has read it and the pick's read has ended, and SHALL NOT be replaced until the operator chooses to.

#### Scenario: Supplier chosen for a Part

- **GIVEN** a batch that has read no companies, and a Part with no supplier
- **WHEN** the operator picks a supplier found in InvenTree and enters an SKU
- **THEN** the supplier is read into the batch, and saving gives the Part that supplier and SKU

#### Scenario: Read fails

- **GIVEN** a form with a manufacturer chosen
- **WHEN** the operator picks another found in InvenTree and it can't be read
- **THEN** the first manufacturer stays chosen, and the picker says the other couldn't be read

#### Scenario: Role removed since the list was loaded

- **GIVEN** a company listed from InvenTree as a manufacturer, which InvenTree has since stopped marking as one
- **WHEN** the operator picks it
- **THEN** the earlier choice is kept, and the picker says the company isn't a manufacturer now

#### Scenario: Supplier changed elsewhere during the read

- **GIVEN** a Part whose supplier someone else changes while the operator's pick is being read
- **WHEN** the pick becomes the choice, and the page has read the change
- **THEN** the form shows the operator's pick and the newly saved supplier, and saves the pick only if the operator keeps it over the new one
