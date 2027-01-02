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
