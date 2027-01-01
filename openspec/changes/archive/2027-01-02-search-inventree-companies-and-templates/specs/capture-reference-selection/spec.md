# Capability delta

## ADDED Requirements

### Requirement: Company and template pickers search InvenTree

Every control that chooses an existing manufacturer, supplier or parameter template for one Part SHALL list the batch's own that fit, and its drafts where the control takes them, and SHALL search the configured InvenTree by name or exact ID, within the bounds of the category pickers. It SHALL offer from InvenTree only companies with the role asked for, and only templates that are enabled and apply to Parts. The batch's own fit by what they were when last read into it, and SHALL stay on offer when InvenTree can't be searched.

#### Scenario: First manufacturer in a new batch

- **GIVEN** a batch that has read no companies, and InvenTree has the manufacturer "Nexperia"
- **WHEN** the operator types "nexp" in a Part's manufacturer picker
- **THEN** "Nexperia" is listed with its ID and can be chosen

#### Scenario: Company without the role

- **GIVEN** InvenTree has "Acme" as a supplier and not as a manufacturer, and the batch hasn't read it as one
- **WHEN** the operator searches for "acme", or its ID, in a manufacturer picker
- **THEN** it isn't offered

#### Scenario: Template that Parts can't use

- **GIVEN** InvenTree has a disabled template "Tolerance", and a template "Lead time" for companies only, and the batch has read neither as one Parts can use
- **WHEN** the operator searches for either in a template picker
- **THEN** neither is offered

#### Scenario: InvenTree unavailable

- **GIVEN** a batch that has read one supplier, and InvenTree unreachable
- **WHEN** the operator opens a supplier picker and types
- **THEN** the batch's supplier can still be chosen, and the picker says InvenTree can't be searched rather than that nothing matches

### Requirement: A chosen company or template is read into the batch

Choosing an InvenTree company or template the batch doesn't hold SHALL read it into the batch before it becomes the choice, and the form SHALL NOT save until that read ends. When the read fails, or finds that the record no longer fits, the earlier choice SHALL be kept and the reason said beside the picker. A company saved for the Part by someone else during the read SHALL be shown, and SHALL NOT be replaced until the operator chooses to.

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
- **WHEN** the read ends, and the pick becomes the choice
- **THEN** the form shows the operator's pick and the newly saved supplier, and doesn't save until the operator keeps theirs or takes the new one
