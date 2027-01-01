## ADDED Requirements

### Requirement: Examine gives question material for a doubtful field

A `/7` Examine record SHALL carry question material for each field that asks (MPN, manufacturer, quantity, packaging, date code and condition) that it gives at Low or could not determine: a prompt, optional figures, and whether a typed answer makes sense. The app SHALL refuse a record that leaves material out, as correctable, naming each field.

#### Scenario: Material left out

- **GIVEN** a `/7` Examine lead
- **WHEN** it publishes a lot's facts with a quantity of 50 at Low and no question material
- **THEN** the record is refused as correctable, naming the quantity, and nothing is stored

#### Scenario: An unreadable MPN

- **GIVEN** a lot whose label is too worn to read
- **WHEN** the lead publishes an identity with no candidate MPN, saying the MPN could not be determined because the print is worn, with a prompt and a figure of the label
- **THEN** the identity is stored and Match searches with its markings

### Requirement: An identity can say a field could not be determined

A `/7` Examine identity SHALL be able to say that its MPN or manufacturer could not be determined, with why. The app SHALL refuse, as correctable and naming the field, an identity that says so while it selects a value for that field, from a candidate or from its maker.

#### Scenario: A contradicted field

- **GIVEN** a `/7` Examine lead
- **WHEN** it publishes an identity whose first candidate gives the MPN 1N4148 and which also says the MPN could not be determined
- **THEN** the identity is refused as correctable, naming the MPN

#### Scenario: The maker contradicts

- **GIVEN** a `/7` Examine lead that read a Vishay logo
- **WHEN** it publishes an identity whose maker is Vishay and which says the manufacturer could not be determined
- **THEN** the identity is refused as correctable, naming the manufacturer

### Requirement: A doubtful field's question is worked out from its fact

For each field the rule marks as asked, the app SHALL show a question worked out from the field's current value, alternatives and question material each time it is read, without storing it and without the session asking. The question SHALL exist exactly while the field is asked: a newer record, a later stage's value or an operator's value SHALL change or end it at once. The question SHALL carry an opaque `basis` that an answer echoes.

#### Scenario: A Low quantity

- **GIVEN** a lead that estimates a bag of resistors at 50 from how full it is, at Low, with the alternative 100 printed on the opened bag's label
- **WHEN** it publishes the lot's facts with the prompt "How many resistors are in the bag?"
- **THEN** the lot shows a question with the options "Keep 50" and "100", each with its level and sources, and a typed number, and the lead keeps working

#### Scenario: The quantity is no longer doubtful

- **GIVEN** that question
- **WHEN** the lead publishes the lot's facts with a quantity of 100 at High from the label photo
- **THEN** the lot shows no question about its quantity

#### Scenario: Research settles the MPN

- **GIVEN** a lot whose MPN is Low in Examine's identity, with its question shown, while Low values are provisional
- **WHEN** Research's identity amendment gives the same MPN at Medium from the datasheet
- **THEN** the MPN shown is Research's, provisional, and the lot shows no question about its MPN

### Requirement: A field question offers only importable values

A value the field's operator edit would refuse SHALL be shown under the question's prompt as what the agent read, cut to 80 characters, SHALL NOT be offered, and SHALL NOT be the question's assumption. An identity candidate Match has not searched SHALL still be offered. A typed answer the field's capture edit refuses SHALL be refused as invalid.

#### Scenario: Candidates before Match settles

- **GIVEN** a lot whose Part has a spec and whose MPN Examine gave at Low with two candidates, before Match has searched either
- **WHEN** the operator opens the question
- **THEN** both candidates are offered, and choosing one opens Review's identity confirmation prefilled with it

#### Scenario: A condition no stock status takes

- **GIVEN** a lot whose condition Examine read at Low as "ex-equipment, cleaned", which no stock status maps, with an alternative "used", while condition is not important and Low values are provisional
- **WHEN** the operator opens the question
- **THEN** the question shows "ex-equipment, cleaned" and "used" as what Examine read, and the step is a typed answer with "Left blank until answered" as its assumption

### Requirement: A field question's assumption follows the outcome

A field question's assumption SHALL name the agent's value when that value is used and the field's operator edit accepts it, whether or not the step offers it as an option. It SHALL say the field is held when it is held, and left blank otherwise.

#### Scenario: A held quantity

- **GIVEN** a lot whose quantity Examine gave as 50 at Low, while Low values hold
- **WHEN** the operator opens the question
- **THEN** its assumption is "Held until answered", not "Uses 50 until answered"

#### Scenario: A held quantity nobody could read

- **GIVEN** a lot whose quantity Examine could not determine, with no alternatives, while quantity is important
- **WHEN** the operator opens the question
- **THEN** the step is a number with the assumption "Held until answered"

### Requirement: A field question's step

A field question's values to choose from SHALL be those the field's operator edit accepts: the agent's value as "Keep" when it does, then the alternatives it accepts. With two to six it SHALL be a choice of them, taking a typed answer when the material allows one or the field has no value. One with more than six SHALL offer the first six and a typed answer. One with one value or none SHALL be a typed answer, a number for quantity.

#### Scenario: Nothing to choose from

- **GIVEN** a lot whose date code Examine could not determine, with no alternatives
- **WHEN** the lead publishes the lot's facts with a prompt and a figure of the label
- **THEN** the lot shows a question asking for the date code as typed text, with the figure

#### Scenario: Figures

- **GIVEN** a lot whose date code Examine could not determine, with a figure of the label in its material
- **WHEN** the operator opens the question
- **THEN** the figure is shown, rendered from the proposal's recipe

#### Scenario: A figure outlasts the render sweep

- **GIVEN** a lot's date code question with a figure, unanswered for two days
- **WHEN** the render sweep runs
- **THEN** the figure's render is kept, and the question still shows it

#### Scenario: Options carry their evidence

- **GIVEN** an identity with three MPN candidates, the first at Low
- **WHEN** the lot's MPN question is shown
- **THEN** each option gives its candidate's level, sources and reason

#### Scenario: One value only

- **GIVEN** a lead that gives a quantity of 50 at Low with no alternatives
- **WHEN** it publishes the lot's facts
- **THEN** the question asks for a number, and its assumption says 50 is used until it is answered

### Requirement: The operator's value ends a field question

An operator's value for a field, from an answer, Review's confirmation or replacement, or an edit in Capture, SHALL end the field's question. The operator's answer to the lot's Match question SHALL do the same for MPN and manufacturer, with the decision's values.

#### Scenario: Review's Needs answer filter

- **GIVEN** a lot with no agent question and an asked quantity
- **WHEN** the operator filters Review to lots that need an answer
- **THEN** the lot is listed and counted, and leaves the filter once the quantity is answered

#### Scenario: Confirmed in Review

- **GIVEN** a lot whose quantity of 50 is Low, with its question shown
- **WHEN** the operator confirms 50 in Review › Records
- **THEN** the quantity is 50 from the operator and the lot shows no question about it

#### Scenario: Match's answer settles the identity

- **GIVEN** a lot whose MPN Examine could not determine, with its question shown, and an open Match question after unresolved identification
- **WHEN** the operator answers Match's question with a new Part on what is known
- **THEN** the lot shows no MPN question and nothing about the MPN holds the lot

### Requirement: Field questions take no room from the batch's results

The app SHALL serve a batch's field questions in a read of their own, not on the batch's Processing snapshot. A published Examine record SHALL be charged against the batch's retained-result limit as any result is, with nothing added for its question material or its figures.

#### Scenario: Every lot of a large batch asks

- **GIVEN** a batch whose lots each have a Low quantity with question material, more than forty of them
- **WHEN** the lead publishes each lot's facts and the records themselves are within the retained-result limit
- **THEN** every publication is accepted, and the batch's field questions and its Processing snapshot can both be read

### Requirement: A field question counts as asked

A session's own question about the same lot and an overlapping field SHALL be refused as asked twice while the field is asked, unless it brings new evidence or a conflict, and once the operator has given its value, unless it names a conflict. A preview, and an ask naming the open question it replaces, SHALL NOT be checked, as today. MPN and manufacturer overlap `identity`, and quantity overlaps `quantity`.

#### Scenario: Asked twice

- **GIVEN** a lot whose quantity is asked
- **WHEN** the lead asks its own question about the lot's quantity without new evidence
- **THEN** the question is refused as asked twice

#### Scenario: Answered before a later stage asks

- **GIVEN** a lot whose quantity question the operator answered with 480
- **WHEN** the Research session asks about the lot's quantity citing a newer photo, without naming a conflict
- **THEN** the question is refused as asked twice

#### Scenario: New evidence disagrees with the answer

- **GIVEN** a lot whose quantity question the operator answered with 480
- **WHEN** the Research session asks about the quantity, naming the conflict that a newer photo shows 500
- **THEN** the question is asked

#### Scenario: Rewording a conflict question

- **GIVEN** that open Research question about the quantity
- **WHEN** Research asks again, naming that question as the one it replaces, without naming another conflict
- **THEN** the new question replaces it

### Requirement: A field answer becomes the accepted value

An answer to a field question SHALL make the typed value its chosen option stands for, or the typed answer, the field's accepted value, with the operator as its source, through the same capture edit the operator's confirmation in Review sends for that field. Choosing "Keep" SHALL make the agent's value the operator's.

#### Scenario: The operator answers the quantity

- **GIVEN** the question about the bag of resistors
- **WHEN** the operator chooses 100
- **THEN** the lot's quantity is 100 from the operator and the lot shows no question about it

#### Scenario: An answered MPN

- **GIVEN** a lot whose Part has a spec and whose MPN Examine could not determine, with its question shown
- **WHEN** the operator answers with 1N4148W-7-F made by Diodes Inc. in Review's identity confirmation
- **THEN** both are the operator's, the lot's identity revision advances, and Match searches again with that MPN and manufacturer

#### Scenario: A structured value

- **GIVEN** a question about a lot's packaging, offering Examine's "cut tape, opened" and an alternative "reel, sealed"
- **WHEN** the operator chooses "reel, sealed"
- **THEN** the lot's packaging is a reel with a sealed seal, from the operator, exactly as the alternative gave it

### Requirement: An identity answer can start the Part

On a lot with no Part, or linked to a Part with no spec, an MPN or manufacturer answer SHALL open a Part-start form for the lot, prefilled with the chosen MPN and manufacturer and Research's category when there is one, with a category picker otherwise. Starting the Part SHALL make the identity the operator's. The start SHALL echo the identity question's `basis` and be refused, creating no Part, when the question has changed.

#### Scenario: A held MPN on a new lot

- **GIVEN** a fresh agent-made lot whose MPN Examine gave at Low with two candidates, while Low values hold, so Research has not run
- **WHEN** the operator chooses a candidate, gives the category and starts the Part
- **THEN** the Part is started with that MPN and manufacturer as the operator's, the MPN no longer holds Research, and Match searches again unless it already searched that pair

#### Scenario: An operator's new Part with no spec

- **GIVEN** a lot the operator added with a new Part that has no spec, whose MPN Examine gave at Low
- **WHEN** the operator chooses a candidate in the Part-start form, gives the category and saves
- **THEN** the Part's spec is created with that MPN and manufacturer as the operator's

#### Scenario: A stale Part start

- **GIVEN** that Part-start form opened from the question
- **WHEN** Examine publishes a newer identity before the operator starts the Part
- **THEN** the start is refused as changed, no Part is created, and the current question is shown

### Requirement: MPN and manufacturer are answered in Review

On a lot whose Part has a spec, MPN and manufacturer questions SHALL be answered together through Review's identity confirmation, prefilled with the chosen candidate, drafting a manufacturer not yet in the catalogue. The confirmation SHALL make both the operator's, and Match SHALL search again with them unless its latest settled search already included both.

#### Scenario: A manufacturer not in the catalogue

- **GIVEN** a lot whose MPN and manufacturer Examine gave at Low, with a manufacturer the catalogue does not have
- **WHEN** the operator confirms 2N3904 made by Acme Semi, drafting Acme Semi
- **THEN** both are the operator's, and Match searches again with 2N3904 and Acme Semi

#### Scenario: Keeping the searched identity

- **GIVEN** a lot whose MPN 1N4148W-7-F by Diodes Inc. is Low, which Match's latest settled search included
- **WHEN** the operator confirms that identity
- **THEN** both are the operator's, and Match's search stands without searching again

#### Scenario: Choosing a candidate

- **GIVEN** a lot whose MPN is Low, with candidates 1N4148W-7-F and 1N4148WS
- **WHEN** the operator chooses 1N4148WS in the question
- **THEN** Review's identity confirmation opens prefilled with 1N4148WS and its manufacturer, and nothing changes until the operator confirms

### Requirement: A stale field answer is refused

An answer to a field question, including an identity answer through Review's confirmation, SHALL echo the `basis` of the question it was shown, and SHALL be refused, with the current question shown, if the basis worked out now differs or the field is no longer asked. A typed quantity SHALL be accepted when Review's quantity edit would accept it, decimals included, and refused as invalid otherwise.

#### Scenario: The question changed

- **GIVEN** the question about the bag of resistors, shown to the operator
- **WHEN** the lead publishes new facts with the quantity 80 at Low and the operator then chooses 100
- **THEN** the answer is refused because the question changed, and the operator is shown the current one

#### Scenario: The other field changes while confirming

- **GIVEN** Review's identity confirmation opened from the lot's MPN question, prefilled with Examine's manufacturer
- **WHEN** Research amends only the manufacturer and the operator then confirms
- **THEN** the confirmation is refused because the question changed, and the operator is shown the current one

#### Scenario: A newer identity while confirming

- **GIVEN** Review's identity confirmation opened from the lot's MPN question
- **WHEN** Examine publishes a newer identity for the lot and the operator then confirms
- **THEN** the confirmation is refused because the question changed, and the operator is shown the current one

#### Scenario: A measured quantity

- **GIVEN** a question about a lot of cable measured in metres
- **WHEN** the operator types 2.5
- **THEN** the lot's quantity is 2.5 from the operator

#### Scenario: Not a number

- **GIVEN** the question about the bag of resistors
- **WHEN** the operator types "about a hundred"
- **THEN** the answer is refused as invalid
