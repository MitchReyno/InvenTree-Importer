# Capability delta

## ADDED Requirements

### Requirement: An edit belongs to the read it started from

An edit from the batch page SHALL name the batch its first change or choice was made on, whatever is read later. When it is refused because the batch moved on, it SHALL be sent again over the latest batch only if every saved value it was made over is unchanged there, and SHALL carry only what the operator changed. Otherwise nothing SHALL be saved, the input SHALL stay, and the page SHALL name what was saved since. Saving again SHALL then replace it.

#### Scenario: A correction after an unrelated agent write

- **GIVEN** a reading corrected in Examine, and an agent that has formed another lot since the first change
- **WHEN** the operator saves
- **THEN** the correction is saved without being typed again.

#### Scenario: A correction to a reading that changed

- **GIVEN** a reading corrected in Examine, and a newer reading of the same region saved elsewhere
- **WHEN** the operator saves
- **THEN** nothing is saved, the draft stays and the page names the newer reading, which a second save replaces.

#### Scenario: Another field of the same lot changed

- **GIVEN** a lot's label edited in Review, and its quantity saved elsewhere since
- **WHEN** the operator saves, is told of the new quantity, and saves again
- **THEN** the label is saved and the new quantity stays.

#### Scenario: A region is moved elsewhere after its lot is chosen

- **GIVEN** a region in lot A, and lot B chosen as its new lot
- **WHEN** another client moves it to lot C before the operator presses Move
- **THEN** it stays in C, and the page says so before the operator can move it to B.

#### Scenario: A region gains a same-item region after the choice

- **GIVEN** region B chosen as the same item as region A
- **WHEN** another client marks region C the same item as A before the operator presses Mark
- **THEN** C isn't moved, and the page says A's group changed.

### Requirement: An unanswered command is repeated as sent

A command from the batch page SHALL keep its request and key from the first send until it is confirmed or definitely refused, across tabs and newer batches. A refusal saying it is still running SHALL count as unanswered. Until then its controls SHALL be locked, pressing again SHALL repeat it as sent, and the page SHALL say so and keep its batch. A retried edit SHALL be compared by what the operator gave.

#### Scenario: An unchanged identity answer is retried

- **GIVEN** an identity answer that adds a company, whose reply was lost
- **WHEN** the operator sends it again unchanged
- **THEN** the first request is repeated, and one company is drafted.

#### Scenario: A preparation is sent again

- **GIVEN** a Prepare whose reply was lost while the server still works on it
- **WHEN** the operator presses it again, before and after it is done
- **THEN** each press repeats the first request, and one preparation exists.

#### Scenario: An approval is sent while the batch changes

- **GIVEN** an approval is unanswered on Changes
- **WHEN** a newer batch is read before the approval is answered
- **THEN** the page isn't reloaded, and the approved round is never called unavailable.

### Requirement: Only a change held back is announced

Review SHALL say that another client changed the batch only while unsaved input keeps the page from taking the newer batch, and never while the operator's own save is unanswered.

#### Scenario: A save's reads land before its reply

- **GIVEN** a save on Review whose reply is slow
- **WHEN** a read that includes it lands first
- **THEN** no banner names another client.

#### Scenario: Another client changes the batch under a draft

- **GIVEN** an unsaved edit in Review
- **WHEN** another client's change is read
- **THEN** the page says the batch changed, and keeps the draft.
