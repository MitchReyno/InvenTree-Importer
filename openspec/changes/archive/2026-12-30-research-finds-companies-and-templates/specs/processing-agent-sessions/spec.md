# Capability delta

## RENAMED Requirements

- FROM: `### Requirement: Research looks categories up in InvenTree`
- TO: `### Requirement: Research looks the catalogue up in InvenTree`
- FROM: `### Requirement: Category lookups are read-only and bounded`
- TO: `### Requirement: Catalogue lookups are read-only and bounded`
- FROM: `### Requirement: Research searches before proposing a new category`
- TO: `### Requirement: Research searches before proposing a new record`

## MODIFIED Requirements

### Requirement: Research looks the catalogue up in InvenTree

`read_vocabulary` with a search and the kind category, company or parameter template SHALL also search the configured InvenTree for that kind. With a kind and a record's ID, it SHALL read that record from InvenTree and return its entry with the reference to cite, saving it unless the batch holds it as InvenTree has it now. When InvenTree can't be read or no lookups are left, it SHALL give no reference, and say how to list what the batch holds.

#### Scenario: An existing category in a new batch

- **GIVEN** a new batch with no categories, and InvenTree holding "Semiconductors/Diodes"
- **WHEN** Research searches categories for "diode", asks for that category by its ID and proposes it
- **THEN** the search returns it with its path and no reference, the second call returns a reference, and the proposal is accepted as an existing category

#### Scenario: A template linked to the chosen category

- **GIVEN** InvenTree linking the template "Terminal Count" to the category "Memory"
- **WHEN** Research lists the links of "Memory" and asks for that one by ID
- **THEN** the template and its link are both read into the batch, and a parameter that cites both is accepted

#### Scenario: A template not linked to the category

- **GIVEN** InvenTree holding the template "Access Time", which "Memory" doesn't link
- **WHEN** Research searches templates for "access" and asks for it by ID
- **THEN** its reference is returned, and a proposal whose parameter cites it without a link is accepted

#### Scenario: A template linked to a category above

- **GIVEN** InvenTree linking "Mounting Type" to "Semiconductors", the category above "Memory"
- **WHEN** Research lists the links of "Memory"
- **THEN** the link is listed as inherited, with no link reference to cite

#### Scenario: A template no Part can use

- **GIVEN** InvenTree has the template "Access Mode" disabled
- **WHEN** Research searches for it and asks for it by ID
- **THEN** the search says it can't be used, the read is refused, and nothing is read into the batch

#### Scenario: An unusable template already in the batch

- **GIVEN** a disabled template that the operator read into the batch
- **WHEN** Research reads its brief or searches for it
- **THEN** no citable reference to it is given, and the search says it can't be used

#### Scenario: A category InvenTree no longer has

- **GIVEN** a category the batch holds, deleted from InvenTree since
- **WHEN** Research lists its links
- **THEN** the answer says InvenTree has no such category, and lists no other category's links

#### Scenario: Asked for twice

- **GIVEN** a category the batch already holds from the current InvenTree
- **WHEN** Research asks for it by ID
- **THEN** the held entry is returned, with no second observation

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

### Requirement: Catalogue lookups are read-only and bounded

A lookup SHALL go through the intake server, never from an agent to InvenTree, and SHALL only read. It SHALL be bounded in results and time, and each session attempt in number of lookups of all kinds together. Research SHALL leave room for the operator within the batch's observation limit, and SHALL stop adding templates and links before it stops adding categories and companies. No database transaction or lock SHALL be held while a lookup waits.

#### Scenario: Too many matches

- **GIVEN** a search that matches more categories than one lookup returns
- **WHEN** Research makes it
- **THEN** the result says how many there are and that the list is partial

#### Scenario: Batch nearly full

- **GIVEN** a batch with only the operator's room left
- **WHEN** Research asks for a category the batch doesn't hold
- **THEN** the call is refused as capacity reached, says what to do instead, and the operator can still read a record into the batch

#### Scenario: Many parameters

- **GIVEN** a batch in which Research has read as many templates and links as it may
- **WHEN** it asks for another link, then for a company the batch doesn't hold
- **THEN** the link is refused as capacity reached, and the company is read

#### Scenario: Too many lookups

- **GIVEN** a session attempt that has made its allowed lookups
- **WHEN** it searches again
- **THEN** no InvenTree read is made, the batch's own records are returned, and the result says InvenTree wasn't searched

### Requirement: Research searches before proposing a new record

Research's instructions SHALL say to search InvenTree for a category, company or parameter template before proposing it as new. For a company that may be the same as one InvenTree has, they SHALL say to leave the choice to the operator.

#### Scenario: Instructions of each profile

- **GIVEN** the Research instructions of `shared-vm-agent/4` and `native-agent/3`
- **WHEN** a session starts from them
- **THEN** they say to search first, how to get a reference to cite, and to carry on when InvenTree can't be searched

### Requirement: Research carries on without InvenTree

When InvenTree can't be reached, doesn't answer in time or gives an unusable answer, a search SHALL return the batch's own records of that kind and say InvenTree wasn't searched, and a read by ID SHALL say it isn't known whether InvenTree has it. Neither SHALL say that InvenTree has no such record. The session SHALL NOT wait for InvenTree to return. A proposal for a new record SHALL be accepted whether or not InvenTree was searched.

#### Scenario: InvenTree unreachable

- **GIVEN** InvenTree is unreachable
- **WHEN** Research searches for "diode" and then proposes "Diodes" as a new category
- **THEN** the search answers within its bound, saying InvenTree wasn't searched, and the proposal is accepted

#### Scenario: Another session reads the record meanwhile

- **GIVEN** a read by ID that InvenTree doesn't answer in time, while another session reads the same company into the batch
- **WHEN** the first read ends
- **THEN** its answer says it isn't known whether InvenTree has the company, and how to list the companies the batch holds

#### Scenario: A match that can't be read

- **GIVEN** a search that listed a company, in a session that then can't read it into the batch
- **WHEN** the read fails, the batch is full or the session has no lookups left
- **THEN** the refusal says to name the listed company in the proposal's reason

#### Scenario: Something else answers for InvenTree

- **GIVEN** a proxy that answers a company's address with its own 404 page
- **WHEN** Research asks for that company by ID
- **THEN** the answer says it isn't known whether InvenTree has the company

#### Scenario: The answer comes too late

- **GIVEN** a search the session has stopped waiting for
- **WHEN** the intake server gets InvenTree's answer
- **THEN** the search still counts as unanswered, because the agent never saw the result

## ADDED Requirements

### Requirement: A lookup cites a record only as InvenTree has it now

A search or listing that InvenTree answered, and a read by ID, SHALL give the reference of a record the batch holds only when that read agrees with what InvenTree says of the record now. This SHALL cover the results and the batch's own list beside them, which leaves out any record InvenTree didn't list. A search InvenTree didn't answer lists the batch's records as last read.

#### Scenario: A record its old name no longer finds

- **GIVEN** a batch holding the template "Access Time", since renamed "Latency" or deleted in InvenTree
- **WHEN** Research searches for "access time"
- **THEN** InvenTree lists nothing and no reference to the earlier read is given

#### Scenario: A record changed since the batch read it

- **GIVEN** a batch holding the template "Access Time", disabled or renamed in InvenTree since
- **WHEN** Research searches for it
- **THEN** the match shows how it is now, no reference to the earlier read is given, and asking for it by ID reads it again or refuses it

### Requirement: A catalogue search lists its matches

A catalogue search SHALL return each match's ID and name, and its citable reference when the batch already holds it. A category SHALL also have its path and whether it holds only subcategories, a template its units and whether a Part can't use it, and a company whether it isn't set up as a manufacturer. The search SHALL list the matches within its limit and never choose between them.

#### Scenario: A maker under a fuller name

- **GIVEN** a new batch, and InvenTree holding "National Semiconductor" and "National Instruments"
- **WHEN** Research searches companies for "National Semiconductor Corporation"
- **THEN** both are listed, neither is marked as the match, and nothing is read into the batch until Research asks for one by ID

#### Scenario: A company that isn't a manufacturer

- **GIVEN** InvenTree holding "Rockby Electronics" as a supplier only
- **WHEN** Research searches companies for "rockby"
- **THEN** it is listed as not set up as a manufacturer
