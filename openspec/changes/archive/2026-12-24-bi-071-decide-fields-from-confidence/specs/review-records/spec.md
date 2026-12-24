## RENAMED Requirements

- FROM: `### Requirement: Agent values are proposed until confirmed`
- TO: `### Requirement: Agent values fill records by their outcome`

## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: Agent values fill records by their outcome

Values from `/7` typed outputs, Examine's identity and facts and Research's output, SHALL fill an agent-made Part's spec and a lot's stock record by their outcome, each showing its stage, its confidence level and a summary of its sources. An accepted value SHALL fill its field without the operator confirming it. A provisional value SHALL fill its field marked unconfirmed until the operator confirms or replaces it. A held value SHALL NOT fill its field until it is settled, and a value shown only SHALL NOT fill it. Whether a field is asked about SHALL NOT change how its value fills. The summary SHALL be worked out by the app: the number of sources and their kinds, a warning when the value has none, and a warning when they conflict. Sources conflict when the value has an alternative that is not the same value as it, or when a later stage's current output replaces the value an earlier stage gave for the field with a different one. A later value that only extends the earlier one SHALL NOT count as a conflict. Examine's lower-ranked identity candidates SHALL be shown with their levels but SHALL NOT count as alternatives, so they SHALL NOT make the value conflict. The conflict SHALL list each different value once, with every stage or alternative that gave it. A value the operator entered SHALL show neither a level nor a no-sources warning. They SHALL NOT overwrite operator values. Each field SHALL come from the stage that owns it.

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

- **GIVEN** a retained `/6` Research proposal with a frequency
- **WHEN** the operator opens the Part in Review › Records
- **THEN** the value shows only as an attribution, as before, and fills no proposed value.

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
