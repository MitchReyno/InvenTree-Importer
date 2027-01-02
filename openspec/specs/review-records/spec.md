# review-records Specification

## Purpose

The operator can check and correct every InvenTree record a batch will create or reuse, once per record rather than once per lot. Each record shows existing against proposed values and their sources, and every edit says which lots it affects.

## Requirements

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

A new record that an import round made SHALL show Exists and count as existing, with that round and the record's number in InvenTree. A record a round may have made, or that any round of the batch last found deleted, itself or with the Part it is for, SHALL stay New and say so. Only an answer to a request for that record itself SHALL count: a list, a barcode or another record that names it SHALL NOT. A stock item SHALL say it with its lot's last round, as Lots does, and not a second time as a new record. One changed in the batch after its round made it SHALL say so, with the name it was made with, and that a round needing it can’t be prepared until the two match. One the operator kept as InvenTree has it, after its round couldn’t confirm it, SHALL say that it differs from what is shown.

#### Scenario: New company with a likely match

- **GIVEN** a retained proposal giving a Part's manufacturer as new “GCT”, with a likely match in the existing company “Global Connector Technology”
- **WHEN** Companies is opened
- **THEN** GCT shows “Needs a decision” with options to use the existing company (with its ID and the reason), pick another, or create GCT as a new manufacturer, and each choice states what changes.

#### Scenario: Several companies fit a proposed one

- **GIVEN** a proposal giving a Part's manufacturer as new “Yageo”, and two companies of that name read into the batch
- **WHEN** Companies is opened
- **THEN** neither is offered as the likely match, and the picker lists both with their IDs.

#### Scenario: A company that fits has been renamed

- **GIVEN** a proposal giving a Part's manufacturer as new “GCT”, a company read as “GCT” and read again as “Connector Works”, and another named “Global Connector Technology”
- **WHEN** Companies is opened
- **THEN** no likely match is offered.

#### Scenario: A round made a new Part

- **GIVEN** a batch whose first round made a new category and a new Part in it, and another new Part no round has made
- **WHEN** Records opens
- **THEN** the category and the first Part show Exists, with round 1 and their InvenTree numbers, and the other Part shows New.

#### Scenario: A later round finds a made Part deleted

- **GIVEN** a Part and lot A's stock item that round 1 made, and a round 2 for lot B on the same Part
- **WHEN** round 2 finds the Part deleted in InvenTree
- **THEN** the Part, what round 1 made with it and lot A's stock item show New and say they were deleted, and lot A says the same in Lots.

#### Scenario: A deleted record is back

- **GIVEN** a Part that round 2 found deleted
- **WHEN** a later round of the batch reads it from InvenTree again
- **THEN** it shows Exists again, because the last look decides.

#### Scenario: A made record is renamed in the batch

- **GIVEN** a new category “Memory” that round 1 made
- **WHEN** the operator renames its draft to “RAM”
- **THEN** its record says round 1 made it as “Memory”, and that a round needing it can’t be prepared until the batch matches it.

#### Scenario: Stock item shows its details

- **GIVEN** a lot with confirmed batch `8231`, tags `NOS` and `nsn:5961-00-123-4567`, packaging `Tube, sealed` and condition `unopened`
- **WHEN** Records › Stock items opens
- **THEN** its record shows each value with its source chip and the status it will be added with.

### Requirement: Record sources

Mapped records SHALL come from capture state. Proposed-new values SHALL come only from retained structured proposals supplied by the agent work (BI-006), and none SHALL be shown before those exist. A Part with no spec yet SHALL show “Needs a decision”, with actions to choose an existing Part or start a new one.

#### Scenario: Before agent proposals exist

- **GIVEN** a batch with mapped Part specs and no structured proposals
- **WHEN** Records opens
- **THEN** it lists only mapped records and Parts needing a decision, and shows no proposed-new values.

### Requirement: Record-level edits with stated scope

The operator SHALL be able to edit a record once, and have the edit apply to every lot and Part that uses it. Every edit control SHALL state its scope (e.g. “applies to RES-0144, used by 2 lots”). Edits SHALL use the existing capture revision compare-and-set and record the operator as the actor. Every edit SHALL also carry the value it was made from, and SHALL be refused when that is missing, or when another value has been saved since and the edit would replace it. A draft kept while current values load SHALL NOT be saved over a value the operator has not seen until they choose to keep theirs or take the new one. Reviewed lots that use an edited record SHALL read as changed since review.

#### Scenario: Map a template batch-wide

- **GIVEN** two new Parts in different categories using the existing template “Composition”
- **WHEN** the operator maps it to the existing “Resistor type”, giving a category mapping for each category
- **THEN** both Parts use “Resistor type”, the change is attributed to the operator, and any reviewed lot using those Parts reads “Changed since review”.

#### Scenario: Template with no mapping in a Part's category

- **GIVEN** a template mapping that omits one affected Part's category
- **WHEN** the operator saves it
- **THEN** the edit is refused, naming that Part, until a mapping is given or the Part is excluded.

#### Scenario: Concurrent edit

- **GIVEN** the batch revision changed since the record was loaded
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

### Requirement: A company filled in by name is never picked between like-named ones

When a company part's company is filled in from the name Research proposed, the save SHALL carry that name. Under the batch's lock, the server SHALL find the companies the batch has read in that role with the name in any case. With several, it SHALL refuse the save and name each, and the editor SHALL ask which one it is. The company pickers SHALL show each InvenTree company's ID.

#### Scenario: A session reads a like-named company

- **GIVEN** the editor filled in with "Yageo", which one company the page knows of has
- **WHEN** a session reads another company of that name into the batch and the operator presses Add
- **THEN** nothing is saved, the refusal names both with their IDs, and the editor keeps the number and asks for the company

#### Scenario: The operator chooses one

- **GIVEN** that refused save
- **WHEN** the operator chooses one of the two in the picker and presses Add
- **THEN** the part is confirmed from that company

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

### Requirement: Steering routed to the proposing step

Each record SHALL show which step proposed each field. When the proposing step has an open session for the record, an “Ask” control SHALL send a message to that session; when it has none, Ask SHALL be hidden. Direct edits SHALL apply immediately, independently of the message.

#### Scenario: Ask about a proposed value

- **GIVEN** a Part field proposed by Research, while Research's session works on that Part
- **WHEN** the operator asks Research about it
- **THEN** the message is queued to Research's session for that Part, and the field shows “Asked Research” until its value changes; the reply is in the session's drawer in Processing.

#### Scenario: No agent sessions yet

- **GIVEN** a Part field whose proposing step's session for that Part was cancelled
- **WHEN** the Part record opens
- **THEN** the field still shows its proposing step, no Ask control appears, and direct edits work.

### Requirement: Descriptions on records

Review › Records SHALL show each record's description as described in the design system:

- **Part:** editable, with its count.
- **Existing category, company, parameter template and location:** read-only, from InvenTree where the existing-values read provides them.
- **New location or supplier created in Capture:** the description entered with it.
- **Manufacturer part, supplier part, agent-proposed company, category or parameter template, location type, and any existing value the read doesn't provide:** disabled `DisabledFeature`-style fields saying the app can't store these yet (wording follows R10).

#### Scenario: Existing company description

- **GIVEN** a manufacturer mapped to existing InvenTree company #41
- **WHEN** Records › Companies shows it
- **THEN** its InvenTree description appears read-only with "InvenTree · Existing"

### Requirement: Locations view

Records SHALL include Locations, listing the stock locations the batch's stock goes into, with each location's path, why it is used (batch default or lot override) and its stock count. Selecting one SHALL show its name, path, description, location type and the stock going there. Changing the mapping SHALL follow the existing unsupported-change rule where the app can't yet store it.

No ask box SHALL be shown, because no batch has an Inventory step. A batch's locations SHALL instead be proposed by the app from the batch defaults and the matched Part's existing stock locations, each shown as proposed with its reason until the operator confirms it in Review; confirming one not yet in Capture first retains its location observation through a scoped read in the current target context.

#### Scenario: Override location

- **GIVEN** two lots override the batch default location with Bench bin B3
- **WHEN** the operator opens Records › Locations
- **THEN** Bench bin B3 is listed with "from 2 lot overrides" and its two stock items

#### Scenario: Location proposed for a matched Part

- **GIVEN** a batch whose lot was decided as add stock to RES-0144, which has stock in Drawer 4
- **WHEN** the operator opens Records › Locations
- **THEN** Drawer 4 is listed as proposed "from RES-0144's existing stock" with no ask box, and confirming it sets that lot's location

### Requirement: Agent values fill records by their outcome

Values from typed outputs, Examine's identity and facts and Research's output, SHALL fill an agent-made Part's spec and a lot's stock record by their outcome, each showing its stage, its confidence level and a summary of its sources. An accepted value SHALL fill its field without the operator confirming it. A provisional value SHALL fill its field marked unconfirmed until the operator confirms or replaces it. A held value SHALL NOT fill its field until it is settled, and a value shown only SHALL NOT fill it. Whether a field is asked about SHALL NOT change how its value fills. The summary SHALL be worked out by the app: the number of sources and their kinds, a warning when the value has none, and a warning when they conflict. Sources conflict when the value has an alternative that is not the same value as it, or when a later stage's current output replaces the value an earlier stage gave for the field with a different one. A later value that only extends the earlier one SHALL NOT count as a conflict. Examine's lower-ranked identity candidates SHALL be shown with their levels but SHALL NOT count as alternatives, so they SHALL NOT make the value conflict. The conflict SHALL list each different value once, with every stage or alternative that gave it. A value the operator entered SHALL show neither a level nor a no-sources warning. They SHALL NOT overwrite operator values. Each field SHALL come from the stage that owns it.

#### Scenario: Confirm a proposed parameter

- **GIVEN** Research proposed a 16 MHz frequency from the datasheet at Medium for an agent-made crystal Part already started
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the frequency shows as unconfirmed from Research with its source, and confirming it makes it the Part's value.

#### Scenario: An accepted parameter

- **GIVEN** an agent-made crystal Part already started, and a later Research output proposing a 16 MHz frequency at High from the datasheet page it read
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the frequency is the Part's value, shown with Research's level and source, and offers no Confirm.

#### Scenario: Confirming a different MPN

- **GIVEN** a `/7` lot whose merged identity has MPN 1N4148W-7-F, with a proposed MPN 1N4148WS-7-F on its Part
- **WHEN** the operator confirms 1N4148WS-7-F
- **THEN** the lot's identity revision advances with the operator as source, and Match searches again before the lot can be prepared.

#### Scenario: Retained earlier proposal

- **GIVEN** a Research output that gave a frequency of 16 MHz, replaced by a later one that gives 8 MHz
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the frequency comes from the later output, and the replaced one fills nothing.

#### Scenario: A value with no sources

- **GIVEN** Examine recorded a lot's condition as "new, unused" at Medium with no source
- **WHEN** the operator opens the lot's stock record
- **THEN** the condition shows as unconfirmed from Examine at Medium confidence with a warning that it has no sources.

#### Scenario: A Low value under the default setting

- **GIVEN** Examine gave a lot's quantity as 50 at Low with a question, while Low values are provisional
- **WHEN** the operator opens the lot's stock record
- **THEN** the quantity 50 fills the record marked unconfirmed, and a question line under its row offers the answer.

#### Scenario: A held value

- **GIVEN** Examine could not determine a lot's quantity, which is important
- **WHEN** the operator opens the lot's stock record
- **THEN** the quantity is not filled, and a line under its row holds approval with Examine's question.

#### Scenario: Two stages disagree

- **GIVEN** Examine's identity gives the manufacturer as Texas Instruments from the logo, and Research's identity amendment gives Motorola from a datasheet
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the manufacturer shows a conflict warning and both values with their stages and sources.

#### Scenario: Research's catalogue disagrees with Examine

- **GIVEN** Examine's identity gives the MPN LM317T, and Research's output gives the manufacturer part number LM337T with no identity amendment
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the MPN shows LM337T with a conflict warning, and Examine's LM317T with its sources.

#### Scenario: Research gives one parameter template twice

- **GIVEN** Research gives one template 16 MHz with a link the Part's category can't use, then 8 MHz with one it can
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the parameter shows once, as 8 MHz with 16 MHz as its other value. When the Part can take neither, each different value is listed as not supported or offered as a draft.

#### Scenario: A lower-ranked candidate is not a conflict

- **GIVEN** Examine's identity gives LM317T at High as its first candidate and LM317 at Low as its second, and Match has searched LM317T with its manufacturer
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the MPN shows LM317T with no conflict warning, and LM317 is listed with its level.

#### Scenario: A refinement is not a conflict

- **GIVEN** Examine's identity gives the MPN 1N4148W, and Research's identity amendment gives 1N4148W-7-F
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the MPN shows no conflict warning.

#### Scenario: Sources counted by kind

- **GIVEN** Research proposed a frequency at High, citing a datasheet page it read and a photo of the label
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the frequency shows High confidence and two sources, a web page marked as reported by the agent and a photo, with no warning.

### Requirement: Existing Part gap fills still need confirmation

For a `/7` lot decided as fill what's missing, a Research value that fills a gap of the existing Part SHALL keep needing the operator's confirmation, whatever its outcome. Until confirmed it SHALL be shown, SHALL NOT be planned and SHALL NOT block approval.

#### Scenario: A sourced datasheet for an existing Part

- **GIVEN** a lot decided as fill what's missing for MCU-0012, whose datasheet is missing, and Research's datasheet from the manufacturer's page
- **WHEN** the operator prepares the lot without confirming it
- **THEN** no gaps fill is planned and approval is not blocked by it

### Requirement: An agent-made Part starts with Confirm all

Outcomes SHALL fill an agent-made Part's spec only once it has one. Until then, the Part SHALL keep today's proposed values and Confirm all. Confirm all SHALL start the spec from every proposed value that is not held, accepted or provisional, as the operator's, and those values SHALL then count as the operator's.

#### Scenario: A Part not yet started

- **GIVEN** a `/7` lot whose agent-made Part has no spec, and Research's output with a category, a High parameter and a Medium parameter
- **WHEN** the operator opens the Part and presses Confirm all
- **THEN** before Confirm all, both parameters are proposed and approval is blocked until the Part is started; after it, both are the operator's values

### Requirement: A new category says whether InvenTree was checked

When Research publishes a new category, the server SHALL record what the session's own searches established about its name:

- **name taken:** any of them returned a category with that name, in any case;
- **checked:** otherwise, one whose words are all in the proposed name was answered in full;
- **unchecked:** anything else, including no search, no answer or a partial list.

The record SHALL come from the server, never from the agent.

#### Scenario: Searched and absent

- **GIVEN** Research searched for "zener" in full and proposed "Zener diodes"
- **WHEN** the proposal is published
- **THEN** it is recorded as checked

#### Scenario: A quoted search

- **GIVEN** Research's only search was `"zener diodes"`, in quotes, which InvenTree reads as one word
- **WHEN** it publishes a new "Zener diodes"
- **THEN** it is recorded as unchecked

#### Scenario: The agent's word

- **GIVEN** a Research session that made no search
- **WHEN** it publishes a new category whose reason says InvenTree has none
- **THEN** it is recorded as unchecked

### Requirement: Review shows an unchecked new category

Review and Processing SHALL say beside a proposed new category when it is unchecked or its name is taken. This SHALL NOT block a draft, since the check before a plan is prepared still applies.

#### Scenario: InvenTree was unreachable

- **GIVEN** Research proposed "Diodes" as new after its search went unanswered
- **WHEN** the operator opens the Part in Review
- **THEN** the proposed category says it wasn't checked against InvenTree, and the category picker beside it can search

#### Scenario: Checked

- **GIVEN** a new category recorded as checked
- **WHEN** the operator opens the Part
- **THEN** nothing is said beside it

#### Scenario: Name taken elsewhere in the tree

- **GIVEN** Research's search for "module memory" returned "Modules/Memory" and it proposed a new "Memory"
- **WHEN** the operator opens the Part
- **THEN** the proposed category says InvenTree already has one with that name

#### Scenario: A proposal from before this change

- **GIVEN** a retained proposal with a new category and no recorded check
- **WHEN** it is shown
- **THEN** no mark is shown, because nothing is known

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

### Requirement: Match fills a maker only by its name, and only when no catalogue proposal gives one

Records SHALL fill a Part's manufacturer from its lots' merged identities only when all of these hold:

- no `research/1` proposal about the Part or its lots that still counts gives one, existing or new;
- the identity that gives the Part's MPN names one;
- the makers those identities name agree with each other, and with exactly one manufacturer the batch has read.

Names agree when they are the same, or one only adds trade or legal endings. Otherwise Match SHALL fill none.

#### Scenario: Another maker with the same first word

- **GIVEN** a lot whose merged identity names "National Semiconductor", in a batch that has read only "National Instruments"
- **WHEN** Records proposes values for its Part
- **THEN** no manufacturer is filled in

#### Scenario: Research read a close match and proposed a new maker

- **GIVEN** a batch in which Research read "National Semiconductor Corporation", then proposed "National Semiconductor" as new because it couldn't tell whether they are the same
- **WHEN** the operator confirms every proposed value
- **THEN** the Part gets no manufacturer until the operator chooses one

#### Scenario: Research chose a company that isn't a manufacturer

- **GIVEN** Research citing "Rockby Electronics", which InvenTree has as a supplier only, in a batch that also holds a manufacturer named "Rockby"
- **WHEN** Records proposes values for the Part
- **THEN** "Rockby" is not filled in

#### Scenario: Two lots of one Part

- **GIVEN** a Part with two lots, where Research gives no manufacturer for one and a new manufacturer for the other
- **WHEN** Records proposes values for the Part
- **THEN** no manufacturer is filled in, whichever lot comes first

#### Scenario: Two outputs for one lot

- **GIVEN** a lot for which Research published twice, first with no manufacturer and then with a new one
- **WHEN** Records proposes values for its Part
- **THEN** no manufacturer is filled in
- **AND** had it given the new one first and none since, one could be, because only its newest output counts

#### Scenario: Two lots whose makers differ

- **GIVEN** a Part with two lots, whose merged identities name two manufacturers the batch has read, and no `research/1` that gives one
- **WHEN** Records proposes values for the Part
- **THEN** no manufacturer is filled in, whichever lot comes first

### Requirement: Suggested Part tags

While Auto tags is on, a new Part's record SHALL list each tag Research suggested that the Part doesn't have, as a suggestion with its confidence and sources. It SHALL say when a tag would be new to InvenTree and when InvenTree wasn't checked for it. The suggestions SHALL come from one current output for the Part, however many of its lots were researched. An existing Part SHALL be offered none, nor SHALL a new Part that an import round made or may have made.

The operator SHALL be able to add one suggested tag, or all of them when there are several and the Part has room for every one, keeping the Part's own tags. Confirm all SHALL leave them out. A suggested tag SHALL NOT be planned until added, and SHALL NOT block approval. A Part already holding 32 tags SHALL say so in place of offering more.

#### Scenario: Adding a suggested tag

- **GIVEN** a new Part with the tag `spares` and the suggestions `audio` and `germanium`, the second not in InvenTree
- **WHEN** the operator opens its record
- **THEN** both are listed, with `germanium` marked as a new tag
- **WHEN** they add `audio`
- **THEN** the Part's tags are `spares` and `audio`, and only `germanium` is still suggested.

#### Scenario: Confirm all leaves suggestions out

- **GIVEN** a Part with a proposed description and the suggested tag `audio`
- **WHEN** the operator chooses Confirm all
- **THEN** the description is saved and the Part has no tag `audio`.

#### Scenario: Two lots share a Part

- **GIVEN** lots A and B sharing a new Part, whose Research suggested `audio` for A and `Audio` and `hi-fi` for B
- **WHEN** the operator opens the Part's record
- **THEN** it lists the suggestions of one of the two outputs, each tag once.

#### Scenario: A Part an earlier round made

- **GIVEN** a new Part with an unaccepted suggestion, made in InvenTree with the first of its two lots
- **WHEN** the operator opens its record to add the second lot
- **THEN** no tag is suggested, and the tags it was made with keep their source.

#### Scenario: A removed tag

- **GIVEN** a suggested tag the operator added and then removed
- **WHEN** the records are read again
- **THEN** it is listed as a suggestion again, and the Part is planned without it.

#### Scenario: The Part's tags changed meanwhile

- **GIVEN** a suggestion shown while the Part had no tags, and the tag `spares` added in another tab
- **WHEN** the operator adds the suggestion
- **THEN** the edit is refused, and `spares` is kept.

### Requirement: An accepted value keeps the output it came from

A Part's value, its name included, and a lot's packaging, date code, condition and tags SHALL be credited, field by field, to an output that gives that value: one that still counts, or else one shown as stale. It SHALL read as the operator's only when no shown output gives it. A stale output SHALL credit values already accepted and SHALL NOT offer any, nor an alternative it listed. A value the operator picks from an output's alternatives is their own.

#### Scenario: Accepted before a restart

- **GIVEN** a Part name the operator accepted from Research, whose lot is then started fresh
- **WHEN** the operator opens the Part in Review › Records before the new session publishes
- **THEN** the name is still credited to Research, with its level.

#### Scenario: Accepted, then stale

- **GIVEN** a Part name the operator accepted from Research, whose output then goes stale
- **WHEN** the operator opens the Part
- **THEN** the name is still credited to Research, and the output offers no value.

#### Scenario: An accepted identity goes stale

- **GIVEN** an MPN and manufacturer the operator accepted from Examine's identity, which then goes stale
- **WHEN** the operator opens the Part
- **THEN** both are still credited to Examine, with their level, and neither is offered.

#### Scenario: A newer output disagrees

- **GIVEN** an accepted name, and a newer session's Research output giving a different one
- **WHEN** the operator opens the Part
- **THEN** the earlier output is no longer shown, so the accepted name reads as the operator's.

### Requirement: A confirmed fill follows the newest output

A parameter value the operator confirmed from Research SHALL be planned only while the lot's newest Research output isn't stale and gives that value. Otherwise it SHALL wait, until the operator confirms a value or the newest output gives it again. The latter SHALL be enough only while nothing that the output they confirmed it from relies on has changed.

#### Scenario: Research gives another value

- **GIVEN** a parameter the operator confirmed at 16 MHz from Research
- **WHEN** Research publishes again for the lot with 20 MHz
- **THEN** the plan fills neither while that output is the newest, unless the operator confirms one.

#### Scenario: Research gives the confirmed value again

- **GIVEN** that lot, where nothing the first 16 MHz output relies on has changed
- **WHEN** Research publishes once more, with 16 MHz
- **THEN** the plan fills 16 MHz, which the operator confirmed, without asking again.

### Requirement: An agent value without a level is provisional

A part number or manufacturer an agent gave SHALL be provisional when the level it was given at can't be found, whatever the batch's settings, and SHALL NOT enter a plan until the operator confirms it. A value the operator confirmed or entered SHALL stay accepted.

#### Scenario: The level can't be found

- **GIVEN** a part number Match merged from an agent's amendment that Processing does not show
- **WHEN** the lot is prepared
- **THEN** the part number is provisional and the plan leaves it out until the operator confirms it.

### Requirement: Which supplier part a lot was bought as

When a lot on an order can't be tied to one of its Part's supplier parts, Records SHALL list those of the order's supplier with their numbers and pack sizes, and SHALL let the operator choose one for the lot, or say that it has no number. The choice SHALL count only while the lot has the same Part and number and the order the same supplier.

The list SHALL include a supplier part that another lot of the Part adds to it, and say so. A choice that counts, but that the Part no longer has, SHALL be asked about again, whatever else the lot's number matches. Lots made by a split, or by a merge of lots that agree, SHALL keep the choice, which counts for them by the same rule.

When the lot would go on a supplier part only once another lot has added it, Records SHALL also say what happens before that.

#### Scenario: Choose the existing one

- **GIVEN** a lot with a cut-tape number, and a Part with only the reel's
- **WHEN** the operator chooses the reel's in Records
- **THEN** the choice is kept, and the next preparation puts the lot on that supplier part

#### Scenario: Number corrected since

- **GIVEN** that choice, and the lot's number then corrected
- **WHEN** it is prepared
- **THEN** the choice isn't used, and the corrected number is compared

#### Scenario: Part changed since

- **GIVEN** that choice, and a lot then matched to another Part
- **WHEN** it is prepared
- **THEN** the choice isn't used, and Records asks again if it needs one

#### Scenario: Another lot adds the supplier part

- **GIVEN** a Part with no supplier part from the supplier, and two lots of it, one of which adds the reel's number
- **WHEN** Records shows the other
- **THEN** it offers the reel's, says that another lot adds it, and gives the same result as preparing both lots

#### Scenario: The chosen one was deleted

- **GIVEN** a lot with a cut-tape number whose operator chose the reel's, which was then deleted in InvenTree
- **WHEN** it is prepared, and the Part has the cut tape's
- **THEN** it is asked about again, and isn't put on the cut tape's line

### Requirement: A new supplier can be chosen for a Part

A supplier drafted in the batch SHALL be offered wherever one of its Parts chooses a supplier, marked as new, and SHALL be listed under Companies. The batch SHALL keep it while a Part names it, even when its settings choose another. Once a round has made it, its record and the Part's own SHALL show it as created.

#### Scenario: Chosen for a new Part

- **GIVEN** a supplier typed in Capture and a new Part
- **WHEN** the operator opens the Part's supplier picker
- **THEN** the new supplier is offered, and choosing it lets a supplier part number be entered

#### Scenario: Settings changed since

- **GIVEN** a new Part whose supplier is the batch's new one
- **WHEN** Capture's settings are changed to an existing supplier
- **THEN** the Part keeps the new supplier, and a round that adds it makes that supplier

#### Scenario: After the round

- **GIVEN** a round that made the supplier
- **WHEN** Records opens
- **THEN** the supplier is shown as created, not as new

### Requirement: Placeholder numbers are shown as placeholders

A supplier part number that the app made up SHALL be shown as "Placeholder" beside the number, wherever Review or Changes shows it, and never as the supplier's own number.

#### Scenario: Placeholder in Records

- **GIVEN** a Part whose planned supplier part has a placeholder number
- **WHEN** Records shows it
- **THEN** it reads Placeholder beside the number, and says that the supplier gave none

### Requirement: A form stays while it has unsaved work

When the batch no longer has what a Records form edits, the form SHALL stay while it has unsaved work and SHALL go once it has none. A form that stays SHALL save nothing, SHALL say why, and SHALL let the operator discard its work. In a record the batch no longer has, the record's own notice does both.

This is about the forms that edit the batch's own records, and an agent's flags. Questions on a field, and the values to fill or change on an existing Part, have rules of their own. They also keep what is unsaved.

Work the operator can still save in the record's other forms SHALL NOT be affected.

#### Scenario: Another tab chooses an existing Part

- **GIVEN** an unsaved change to a new Part's name
- **WHEN** an existing Part is chosen for it in another tab, and the page reads that
- **THEN** the form stays with the change, disabled, and says the Part is no longer a new one to create
- **AND** the page still warns of unsaved changes until the operator discards it

#### Scenario: The record itself goes

- **GIVEN** unsaved work in one form of a record, and another form with none
- **WHEN** the batch no longer has the record
- **THEN** the first form stays, and the second goes
- **AND** with no unsaved work at all the record goes, and the focus, if it was in it, goes to the list of records

#### Scenario: A question on a field of a record that is gone

- **GIVEN** a record kept for unsaved work in one form, with a question on one of its fields
- **WHEN** nothing is typed in the question
- **THEN** the question stays with the record, and can't be answered from it

#### Scenario: The lot is retired

- **GIVEN** unsaved stock details of a lot
- **WHEN** the lot is retired in another tab, and the page reads that
- **THEN** the details typed are still shown, and can't be saved

#### Scenario: Only an agent's value still uses a company

- **GIVEN** a company chosen to replace another on every Part, and not saved
- **WHEN** the last Part with the other chosen stops using it, and an agent's value still does
- **THEN** the form stays with the choice, and says no Part has the company chosen any more

#### Scenario: Nothing unsaved

- **GIVEN** a form with nothing typed or chosen
- **WHEN** what it edits goes
- **THEN** the form goes too, and the focus, if it was in the form, goes to the record's title, or from an agent's flag to the lot's list of flags

#### Scenario: It can be saved again

- **GIVEN** a form kept for its unsaved work
- **WHEN** the batch has what it edits again
- **THEN** the form carries on with that work
