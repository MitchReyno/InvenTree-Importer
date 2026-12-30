# Capability delta

## MODIFIED Requirements

### Requirement: Record-level edits with stated scope

An edit of a record SHALL apply to every lot and Part that uses it, and its control SHALL state that scope. It SHALL use the capture revision compare-and-set, record the operator as the actor and carry the value it was made from. It SHALL be refused when that is missing, or would replace another value saved since. When only the batch revision changed, it SHALL be sent again at the latest one. A kept draft SHALL NOT replace an unseen value until the operator chooses, and reviewed lots SHALL read as changed since review.

#### Scenario: Map a template batch-wide

- **GIVEN** two new Parts in different categories using the existing template “Composition”
- **WHEN** the operator maps it to the existing “Resistor type”, giving a category mapping for each category
- **THEN** both Parts use “Resistor type”, the change is attributed to the operator, and any reviewed lot using those Parts reads “Changed since review”.

#### Scenario: Template with no mapping in a Part's category

- **GIVEN** a template mapping that omits one affected Part's category
- **WHEN** the operator saves it
- **THEN** the edit is refused, naming that Part, until a mapping is given or the Part is excluded.

#### Scenario: Unrelated concurrent change

- **GIVEN** the batch revision changed since the record was loaded, and every value the edit was made from is unchanged
- **WHEN** the operator saves a record edit
- **THEN** it is saved without being asked for again.

#### Scenario: Concurrent edit

- **GIVEN** a value the edit was made from was saved elsewhere since the record was loaded
- **WHEN** the operator saves a record edit
- **THEN** the save is refused with the current values shown, and the operator's draft is kept for an explicit retry.

#### Scenario: Value saved elsewhere under a kept draft

- **GIVEN** a draft of a Part's name, and another name saved from another tab since it was started
- **WHEN** the operator loads current values and keeps the draft
- **THEN** the field shows the name saved now with “Keep mine” and “Take the new value”, and the draft cannot be saved until one is chosen.

#### Scenario: The operator's own save whose answer was lost

- **GIVEN** a save that was stored but whose answer never arrived
- **WHEN** the operator loads current values, changes the draft and saves again
- **THEN** it saves over their earlier value without asking.

#### Scenario: Another Part joins a shared edit

- **GIVEN** the operator chose a company to use in place of another, and one more Part began using that other company since
- **WHEN** current values load
- **THEN** the edit names the Part that joined, and waits for the operator before it changes it.
