## MODIFIED Requirements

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
