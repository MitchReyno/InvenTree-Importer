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

In the Records forms that replace a company or template on several Parts, a Part's category or a new category's parent, a change SHALL stand on what it would have replaced, as the form showed it, when the operator began it. How long a pick takes to read SHALL NOT alter that.

Once the page has read that it would now replace something else, and the pick's read has ended, the form SHALL show what. It SHALL NOT save over it until the operator keeps their change.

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
- **THEN** the form has nothing to save and asks nothing, and the next pick is made over the Parts it would replace by then

### Requirement: A refused value isn't the form's own

A Records form that asks about values saved elsewhere SHALL ask about one it tried to save and was refused. It SHALL pass over only a value that its own save may have stored, or that is the same as what the operator has entered.

#### Scenario: Another operator saves what was refused here

- **GIVEN** the operator's move to "Capacitors" was refused, and they then chose "Fuses" instead
- **WHEN** the page reads that the Part is now in "Capacitors"
- **THEN** the form says the category is now "Capacitors", and saves "Fuses" only if the operator keeps it
