# Capability delta

## ADDED Requirements

### Requirement: Forms that change several Parts search InvenTree

The forms that replace a company, or a parameter template, on the Parts using it SHALL search InvenTree as the pickers for one Part do. They SHALL NOT offer the record being replaced.

#### Scenario: Replacing a supplier in a new batch

- **GIVEN** a batch that has read one supplier, used by two Parts, and InvenTree has the supplier "Mouser"
- **WHEN** the operator searches for "mouser" in the supplier's "Use another supplier" picker, picks it and saves
- **THEN** it is read into the batch, and both Parts use it

#### Scenario: Replacing a template

- **GIVEN** a batch that has read one parameter template, and InvenTree has an enabled template "Tolerance" for Parts
- **WHEN** the operator picks "Tolerance" in the template's "Use another template" picker
- **THEN** it is read into the batch and becomes the choice, and the form asks for a mapping in each InvenTree category its Parts use, from those the batch has read

### Requirement: A pick replaces only what was on screen

In the Records forms that replace a company or template on several Parts, a Part's category, or a new category's parent, a change SHALL be taken to replace what the form showed when the operator began it, however long the read of a pick takes and whatever they pick next. For several Parts, that is the Parts the record listed.

Once the page has read that another Part joined, or that another category or parent was saved, and the pick's read has ended, the form SHALL show it. It SHALL NOT save over it until the operator keeps their change.

#### Scenario: Part joins during the read

- **GIVEN** a supplier listed as applying to two Parts, and the operator's pick of another being read
- **WHEN** the page reads that a third Part now uses the first supplier, and then the pick becomes the choice
- **THEN** the form names the third Part, and saves only if the operator keeps the change for it too

#### Scenario: Category changed during the read

- **GIVEN** a Part in "Resistors", and the operator's pick of "Fuses" being read
- **WHEN** the page reads that the Part is now in "Capacitors", and then the pick becomes the choice
- **THEN** the form says the category is now "Capacitors", and saves the pick only if the operator keeps it

#### Scenario: Read fails after a change

- **GIVEN** a form with nothing chosen and no Part left out, and a pick being read
- **WHEN** another Part joins, and the read then fails
- **THEN** the form has nothing to save and asks nothing, and the next pick is made over the Parts listed by then

### Requirement: A refused value isn't the form's own

A Records form SHALL take a value saved elsewhere for its own only when its own save of that value may have gone through. It SHALL ask about one it tried to save and was refused, as about any other.

#### Scenario: Another operator saves what was refused here

- **GIVEN** the operator's move to "Capacitors" was refused, and they then chose "Fuses" instead
- **WHEN** the page reads that the Part is now in "Capacitors"
- **THEN** the form says the category is now "Capacitors", and saves "Fuses" only if the operator keeps it
