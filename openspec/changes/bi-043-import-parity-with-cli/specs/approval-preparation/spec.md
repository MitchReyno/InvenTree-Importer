## MODIFIED Requirements

### Requirement: Preparation cumulative contribution history

Review, preparation and approval SHALL be blocked with `source_history_unsettled` while an earlier run holds the source or is queued or recovery-required, and with `original_contribution_already_approved` for a lot whose original contribution an earlier run claims. Each accepted approval SHALL be a new numbered round, and earlier rounds SHALL remain unchanged. An issue SHALL name an earlier run only when the operator may read it, and SHALL still block when it can't.

#### Scenario: Later round

- **GIVEN** round 1 approved lot A and settled
- **WHEN** lot B is prepared and approved
- **THEN** round 2 contains only B, reuses A's confirmed Part output, and round 1 is unchanged.

#### Scenario: Deleted stock is not replenished

- **GIVEN** A's confirmed stock was later deleted from the target
- **WHEN** A is selected for a new preparation
- **THEN** it is blocked with `original_contribution_already_approved` and no stock create is planned.

#### Scenario: Unknown earlier result

- **GIVEN** round 1 left A's stock create unknown
- **WHEN** B is prepared
- **THEN** it is blocked by the unsettled earlier run, which is named when the operator may read it; otherwise the blocker names no run.

### Requirement: Datasheet fills are attachments

A datasheet fill SHALL attach a retained batch PDF with the comment "Datasheet", binding its digest and destination at preparation and preserving the Part's link. Match, preparation and execution SHALL recognize datasheets only by an attachment comment starting with "Datasheet", ignoring case and leading space. The executor SHALL reread attachments immediately before sending. A URL-only proposal SHALL block until the Part's attachment is chosen, as a file or as none.

#### Scenario: Datasheet proposed as a URL only

- **GIVEN** a confirmed Research datasheet that is only a URL, with no retained PDF in the batch
- **WHEN** preparation runs
- **THEN** the fill is blocked, asking the operator to add the datasheet file in Capture or to choose no attachment for the Part.

#### Scenario: Importer-style datasheet comment

- **GIVEN** MCU-0012 with an attachment commented "Datasheet (full document)" and a lot decided as fill what's missing for it
- **WHEN** Match checks its gaps and preparation runs
- **THEN** the datasheet counts as present, and no datasheet fill is planned.

#### Scenario: Product page in the link

- **GIVEN** MCU-0012 with a product page in its `link` and no "Datasheet" attachment
- **WHEN** a confirmed datasheet fill runs
- **THEN** it adds the datasheet attachment and leaves the link unchanged.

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

A lot whose stock batch or packaging InvenTree would refuse as HTML SHALL be blocked from preparation with `stock_text_unsupported`, naming each such detail.

#### Scenario: A comparison typed without a space

- **GIVEN** a lot whose stock batch is `If<Imax`
- **WHEN** it is prepared
- **THEN** preparation is blocked with `stock_text_unsupported`, naming the lot and its stock batch.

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

#### Scenario: Value deleted before preparation

- **GIVEN** the operator confirmed `1%` for RES-0144's Tolerance, and InvenTree no longer has that parameter
- **WHEN** the lot is prepared
- **THEN** preparation reports `existing_value_gone` for it, and says to clear the confirmation, since there is no value left to confirm over.

#### Scenario: Supplier part list too long to prove absence

- **GIVEN** an existing Part with more supplier parts than one response returns
- **WHEN** a new supplier part for it is prepared
- **THEN** preparation reports `absence_unproved`, and the supplier part is not planned.

### Requirement: Datasheets on the Part and its manufacturer part

A confirmed datasheet SHALL be planned as an attachment commented `Datasheet` on a new Part, and on the lot's manufacturer part when it is new, or when a complete attachment list shows it has no attachment whose comment starts with `Datasheet`. On those records, a confirmed page range SHALL be planned as the extract commented `Datasheet`, with the whole document beside it commented `Datasheet (full document)`.

#### Scenario: New Part with a page range

- **GIVEN** a new Part with a confirmed data-book PDF and page range `140-142`, and a new manufacturer part
- **WHEN** it is prepared
- **THEN** the plan attaches the three-page extract as `Datasheet` and the whole PDF as `Datasheet (full document)` to both the Part and the manufacturer part.

#### Scenario: Web address only

- **GIVEN** Research found a datasheet URL and no PDF is retained
- **WHEN** the lot is prepared
- **THEN** preparation is blocked, as for a URL-only fill, and the record offers Fetch PDF beside adding a file in Capture.

### Requirement: A datasheet nobody can get doesn't hold a lot

A datasheet Research found SHALL block a new Part, as it blocks a fill, only while the Part's attachment is not chosen. Choosing no attachment for the Part SHALL let the lot go on without the datasheet, and Records SHALL then ask for no file. Approval SHALL be refused when that choice was taken back after preparation. A lot's own attachment SHALL NOT count.

#### Scenario: Dead link

- **GIVEN** a new Part whose datasheet is an address that no longer answers, blocked with `datasheet_file_required`
- **WHEN** the operator chooses "No attachment for this Part" and prepares again
- **THEN** the Part is planned without a datasheet, and its record no longer offers Fetch PDF.

#### Scenario: Declined fill

- **GIVEN** a lot decided as fill what's missing, whose Part lacks a datasheet and a tolerance the operator confirmed
- **WHEN** the operator chooses no attachment for the Part and prepares
- **THEN** the plan fills the tolerance and adds the stock, with no datasheet fill.

### Requirement: Whole documents InvenTree can't take

When a confirmed extract's whole document is over 10 MiB, preparation SHALL plan the extract alone, and Review SHALL say that the whole document stays only in this app. An extract over 10 MiB, or a whole PDF over it chosen as the datasheet, SHALL block with `attachment_exceeds_server_limit`. A plan holding an extract without its whole document SHALL be refused unless that document's recorded size is over the limit.

#### Scenario: Pages of a large data book

- **GIVEN** a new Part with pages `140-142` cut from a 40 MiB data book
- **WHEN** it is prepared
- **THEN** the plan attaches the extract as `Datasheet` to the Part and its manufacturer part, plans no `Datasheet (full document)`, and Review says why.

### Requirement: A Part's files are listed in one order

A plan SHALL list a Part's datasheet before the whole document it was cut from, on the Part and on its manufacturer part, whatever their keys. A plan with one file for each Part SHALL keep the order it had.

#### Scenario: The same Part prepared in two batches

- **GIVEN** the same new Part, with pages `140-142` of a data book, in two batches
- **WHEN** each is prepared
- **THEN** both plans list `Datasheet` first and `Datasheet (full document)` second.

### Requirement: A missing datasheet's block says how to clear it

`datasheet_file_required` SHALL name what Research found. For a PDF of the batch it SHALL say to choose that file as the Part's attachment in Lots. For an address alone it SHALL say to use Fetch PDF or, once a copy is fetched, to choose that copy. With neither, it SHALL say to add the PDF in Capture and choose it. When the file or the copy is over 10 MiB it SHALL say to cut out pages instead.

#### Scenario: Research found the batch's own file

- **GIVEN** Research names a retained PDF of the batch as a new Part's datasheet, and none is chosen
- **WHEN** the lot is prepared
- **THEN** the block says to choose that file as the Part's attachment, and doesn't mention Fetch PDF.

#### Scenario: A datasheet with no file or address

- **GIVEN** Research says it found a datasheet but gives neither a file nor an address
- **WHEN** the lot is prepared
- **THEN** the block says to add the PDF in Capture and choose it, and doesn't mention Fetch PDF.

### Requirement: A Part's lots go by one datasheet

When a Part has several lots, the block, the fill and the record's Fetch PDF SHALL all go by the same one: a file any lot's Research named, else the first address, else neither.

#### Scenario: Two lots of one Part

- **GIVEN** a Part whose first lot's Research found only an address, and whose second lot's named a PDF of the batch
- **WHEN** both lots are prepared
- **THEN** both blocks and the record's fill say to choose the batch's file, and the record offers no Fetch PDF.

### Requirement: Existing-Part datasheets stay gaps fills

An existing Part SHALL get a datasheet only as a gaps fill, unchanged from "Datasheet fills are attachments", and that fill's file MAY be a retained extract.

#### Scenario: Extract as a fill

- **GIVEN** existing Part MCU-0012 with no `Datasheet` attachment, decided as fill what's missing, with a confirmed extract of pages `140-142`
- **WHEN** it is prepared
- **THEN** one fill attaches the extract commented `Datasheet`, and no `Datasheet (full document)` is planned for the Part.

### Requirement: Provenance in the plan

Preparation SHALL store, and the plan SHALL name by digest, a provenance basis for the Parts, manufacturer parts, supplier parts, stock items and companies the plan can create or change: each value, who gave it, the sources known for it, the files and the lots. Approval SHALL refuse the preparation when a file the basis names was removed since. The basis SHALL add no effect to the plan, and the preview SHALL say how many records can get a file.

#### Scenario: Removed evidence left out

- **GIVEN** a batch with one removed photo
- **WHEN** it is prepared
- **THEN** the provenance basis doesn't name the removed photo.

#### Scenario: Evidence removed before approval

- **GIVEN** a prepared batch, and a photo cited by one of its values
- **WHEN** the photo is removed and the preparation is then approved
- **THEN** approval refuses it because evidence was removed, and the batch can be prepared again.

#### Scenario: New proposal before approval

- **GIVEN** a prepared batch, and a new proposal that holds the same value as one the operator confirmed
- **WHEN** the preparation is approved
- **THEN** it is accepted, and the basis doesn't name the new proposal.

#### Scenario: Files don't count as effects

- **GIVEN** ten lots, each with a new Part, manufacturer part, supplier part and stock item
- **WHEN** they are prepared
- **THEN** the preview says 40 records can get a provenance file, and the plan has the effects it would have without them.

### Requirement: Provenance names only known sources

A provenance basis SHALL credit a value to an agent's output only when the approval accepted that output's value. A value the operator set or confirmed SHALL be given by the operator. Current proposals that hold the same value MAY be listed as agreeing with it, and never as its source. A source with no stored origin SHALL be left out. A basis SHALL hold no token, token path, local path, server address, operator ID, or URL query that may be a credential.

#### Scenario: Confirmed value that a proposal also holds

- **GIVEN** a manufacturer part number the operator confirmed, and a current Research proposal with the same number and two web pages
- **WHEN** the basis is made
- **THEN** it says the operator gave the value, and lists the proposal and its pages as agreeing with it.

#### Scenario: Value typed by the operator

- **GIVEN** a quantity the operator typed that no current proposal holds
- **WHEN** the basis is made
- **THEN** it says the operator gave the value and names no source.

#### Scenario: Signed web address

- **GIVEN** a cited web page whose address has a query with a signature
- **WHEN** the basis is made
- **THEN** it holds the address without the query, and says the query was left out.

### Requirement: Claims released by an earlier run

A run SHALL claim each lot, Part, draft and upload it was approved for. Once the run has settled, the claim SHALL be released if its step was never made: refused, answered as not made, or never sent and never to be. A claim SHALL be kept while its step can still be sent, once a record was made, even one deleted since, and for a record kept as found. At most one run SHALL hold a live claim.

#### Scenario: Refused lot prepared again

- **GIVEN** a lot whose stock create InvenTree refused for its currency, and the operator corrects the currency
- **WHEN** the lot is prepared and approved again
- **THEN** a new round creates its stock once, and the earlier round is unchanged.

#### Scenario: Draft refused, then corrected

- **GIVEN** a template draft refused for its units, with a Part and lot ruled out by it
- **WHEN** the units are corrected and the lot is prepared again
- **THEN** the plan creates the template, the Part and the stock.

#### Scenario: Resumable step keeps its claim

- **GIVEN** a settled run whose stock was never sent and can still be resumed
- **WHEN** its lot is prepared again
- **THEN** it is blocked with `original_contribution_already_approved`.

#### Scenario: Partly made run

- **GIVEN** a run that made a Part, whose stock line InvenTree then refused
- **WHEN** the lot is corrected, prepared and approved again
- **THEN** the new round adds the stock to that Part and creates no second Part.

#### Scenario: Two approvals of one released lot

- **GIVEN** two preparations of a lot whose claim was released
- **WHEN** both are approved
- **THEN** one is accepted, and the other is refused with `original_contribution_already_approved`.

#### Scenario: Lot refused in two rounds

- **GIVEN** a lot whose stock InvenTree refused in round 1 and again in round 2
- **WHEN** it is prepared and approved a third time
- **THEN** round 3 claims it, and what became of it is told as round 2's.

### Requirement: Changes an earlier round already made

A confirmed change, fill or added part of an existing Part that an earlier settled round of the same lot made, and InvenTree still has, SHALL be left out of the lot's next plan and SHALL NOT block it, on every plan version that made it. If InvenTree no longer has it, preparation SHALL block with `made_change_undone` until the operator confirms it again or clears it.

#### Scenario: Changes made, stock refused

- **GIVEN** round 1 changed a parameter, filled another and added a supplier part to a lot's Part, and InvenTree refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** the plan holds the stock and none of the three changes.

#### Scenario: Fill made on a version without changes

- **GIVEN** a deployment that prepares `/3` or `/4`, and round 1 filled a parameter of a lot's Part and was refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** the plan holds the stock and not the fill, and approval accepts it.

#### Scenario: Undone in InvenTree

- **GIVEN** the same round, and someone has since put the parameter's old value back
- **WHEN** the lot is prepared again
- **THEN** it is blocked with `made_change_undone` naming the round, and confirming the value again clears it.

#### Scenario: Datasheet an earlier round put on a manufacturer part

- **GIVEN** a round attached a lot's datasheet to its existing Part's manufacturer part, and its stock was refused
- **WHEN** the lot is prepared again, whether or not InvenTree still has that file
- **THEN** the plan doesn't attach it again, and nothing blocks the lot for it.

#### Scenario: Datasheet a round never attached

- **GIVEN** a settled round made nothing of that datasheet, and its lot can be approved again
- **WHEN** the lot is prepared again and the manufacturer part has no datasheet
- **THEN** the plan attaches it, with the whole document it was cut from.

### Requirement: A create answered as not made is guarded when sent again

A Part or draft answered as not made SHALL stay claimed while its name, parent or pair differs from what was sent. A lot answered as not made SHALL be looked for again before its new create is sent.

#### Scenario: The item lands after all

- **GIVEN** a stock create the operator said made nothing, whose item InvenTree then stored
- **WHEN** the lot's next round comes to its create
- **THEN** nothing is sent, and the line names the item it found.

#### Scenario: Renamed after "Nothing was made"

- **GIVEN** a new Part the operator said was never made
- **WHEN** it is given another name and prepared again
- **THEN** it is blocked with `claim_name_changed`, and giving it back the name it was sent with clears that.

#### Scenario: Answered twice

- **GIVEN** a lot answered "Nothing was made" in rounds 1 and 2, whose round 1 item InvenTree then stored
- **WHEN** round 3 comes to its create
- **THEN** nothing is sent, and the line names the item and round 1.
