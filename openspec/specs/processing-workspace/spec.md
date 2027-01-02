# processing-workspace Specification

## Purpose

Processing shows the work agents are doing and what needs the operator, organised by step. Every step page follows one pattern, so step outputs, questions and sessions are always found in the same places.

## Requirements

### Requirement: Processing overview

Processing › Overview SHALL show:

- progress per step from retained step state, never a single percentage, as one bar with each step's count linking to its step page;
- a table of lots with each step's state for that lot, linking to that step for the lot, in place of a separate list repeating the step states;
- every agent session for the batch, with its step, subject, state and latest status line;
- Needs you: everything the batch header counts as needing the operator, agent questions first (those marked as blocking approval, then the oldest), then the problems agents flagged, each tagged with the tab that owns it and, for a question, its step and the assumption in use;
- an instruction field for the whole batch;
- recent activity.

It SHALL NOT list lots as an editing surface, and it SHALL NOT repeat the Review and Changes counts that the tabs already show.

#### Scenario: Overview with running agents

- **GIVEN** a batch with running Research and Images sessions and two open questions
- **WHEN** Overview opens
- **THEN** each session shows its latest status line, both questions show their assumptions, and no "Elsewhere in this batch" card repeats the tab counts.

#### Scenario: Instruction reaches the agents

- **GIVEN** a batch with one running session and one finished session
- **WHEN** the operator changes the batch instruction
- **THEN** the running session receives it while it works, the finished session is woken to apply it, and a failed delivery says so while the instruction stays saved.

#### Scenario: Needs you agrees with the header

- **GIVEN** no open agent questions and two Review decisions, so the batch header says "2 need you"
- **WHEN** Overview opens
- **THEN** Needs you lists the two decisions tagged Review, each opening it, and does not say "No open questions".

#### Scenario: Each step's state once

- **GIVEN** a batch of three lots at different stages
- **WHEN** Overview opens
- **THEN** the bar shows each step's count once, the lot table shows each lot's Research and Images state as state pills, and no other card repeats them.

#### Scenario: Truncated Needs you

- **GIVEN** more items need the operator than the attention read lists
- **WHEN** Overview's Needs you renders
- **THEN** it says "Showing the first N", as the header popover does, rather than implying the list is complete.

### Requirement: Step page pattern

Each step page SHALL show the step's outputs: readings, sources, crops or matches. Corrections on the page apply to every lot that used that output. Each page SHALL show its questions. Match is an app step and SHALL have no session drawer. Each agent step SHALL show its sessions, with a session drawer that holds the status timeline, the open questions and chat. Step pages SHALL link values to Review and evidence to Capture rather than editing lots themselves.

#### Scenario: Correct a reading

- **GIVEN** Examine shows a handwriting reading used by one lot
- **WHEN** the operator corrects it
- **THEN** the correction shows as “Your edit”, the affected lot is marked for re-examination, and other lots are unchanged.

#### Scenario: Session drawer

- **GIVEN** a running session on a step page or the Overview
- **WHEN** the operator opens it
- **THEN** a drawer shows its status timeline, its open questions and a chat, and closing it with Close, Esc or a click on the dimmed page returns to the page.

#### Scenario: A command refused from the drawer

- **GIVEN** a session drawer open over a step page
- **WHEN** a command sent from it, such as Start fresh, is refused or gets no answer
- **THEN** the drawer says why, announced and in view wherever it is scrolled, until the next command or until the operator closes it or opens another session. The page behind says it only when the drawer is no longer showing that session.

#### Scenario: The drawer of an archived batch

- **GIVEN** an archived batch, or a Processing read that failed
- **WHEN** a session's drawer is open
- **THEN** Send and Retry are closed with the same reason as on the session page.

### Requirement: Pause and resume agent work

Processing, and each batch group on the Agents page, SHALL offer Pause all for that batch's agent sessions, and the Agents page's summary SHALL offer Pause all agents for every batch at once; each SHALL offer Resume once paused. Pausing SHALL stop the batch's sessions from starting new work, and SHALL NOT cancel a session, discard a queued answer or message, or change any retained output. A paused session SHALL show as paused, and Resume SHALL continue each session from where it stopped. A failed pause or resume SHALL say so and leave the previous state shown.

#### Scenario: Pause keeps queued answers

- **GIVEN** a batch with two running sessions and an answer queued for one of them
- **WHEN** the operator chooses Pause all and then Resume
- **THEN** both sessions show as paused with no new work started, nothing is cancelled, and after Resume the queued answer is delivered and both sessions continue.

#### Scenario: Pause every batch from Agents

- **GIVEN** running sessions in two batches
- **WHEN** the operator chooses Pause all agents on the Agents page
- **THEN** every session in both batches shows as paused with nothing cancelled, and Resume continues them all.

### Requirement: Answer a question step by step

A session drawer SHALL answer a session question in place, one step at a time. A one-step question SHALL show its answer and Send. A question with several steps SHALL show "Step N of M" with Back and Next, then a check-your-answers summary where each step can be changed, and SHALL send every step in one answer. Each step SHALL show the agent's assumption until it is answered. An unsaved draft SHALL keep every step's answer under the existing pinned-draft rules.

#### Scenario: Stepped answer

- **GIVEN** an open three-step question: same Part (choice), how many left (number), where it goes (choice)
- **WHEN** the operator picks "Yes, same Part", enters 380 estimated, picks "Drawer R4", checks the summary and presses "Send 3 answers"
- **THEN** one answer is sent with all three step values, the question leaves Needs you and folds to its Answered line, and focus moves to the next open question or the "Answered" heading.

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

### Requirement: Lot-forming entries expand with links

When expanded, an observation SHALL show its crop, its reading with the source chip and its visible count, marked as the operator's when they made or corrected the reading, linking to the photo in Capture and the map. A lot formed or extended SHALL show the lot's current observations, quantity and basis and why it is separate, labelled as current, linking to the lot in Review and the map. A regroup SHALL show which observations moved from which lot to which, linking to each affected lot; an older regroup SHALL list its destination lots.

#### Scenario: Expand a formed lot

- **GIVEN** an entry "Formed 10 kΩ resistor — packet B"
- **WHEN** the operator expands it
- **THEN** it lists the packet front and slip line 2, "380 · estimated" and "same MPN as packet A, date code 2407 vs 2341", with Open lot in Review and Show on the map.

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

### Requirement: Drawer and session page split

The session drawer SHALL show the history without individual photo views and web reads, summarising each run of them in one line such as "Viewed 14 photos · see full session", and SHALL link to the session page with "Open full session". The session page SHALL show every entry, including each photo view and web read.

#### Scenario: Summary line in the drawer

- **GIVEN** a Research session that viewed two photos and cited three web pages between two proposals
- **WHEN** the drawer shows its history
- **THEN** one line reads "Read 3 web pages · viewed 2 photos · see full session", and the session page lists all five.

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

### Requirement: Failures in plain words

A failed or stopped session SHALL lead with its recorded cause in plain words, built on the server from its recorded provider error and cause code and shown without debug mode, such as "Couldn't reach Claude: the API was overloaded (HTTP 529)", with what it was doing and when. The failure's advice SHALL be offered once behind a help button, and codes SHALL show only in debug mode. A failure recorded before causes were kept SHALL say the cause wasn't recorded.

#### Scenario: Provider overloaded

- **GIVEN** a Research session whose turn failed with Claude error kind `overloaded` and a recorded HTTP status 529
- **WHEN** its row, drawer or page shows the failure
- **THEN** it reads "Couldn't reach Claude: the API was overloaded (HTTP 529)" with its last status line and time, the advice is behind a help button, and no code shows unless debug mode is on.

#### Scenario: Old failure without a cause

- **GIVEN** a session that failed before causes were recorded
- **WHEN** it is shown
- **THEN** it says the cause wasn't recorded instead of showing generic advice as if it were the cause.

### Requirement: Session drawer header

The session drawer's header SHALL show the session's state, model, where it ran (agent VM or host), whether web pages were allowed, its time span, "Attempt N · M earlier failed ▸" when it has retries, and Open full session.

#### Scenario: Retried session in the drawer

- **GIVEN** a Research session on its third attempt after two failures
- **WHEN** its drawer opens
- **THEN** the header reads its state, "Claude Opus 5.5 · agent VM · web on", the span "Today 13:02–13:13", "Attempt 3 · 2 earlier failed ▸" and Open full session.

### Requirement: Activity in the app's words

Processing's recent activity SHALL lead each entry with the app's recorded event in plain words, linked to what it concerns (its lot or record, or Capture for an observation made before any lot exists), such as "Research proposed an identity for GE S2CN1 diodes", with the agent's status line as a muted "Agent: …" note.

#### Scenario: Proposal in recent activity

- **GIVEN** a Research session that published an identity proposal for the GE S2CN1 diode lot
- **WHEN** recent activity shows it
- **THEN** the entry reads "Research proposed an identity for GE S2CN1 diodes" linking to the lot, with the agent's latest status line as a muted note in the agent's own words, and the app's text shows no internal ID.

### Requirement: Labelled message box

The message box in the session drawer and on the session page SHALL be labelled "Message <step>", with the placeholder "Ask why, or tell it what to check next" and the hint "Enter to send · Shift+Enter for a new line". Send SHALL be available once there is text.

#### Scenario: Sending a message

- **GIVEN** an empty message box for a Research session
- **WHEN** the operator types a message and presses Enter
- **THEN** it is sent once, Shift+Enter inserts a new line instead, and Send was unavailable while the box was empty.

### Requirement: Answered questions fold away

Once an answer is saved, the question SHALL fold to one line in an "Answered" group below the open questions, newest first, in the drawer, the step page and the session page alike. With the answer's summary, the line SHALL say what was answered and, given its delivery, whether the session read it. Expanded, it SHALL show the question, the assumption it replaced, the answer, what it changed, the sent and read times known, and links to the lot and, when one exists, the session.

#### Scenario: Answering on the step page shows it answered, never superseded

- **GIVEN** the Examine step page pinned to an open choice question through its question link
- **WHEN** the operator picks "Contents verified" and sends it, and Processing then re-reads and remounts
- **THEN** the question shows as one line "You chose Contents verified · waiting for Examine to read it" under "Answered", no form or "superseded" warning shows, and focus moves to the next open question or the "Answered" heading.

#### Scenario: Read by the session

- **GIVEN** an answered question whose answer waits in a running session's inbox
- **WHEN** the session reads its inbox past the answer at 13:14
- **THEN** the line's clock becomes a tick reading "Examine read it 13:14".

#### Scenario: Session not running

- **GIVEN** an answer saved while its session waits for capacity
- **WHEN** the Answered line shows
- **THEN** it reads "Examine will read it when it resumes".

#### Scenario: Expanded answer

- **GIVEN** an answered number question "How many 1N4148 diodes are in the loose bag?", answered 186 counted
- **WHEN** the operator expands its line
- **THEN** it shows the question, "It assumed 200 (estimate)" struck through, "186 · counted", "Lot 4's quantity is now 186 (counted)", when it was sent and read, and links to the session and Lot 4.

### Requirement: An answered line without its summary

An answered question that the read returns without its values SHALL show "Answered · see the session" with a link to the session, and its delivery when the read has it; a question the read marks as having no session history, such as an earlier runner's, SHALL show "Answered · details not shown" with no session link. Lines with no answer time SHALL follow the timed ones, in the order they were asked. A saved answer SHALL keep its line until a fresh read shows the question answered.

#### Scenario: A retained batch near the size limit

- **GIVEN** a batch whose oldest answers the read returns without values, the very oldest with only their answered state
- **WHEN** the step page lists its answered questions
- **THEN** the newest show their answers, the older read "Answered · see the session" with their delivery, those with no time come last in the order they were asked, and an earlier runner's answer reads "Answered · details not shown" with no session link.

### Requirement: Messages and answers in time order

The session drawer and the session page SHALL show the operator's messages, the agent's replies and answers in one list in history order, as bubbles with their time and their author ("You" or the stage name). An answer SHALL appear once, quoting the question it answers with a link to it. A message being sent SHALL show "Sending…" in place of its time until it is saved. The drawer SHALL NOT keep a separate message list.

#### Scenario: A message between agent actions

- **GIVEN** an Examine session that formed a lot at 15:53, then got the operator's message and replied at 15:54, then formed another lot
- **WHEN** the drawer shows its history
- **THEN** the "You" bubble and the "Examine" reply sit between the two lots with their times, and nothing repeats below the history.

#### Scenario: An answer quotes its question

- **GIVEN** the operator answered "Are package labels reliable descriptions of their contents?"
- **WHEN** the drawer shows the answer
- **THEN** it appears once, as a "You" bubble under "Examine asked" and the question, which links to the question.

#### Scenario: Sending

- **GIVEN** the operator sends a message from the drawer
- **WHEN** the send hasn't been saved yet
- **THEN** the message shows at the end with "Sending…" in place of its time, and takes its place in order once saved.

### Requirement: An action rail beside the history

In the session drawer and on the session page, each agent action row SHALL carry a hollow dot on a line, and chat bubbles SHALL carry none. The line SHALL be solid between adjacent actions and dashed across bubbles. While the session is working, its latest action SHALL show a filled "now" dot that pulses, without motion under reduced motion; otherwise that dot SHALL be plain.

#### Scenario: Working, then waiting

- **GIVEN** an Examine session working, whose latest action follows the operator's message
- **WHEN** the drawer shows its history
- **THEN** the dashed line crosses the message to the latest action's pulsing now dot, and once the session waits for the operator that dot is plain.

#### Scenario: Reduced motion

- **GIVEN** a working session and a browser that prefers reduced motion
- **WHEN** the drawer shows its history
- **THEN** the now dot shows a static ring and nothing animates.

### Requirement: An answer form says why it can't send

An answer form SHALL lock while sending and fold only once the answer is confirmed. An unknown outcome SHALL keep the form open with the choice kept, say why, and offer Try again. The superseded warning SHALL show only over an unsaved draft or an unconfirmed retry. A question answered elsewhere SHALL show its Answered line; one replaced by a later question SHALL say "Replaced by a newer question" with a link, and one closed otherwise "No longer asked".

#### Scenario: Couldn't send

- **GIVEN** an answer whose request got no response
- **WHEN** the form shows the failure
- **THEN** it stays open with "Contents verified" kept, says the server didn't answer, and Try again resends the same answer.

#### Scenario: Answered in another place while drafting

- **GIVEN** an unsaved draft in the drawer for a question that the session page then answers
- **WHEN** the drawer re-reads
- **THEN** the draft is kept with "Answered elsewhere; your unsaved answer can't be sent" above the Answered line, and Send is unavailable.

#### Scenario: Replaced question without a draft

- **GIVEN** a step page pinned to a question that a later question of the same session replaced, with no draft
- **WHEN** it renders
- **THEN** it reads "Replaced by a newer question" linking the later question, and no form shows.

#### Scenario: Closed by Start fresh

- **GIVEN** a question superseded by a Start fresh, while the session has an unrelated open question
- **WHEN** it renders without a draft
- **THEN** it reads "No longer asked" linking the session, and doesn't link the unrelated question.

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

### Requirement: A larger view of a question picture

Clicking a question picture SHALL open a dialog with a large view, zoom, Fit and Whole photo, previous and next with the thumbnails, a "Show the agent's marks" switch, why the agent shows it, its marks listed in words, the source photo with its region and lot, Open in Capture and Add a photo.

#### Scenario: Hide the marks

- **GIVEN** the dialog open on "The worn suffix, boxed", picture 1 of 4
- **WHEN** the operator turns off "Show the agent's marks" and presses the right arrow key
- **THEN** the box disappears from the picture while its description stays listed, and picture 2 of 4 shows without marks.

### Requirement: Step pages count their own step

A step page's summary SHALL count only that step: the distinct lots its jobs cover, and its sessions, using the same rules as the step's section below it. Examine, which runs once for the whole batch, SHALL count lots formed. Counts across the batch stay on the Overview.

#### Scenario: Research page counts

- **GIVEN** a batch where Examine, Research and Images each have one finished job
- **WHEN** the Research step page opens
- **THEN** its summary reads "Research · 1 lot · 1 done", not "3 ready".

### Requirement: Step pages can focus one lot

A step page SHALL accept a lot to focus in its address, so the Overview's lot table can link to that step for that lot, and SHALL scroll to and highlight that lot's output, including on a direct load.

#### Scenario: Open a lot's Research from the table

- **GIVEN** the Overview lot table
- **WHEN** the operator opens GE S2CN1 diodes' Research pill, or loads that address directly
- **THEN** the Research page opens with that lot's output in view and highlighted.

#### Scenario: A lot with no output yet

- **GIVEN** a lot whose Images job hasn't run
- **WHEN** the operator opens its Images pill, or loads that address directly
- **THEN** the Images page opens with "No Images output for this lot yet" and the lot's state at the top.

### Requirement: Step header warns of a model no longer offered

While a step's saved model is one its provider's current list no longer offers, that step's page header SHALL show the same "Not offered" pill as Settings › Agents, linking to the step's row there. The pill SHALL NOT show while the list is the built-in fallback or has never been read.

#### Scenario: Images uses a dropped model

- **GIVEN** Images saved with `claude-opus-4-6`, which Claude's current list no longer offers
- **WHEN** the operator opens Processing › Images
- **THEN** its header shows a "Not offered" pill naming the model, which opens Settings › Agents at "Provider and model per step".

#### Scenario: No list read yet

- **GIVEN** no Claude list ever read
- **WHEN** Processing › Images opens
- **THEN** no pill shows.

### Requirement: Processing › Match

For a batch whose effective pipeline version is `/7` (its lead's input, or its configuration when it has no lead), Processing SHALL have a Match step listing each lot with what it matched by, its result (exact, possible, already imported, identifying, decided, new) and what runs in which mode, with an Answer for open match questions and Check InvenTree again. Match has no sessions, so its step page SHALL show the match question and candidates where other steps show a session drawer.

#### Scenario: A batch mid-way

- **GIVEN** a batch with one exact match awaiting an answer, one reel identifying and one lot decided as add stock
- **WHEN** the operator opens Processing › Match
- **THEN** the three rows read "Research and Images wait for you", "Research identifying · Images waits" and "Research skipped · stock photo".

### Requirement: Images step shows proposed crops

Processing › Images SHALL show each lot's proposed crops as the app's renderings of the Images recipes, each with its role (Part image, stock image, extra), source, region, adjustments and flags, and SHALL offer confirming them, asking Images to redo one, and cropping in Capture. Nothing SHALL be attached until confirmed.

#### Scenario: Confirm images

- **GIVEN** an Images proposal with a Part image, a stock image and an extra flagged soft
- **WHEN** the operator confirms the Part image and the stock image
- **THEN** both become derived versions selected for the Part and the stock, and the extra stays unselected.

### Requirement: Sessions show the lots they serve

Session rows and session pages SHALL name the lots a session serves, such as "Research · 3 lots: …", and each lot's status SHALL come from its lot job.

#### Scenario: A three-lot session

- **GIVEN** a Research session serving three lots, one of them waiting on Match
- **WHEN** the operator opens the Agents list
- **THEN** the row reads "Research · 3 lots" with their labels, and the waiting lot shows as waiting.

### Requirement: The brief on the session page

A session's page SHALL show the brief it started from as the first, collapsible item of its conversation, with the operator's corrections marked as theirs.

#### Scenario: See what Research started from

- **GIVEN** a `/7` Research session that started after a reading correction and an answered question
- **WHEN** the operator opens its page
- **THEN** the first item summarises Examine's findings, the operator's facts and the questions already asked, and expanding it shows the correction.

### Requirement: Examine shows each lot's fields

Processing › Examine SHALL list, for each lot, the values of its current identity and its current facts, each with its confidence level and sources summary, and a field Examine could not determine with its reason. Each value SHALL show its outcome as values do in Review, with the question or hold line under its row. A record with an open question SHALL be labelled "Question open". A stale identity or facts record SHALL be shown as stale.

#### Scenario: A lot's fields

- **GIVEN** a lot whose identity has a High candidate from two label photos, a quantity of 500 at Medium from one photo, and a date code Examine could not determine
- **WHEN** the operator opens the lot in Processing › Examine
- **THEN** the candidate shows High with two sources, the quantity shows 500 at Medium with one source as unconfirmed, and the date code shows "Could not determine" with Examine's reason and a question line under it.

#### Scenario: A held MPN

- **GIVEN** a lot whose MPN is Low while Low values hold
- **WHEN** the operator opens the lot in Processing › Examine
- **THEN** the MPN row has a line reading "Holds Research and Images" with Examine's prompt and an Answer button that shows the question in place.

### Requirement: A kept output names its source

Session history and the Review record of a lot SHALL show a kept output as kept, naming the earlier output it was kept from, the identity revision it was kept under, and the fields its patch changed.

#### Scenario: A kept description in session history

- **GIVEN** a Research session that kept its output P as output K after lot A's reading was corrected
- **WHEN** the operator opens the session's history
- **THEN** K is shown as kept from P under lot A's current identity revision, and P as no longer current

#### Scenario: A patched output

- **GIVEN** a Research session that kept output P as K with a patch setting the Part name
- **WHEN** the operator opens the lot's Review record
- **THEN** K's source line names P and the name as the field changed

### Requirement: Questions asked before an identity change are marked

Review SHALL mark an open session question asked under an earlier identity revision than its lot's as asked before the lot's identity changed, and SHALL show a question a session closed with the reason it gave.

#### Scenario: An open question after the MPN changed

- **GIVEN** an open blocking question about lot A asked under identity revision 3
- **WHEN** A's identity moves to revision 4
- **THEN** Review shows the question as asked before the lot's identity changed, still blocking approval and still answerable

#### Scenario: A closed question

- **WHEN** the session closes that question as invalid with a note
- **THEN** Review shows it closed by the session as invalid, with the note, and no longer blocking
