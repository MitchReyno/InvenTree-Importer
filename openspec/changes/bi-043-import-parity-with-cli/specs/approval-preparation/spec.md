## ADDED Requirements

### Requirement: Stock details in the plan

On a deployment whose capability admits stock details, preparation SHALL seal each lot's confirmed stock details into its stock line:

- batch;
- packaging, rendered as kind and seal within 50 characters;
- status from condition: `ok` 10, `unopened` 50, `attention` 50, `damaged` 55, `quarantined` 75;
- notes;
- unit price and currency;
- tags.

The confirmed values SHALL be bound into the lot's review facts, so changing one needs the lot reviewed again.

#### Scenario: Sealed new old stock

- **GIVEN** a lot with confirmed tags `NOS`, batch `8231`, packaging `Tube` sealed and condition `unopened`
- **WHEN** it is prepared
- **THEN** its stock line carries batch `8231`, packaging `Tube, sealed`, status 50 and tags `NOS`.

#### Scenario: Approximate quantity

- **GIVEN** a lot whose quantity is marked approximate, with the notes `Bent leads`
- **WHEN** it is prepared
- **THEN** its stock line's notes are `Quantity is approximate.`, a blank line and `Bent leads`.

#### Scenario: Edit after review

- **GIVEN** a reviewed lot
- **WHEN** its batch is changed
- **THEN** the lot needs review again before it can be prepared.

### Requirement: Undecided stock details and too many tags

A detail left undecided SHALL NOT block preparation: the plan writes nothing for it, and the preview SHALL show it as not set. A lot whose own and default tags together exceed 32 SHALL be blocked with `stock_tags_limit`, naming the lot and the tags over the limit.

#### Scenario: Too many tags once merged

- **GIVEN** a lot with 30 tags of its own and three other default tags
- **WHEN** it is prepared
- **THEN** preparation is blocked with `stock_tags_limit`, naming the lot and the one tag over the limit.

#### Scenario: Undecided batch

- **GIVEN** a merged lot whose batch is undecided
- **WHEN** it is prepared
- **THEN** it is prepared, its stock line carries no batch, and the preview shows the batch as not set.

### Requirement: New old stock needs its packaging

A lot tagged `NOS` without both a packaging kind and a seal state SHALL be blocked from preparation with `nos_packaging_required`.

#### Scenario: New old stock without its seal

- **GIVEN** a lot tagged `NOS` with packaging `Tube` and no seal state
- **WHEN** it is prepared
- **THEN** preparation is blocked with `nos_packaging_required` naming the lot.

### Requirement: Stock text InvenTree would refuse

A lot whose stock batch, packaging or notes InvenTree would refuse as HTML SHALL be blocked from preparation with `stock_text_unsupported`, naming each such detail.

#### Scenario: A comparison typed without a space

- **GIVEN** a lot whose stock notes are `If<Imax`
- **WHEN** it is prepared
- **THEN** preparation is blocked with `stock_text_unsupported`, naming the lot and its stock notes.

### Requirement: Catalogue records created before the Parts that use them

Preparation SHALL plan each confirmed catalogue draft that a selected lot uses, each created before anything that names it: parents before children, categories and templates before their links, and all of them before Parts and manufacturer parts. A draft that InvenTree would refuse as a duplicate of an existing record SHALL be blocked with `catalogue_record_exists`, offering that record. A list that is refused or not read in full SHALL NOT count as absence.

#### Scenario: Two-level category for a new Part

- **GIVEN** lot A's new Part in draft category "EPROM" under draft "Memory" under existing "Integrated Circuits"
- **WHEN** only lot A is prepared
- **THEN** the plan creates "Memory", then "EPROM", then the Part, each depending on the one before.

#### Scenario: Category already exists

- **GIVEN** a draft "Memory" under "Integrated Circuits", which InvenTree now already has
- **WHEN** preparation reads the target
- **THEN** it is blocked with `catalogue_record_exists` and offers to use the existing category.

#### Scenario: Template name in another case

- **GIVEN** a template draft "Tolerance", and InvenTree already has a template "tolerance"
- **WHEN** preparation reads the target
- **THEN** it is blocked with `catalogue_record_exists`, because InvenTree's template names are unique in any case.

#### Scenario: Manufacturer name held by a supplier

- **GIVEN** a manufacturer draft "Acme", and InvenTree already has a supplier-only company "Acme" with no email
- **WHEN** preparation reads the target
- **THEN** it is blocked with `catalogue_record_exists`, because InvenTree's company names are unique with their email whatever the company's roles.

#### Scenario: Name differs only in case

- **GIVEN** a draft category "memory" under "Integrated Circuits", which InvenTree already has a category "Memory" under
- **WHEN** the lot is prepared
- **THEN** its preview row notes that InvenTree already has "Memory", which differs only in case
- **AND** preparation and approval aren't held back, because InvenTree accepts both.

#### Scenario: Draft list refused

- **GIVEN** a draft category under a category deleted in InvenTree, which answers its list with 400
- **WHEN** the lot is prepared
- **THEN** it is blocked with `inventory_read_unavailable` naming the draft, and nothing is planned.

#### Scenario: Draft made by an earlier round

- **GIVEN** lots A and B both use draft "Memory", and lot A's confirmed run created it
- **WHEN** lot B is prepared
- **THEN** its Part names the created category by its primary key, and no category is planned.

#### Scenario: Earlier round's record deleted in InvenTree

- **GIVEN** lot A's confirmed run created "Memory", and someone then deleted it in InvenTree
- **WHEN** lot B, which also uses that draft, is prepared
- **THEN** it is blocked with `inventory_read_unavailable`, naming the draft
- **AND** had the category only been renamed, lot B would be prepared.

#### Scenario: Draft changed after its record was made

- **GIVEN** lot A's confirmed run created "Memory", and the draft is then renamed "RAM"
- **WHEN** lot B, which also uses that draft, is prepared
- **THEN** it is blocked with `prior_record_spec_changed`, naming the draft.

### Requirement: Catalogue text is planned as InvenTree stores it

A drafted name, unit or choice SHALL be planned as InvenTree 1.5.0 stores it, with its spaces trimmed and control characters removed. A draft whose text InvenTree would refuse as HTML, or that cleaning leaves empty or with repeated choices, SHALL block its lots with `catalogue_draft_refused`, naming the draft and the reason.

#### Scenario: Manufacturer name read as HTML

- **GIVEN** a manufacturer draft named `A<b>cme`
- **WHEN** a lot that uses it is reviewed
- **THEN** the lot is blocked with `catalogue_draft_refused`, naming the draft and saying its name would be read as HTML.

#### Scenario: Value outside a drafted template's choices

- **GIVEN** a template draft "Grade" with the choices "Commercial" and "Military", and a Part whose Grade is "Mil"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, naming the value and the draft.

### Requirement: Existing-Part changes expect the value Review showed

A change to an existing Part's populated parameter, and a new manufacturer part or supplier part on an existing Part, SHALL be planned with the state it expects: the parameter's current value, or the absence of a manufacturer part or supplier part for that company. That expectation SHALL be read during preparation, with absence proved only by a complete list.

#### Scenario: Value changed before preparation

- **GIVEN** Review showed RES-0144's Tolerance as `5%` and the operator confirmed `1%`, and InvenTree now reads `2%`
- **WHEN** the lot is prepared
- **THEN** preparation reports `existing_value_changed` for that parameter, and the lot needs review again.

#### Scenario: Supplier part list too long to prove absence

- **GIVEN** an existing Part with more supplier parts than one response returns
- **WHEN** a new supplier part for it is prepared
- **THEN** preparation reports `absence_unproved`, and the supplier part is not planned.

### Requirement: Datasheets on the Part and its manufacturer part

A confirmed datasheet SHALL be planned as an attachment commented `Datasheet` on a new Part, and on the lot's manufacturer part when it is new, or when a complete attachment list shows it has no attachment whose comment starts with `Datasheet`. On those records, a confirmed page range SHALL be planned as the extract commented `Datasheet`, with the whole document beside it commented `Datasheet (full document)`. A URL-only datasheet SHALL block as a fill does.

#### Scenario: New Part with a page range

- **GIVEN** a new Part with a confirmed data-book PDF and page range `140-142`, and a new manufacturer part
- **WHEN** it is prepared
- **THEN** the plan attaches the three-page extract as `Datasheet` and the whole PDF as `Datasheet (full document)` to both the Part and the manufacturer part.

#### Scenario: Web address only

- **GIVEN** Research found a datasheet URL and no PDF is retained
- **WHEN** the lot is prepared
- **THEN** preparation is blocked until a file is retained, as for a URL-only fill, and the record offers Fetch PDF beside adding a file in Capture.

### Requirement: Existing-Part datasheets stay gaps fills

An existing Part SHALL get a datasheet only as a gaps fill, unchanged from "Datasheet fills are attachments", and that fill's file MAY be a retained extract.

#### Scenario: Extract as a fill

- **GIVEN** existing Part MCU-0012 with no `Datasheet` attachment, decided as fill what's missing, with a confirmed extract of pages `140-142`
- **WHEN** it is prepared
- **THEN** one fill attaches the extract commented `Datasheet`, and no `Datasheet (full document)` is planned for the Part.

### Requirement: Provenance and archive in the plan

Preparation SHALL seal, by digest, a provenance basis for each Part, manufacturer part, supplier part, stock item and company the plan creates or changes. The basis names the values written, their sources (proposals, evidence versions, web pages with their read time, operator edits with their revisions), and the lots that use the record.

#### Scenario: Removed evidence left out

- **GIVEN** a batch with one removed photo
- **WHEN** it is prepared
- **THEN** neither the archive nor any provenance basis names the removed photo.

### Requirement: Import archive in the plan

Preparation SHALL build the batch's archive from its present retained evidence as one deterministic zip, retain it as an artifact and plan it as an attachment on the batch's supplier company. When the batch has no supplier company, or the archive exceeds the attachment bound, preparation SHALL plan no archive and say why.

#### Scenario: Same evidence, same archive

- **GIVEN** a batch prepared twice with no evidence change between
- **WHEN** both archives are built
- **THEN** they have the same bytes and digest.

#### Scenario: No supplier

- **GIVEN** a batch with no supplier company
- **WHEN** it is prepared
- **THEN** the preview says the archive has nowhere to attach, and the other effects are planned.
