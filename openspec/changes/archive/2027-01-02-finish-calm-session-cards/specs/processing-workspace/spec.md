## MODIFIED Requirements

### Requirement: Session page header and panels

The session page SHALL show a header with the step and subject, its state, the model, its time span from when it was first queued, and the ways to the lot and back to the step. Where it runs, whether web pages are allowed and its number of attempts SHALL show on request. Side panels SHALL list the photos it viewed and the other sources it cited in the entries loaded so far, each once, saying so while older entries remain to load, with debug details in debug mode. A photo SHALL show as a small picture of what its link opens in Capture, at the version the session used, or by its name where there is no such picture. While the batch's files can't be read, the panel SHALL say so. A panel with nothing to list SHALL NOT show once every entry is loaded and no older history can be checked, and the conversation SHALL then use the full width.

#### Scenario: Panels on a long session

- **GIVEN** a session whose only photo view is older than the entries first loaded
- **WHEN** its page opens and the operator then chooses Load older
- **THEN** the photos panel first says older entries are not loaded yet, and lists the photo view once its entry is loaded.

#### Scenario: Photo view on the page

- **GIVEN** a session fetched a region of a 6144 × 8160 photo
- **WHEN** the operator expands that view on the session page
- **THEN** it shows the region recut from the page as the agent was sent it, with the delivered size, digest and region, and links to the photo in Capture.

#### Scenario: Photos as pictures

- **GIVEN** a session that viewed two photos, one of which has since been removed from Capture
- **WHEN** its page opens
- **THEN** the panel pictures the first, linked to it in Capture, and names the other.

### Requirement: Questions show the agent's pictures

A question with pictures SHALL show them in the agent's order with each caption and its source: one across the card's width within a height cap that is lower on a phone, two side by side, or three to five as one large picture with a thumbnail strip the arrow keys move along. The agent's marks SHALL be drawn over each picture, never into it. On a card wide enough, the pictures SHALL sit beside the answer. Pictures SHALL show in the drawer, on the step page, on the session page and in an expanded Answered line.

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

### Requirement: Answer kinds in the drawer

A choice step SHALL show each option as a card the operator picks, and picking SHALL NOT send; where the agent allows it, "Something else…" SHALL take text instead. A number step SHALL take the quantity and whether it was counted or estimated, check the value as it is typed with a plain fix, and offer "Answer in words". Where its question suggests quantities, a number step SHALL show each as a card with its reason, filled in by picking it, and "Another number", which takes a typed one. A text step SHALL take up to 2048 characters. A step SHALL show the assumption its agent uses until it is answered.

#### Scenario: Prose in a number step

- **GIVEN** a number step
- **WHEN** the operator types "about 380"
- **THEN** the field shows "Enter just the number, like 380. Choose “Estimated” if it isn't an exact count." before anything is sent, and Next stays unavailable until the value is a number or the step is answered in words.

#### Scenario: Answer in words

- **GIVEN** a number step the operator can't count
- **WHEN** they choose "Answer in words" and write "Still sealed in the reel"
- **THEN** that step sends text, the lot's quantity is unchanged, and the session receives the words.

#### Scenario: Earlier question format

- **GIVEN** an open session question with one quantity or clarification prompt
- **WHEN** the drawer shows it
- **THEN** it is a one-step `/2` number or text question, answered through the same stepped answer as every other question. No other answer format is sent.

#### Scenario: A suggested quantity

- **GIVEN** a number step suggesting 33, "25 + 8, as written on the tape", and 25
- **WHEN** the operator picks 33 and sends it as counted
- **THEN** the lot's quantity becomes 33, as if it had been typed.

#### Scenario: Another number than those suggested

- **GIVEN** the same step
- **WHEN** the operator picks "Another number" and types 40
- **THEN** 40 is checked and sent as a typed quantity is.

#### Scenario: The assumption in use

- **GIVEN** a step whose agent assumes "1, the chip in the photo"
- **WHEN** the question is shown
- **THEN** it reads "Until you answer: 1, the chip in the photo", and the card says nothing more about what sending does.
