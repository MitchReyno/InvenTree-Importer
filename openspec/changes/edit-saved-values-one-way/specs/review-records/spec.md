# Capability delta

## MODIFIED Requirements

### Requirement: Record-level edits with stated scope

The operator SHALL be able to edit a record once, and have the edit apply to every lot and Part that uses it. Every edit control SHALL state its scope (e.g. “applies to RES-0144, used by 2 lots”). Edits SHALL use the existing capture revision compare-and-set and record the operator as the actor. Every edit SHALL also carry the value it was made from, and SHALL be refused when that is missing, or when another value has been saved since and the edit would replace it. A draft kept while current values load SHALL NOT be saved over a value the operator has not seen until they choose to keep theirs or use the saved one. Reviewed lots that use an edited record SHALL read as changed since review.

#### Scenario: Map a template batch-wide

- **GIVEN** two new Parts in different categories using the existing template “Composition”
- **WHEN** the operator maps it to the existing “Resistor type”, giving a category mapping for each category
- **THEN** both Parts use “Resistor type”, the change is attributed to the operator, and any reviewed lot using those Parts reads “Changed since review”.

#### Scenario: Template with no mapping in a Part's category

- **GIVEN** a template mapping that omits one affected Part's category
- **WHEN** the operator saves it
- **THEN** the edit is refused, naming that Part, until a mapping is given or the Part is excluded.

#### Scenario: Concurrent edit

- **GIVEN** the value an edit replaces changed since the record was loaded
- **WHEN** the operator saves a record edit
- **THEN** the save is refused with the current values shown, and the operator's draft is kept for an explicit retry.

#### Scenario: Value saved elsewhere under a kept draft

- **GIVEN** a draft of a Part's name, and another name saved from another tab since it was started
- **WHEN** the operator loads current values and keeps the draft
- **THEN** the field shows the name saved now with “Keep mine” and “Use the saved one”, and the draft cannot be saved until one is chosen.

#### Scenario: The operator's own save whose answer was lost

- **GIVEN** a save that was stored but whose answer never arrived
- **WHEN** the operator loads current values, changes the draft and saves again
- **THEN** it saves over their earlier value without asking.

#### Scenario: Another Part joins a shared edit

- **GIVEN** the operator chose a company to use in place of another, and one more Part began using that other company since
- **WHEN** current values load
- **THEN** the edit names the Part that joined, and waits for the operator before it changes it.
