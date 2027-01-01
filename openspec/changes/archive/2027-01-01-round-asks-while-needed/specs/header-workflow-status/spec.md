# Header workflow status delta

## MODIFIED Requirements

### Requirement: The chip shows one subject

The masthead chip SHALL be about one subject: one batch's Processing, or one import run. Its headline SHALL choose the subject, and its bars, spinner, progress and batch name SHALL be that subject's alone. Every other entry under way SHALL be in its "+N" count, never in its bars, and the workflow details SHALL list each of them. A headline that says only that an agent slot is in use is the one exception: it names no work, so it also stands for the slot's holder, which "+N" leaves out.

- Inside a batch the subject SHALL be the open batch's most pressing work, or none when it has none and no agent slot is in use.
- Outside a batch each batch SHALL be weighed by the headline it would have of its own, and the chip SHALL show the first that waits for the operator, else the first working, queued, then paused with work waiting behind the pause. A batch the read counts SHALL be weighed whether or not it lists a job or session for it. Failures SHALL be set aside in the headline and bars alike, so a stage's wait or running agent shows even when another of its jobs failed; the workflow details still show the failure. A paused batch's queued work and agents' questions SHALL read as paused in both, whether or not the read counts the batch.
- A headline that says only that an agent slot is in use SHALL come before the open batch's queued or paused work. It SHALL show the open batch's own unfinished stages, else the slot's holder, and an import queued in the open batch is then in "+N".

#### Scenario: Two imports in one batch

- **GIVEN** an open batch with no unfinished Processing, one import run that needs recovery and a second running
- **WHEN** the masthead chip renders
- **THEN** it reads "Import working" over the second run's steps, says "Import failed · 1" beside it, and counts the first as 1 more job.

#### Scenario: An import that left changes out

- **GIVEN** an open batch whose one import run is over, can recover nothing, and left out a change the operator can still do something about
- **WHEN** the masthead chip renders
- **THEN** it reads "Some import changes weren’t made", and never that the import failed, also while a check of another of its changes is queued.

#### Scenario: A finished import that needs checking again

- **GIVEN** an import run that completed, and a later check that couldn't find a file it added
- **WHEN** the masthead chip renders on any page about other work
- **THEN** the run is in its "+N" count and the workflow details list it as waiting for the operator, also while another check of the run is queued or under way.

#### Scenario: A queued recovery that is all an import has left

- **GIVEN** an import run that added its stock but not a note, with the note's recovery queued and nothing else to do
- **WHEN** the masthead chip renders
- **THEN** it reads as queued, and none of the run's steps waits for the operator.

#### Scenario: An import beside queued Processing

- **GIVEN** an open batch with Research queued and an import run working
- **WHEN** the masthead chip renders
- **THEN** it reads "Import working" over the run's own steps, and counts the batch's Processing as 1 more job.

#### Scenario: Another batch works while the open one is idle

- **GIVEN** an open batch with nothing working, waiting or failed, and another batch with queued work
- **WHEN** the masthead chip renders
- **THEN** it says no agents are working in the open batch, draws no bars and counts the other batch as 1 more job.

#### Scenario: A failure beside a wait, outside a batch

- **GIVEN** a batch whose Research failed for one lot and waits for the operator on another
- **WHEN** the operator is on the Batches page
- **THEN** the chip reads "Research waiting for you · 1" with Research's bar waiting for you.

### Requirement: The Batches page counts every question

The Batches page's count of questions for a batch, and Continue's, SHALL cover each open question an agent asked, each open match question and each field asked about, as the batch's own page lists them. An archived batch takes no answer to a match or field question, so it SHALL count neither. In the list, a batch whose last round needs recovery or left changes out that the operator can still do something about, or whose lots are all approved, SHALL say so rather than that it needs an answer. A batch whose last round nobody has queued SHALL never say that InvenTree is being worked in. It SHALL say it waits to be queued, unless it has Processing jobs queued or running, or it has an open question and a lot still to approve, which it says first.

#### Scenario: Only a match question

- **GIVEN** a batch with no agent at work, whose only open question is which match to use for a lot
- **WHEN** the Batches page is opened
- **THEN** the batch says "1 need you".

#### Scenario: A question left on a finished batch

- **GIVEN** a batch whose every lot is approved and whose last round completed, with a field question left open
- **WHEN** the Batches page is opened
- **THEN** the batch says "Complete".

#### Scenario: Round never queued

- **GIVEN** a batch with no Processing job queued or running and no question open, whose last round is approved and nobody has queued it
- **WHEN** the Batches page is opened
- **THEN** the batch says "Waiting to be queued".

#### Scenario: Nothing left to do about a round

- **GIVEN** a batch whose every lot is approved, and whose last round left out only a record the operator kept as it was found
- **WHEN** the Batches page is opened
- **THEN** the batch says "Approved", and not that it needs recovery or is complete.
