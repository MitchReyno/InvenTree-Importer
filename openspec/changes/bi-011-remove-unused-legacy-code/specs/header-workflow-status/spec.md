## MODIFIED Requirements

### Requirement: The summary names what needs attention

Inside a batch, the masthead's workflow summary SHALL name that batch's step that failed or waits for the operator, with a count, such as "Research failed · 1" or "Examine waiting for you · 2", failures first. When the read doesn't count the batch's steps and its work list is truncated, it SHALL name those steps without counts. It SHALL NOT claim that all work is done, and SHALL NOT use internal terms such as "Retained work".

#### Scenario: A failed step

- **GIVEN** the open batch, where Research failed on one job and nothing else is running
- **WHEN** the masthead summary renders
- **THEN** it reads "Research failed · 1", using the Failed glyph.

#### Scenario: Waiting and failed at once

- **GIVEN** Examine waiting for the operator and Research failed
- **WHEN** the masthead summary renders
- **THEN** it names the failure first ("Research failed · 1") and still shows the waiting count.

### Requirement: An idle summary needs proof

Inside a batch, the summary SHALL say the batch name with "no agents working" only when nothing in it is working, waiting or failed, the active-session read is fresh and complete, and no session in the batch's target context holds a slot. A session of another target context never counts, whether it holds or releases its slot.

#### Scenario: Nothing running

- **GIVEN** the open batch with no step working, waiting or failed, a fresh and complete work read and active-session read, and no session in its target context holding a slot
- **WHEN** the masthead summary renders
- **THEN** it reads the batch name with "no agents working", not "Retained work · ready" or "all done".

#### Scenario: An incomplete read

- **GIVEN** a stale read, a failed read, or a fresh read that doesn't count the batch's steps and whose work list is truncated with no failed or waiting step visible
- **WHEN** the masthead summary renders
- **THEN** it says "Updating…" for the stale read, "Status unavailable" for the failed one and "Status incomplete" for the truncated one, never "no agents working". An uncounted, fresh truncated read that shows a failed or waiting step names it without a count instead.

#### Scenario: A truncated work list

- **GIVEN** the open batch with failed Research jobs, in a read that doesn't count its steps and whose work list is cut at its limit
- **WHEN** the masthead summary renders
- **THEN** it reads "Research failed" without a count, and doesn't say "no agents working".

#### Scenario: A truncated work list beside the batch's own counts

- **GIVEN** the open batch with its steps counted, and a work list cut at its limit
- **WHEN** the masthead summary renders
- **THEN** it names failed and waiting steps with the counts the steps give; otherwise it names working, paused or queued work or a held slot, as with a complete list; with none of these it reads "Status incomplete", because imports aren't counted.

#### Scenario: A cancelled session still holding a lane

- **GIVEN** no step working, waiting or failed, but a cancelled session still holding its slot until its worker is reaped
- **WHEN** the masthead summary renders
- **THEN** it shows the session as working, not "no agents working".

#### Scenario: A lane held by an unlisted session

- **GIVEN** no step in the open batch working, waiting or failed, no listed session holding a slot, and a session of another target holding its slot
- **WHEN** the masthead summary renders
- **THEN** it reads the batch name with "no agents working": the read carries no aggregate lane flag, and another target's slot is not this batch's work.

### Requirement: Stage rows in workflow details

On desktop the workflow details SHALL be wide enough for one row per Processing stage of a batch, and on a phone a full-width sheet. Each row SHALL link to that stage's step page and show its state, a count where the stage has one (lots ready of the batch's lots; Examine shows lots formed and open questions), and a short status line: the newest status line from that stage's current, uncancelled attempts in the header's bounded active-session list, with its time, or else a plain reason.

A batch SHALL show Examine, Research and Images, with no Match or Inventory row: a lot's Match belongs to Examine until the lot's Research has run, then to Research. The owning row SHALL show that lot's open match question as waiting for you, a search that couldn't run as waiting for you, and a search under way as working, and a row whose state comes from Match work SHALL link to Processing › Match and give Match's reason; a row's state, pill, reason and link SHALL come from the same cause. Pausing a batch SHALL NOT hide Match's questions or searches. Research and Images SHALL show lots held for a match choice as queued, not as waiting for you, and lots held for other Match work as queued waiting for Match; a stage that has finished a lot SHALL NOT count as held for it. Examine SHALL count a lot as ready only once its Match has settled.

#### Scenario: Stage rows for a working batch

- **GIVEN** Examine waiting on two questions, Research running on 7 of 12 lots and Images on 9 of 12
- **WHEN** the operator opens the workflow details
- **THEN** three rows read "Examine · 12 lots formed · 2 questions · Waiting for you", "Research · 7 of 12 lots · 2 working" and "Images · 9 of 12 lots · 1 working", each with its status line, no Inventory row shows, and choosing a row opens that step's page.

#### Scenario: Match within Examine

- **GIVEN** a batch of 12 lots whose Examine lead is ready, with 2 lots waiting on a match question, 3 being searched and 7 settled, none of them researched yet
- **WHEN** the operator opens the workflow details
- **THEN** three rows show, Examine, Research and Images; Examine reads Waiting for you, "2 lots need you to choose a match", filled to 7 of 12; Research and Images say Queued with "2 lots held for a match choice"; and no Match or Inventory row shows.

#### Scenario: Match during Research

- **GIVEN** a batch whose lot's Research has run and whose amendment started a new search
- **WHEN** the workflow details render
- **THEN** the search shows on Research's row as working, "Searching InvenTree for 1 lot", and not on Examine's.

#### Scenario: Search couldn't run

- **GIVEN** a batch whose search for a lot couldn't reach InvenTree before the lot's Research ran
- **WHEN** the workflow details render
- **THEN** Examine reads Waiting for you, says InvenTree couldn't be searched for 1 lot, and links to Processing › Match, where Check again is.

#### Scenario: Research requeued after it ran

- **GIVEN** a batch whose lot's Research ran, failed with its group and was queued again
- **WHEN** a Check again for the lot can't reach InvenTree
- **THEN** Research's row, not Examine's, reads Waiting for you for the lot

#### Scenario: Paused batch with a match question

- **GIVEN** a paused batch with one lot waiting on a match question
- **WHEN** the workflow details render
- **THEN** Examine reads Waiting for you and links to Processing › Match, and the batch's pause notice still shows

#### Scenario: Stage with no listed session

- **GIVEN** Research has no session in the header's active-session list and its lots are held for a match choice
- **WHEN** its row renders
- **THEN** its status line reads a plain reason such as "2 lots held for a match choice", not an older agent line.

#### Scenario: Cancelled attempt still holding a slot

- **GIVEN** Research has finished every lot, and a cancelled Research attempt is still holding its slot until its worker is reaped
- **WHEN** its row renders
- **THEN** its status line gives a plain reason, not the cancelled attempt's last line, and the slot still shows as in use.

#### Scenario: No count for a stage

- **GIVEN** a stage whose step counts are not in the read
- **WHEN** its row renders
- **THEN** it shows its known state and status line with no invented count.
