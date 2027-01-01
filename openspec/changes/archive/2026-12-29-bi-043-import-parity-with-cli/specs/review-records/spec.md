## MODIFIED Requirements

### Requirement: Records by type

Review › Records SHALL list the records the batch touches, grouped by type:

- categories;
- companies, as manufacturers and suppliers;
- Parts;
- manufacturer parts;
- supplier parts;
- parameters and parameter templates;
- locations;
- stock items;
- tags.

Images and attachments are chosen as evidence in Capture, not listed in Records; a Part record SHALL link to Capture for its images.

Each type SHALL show counts of new, existing and to-decide records. Each record SHALL show its New, Update, Exists or Choose state, existing against proposed values, a source chip per value, and the lots that use it.

#### Scenario: New company with a likely match

- **GIVEN** a retained proposal giving a Part's manufacturer as new “GCT”, with a likely match in the existing company “Global Connector Technology”
- **WHEN** Companies is opened
- **THEN** GCT shows “Needs a decision” with options to use the existing company (with the reason), pick another, or create GCT as a new manufacturer, and each choice states what changes.

#### Scenario: Stock item shows its details

- **GIVEN** a lot with confirmed batch `8231`, tags `NOS` and `nsn:5961-00-123-4567`, packaging `Tube, sealed` and condition `unopened`
- **WHEN** Records › Stock items opens
- **THEN** its record shows each value with its source chip and the status it will be added with.

### Requirement: Supported record edits

Record edits SHALL cover:

- mapping a company (in its manufacturer or supplier role) or a parameter template to a different existing one across the Parts using it;
- changing one Part's category (re-mapping or explicitly dropping each parameter);
- a Part's name, description (including clearing it), tags, IPN, keywords and link;
- starting a new Part for a Part that has none;
- adding, editing or removing parameter values, including changing a populated value on an existing Part;
- a manufacturer part's MPN and company;
- a supplier part's SKU, company, link and packaging;
- adding a manufacturer part or supplier part to an existing Part that has none for that company;
- choosing to create a proposed category, parameter template, category-template link or manufacturer as a draft;
- a stock item's batch, tags, packaging, condition, notes, unit price and approximate mark.

#### Scenario: Edit a supplier SKU

- **GIVEN** a new supplier part used by a Part shared by two lots
- **WHEN** the operator changes its SKU
- **THEN** the change applies once to the supplier part, and both lots show it.

#### Scenario: Change a populated parameter on an existing Part

- **GIVEN** existing Part RES-0144 whose Tolerance reads `5%`, and Research proposing `1%`
- **WHEN** the operator confirms `1%`
- **THEN** the record shows Tolerance changing from `5%` to `1%`, and the change is planned against the value `5%`.

### Requirement: Unsupported record changes are honest

Retained proposals the executor cannot apply SHALL be shown as “Not supported yet”, together with the nearest supported choice, and SHALL never be silently dropped. These include:

- changing an existing Part's name, description or category;
- supplier price breaks;
- a description for a manufacturer part, supplier part, or a new category or parameter template.

Capability-gated effects SHALL show as supported only when the deployment's capability admits them, and as "Not supported yet" with the reason otherwise. These include:

- a confirmed `/7` gaps fill;
- a confirmed Part image for an image-less existing Part;
- catalogue drafts;
- stock details;
- existing-Part parameter changes.

#### Scenario: New category proposed

- **GIVEN** a retained proposal for a new sub-category and a deployment whose capability admits category creation
- **WHEN** the Part record opens
- **THEN** the category field offers to create the sub-category as a draft, beside the existing categories, with the agent's reason.

#### Scenario: New category on an earlier capability

- **GIVEN** the same proposal and a deployment that can't create categories
- **WHEN** the Part record opens
- **THEN** the category field explains that creating categories is not supported by this deployment, and offers the existing categories.

#### Scenario: Part image under plain add stock

- **GIVEN** a `/7` lot decided as add stock to RES-0144, which has no image, with a confirmed Part image
- **WHEN** the Part record opens
- **THEN** the image shows as one approval can set, not as unsupported.

#### Scenario: Confirmed gaps fill on an existing Part

- **GIVEN** a `/7` lot decided as fill what's missing for MCU-0012, with a confirmed datasheet, and a retained proposal to change MCU-0012's description
- **WHEN** the Part record opens
- **THEN** the datasheet shows as a fill that approval can apply, and the description change shows as not supported yet.

#### Scenario: Stock details on an earlier capability

- **GIVEN** a lot with saved stock details and a deployment that adds stock without them
- **WHEN** its stock record opens
- **THEN** the stock details say they are not applied by this deployment yet, and stay editable, and Batch settings' stock defaults say the same.

## ADDED Requirements

### Requirement: Stock details are proposed until confirmed

Examine's date code, packaging and seal, condition, new-old-stock signals and NSN, the lot's and batch's context tags and notes, and Research's stock notes SHALL appear on the stock record as proposed values with their source. Only confirmed values SHALL be planned. Confirm all SHALL leave out a proposal that differs from a value the operator set. A free-text condition SHALL be proposed as the nearest of the five conditions, with the original text shown.

#### Scenario: Confirm Examine's date code as the batch

- **GIVEN** Examine read date code `8231` for a lot with no batch set
- **WHEN** the operator chooses Confirm all on its stock record
- **THEN** the lot's batch becomes `8231`, attributed to Examine.

#### Scenario: Context tags are not planned silently

- **GIVEN** batch context tags `surplus` that the operator has not confirmed on a lot's stock record
- **WHEN** the lot is prepared
- **THEN** the plan's stock create carries no tags for it.

### Requirement: Confirm all names tags that don't fit

Confirm all SHALL name each proposed tag past the 32 a lot's own tags hold, instead of dropping it.

#### Scenario: More proposed tags than fit

- **GIVEN** a lot with no tags of its own and 34 proposed tags
- **WHEN** the operator chooses Confirm all
- **THEN** 32 tags are added, and the other two are listed by name as not fitting.

### Requirement: The stock editor never saves over a value saved meanwhile

Review's stock editor and Batch settings' stock defaults SHALL send each edited field with the value it was edited from. When a field the operator is editing is saved otherwise meanwhile, the editor SHALL show it beside the field as "Changed since you started editing: now X." and SHALL send nothing until the operator takes the new value or keeps their own. Keeping their own SHALL send it with the new value as its base.

#### Scenario: A Confirm lands while the operator edits tags

- **GIVEN** the operator has typed tags `spares` in a lot's stock editor
- **WHEN** a Confirm on the same card saves tags `NOS`, and the batch is read again
- **THEN** the Tags field keeps `spares`, shows "Changed since you started editing: now NOS.", and Save waits
- **AND WHEN** the operator chooses Keep mine and saves
- **THEN** the edit sets tags `spares` with base `NOS`, and is accepted.

#### Scenario: A default saved by another client

- **GIVEN** Batch settings read with no default currency, and another client then saves `AUD`
- **WHEN** this operator's settings save is refused with `stock_field_changed`
- **THEN** the Currency field shows "Changed since you started editing: now AUD.", and taking the new value or keeping their own sends the settings again.

#### Scenario: Tags merged lots disagreed on

- **GIVEN** a lot merged from one with tags `NOS` and one that inherits, with batch default tags `spares`
- **WHEN** its stock record opens
- **THEN** its tags read as undecided, not as `spares`, and choosing the batch default saves them as inherited.

### Requirement: Records say what a round did with a change

A change, fill or added part of an existing Part that a round planned SHALL say what that round did with it and name the round, until the operator confirms or clears it. Records SHALL NOT call a change confirmed before its own read of InvenTree, nor after that read failed. A value a round made and InvenTree no longer has SHALL be confirmable again unchanged. While a round has the lot, Records SHALL take no confirmation for it.

#### Scenario: Refused value

- **GIVEN** round 2 settled with Tolerance `5X` refused, and its lot can be approved again
- **WHEN** the Part record opens
- **THEN** Tolerance says "Not changed in round 2", that InvenTree refused `5X`, and to confirm another value.

#### Scenario: Refused value of an added lot

- **GIVEN** the same refusal, and round 2 added the lot
- **WHEN** the Part record opens
- **THEN** it says to change the value on the Part in InvenTree, and Confirm is disabled.

#### Scenario: Value put back in InvenTree

- **GIVEN** round 2 set Tolerance to `1%`, and someone has since put back `5%`
- **WHEN** the Part record opens
- **THEN** it says InvenTree now has `5%`, and confirming `1%` again needs no other change first.
