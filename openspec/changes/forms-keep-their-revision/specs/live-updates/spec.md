# Capability delta

## ADDED Requirements

### Requirement: The batch page shows one batch

The batch page SHALL show the newest batch it has read on every tab, whatever is unsaved or unanswered, and SHALL never go back to an older one. A form with unsaved input MAY show its own older values and SHALL mark those that changed since. Changes SHALL keep showing the round that is open, and SHALL say when a newer batch is read under it. A round reopened later that no longer fits the batch SHALL be refused when approved, saying why, with an offer to prepare again.

#### Scenario: An agent forms a lot under unsaved input

- **GIVEN** Processing is open with unsaved batch instructions
- **WHEN** an agent forms a lot and the batch is read
- **THEN** the page counts the new lot everywhere, the instructions stay as typed, and no banner shows.

#### Scenario: A late reply

- **GIVEN** a save whose reply is slow, and a newer batch read meanwhile
- **WHEN** the reply lands
- **THEN** the page keeps showing the newer batch.

#### Scenario: An approval is sent while the batch changes

- **GIVEN** an approval is unanswered on Changes
- **WHEN** a newer batch is read before the approval is answered
- **THEN** the page isn't reloaded, the approved round shows once it is recorded, and it is never called unavailable.

### Requirement: An edit belongs to the read it started from

An edit SHALL name the revision its form showed when its first change was made, whatever is read later. When the server refuses it because the batch moved on, the page SHALL send it again at the latest revision only if every saved value the form was opened over is unchanged there. Otherwise it SHALL keep the draft, show the value saved since beside it, and let the operator keep theirs or take the new one. A command made from a preview SHALL be previewed again instead, with its choices kept.

#### Scenario: A correction after an unrelated agent write

- **GIVEN** a reading corrected in Examine, and an agent that has formed another lot since the first change
- **WHEN** the operator saves
- **THEN** the correction is saved without being typed again.

#### Scenario: A correction to a reading that changed

- **GIVEN** a reading corrected in Examine, and a newer reading of the same region saved elsewhere
- **WHEN** the operator saves
- **THEN** nothing is saved, the draft stays, and both readings show with a choice to keep the draft or use the new one.

#### Scenario: A region is moved elsewhere after its lot is chosen

- **GIVEN** a region in lot A, and lot B chosen as its new lot
- **WHEN** another client moves it to lot C before the operator presses Move
- **THEN** it stays in C, and the page says so and asks again.

#### Scenario: Two drafts begun at different times

- **GIVEN** a draft in one form, a newer batch read since, and then a draft begun in another form
- **WHEN** each is saved
- **THEN** each names the revision its own form showed when it was begun.

### Requirement: Only the operator drops unsent input

A read, a reply or a refusal SHALL NOT clear unsent input, close a session drawer that is in use or forget an unanswered command. A discard SHALL drop what was unsaved when it was pressed and nothing typed since. A drawer with nothing typed MAY close when its session no longer exists. A form whose lot, Part, question, warning or group is no longer in the batch SHALL stay in place, locked, saying what happened, until it is discarded.

#### Scenario: A save is answered while another form is in use

- **GIVEN** batch instructions sent from Processing and unanswered
- **WHEN** the operator begins a correction in Examine and the reply lands
- **THEN** the correction stays as typed.

#### Scenario: A question is answered in a session drawer

- **GIVEN** a session drawer open on two questions
- **WHEN** the operator answers one
- **THEN** the drawer stays open, focus moves to the other question, and a draft there is kept.

#### Scenario: The lot being edited is split elsewhere

- **GIVEN** an unsaved edit of a lot in Examine or Review
- **WHEN** another client splits or merges that lot
- **THEN** its form stays where it was, locked with what was typed, says what happened to the lot, and goes once it is discarded.

#### Scenario: A warning being dismissed is resolved elsewhere

- **GIVEN** a reason typed to dismiss a warning
- **WHEN** another client dismisses the warning or removes its cause
- **THEN** the reason stays, locked, with what happened, until it is discarded.

#### Scenario: Typing while a discard loads

- **GIVEN** unsaved input, and "Discard local edits and load saved values" pressed
- **WHEN** the operator begins another correction before the saved values load
- **THEN** the first input is gone and the new correction stays.

#### Scenario: The batch is archived elsewhere under unsaved input

- **GIVEN** unsaved input on any tab
- **WHEN** another client archives the batch
- **THEN** the page shows it as archived, keeps the input locked as typed, and lets the operator discard it.

### Requirement: An unanswered command is repeated as sent

A command SHALL keep its request and key from its first send until it is confirmed or definitely refused, or the operator loads current values to see whether it was stored. The choices it was made from SHALL NOT change meanwhile. A retry SHALL be accepted as unchanged when what the operator asked is unchanged. The page SHALL say how to go on.

#### Scenario: An unchanged identity answer is retried

- **GIVEN** an identity answer with a new manufacturer, whose reply was lost
- **WHEN** the operator sends the same answer again
- **THEN** the first request is repeated with its key, and is not refused as a different one.

#### Scenario: A preparation is sent again

- **GIVEN** a Prepare whose reply was lost
- **WHEN** the operator presses it again with the same lots
- **THEN** the first request is repeated with its key, and one preparation exists.

#### Scenario: Another save while a start is unanswered

- **GIVEN** a start of lots that got no answer
- **WHEN** the operator saves something else and then queues again
- **THEN** the start is repeated with its first request and key.

### Requirement: Only a change held back is announced

The page SHALL say that something changed elsewhere only when a form's own values changed under unsaved input, or a newer batch was read under an open round. While a read, or the operator's own save sent before the change was read, could still explain a difference, commands that need the newer read SHALL wait without a banner. A read that fails SHALL still say so.

#### Scenario: A save's reads land before its reply

- **GIVEN** a lot edit in Review whose save is unanswered
- **WHEN** a live update brings the reads of that save first
- **THEN** no banner names another client or an unavailable review, before or after the reply.

#### Scenario: Another client changes the same lot

- **GIVEN** an unsaved quantity for a lot
- **WHEN** another client saves a different quantity for it
- **THEN** the form says so, shows both, and keeps the draft.

### Requirement: A failed read of the batch is read again

While a read of the batch on screen fails, the page SHALL say so, including when it never worked. It SHALL read it again until it works, waiting longer after each failure up to a minute. It SHALL NOT read again while the page is hidden or offline, or after a refusal that asking again can't change, checked when each read is due. It SHALL stop once the read works, and the recovery SHALL be taken like any other read.

#### Scenario: The list of lots to review fails

- **GIVEN** Review is open, live updates are connected and its read of the lots failed
- **WHEN** the server can answer again and nothing in the batch changes
- **THEN** the lots show without a reload.

#### Scenario: Access is refused while a retry waits

- **GIVEN** a failed read with a retry due
- **WHEN** another read of it is refused because access ended
- **THEN** the retry isn't sent.
