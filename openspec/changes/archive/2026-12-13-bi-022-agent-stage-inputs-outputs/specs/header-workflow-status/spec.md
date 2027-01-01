## MODIFIED Requirements

### Requirement: Stage rows in workflow details

On desktop the workflow details SHALL be wide enough for one row per Processing stage of a batch, and on a phone a full-width sheet. Each row SHALL link to that stage's step page and show its state, a count where the stage has one (lots ready of the batch's lots; Examine shows lots formed and open questions), and a short status line: the newest status line from that stage's current, uncancelled attempts in the header's bounded active-session list, with its time, or else a plain reason.

A batch whose effective pipeline version is `/7` SHALL show Examine, Research and Images, with no Match or Inventory row: a lot's Match belongs to Examine until the lot's Research has run, then to Research. The owning row SHALL show that lot's open match question as waiting for you, a search that couldn't run as waiting for you, and a search under way as working, and a row whose state comes from Match work SHALL link to Processing › Match and give Match's reason; a row's state, pill, reason and link SHALL come from the same cause. Pausing a batch SHALL NOT hide Match's questions or searches. Research and Images SHALL show lots held for a match choice as queued, not as waiting for you, and lots held for other Match work as queued waiting for Match; a stage that has finished a lot SHALL NOT count as held for it. Examine SHALL count a lot as ready only once its Match has settled. A batch with an earlier pipeline SHALL keep its Inventory row, and one popover MAY show both kinds of batch.

#### Scenario: Stage rows for a working batch

- **GIVEN** Examine waiting on two questions, Research running on 7 of 12 lots, Images on 9 of 12 and Inventory queued
- **WHEN** the operator opens the workflow details
- **THEN** four rows read "Examine · 12 lots formed · 2 questions · Waiting for you", "Research · 7 of 12 lots · 2 working", "Images · 9 of 12 lots · 1 working" and "Inventory · 0 of 12 lots · Queued", each with its status line, and choosing a row opens that step's page.

#### Scenario: Match within Examine

- **GIVEN** a `/7` batch of 12 lots whose Examine lead is ready, with 2 lots waiting on a match question, 3 being searched and 7 settled, none of them researched yet
- **WHEN** the operator opens the workflow details
- **THEN** three rows show, Examine, Research and Images; Examine reads Waiting for you, "2 lots need you to choose a match", filled to 7 of 12; Research and Images say Queued with "2 lots held for a match choice"; and no Match or Inventory row shows.

#### Scenario: Match during Research

- **GIVEN** a `/7` batch whose lot's Research has run and whose amendment started a new search
- **WHEN** the workflow details render
- **THEN** the search shows on Research's row as working, "Searching InvenTree for 1 lot", and not on Examine's.

#### Scenario: Search couldn't run

- **GIVEN** a `/7` batch whose search for a lot couldn't reach InvenTree before the lot's Research ran
- **WHEN** the workflow details render
- **THEN** Examine reads Waiting for you, says InvenTree couldn't be searched for 1 lot, and links to Processing › Match, where Check again is.

#### Scenario: Research requeued after it ran

- **GIVEN** a `/7` batch whose lot's Research ran, failed with its group and was queued again
- **WHEN** a Check again for the lot can't reach InvenTree
- **THEN** Research's row, not Examine's, reads Waiting for you for the lot

#### Scenario: Paused batch with a match question

- **GIVEN** a paused `/7` batch with one lot waiting on a match question
- **WHEN** the workflow details render
- **THEN** Examine reads Waiting for you and links to Processing › Match, and the batch's pause notice still shows

#### Scenario: Stage with no listed session

- **GIVEN** Inventory has no session in the header's active-session list and waits on Research and Images
- **WHEN** its row renders
- **THEN** its status line reads a plain reason such as "Starts when Research and Images finish a lot", not an older agent line.

#### Scenario: Cancelled attempt still holding a slot

- **GIVEN** Research has finished every lot, and a cancelled Research attempt is still holding its slot until its worker is reaped
- **WHEN** its row renders
- **THEN** its status line gives a plain reason, not the cancelled attempt's last line, and the slot still shows as in use.

#### Scenario: No count for a stage

- **GIVEN** a stage whose step counts are not in the read
- **WHEN** its row renders
- **THEN** it shows its known state and status line with no invented count.

### Requirement: Only working stages animate

A stage's bar SHALL animate only while work is under way on that stage now: an agent working on it, or the app searching InvenTree for one of its lots' Match. Waiting, paused, queued, done and failed bars SHALL be still. The animation SHALL stop under reduced motion.

#### Scenario: Reduced motion

- **GIVEN** an operating system set to reduce motion and a stage being worked on
- **WHEN** the bars render
- **THEN** the working bar is still and remains distinguishable as working.

#### Scenario: Searching animates

- **GIVEN** a `/7` batch whose Examine row has no agent working and 3 lots being searched
- **WHEN** the bars render without reduced motion
- **THEN** Examine's bar shows the working sheen and its row reads "Searching InvenTree for 3 lots".
