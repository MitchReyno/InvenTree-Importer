# capture-reference-selection Specification

## Purpose

Provide concise searchable location, category, company and parameter template choices with attributable defaults and reviewed new-record intents.

## Requirements

### Requirement: Scoped searchable reference pickers

Default location, supplier and optional parent location SHALL use one labelled searchable single-selection input each. Search SHALL prioritize names, show unambiguous IDs and location hierarchy, support bounded pagination and retain selected IDs independently of query text. Numeric input SHOULD additionally find an exact ID through a supported detail read. Results MUST be scoped to the configured target and current request, and no browser-provided target URL or credential is accepted.

#### Scenario: Search and select by name

- **GIVEN** similarly named locations and suppliers on the configured target
- **WHEN** the operator types a name and selects a result
- **THEN** name matches appear first with distinguishing identity/path labels, the selected exact ID is observed/validated before retention, and no separate ID-entry/read step is needed.

#### Scenario: Older response arrives after a newer query

- **GIVEN** requests for two different search terms or target contexts
- **WHEN** the older response arrives last
- **THEN** it cannot replace current results or selection; unavailable, empty, loading and partially loaded results remain distinct.

#### Scenario: Numeric ID and keyboard interaction

- **GIVEN** numeric search input and a configured detail-read capability
- **WHEN** the matching ID exists and the operator uses arrows, Enter and Escape
- **THEN** the exact match is available without claiming text search covers every ID, selection/dismissal and focus behave predictably, and disabled/empty/error states are announced.

### Requirement: Typo-tolerant reference search

All three reference pickers SHALL tolerate minor name typos and normalize case, whitespace and accents for matching. Exact name and ID matches SHALL outrank fuzzy suggestions; names SHALL outweigh secondary fields. Fuzzy matches MUST preserve original IDs/labels and require explicit selection. Search SHALL disclose bounded candidate coverage and never infer catalogue absence from incomplete results.

#### Scenario: Misspelled supplier or location name

- **GIVEN** scoped candidates including Mouser Electronics and Incoming inspection drawer
- **WHEN** the operator enters `Mousr` in supplier or `Incomming` in Default location or parent location
- **THEN** the intended candidate is offered despite the minor typo, using its original label and exact identity; the suggestion is not automatically selected or created.

#### Scenario: Exact result precedes approximate results

- **GIVEN** exact and fuzzy name matches, a matching description and an exact numeric-ID result
- **WHEN** results are ranked for the current query
- **THEN** exact name/ID matches precede fuzzy suggestions, name relevance outweighs secondary fields and ties have stable ordering; ID lookup never fuzzy-substitutes another record.

#### Scenario: Strict upstream filtering or partial candidate coverage

- **GIVEN** upstream text search would omit a misspelled candidate or only part of a large catalogue has been loaded
- **WHEN** fuzzy search runs
- **THEN** matching uses a bounded scoped candidate source independent of strict misspelled-query filtering, incomplete coverage is visible and no results means no matches in the searched set rather than proof that no record exists.

### Requirement: Default location precedence

The batch SHALL have one optional Default location. Explicit lot, shared-Part and applicable group assignments SHALL precede it in that order, with clear suppressing fallback. Conflicting group assignments SHALL require resolution. Resolution MUST preserve physical lots and quantities; a Part assignment is an application default, not an inventory Part field.

#### Scenario: Mixed assignments

- **GIVEN** distinct lots with explicit lot, shared-Part, group and no specific locations
- **WHEN** the batch default changes
- **THEN** only fallback locations change, their source is shown in Review and stock remains assigned once per physical lot with unchanged quantities.

#### Scenario: Evidence supports conflicting groups

- **GIVEN** a lot linked to evidence in groups with different locations and no higher-precedence assignment
- **WHEN** effective location is prepared
- **THEN** the ambiguity is surfaced for review and no arbitrary destination is approved.

### Requirement: New location and supplier intents

Pickers SHALL offer new-record draft forms: location name, optional description/parent; supplier name, optional description/logo and manufacturer flag. Drafts SHALL be attributable application intent, separate from inventory IDs. External creation SHALL require reviewed approved supervised execution with original-operation recovery; autosave MUST NOT create inventory records.

#### Scenario: Prepare a new location or supplier

- **GIVEN** an authorized editable batch and no suitable existing result
- **WHEN** a valid new-record form is saved automatically
- **THEN** an identifiable pending intent appears, parent/supplier role and uploaded logo are retained, and the target has received no create request; execution-unavailable state is truthful until supported.

#### Scenario: Duplicate or uncertain creation

- **GIVEN** an approved new-record operation whose acknowledgement is lost or a same-name existing record is discovered
- **WHEN** the operator returns to it
- **THEN** the original operation remains unresolved or offers explicit reuse/reconciliation; no new create key or name-only assumption duplicates the record.

#### Scenario: Invalid parent or unsupported target

- **GIVEN** a foreign/stale parent, insufficient permission or unsupported write profile
- **WHEN** a location intent is reviewed or dispatched
- **THEN** it is refused before an external create and its draft remains available for correction.

### Requirement: Supplier absence and future logo discovery

No supplier SHALL disable supplier selection, exclude effective supplier intent and preserve its recoverable draft. Unchecking SHALL restore it for review. New supplier SHALL show disabled Find automatically for its optional logo with a focus/hover-accessible coming-soon explanation. This control MUST NOT trigger discovery.

#### Scenario: Toggle supplier absence

- **GIVEN** a selected supplier or new-supplier draft
- **WHEN** No supplier is checked and later unchecked
- **THEN** the picker disables while absent, effective context records explicit absence, and the previous selection/draft can be restored without a remote mutation.

#### Scenario: Inspect future logo discovery

- **GIVEN** the new-supplier form
- **WHEN** keyboard or pointer reaches the Find automatically explanation
- **THEN** coming-soon text is readable and the disabled checkbox cannot request logo discovery; optional manual logo upload remains separate.

### Requirement: Category pickers search InvenTree

Every control that chooses a category SHALL list the batch's categories and category drafts, and SHALL search the configured InvenTree by name, path or exact ID, within the bounds of the location and supplier pickers. Each InvenTree category SHALL be shown with its path. The batch's own categories SHALL stay on offer when InvenTree can't be searched.

#### Scenario: Same name under two parents

- **GIVEN** InvenTree has "Memory" under "Integrated circuits" and under "Modules"
- **WHEN** the operator searches for "memory"
- **THEN** both are listed, each with its path, and after either is read into the batch the picker still tells them apart

#### Scenario: InvenTree unavailable

- **GIVEN** a batch that holds one category, which the picker can take, and InvenTree unreachable
- **WHEN** the operator opens the picker and types part of that category's name
- **THEN** the batch's category can still be chosen, and the picker says InvenTree can't be searched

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

### Requirement: Company and template pickers search InvenTree

Every control that chooses an existing manufacturer, supplier or parameter template for one Part, other than the one that asks which of several manufacturers with the same name was meant, SHALL list the batch's own that fit, other than one whose ID is typed and which InvenTree says it can't offer, unless it is already chosen, and its drafts where the control takes them. It SHALL search the configured InvenTree by name or exact ID, within the bounds of the category pickers. An InvenTree record SHALL be offered only if the picker or the batch has read it as one that fits: a company with the role asked for, or a template that is enabled and applies to Parts. What is offered can therefore be out of date, and one the batch doesn't hold is checked again when it is chosen. The batch's own SHALL stay on offer when InvenTree can't be searched.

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

A form SHALL save a chosen mapping only while the batch's latest read of it maps the chosen category and template. Otherwise the picker SHALL say so, and the form SHALL NOT save until the operator chooses again or, where the form allows it, drops the parameter.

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
