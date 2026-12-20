## ADDED Requirements

### Requirement: Examine gives question material for a doubtful field

A `/7` Examine record SHALL carry question material for each field that asks (MPN, manufacturer, quantity, packaging, date code, condition and NOS signals) that it gives at Low or could not determine: a prompt, optional figures, and whether a typed answer makes sense. The app SHALL refuse a record that leaves material out, as correctable, naming each field.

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

### Requirement: The app asks about a doubtful field

When a `/7` Examine record gives a field at Low confidence or could not determine it, the app SHALL open one question about that field in the same transaction, attributed to the publishing session, without the session asking. Its step SHALL offer the values to choose from, the agent's value as "Keep" when there is one and then the alternatives, within the limits of a question step.

#### Scenario: A Low quantity

- **GIVEN** a lead that estimates a bag of resistors at 50 from how full it is, at Low, with the alternative 100 printed on the opened bag's label
- **WHEN** it publishes the lot's facts with the prompt "How many resistors are in the bag?"
- **THEN** the lot has an open question with the options "Keep 50", "100" with the label's reason, and a typed number, and the lead keeps working

### Requirement: A field question's step

A field question with two to six values to choose from SHALL be a choice of them, taking a typed answer when the material allows one or the field has no value. One with more than six SHALL offer the first six and a typed answer. One with one value or none SHALL be a typed answer, a number for quantity, whose assumption names the agent's value when there is one. An option's detail SHALL give the value's level and sources, and a candidate's reason.

#### Scenario: Nothing to choose from

- **GIVEN** a lot whose date code Examine could not determine, with no alternatives
- **WHEN** the lead publishes the lot's facts with a prompt and a figure of the label
- **THEN** the lot has an open question asking for the date code as typed text, with the figure

#### Scenario: One value only

- **GIVEN** a lead that gives a quantity of 50 at Low with no alternatives
- **WHEN** it publishes the lot's facts
- **THEN** the question asks for a number, and its assumption says 50 is used until it is answered

### Requirement: The operator settles a field without answering

An operator's value for a field, from Review's confirmation or replacement or from an edit in Capture, SHALL supersede the field's open question in the same transaction. The operator's answer to the lot's Match question SHALL do the same for MPN and manufacturer, with the decision's values. A later answer to a superseded question SHALL be refused, as for any superseded question.

#### Scenario: Confirmed in Review

- **GIVEN** a lot whose quantity of 50 is Low, with an open question
- **WHEN** the operator confirms 50 in Review › Records
- **THEN** the quantity is 50 from the operator and the question is superseded

#### Scenario: Match's answer settles the identity

- **GIVEN** a lot whose MPN Examine could not determine, with an open question, and an open Match question after unresolved identification
- **WHEN** the operator answers Match's question with a new Part on what is known
- **THEN** the MPN question is superseded and nothing about the MPN holds the lot

### Requirement: One question for each doubtful field

A lot SHALL have at most one open question for each field. The lot's next record SHALL keep the question when the field is still doubtful with the same value and material, replace it when the field is doubtful otherwise, and supersede it when the field is no longer doubtful. An answered field question SHALL NOT be reopened. An open field question SHALL be superseded when a later stage's output makes its field accepted.

#### Scenario: The next record keeps the question

- **GIVEN** that open question
- **WHEN** the lead publishes the lot's facts again with the same quantity, level and material and a newly read date code
- **THEN** the same question stays open and no second question is opened

#### Scenario: The quantity is no longer doubtful

- **GIVEN** that open question
- **WHEN** the lead publishes the lot's facts with a quantity of 100 at High from the label photo
- **THEN** the question is superseded and the lot has no open question about its quantity

#### Scenario: Research settles the MPN

- **GIVEN** a lot whose MPN is Low in Examine's identity, with an open question, while Low values are provisional
- **WHEN** Research's identity amendment gives the same MPN at High from the datasheet
- **THEN** the MPN is accepted and the question is superseded

### Requirement: A field question counts as asked

While a field question is open, the session's own question about the same lot and an overlapping field SHALL be refused as asked twice, unless it brings new evidence or a conflict. MPN and manufacturer overlap `identity`, and quantity overlaps `quantity`.

#### Scenario: Asked twice

- **GIVEN** that open question
- **WHEN** the lead asks its own question about the lot's quantity without new evidence
- **THEN** the question is refused as asked twice

### Requirement: A field answer becomes the accepted value

An answer to a field question SHALL make the typed value its chosen option stands for, or the typed answer, the field's accepted value, with the operator as its source, through the same capture edit the operator's confirmation in Review sends for that field. Choosing "Keep" SHALL make the agent's value the operator's. A typed quantity that is not a whole number SHALL be refused. The answer SHALL reach the session as an answer item, as any answer does.

#### Scenario: The operator answers the quantity

- **GIVEN** the open question about the bag of resistors
- **WHEN** the operator chooses 100
- **THEN** the lot's quantity is 100 from the operator, the question is answered, and the lead receives the answer

#### Scenario: An answered MPN

- **GIVEN** a lot whose MPN Examine could not determine, with its open question
- **WHEN** the operator types 1N4148W-7-F
- **THEN** the lot's identity revision advances with the operator as source, and Match searches again with that MPN

#### Scenario: A structured value

- **GIVEN** an open question about a lot's packaging, offering Examine's "cut tape, opened" and an alternative "reel, sealed"
- **WHEN** the operator chooses "reel, sealed"
- **THEN** the lot's packaging is a reel with a sealed seal, from the operator, exactly as the alternative gave it

#### Scenario: Not a number

- **GIVEN** the open question about the bag of resistors
- **WHEN** the operator types "about a hundred"
- **THEN** the answer is refused as invalid and the question stays open
