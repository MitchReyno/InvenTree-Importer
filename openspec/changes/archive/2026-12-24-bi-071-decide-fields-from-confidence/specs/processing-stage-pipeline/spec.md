## ADDED Requirements

### Requirement: Each agent value's outcome is worked out by the app

For `/7` work the app SHALL work out each agent value's outcome whenever it is read, from the value's confidence or its being undetermined, its sources, whether its field is important, whether the operator has given the field or answered its question, and the settings, and SHALL NOT store it. An operator's value or answer SHALL be accepted, and so SHALL the MPN and manufacturer the operator's Match decision gives. MPN and manufacturer SHALL always be important.

#### Scenario: An operator's value

- **GIVEN** a lot whose quantity Examine gave as 50 at Low, and which the operator set to 48
- **WHEN** Review reads the lot
- **THEN** the quantity 48 is accepted, from the operator

#### Scenario: A batch default

- **GIVEN** a batch whose default packaging is "bag", and a lot inheriting it whose packaging Examine gave at Low
- **WHEN** Review reads the lot
- **THEN** the packaging is "bag" from the operator, and it is not asked, held or blocking

#### Scenario: Cleared on the lot

- **GIVEN** a lot whose date code the operator cleared, and Examine's date code 2318 at High
- **WHEN** Review reads the lot
- **THEN** the date code stays blank as the operator's choice and is not asked

#### Scenario: Identify-mode Research still runs

- **GIVEN** a lot with no strong key whose MPN Examine could not determine, so the MPN is asked
- **WHEN** the lot's identify-mode Research gives the MPN 1N4148W-7-F at High from the datasheet
- **THEN** the identify-mode Research ran, the MPN is no longer asked, and the lot's full-mode Research and Images can be claimed once Match settles

### Requirement: Accepted and provisional values

Among values not settled by the operator, held, or shown only ("Values the app cannot use as given"), these SHALL be provisional: a value that cannot be imported as given, a Medium value, a High value with no sources on an important field, a value whose sources conflict, and a Low value in a field that does not ask, such as a Low Research value. Every other High value SHALL be accepted.

#### Scenario: Accepted

- **GIVEN** a date code 2318 at High, read from one label photo
- **WHEN** Review reads the lot
- **THEN** the date code is accepted

#### Scenario: A High claim with nothing behind it

- **GIVEN** a date code 2318 at High with no sources, while date code is important
- **WHEN** Review reads the lot
- **THEN** the date code is provisional, with the reason that an important field has no sources

#### Scenario: A Low Research value

- **GIVEN** Research proposed a frequency of 16 MHz at Low
- **WHEN** Review reads the Part
- **THEN** the frequency is provisional and no question is opened

### Requirement: Outputs without a level keep today's handling

An agent output without a confidence level SHALL get no outcome and SHALL keep today's handling: Images outputs and Research's datasheet keep their confirmation, and observation readings, which are evidence and not imported values, show their level as today.

#### Scenario: An image stays for the operator

- **GIVEN** a `/7` lot whose Images session gave a stock photo crop
- **WHEN** the operator prepares the lot without confirming it
- **THEN** preparation is blocked for the missing confirmed stock image, as today

#### Scenario: A Low reading

- **GIVEN** a lot whose label reading Examine recorded at Low
- **WHEN** the operator prepares the lot
- **THEN** the reading shows its level as today, has no outcome, and does not block approval

### Requirement: Values the app cannot use as given

A value that cannot be imported as given, or a selected MPN and manufacturer, from any stage, that the lot's latest settled search did not include, SHALL be provisional, with the reason. A Research value, beyond a gap fill, for a lot whose Part Capture maps to an existing Part SHALL be shown only, neither filled, planned, held nor provisional. A held value SHALL stay held whatever else applies.

#### Scenario: A date code too long to import

- **GIVEN** a date code at High from a label photo that is longer than a stock batch code can hold
- **WHEN** Review reads the lot
- **THEN** the date code is provisional, with the reason that it cannot be imported as given

#### Scenario: A Research value with nowhere to go

- **GIVEN** Research's type for a lot at Low, which no Part field takes
- **WHEN** the operator prepares the lot
- **THEN** the type is shown with its level, nothing is planned from it, and approval is not blocked by it

#### Scenario: Research's aliases

- **GIVEN** Research's identity giving an alias 1N4148WS at Medium and a cross-reference at Low
- **WHEN** the operator prepares the lot
- **THEN** both are shown with their levels, nothing is planned from them, and approval is not blocked by them

#### Scenario: A description for an existing Part

- **GIVEN** a lot matched to an existing Part, and Research's description for it at High from the datasheet
- **WHEN** the operator prepares the lot
- **THEN** the description is shown as not supported for an existing Part, and approval is not blocked by it

#### Scenario: A held value meets several rules

- **GIVEN** a condition at Low with conflicting alternatives, while condition is important and Low values hold
- **WHEN** Review reads the lot
- **THEN** the condition is held, not provisional, and asked

#### Scenario: A Research MPN that Match has not searched

- **GIVEN** a lot whose Part is started with no MPN, whose MPN Match searched as 1N4148, and Research's catalogue choice of 1N4148W-7-F at High from the distributor's page
- **WHEN** Review reads the lot
- **THEN** the MPN is provisional until the operator confirms it, which searches again

#### Scenario: Match searched only an NSN

- **GIVEN** a lot whose Part is started with no MPN, which Match searched by its NSN, and Research's catalogue choice of 1N4148W-7-F by Diodes Inc. at High from the datasheet
- **WHEN** Review reads the lot
- **THEN** the MPN is provisional until the operator confirms it, which searches again

#### Scenario: An Examine pair from two candidates

- **GIVEN** an identity whose first candidate gives MPN 1N4148W at High with no manufacturer and whose second gives manufacturer Vishay at High, and a settled search of each candidate's own keys
- **WHEN** Review reads the lot
- **THEN** the MPN is provisional until the operator confirms 1N4148W by Vishay, which searches again (on a Part not yet started, through Confirm all, which searches again)

#### Scenario: A change to a shared draft Part

- **GIVEN** lots A and B sharing a draft Part
- **WHEN** Research's amendment for A gives a more specific MPN at High from the datasheet
- **THEN** A's MPN is provisional until the operator applies it to the shared Part or gives A its own draft

### Requirement: Agent tags are suggestions

An agent's stock tag, NOS from NOS signals or the identity's NSN, SHALL NOT be asked about, held or added automatically, at any level. It SHALL be shown as a suggestion the operator can add, SHALL NOT be imported unless added, and SHALL NOT block approval. A lot whose tags already include it SHALL show no suggestion.

#### Scenario: A doubtful NOS

- **GIVEN** a lot whose NOS signals Examine gave at Low
- **WHEN** the operator prepares the lot without adding the suggestion
- **THEN** the stock item is planned without the NOS tag, and approval is not blocked by it

#### Scenario: A High NOS stays a suggestion

- **GIVEN** a lot whose NOS signals Examine gave at High from a label photo
- **WHEN** the operator prepares the lot without adding the suggestion
- **THEN** the stock item is planned without the NOS tag

#### Scenario: Removing an added NOS

- **GIVEN** a lot whose NOS suggestion the operator added, and then removed from the lot's tags
- **WHEN** the projection is read again and the operator prepares the lot
- **THEN** the suggestion is shown again and the stock item is planned without the NOS tag

#### Scenario: A High NSN removed

- **GIVEN** a lot whose identity gives NSN 5961-01-234-5678 at High, whose tag the operator added and then removed
- **WHEN** the projection is read again and the operator prepares the lot
- **THEN** the NSN is shown again as a suggestion and the stock item is planned without the tag

#### Scenario: Adding the suggestion

- **GIVEN** that lot
- **WHEN** the operator adds the NOS suggestion
- **THEN** the lot's tags include NOS from the operator

### Requirement: The field model chooses each value once

The MPN and manufacturer a lot's outcome, question, hold and plan use SHALL be the values Review fills for its Part: Research's catalogue choice when it applies, otherwise the merged identity. A field whose chosen value is not Examine's SHALL NOT be asked.

#### Scenario: A catalogue choice settles the MPN

- **GIVEN** a lot whose MPN Examine gave as 1N4148W-7-F at Low, asked, which Match searched with, and Research's catalogue choice of the same MPN at High from the distributor's page
- **WHEN** Review reads the lot
- **THEN** the MPN shown, held on and planned is Research's, accepted, and the MPN is not asked

### Requirement: Asked and holding values

The fields that ask are Examine's MPN, manufacturer, quantity, packaging, date code and condition. A Low value in one SHALL be asked about, and SHALL be used as provisional or held by the Low setting. One Examine could not determine SHALL be asked about, and held when important. A field that is not important SHALL NOT be held.

#### Scenario: A setting changes the outcome at once

- **GIVEN** a condition at Low, asked, while Low values are provisional and condition is important
- **WHEN** the operator sets Low values to holding
- **THEN** the next read shows the condition holding approval, with no new question opened

#### Scenario: An undetermined field that is not important

- **GIVEN** a lot whose packaging Examine could not determine, while packaging is not important
- **WHEN** Review reads the lot
- **THEN** the packaging is asked about and holds nothing

### Requirement: A doubtful identity holds Research and Images, not Match

A lot whose current identity has an MPN or manufacturer that holds work SHALL NOT have Research or Images claimed, started, resumed or sent a turn for it, by the same checks that hold a stage for Match. Match's search and identify-mode Research SHALL NOT be held by a field. When the hold clears, through an answer or a newer identity, the lot's stages SHALL be claimable again.

#### Scenario: An unreadable MPN

- **GIVEN** a lot whose MPN is Low and whose manufacturer is High, while Low values hold
- **WHEN** Match settles the lot
- **THEN** Match searched with the markings, and Research and Images wait until the question is answered

#### Scenario: The answer releases the lot

- **GIVEN** that lot, waiting
- **WHEN** the operator answers the MPN
- **THEN** Match searches again with the answered MPN, and once it settles the lot's Research and Images can be claimed

#### Scenario: A Low MPN under the default setting

- **GIVEN** an identity whose first candidate's MPN is Low, while Low values are provisional
- **WHEN** Match settles the lot
- **THEN** the MPN is provisional and asked, and Research and Images can be claimed

### Requirement: An identity nobody can settle stops holding

Once Match has settled a lot, an MPN or manufacturer that is blank, or whose counterpart is blank, SHALL be neither held nor provisional, whatever its level or stage, and a value SHALL be shown but not imported, since neither can be imported alone. This SHALL take precedence over every outcome rule except the operator's own value. Whether each is asked SHALL follow the asked rule.

#### Scenario: A maker nobody can identify

- **GIVEN** a lot with a readable NSN whose manufacturer Examine could not determine
- **WHEN** Match's search by the NSN settles clear with no candidates
- **THEN** Research and Images can be claimed, approval is not held by the manufacturer, and its question line stays

#### Scenario: Research's MPN without a maker

- **GIVEN** a lot whose MPN Research gave at High from a datasheet and whose manufacturer Examine could not determine
- **WHEN** Match's search settles clear
- **THEN** the MPN is shown but not imported, it is not asked since it is Research's, and the manufacturer is asked

#### Scenario: An MPN whose maker nobody can identify

- **GIVEN** a lot with a readable NSN, an MPN at Low and a manufacturer Examine could not determine, while Low values hold
- **WHEN** Match's search settles clear
- **THEN** neither field holds Research, Images or approval, the MPN is shown but not imported, and both stay asked, being Examine's Low and undetermined fields

## MODIFIED Requirements

### Requirement: Quantity questions and corrections reach the facts

An `examine-facts/1` SHALL rely on the quantity field and an `examine-identity/2` SHALL NOT. The operator's quantity, from an edit or an answer, SHALL take precedence over the facts' quantity and SHALL leave the facts current, so the lot keeps its other fields. An open question about the lot's quantity SHALL NOT make the facts provisional. None of these SHALL change the identity's currentness.

#### Scenario: The operator corrects the quantity

- **GIVEN** a lot with a current identity and current facts giving a quantity of 500 and a date code of 2318
- **WHEN** the operator sets the lot's quantity to 480
- **THEN** the lot's quantity is 480 from the operator, the facts stay current with their date code, the identity stays current, and no Match search is requested.

#### Scenario: A question about the quantity

- **GIVEN** the same lot, and an open question from the lead about its quantity
- **WHEN** the operator answers it
- **THEN** the facts stayed current while it was open and after it was answered, the answer's quantity is the lot's, and the identity stayed current throughout.

### Requirement: Identify then continue

When Match's search after an identify-mode amendment settles with no candidates, the same Research session SHALL continue that lot in full mode and Images SHALL be queued, with no operator answer, unless an identity field still holds stages; the lot SHALL then wait until the field is settled.

#### Scenario: Clean search after identification

- **GIVEN** a reel identified in identify mode as 1N4148W-7-F
- **WHEN** pass 2 settles with no candidates
- **THEN** the same Research session receives full mode for the lot and Images is queued, without a question.

#### Scenario: The MPN is still doubtful

- **GIVEN** a reel identified in identify mode as 1N4148W-7-F, whose manufacturer Examine gave at Low and the amendment left unchanged, while Low values hold
- **WHEN** pass 2 settles with no candidates
- **THEN** full-mode Research and Images wait until the operator confirms the identity.

### Requirement: Identity amendments update the lot

For `/7` work, a lot SHALL have one current identity: Examine's base merged with Research's amendments, each field keeping its stage, proposal and source. An amendment MAY add identifiers and aliases and refine fields, which update an agent-made, unedited lot's proposed label and fill its unshared draft Part by their outcome ("Agent values fill records by their outcome"). It SHALL NOT silently replace Examine's identity or change an operator's value. Successors SHALL pin the merged identity's revision.

#### Scenario: Refined identifiers

- **GIVEN** an agent-made lot labelled "Reel TK-1N4148" that the operator hasn't edited
- **WHEN** Research's amendment adds MPN 1N4148W-7-F and manufacturer Diodes Inc.
- **THEN** the lot's proposed label becomes "1N4148W-7-F diodes (TK-1N4148)", Review shows each field with its source and outcome, and Examine receives a revision naming the added fields.

#### Scenario: A different part

- **GIVEN** Examine's identity 1N4148
- **WHEN** Research's amendment says the markings decode to 1N914
- **THEN** both identities are shown, the lot's identity is not replaced, and the conflict is settled by a question.

### Requirement: Non-blocking questions with assumptions

An agent question SHALL name the field or fields it affects and, for each of its steps, the assumption the agent is using. After asking, the agent SHALL keep working. An app-owned Match question SHALL hold the affected lot’s Research and Images until the operator decides. Other lots MAY continue.

- A session question SHALL ask one thing. It has one step, or up to four related steps that are answered together. Each step SHALL have one answer kind: a choice among 2–6 options the agent offers, a number that is a lot's quantity, or text.
- Proposals that rely on an open question SHALL show that dependency and be labelled provisional until the question is answered, except a `/7` lot's facts, which an open quantity question leaves current ("Quantity questions and corrections reach the facts").
- An agent MAY enter waiting-for-input only when no useful work remains without an answer, and SHALL say so in its status line.
- Every open question in a batch SHALL appear in one Needs you list, ordered by the time it was asked, showing its answer kind or step count and the agent's assumptions.

#### Scenario: Unclear quantity

- **GIVEN** the Examine lead session cannot tell whether a reel holds 10 or 12 parts
- **WHEN** it asks a one-step number question assuming an estimated 10
- **THEN** the question appears in Needs you as a number question assuming 10, Examine continues on its assumption, and the quantity proposal shows as provisional on 10, except a `/7` lot's facts, which stay current. For a `/7` lot, Research SHALL wait until Match permits it.

#### Scenario: Related steps in one question

- **GIVEN** the lead session is unsure whether two packets are one Part, how many are left in one, and where it goes
- **WHEN** it asks one question with three steps: a choice, a number and a choice, each with its assumption
- **THEN** one question is stored with the three steps and their assumptions, and Needs you shows one row, "3 steps", with the three assumptions.

#### Scenario: Agent asks without an assumption

- **GIVEN** a question submitted without affected fields, or with a step that has no assumption
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error, so the agent cannot block silently.

#### Scenario: Malformed steps

- **GIVEN** a question with five steps, a choice step with one option, or a number step about no live lot
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error naming the affected field or step, and no question is stored.
