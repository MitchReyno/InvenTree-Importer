# Capability delta

## ADDED Requirements

### Requirement: Research looks categories up in InvenTree

`read_vocabulary` with kind `category` and a search SHALL also search the configured InvenTree's categories, and return each match's ID, name and path, whether it holds only subcategories, and its citable reference when the batch already holds it. With a category's ID, it SHALL read that category into the batch, unless the batch holds it, and return its entry with the reference to cite.

#### Scenario: An existing category in a new batch

- **GIVEN** a new batch with no categories, and InvenTree holding "Semiconductors/Diodes"
- **WHEN** Research searches categories for "diode", asks for that category by its ID and proposes it
- **THEN** the search returns it with its path and no reference, the second call returns a reference, and the proposal is accepted as an existing category

#### Scenario: Asked for twice

- **GIVEN** a category the batch already holds from the current InvenTree
- **WHEN** Research asks for it by ID
- **THEN** the held entry is returned with no InvenTree read and no second observation

#### Scenario: A category that holds only subcategories

- **GIVEN** InvenTree marks "Semiconductors" as holding only subcategories
- **WHEN** Research asks for it by ID
- **THEN** the call is refused, saying to choose a category under it, and nothing is read into the batch

#### Scenario: Parent-only category already in the batch

- **GIVEN** the operator read "Semiconductors", which holds only subcategories, as a new category's parent
- **WHEN** Research reads its brief or searches for it
- **THEN** no citable reference to it is given, and the search says it holds only subcategories

#### Scenario: Another stage

- **GIVEN** an Images session
- **WHEN** it calls `read_vocabulary`
- **THEN** it is refused as today, and no lookup is made

### Requirement: Category lookups are read-only and bounded

A lookup SHALL go through the intake server, never from an agent to InvenTree, and SHALL only read. It SHALL be bounded in results and time, and each session attempt in number of lookups. Research SHALL leave room for the operator within the batch's observation limit. No database transaction or lock SHALL be held while a lookup waits.

#### Scenario: Too many matches

- **GIVEN** a search that matches more categories than one lookup returns
- **WHEN** Research makes it
- **THEN** the result says how many there are and that the list is partial

#### Scenario: Batch nearly full

- **GIVEN** a batch with only the operator's room left
- **WHEN** Research asks for a category the batch doesn't hold
- **THEN** the call is refused as capacity reached, says what to do instead, and the operator can still read a record into the batch

#### Scenario: Too many lookups

- **GIVEN** a session attempt that has made its allowed lookups
- **WHEN** it searches again
- **THEN** no InvenTree read is made, the batch's own categories are returned, and the result says InvenTree wasn't searched

### Requirement: Research searches before proposing a new category

Research's instructions SHALL say to search InvenTree for a category, under the name it would give a new one, before proposing it as new.

#### Scenario: Instructions of each profile

- **GIVEN** the Research instructions of `shared-vm-agent/4` and `native-agent/3`
- **WHEN** a session starts from them
- **THEN** they say to search first, how to get a reference to cite, and to carry on when InvenTree can't be searched

### Requirement: Research carries on without InvenTree

When InvenTree can't be reached, doesn't answer in time or gives an unusable answer, a category search SHALL return the batch's own categories and say InvenTree wasn't searched. The session SHALL NOT wait for InvenTree to return. A proposal for a new category SHALL be accepted whether or not InvenTree was searched.

#### Scenario: InvenTree unreachable

- **GIVEN** InvenTree is unreachable
- **WHEN** Research searches for "diode" and then proposes "Diodes" as a new category
- **THEN** the search answers within its bound, saying InvenTree wasn't searched, and the proposal is accepted

#### Scenario: The answer comes too late

- **GIVEN** a search the session has stopped waiting for
- **WHEN** the intake server gets InvenTree's answer
- **THEN** the search still counts as unanswered, because the agent never saw the result
