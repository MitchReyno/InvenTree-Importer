## MODIFIED Requirements

### Requirement: Expandable session history

Each entry in a session's history that has more to show SHALL expand in place to its details and SHALL link to the pages it concerns. What an agent did SHALL be grouped by kind into one expandable entry, even when its actions alternate: photo views, observations, web reads, lot changes and each kind of proposal. A group SHALL say how many it holds, what became of its lots when that was the same for all, and, for proposals, how many lots are provisional, sit at the time of its latest entry and list every entry in order. A message, answer, instruction, notice, reply or regroup SHALL end the groups before it. Questions and status lines SHALL stay entries of their own without ending a group. Moving to an entry inside a closed group SHALL open the group. An entry with nothing more to show, such as a status line, SHALL stay one line.

#### Scenario: Grouped observations

- **GIVEN** the lead session recorded three observations in a row in one photo
- **WHEN** the drawer shows its history
- **THEN** one entry reads "Recorded 3 observations in Bench bag spill", and expanding it lists each with its crop and reading.

#### Scenario: A batch of many photos

- **GIVEN** the lead session viewed 12 photos, recording an observation and identifying a lot after each
- **WHEN** its history shows
- **THEN** it has three rows, "Prepared 12 photos for the agent", "Recorded 12 observations in 12 photos" and "Identified 12 lots", each expanding to its 12 entries.

#### Scenario: A message between actions

- **GIVEN** the operator sent a message after the sixth photo
- **WHEN** the history shows
- **THEN** the photos before the message and those after it are in separate groups, either side of it.

### Requirement: Proposal, question and failure entries expand with links

A proposal's row SHALL say what it did in a few words made from its structured values, never the agent's summary. When expanded, a proposal SHALL show its summary, its sources, what it relies on and whether it is current, linking to the lot in Review, each source and every open question that makes it provisional; retained structured values, a Research record's among them, SHALL show with their levels and sources, an observation among the sources SHALL be named by its reading and link to Examine, and a named Part SHALL link to Records. A question SHALL show its steps and assumptions, linking to Answer and the lot. A failure or stop SHALL show its summary, linking to the failure details and, where allowed, Start fresh.

#### Scenario: Expand a proposal

- **GIVEN** a Research session's history holding "Researched Packet A · provisional", whose retained proposal carries the MPN and manufacturer with their sources
- **WHEN** the operator expands it
- **THEN** it shows its summary, the MPN and manufacturer with their source chips and the open questions that make it provisional, with links to the lot in Review and each of those questions.

#### Scenario: Expand a Research record

- **GIVEN** a Research session's history holding a Research record with a manufacturer, an MPN and a supply voltage for which another page gave a different value
- **WHEN** the operator expands it
- **THEN** each value shows its level and how many sources it has, and the supply voltage's details list both values with the page that gave each.

#### Scenario: Linked record no longer exists

- **GIVEN** an entry about a lot that has since been retired
- **WHEN** the operator expands it
- **THEN** the details still show what the agent did, and the lot link is replaced by "Lot retired" rather than a broken link.

### Requirement: Your inputs in the session history

A session's history SHALL include the operator's answers, with what they changed, and instructions, marked as theirs and placed at the time they were sent, and the app's notices of new evidence and revisions, marked as the app's. A revision SHALL say whose change it was from the notice's own source: the operator's, a named step's or Match's. One the app raised, or one that names no source, SHALL be credited to no one. An input the session has not read yet SHALL say so. Each of the operator's messages SHALL show its time and how far it got, in words: Sent once saved, Delivered · unread once its session has taken it, and Read once the session confirmed it. An answer SHALL show Sent, then Read, since being given one is not recorded. One the session can no longer read SHALL say what became of it instead. Answers, chat messages and the agent's replies SHALL show as chat bubbles at their time.

#### Scenario: Answer in the history

- **GIVEN** the operator answered a three-step question
- **WHEN** the session's history shows it
- **THEN** the operator's bubble quotes the question, reads "same Part · 380 estimated · Drawer R4", and shows "Lot quantity set to 380 (estimated) · note added" beside its time, with a link to the lot.

#### Scenario: A revision Match sent

- **GIVEN** Match settled a lot's outcome and its Research session was told
- **WHEN** the operator expands that revision in the session's history
- **THEN** it reads "The app told the session about Match's change (Match outcome)" with the reason, and does not say the operator changed anything.

#### Scenario: A message on its way

- **GIVEN** the operator sent a message to a working session
- **WHEN** it is saved, then given to the session, then acknowledged
- **THEN** its bubble reads "Sent", then "Delivered · unread", then "Read", beside the time it was sent.

### Requirement: Agent session page

Each agent session SHALL have a page inside its batch's Processing that shows the session as one conversation, oldest first, naming each local day once above its rows, which then show only the time of day:

- agent actions as compact expandable rows, grouped as in the drawer, with each photo view and web read;
- chat messages from the operator and the agent;
- questions as their cards, answered in place with the same form as the drawer, which asks the question once in place of its history row;
- the operator's inputs, and a divider for each attempt, with its reason where one is retained. A session's only attempt SHALL have no divider unless it failed, and an attempt at work SHALL leave its state to the page's header.

A session with no history SHALL say only that there is nothing to show, leaving how it stands to the header. While a session waits for the operator and its history, once read or found unavailable, puts no card of its open questions on screen, the page SHALL say so above the message box, with a link to that question, or a way to show it when a filter hides its card. While the read that says it waits is unavailable, that line SHALL read as last known.

#### Scenario: One conversation

- **GIVEN** a Research session that read pages, asked a question, received a chat message and a correction, and was then started fresh
- **WHEN** its page opens
- **THEN** the actions, the question card, the message, the agent's reply and the app's notice of the correction appear in time order within the first attempt, and a divider marks where attempt 2 started, with its reason only where the retained data records one; inputs are placed by when they were sent.

#### Scenario: A busy session with nothing to show

- **GIVEN** a running session that has recorded nothing yet
- **WHEN** its page opens
- **THEN** the header says it is working and the conversation says there is nothing to show from it.

#### Scenario: A waiting session whose question is not loaded

- **GIVEN** a session waiting for an answer to a question older than the loaded entries
- **WHEN** its page opens
- **THEN** it says the session is waiting for an answer and links to its question, and that line goes once the question's card is loaded.

### Requirement: Session page header and panels

The session page SHALL show a header with the step and subject, its state, the model, its time span from when it was first queued, and the ways to the lot and back to the step. Where it runs, whether web pages are allowed and its number of attempts SHALL show on request. Side panels SHALL list the photos it viewed and the other sources it cited in the entries loaded so far, each once and by name, saying so while older entries remain to load, with debug details in debug mode. A panel with nothing to list SHALL NOT show once every entry is loaded and no older history can be checked, and the conversation SHALL then use the full width.

#### Scenario: Panels on a long session

- **GIVEN** a session whose only photo view is older than the entries first loaded
- **WHEN** its page opens and the operator then chooses Load older
- **THEN** the photos panel first says older entries are not loaded yet, and lists the photo view once its entry is loaded.

#### Scenario: Photo view on the page

- **GIVEN** a session fetched a region of a 6144 × 8160 photo
- **WHEN** the operator expands that view on the session page
- **THEN** it shows the region recut from the page as the agent was sent it, with the delivered size, digest and region, and links to the photo in Capture.

### Requirement: Reaching and reading the session page

The session page SHALL be reached from the drawer's "Open full session", the Agents page, the Processing session lists and the failure details. It SHALL update live by re-reading its newest entries on each change, keeping the older entries it has loaded without duplicates unless the new entries don't reach them, SHALL load older entries on request and SHALL filter to messages, the operator's inputs, photos or web, offering only the filters that match something in the loaded entries. A message box SHALL send to the session's inbox, as the drawer's chat does.

#### Scenario: Message from the page

- **GIVEN** a running Research session's page
- **WHEN** the operator sends "Check the Microchip PB datasheet first"
- **THEN** it appears in the conversation as theirs and reaches the session's inbox once, and any reply the agent sends afterwards appears below it.

#### Scenario: Answer on the page

- **GIVEN** an open choice question in the conversation, also open in the drawer
- **WHEN** the operator picks an option and sends it on the page
- **THEN** the answer is recorded once through the session question path, the drawer's form shows it answered, and an unsaved draft in the drawer is kept under the superseded-draft rules.

#### Scenario: Long history

- **GIVEN** a session with more entries than one read returns
- **WHEN** the operator reaches the oldest shown entry and chooses Load older
- **THEN** the next older entries appear above in order without duplicates, and new entries returned by the next re-read of the newest entries appear in time order; an entry written slowly enough to sort behind entries already shown appears when the page that holds it is next read.

#### Scenario: Many entries between refreshes

- **GIVEN** a session page with older entries loaded
- **WHEN** more new entries arrive before the next refresh than one read returns
- **THEN** the page shows the newest entries and drops the older ones it had loaded rather than leaving a gap, and Load older continues from the newest entries shown.

#### Scenario: Session from another batch or account

- **GIVEN** a session page address for a job outside the batch or the caller's scope
- **WHEN** it is opened
- **THEN** the page says the session was not found and shows no history.

### Requirement: Answer kinds in the drawer

A choice step SHALL show each option as a card the operator picks, and picking SHALL NOT send; where the agent allows it, "Something else…" SHALL take text instead. A number step SHALL take the quantity and whether it was counted or estimated, check the value as it is typed with a plain fix, and offer "Answer in words". Where its question suggests quantities, a number step SHALL show each as a card with its reason, filled in by picking it, and "Another number", which takes a typed one. A text step SHALL take up to 2048 characters.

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

### Requirement: Questions show the agent's pictures

A question with pictures SHALL show them in the agent's order with each caption and its source: one across the card's width within a height cap, two side by side, or three to five as one large picture with a thumbnail strip the arrow keys move along. The agent's marks SHALL be drawn over each picture, never into it. On a card wide enough, the pictures SHALL sit beside the answer. Pictures SHALL show in the drawer, on the step page, on the session page and in an expanded Answered line.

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
