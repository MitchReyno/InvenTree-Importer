# Capability delta

## MODIFIED Requirements

### Requirement: Questions show the agent's pictures

A question with pictures SHALL show them in the agent's order with each caption and its source: one across the card's width within a height cap, two side by side, or three to five as one large picture with a thumbnail strip the arrow keys move along. The agent's marks SHALL be drawn over each picture, never into it. Pictures SHALL show in the drawer, on the step page, on the session page and in an expanded Answered line.

#### Scenario: Two pictures to compare

- **GIVEN** an open question "Are packets A and B the same Part?" with two label pictures
- **WHEN** the drawer shows it
- **THEN** both labels show side by side with "Packet A: date code 2341" and "Packet B: date code 2407" and their highlights, above the options.

#### Scenario: Picture source removed

- **GIVEN** a question whose second picture's photo was removed from Capture
- **WHEN** it is shown
- **THEN** that picture reads "Photo removed", the others show, and the question can still be answered.

#### Scenario: Picture source restored

- **GIVEN** a question whose picture's photo was removed from Capture long enough for its rendered picture to be cleared
- **WHEN** the operator restores the photo
- **THEN** that picture reads "Preparing picture…" and then shows again, rendered from the original, without the agent asking again.

#### Scenario: Picture cleared before restores kept it

- **GIVEN** a picture whose render request was deleted while its photo was removed, before the sweep kept such requests for a restore
- **WHEN** its photo is restored and the question is shown
- **THEN** that picture reads "Picture couldn't be made", since no recipe is left to render it from, and the question can still be answered.

#### Scenario: Tall picture alone

- **GIVEN** an open question with one 3:4 picture in the drawer
- **WHEN** the drawer shows it
- **THEN** the picture is no taller than the cap, centred across the card's width on its blurred copy, with its marks over the same features.
