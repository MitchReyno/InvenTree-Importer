# header-workflow-status Specification

## Purpose

Provide persistent, truthful access to retained workflow progress and active-agent details across application navigation.

## Requirements

### Requirement: Persistent workflow summary

The application SHALL render a separate workflow status/actions indicator on the masthead row, inspired by the original Processing in progress state. It SHALL prioritize current-batch work when present, identify application-wide scope, distinguish idle/loading/unavailable/attention states, and preserve status across tab navigation.

#### Scenario: Navigate during processing

- **GIVEN** retained processing work for the current batch
- **WHEN** the operator navigates from Processing to Capture or Review
- **THEN** the header still identifies that work and its current step without starting another job or resetting an unsaved draft.

#### Scenario: No successful activity read

- **GIVEN** an activity query fails or has not completed
- **WHEN** the indicator renders
- **THEN** it reports unavailable or loading, not idle/completed, and any retained old data is explicitly marked stale.

### Requirement: Expand work steps and existing actions

Expanding the workflow indicator SHALL show authorized work identities, current state, known steps and relevant navigation actions. The system SHALL derive steps from retained processing/manual-run state, never timer-based progress or invented percentages. Bounded or truncated lists SHALL disclose partial coverage and link to the owning full view. The header MUST NOT add mutation authority, except Resume for a paused batch, which SHALL use the existing pause route and its server authorization and SHALL be unavailable while the work read is loading, failed or stale.

#### Scenario: Concurrent and partially loaded work

- **GIVEN** multiple jobs and a truncated global result
- **WHEN** the workflow details open
- **THEN** they show available jobs and actual step states, visibly identify incomplete coverage, and offer navigation to the appropriate Processing, Results or agent-session view.

#### Scenario: Unknown step detail

- **GIVEN** a job lacks known fine-grained progress
- **WHEN** its details render
- **THEN** the UI shows the known stage/state and an unknown detail label rather than fabricated counts or progress.

#### Scenario: Resume while the work read is stale

- **GIVEN** a paused batch in the workflow details whose work read has failed or holds only old data
- **WHEN** the details render
- **THEN** Resume is unavailable with the read's stale or unavailable state shown, and no command is sent.

### Requirement: Active-agent occupancy and scoped freshness

Workflow details SHALL show retained active-agent sessions using authorized actor/target/context scope.

- Physical lane occupancy SHALL remain active even if a session has logically been cancelled or superseded.
- No-active-agents SHALL be asserted only from a fresh complete active-session read.
- Target/context changes SHALL invalidate previous observations, and WebSocket hints SHALL trigger scoped retained reads with existing polling fallback.
- While the live channel is healthy, the work read SHALL be refreshed by relevant hints and SHALL attempt a verification read every 45 seconds. The 60-second freshness limit and the unavailable state still apply when a read is slow or fails. The read SHALL poll at the retained fallback interval whenever the channel is truncated or unavailable.
- Each listed session SHALL show its latest retained status line with its time, or a newer line pushed by live progress, and whether it is running, queued, or waiting for input. For an attempt that is cancelled or superseded, its stage's summary SHALL leave the line out, even if the session still reports `running`, and the session's own row SHALL show its state beside the line; its physical slot occupancy stays visible.
- Waiting sessions SHALL be distinguishable from sessions that occupy a concurrency slot.

#### Scenario: Cancelled session still occupies a lane

- **GIVEN** a cancelled session with `occupies_lane` true
- **WHEN** workflow details show agents
- **THEN** that session remains visibly active with its logical state and a link to its owning view; it is not reported as released.

#### Scenario: Active session beyond history page one

- **GIVEN** an occupied session outside the first history page
- **WHEN** the header obtains its bounded active-session projection
- **THEN** the session is included or coverage is explicitly partial; an empty first history page never becomes proof of no active agents.

#### Scenario: Latest status line

- **GIVEN** a running Examine session whose latest status line is "Comparing markings with datasheet candidates"
- **WHEN** workflow details open
- **THEN** that line and its time are shown for the session, and a waiting session is labelled waiting for input without counting as occupying a slot.

#### Scenario: New status line on a live channel

- **GIVEN** a healthy, untruncated live channel, workflow details open, and a healthy work read
- **WHEN** a session whose attempt is still eligible publishes a new status line, its covering frame is `status`-only, and the browser has its complete progress
- **THEN** for a running session included in the bounded work result, the details show the new line and its time from the pushed progress, the hint triggers no work read (the verification timer is unaffected), and the next work read with the same or a newer status sequence replaces it.

#### Scenario: Quiet channel and Resume

- **GIVEN** a healthy live channel, a paused batch in the details, and no hints for two minutes
- **WHEN** the operator presses Resume
- **THEN** Resume is available only while the newest successful work read is settled, inside the 60-second limit and started after the last relevant hint, and the press is checked against that read again at dispatch.

#### Scenario: Verification read fails on a quiet channel

- **GIVEN** a healthy live channel and no hints
- **WHEN** the verification reads fail for over 60 seconds
- **THEN** the work observation expires, the details show it as unavailable, and Resume is unavailable.

### Requirement: Accessible workflow disclosure and layout

The workflow control SHALL provide text equivalent to visual step segments, expanded state, keyboard operation, labelled details, Escape dismissal and predictable focus return. The masthead SHALL be one bar holding, in order: the wordmark, the Dev mode badge in development-key mode, the breadcrumb, the workflow activity control, connection status (whose menu holds Open InvenTree), the Settings button and, in sign-in mode, the Account button. Connection status and workflow activity SHALL stay distinguishable. At phone width the bar SHALL stay one row of brand, in development-key mode the Dev mode badge shortened to "Dev" (still announced in full), the activity control as an agents status button and a menu button carrying a connection status dot. It hides the breadcrumb and activity labels, and the menu holds Agents, Settings, the connection details with Open InvenTree, theme and, in sign-in mode, the account, so no essential information is lost. The decorative electronics current SHALL be masked so that no part overlaps the wordmark, breadcrumb or status controls.

#### Scenario: Expanded workflow on a narrow screen

- **GIVEN** a 390px viewport or 200% zoom and several active jobs
- **WHEN** the workflow disclosure opens and closes by keyboard
- **THEN** all text/actions are reachable, focus returns predictably and no header content is clipped or causes document horizontal overflow.

#### Scenario: Parts never cross header text

- **GIVEN** a desktop masthead with a breadcrumb and the electronics current running
- **WHEN** parts drift across the bar
- **THEN** they are fully transparent behind the wordmark and breadcrumb and behind the status controls, and visible only in the band between them.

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

### Requirement: Stage bar states

Each stage's bar SHALL show one of: done, working, waiting for you, paused, queued, not started or failed, each distinguishable without colour alone. A counted stage SHALL fill to its ready share; one in progress without a count SHALL tint its whole bar rather than show an invented share. A stage that has made progress but waits for the operator SHALL NOT look unstarted. A paused batch SHALL say Paused and offer Resume. A paused batch that is archived, whatever its pipeline, SHALL instead say to resume the archived batch from its page first.

#### Scenario: Examine waiting on questions

- **GIVEN** the Examine lead session formed lots and is waiting on two open questions, with no stage running
- **WHEN** the masthead chip and the workflow details render
- **THEN** Examine's bar is amber and still, labelled waiting for you, and no bar animates.

#### Scenario: Paused batch

- **GIVEN** a batch paused while Research and Images were part-way, with Research's turn still running and no Images turn running
- **WHEN** the workflow details render
- **THEN** Images shows the paused hatching filled to its ready share without animation and its row says Paused, Research stays working until its turn finishes, and the batch offers Resume.

#### Scenario: Paused, archived batch

- **GIVEN** an earlier-pipeline batch whose agents were paused before it was archived
- **WHEN** its workflow details render
- **THEN** they say to resume the archived batch from its page and then its agents, and offer no Resume.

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

### Requirement: The summary names what needs attention

Inside a batch, the masthead's workflow summary SHALL name that batch's step that failed or waits for the operator, with a count, such as "Research failed · 1" or "Examine waiting for you · 2", failures first. A count taken from the work list SHALL be left out when the list is truncated. The open batch's own counts aren't, so those stay. It SHALL NOT claim that all work is done, and SHALL NOT use internal terms such as "Retained work".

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

- **GIVEN** a stale read, a failed read, or a fresh read whose work list is truncated with no failed or waiting step visible
- **WHEN** the masthead summary renders
- **THEN** it says "Updating…" for the stale read, "Status unavailable" for the failed one and "Status incomplete" for the truncated one, never "no agents working". A fresh truncated read that shows a failed or waiting step names it instead.

#### Scenario: A truncated work list

- **GIVEN** the open batch with failed Research jobs, its own counts not read, and a work list cut at its limit
- **WHEN** the masthead summary renders
- **THEN** it reads "Research failed" without a count, and doesn't say "no agents working".

#### Scenario: A truncated work list beside the batch's own counts

- **GIVEN** the open batch with one failed Research job in its own counts, and a work list cut at its limit
- **WHEN** the masthead summary renders
- **THEN** it reads "Research failed · 1".

#### Scenario: A cancelled session still holding a lane

- **GIVEN** no step working, waiting or failed, but a cancelled session still holding its slot until its worker is reaped
- **WHEN** the masthead summary renders
- **THEN** it shows the session as working, not "no agents working".

#### Scenario: A lane held by an unlisted session

- **GIVEN** no step in the open batch working, waiting or failed, no listed session holding a slot, and a session of another target holding its slot
- **WHEN** the masthead summary renders
- **THEN** it reads the batch name with "no agents working", because another target's slot is not this batch's work.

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

### Requirement: Batches waiting without an agent are found

The header's read SHALL count, within its bound, the live batches whose work has no agent job to list: a lot whose Match is open, a field question, or a job waiting for a session to claim it. Batches with a match question or a failed search SHALL come first, then those with agent jobs, then those with a field question, then the others waiting. When more batches wait than the read counts, or the read has not yet worked out whether a batch asks about a field, the workflow details SHALL say so and link to Batches.

Whether a batch has a field question, and how many, SHALL be what the batch's own page says at the same moment. An archived batch SHALL NOT be listed for one.

#### Scenario: A match choice waits in another batch

- **GIVEN** a `/7` batch, paused or not, whose only work is one lot's match question
- **WHEN** the operator is on the Batches page
- **THEN** the chip reads "Match waiting for you · 1" over that batch's stages, and the workflow details list the batch with "1 lot needs you to choose a match" and don't say that no active work is listed.

#### Scenario: A field question waits in another batch

- **GIVEN** a `/7` batch, paused or not, whose only work is one field Examine was unsure of
- **WHEN** the operator is on the Batches page
- **THEN** the chip and the workflow details show that batch's Examine waiting for the operator with one question, as the batch's own page does.

#### Scenario: The field question is answered

- **GIVEN** that batch, listed for its field question
- **WHEN** the operator answers it, or sets the value in Review
- **THEN** the header no longer lists the batch.

### Requirement: One unreadable batch never stops the header

When a batch's own retained records can't be read, because they are over a limit or no longer decode, the header's read SHALL leave out what it can't read of that batch, answer for every other batch, and log the batch. It SHALL NOT guess the batch's counts. Any other failure, such as a database error, SHALL fail the whole read.

The workflow details SHALL then say what is missing:

- A batch whose jobs or import can't be read, or the open batch when it can't be read: that work coverage is partial.
- An agent session that can't be read: that active-session coverage is partial.
- A batch only waiting for the operator or an agent: that more batches have work waiting than are listed, with the link to Batches.
- A batch still listed as at work or paused: the state of its listed jobs and how many are in it, with no step or question counts.

#### Scenario: Another batch can't be read

- **GIVEN** two batches that each ask about a field, one with a record that no longer decodes
- **WHEN** the operator opens the workflow details on the Batches page
- **THEN** the readable batch shows with its question, and the details say more batches have work waiting and link to Batches

#### Scenario: The open batch can't be read

- **GIVEN** the operator is in a batch whose records can't be read, while another batch works
- **WHEN** the masthead renders
- **THEN** the other batch's work is still listed, and nothing says that no agents are working in the open batch or shows counts from an earlier read

#### Scenario: The database fails

- **GIVEN** a query for one batch's records that times out
- **WHEN** the header is read
- **THEN** the whole read fails, and the header says its status is unavailable or stale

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

### Requirement: The Batches page marks a batch it can't read

A batch whose saved records can't be read SHALL stay on the Batches page, marked "Can't be read", with its title, last activity and link but no counts. It SHALL NOT keep the page from listing the others. A database error SHALL still fail the whole read.

#### Scenario: One unreadable batch

- **GIVEN** two batches, one with a stored record that no longer decodes
- **WHEN** the Batches page is opened
- **THEN** that batch says "Can't be read" and keeps its link, and the other shows its counts.

#### Scenario: The database fails

- **GIVEN** a database error while one batch is read
- **WHEN** the Batches page is opened
- **THEN** the page says its summaries could not be loaded, and marks no batch as unreadable.

### Requirement: Outside a batch the summary claims no idle state

Outside a batch, the masthead summary SHALL name only active and waiting work across batches, and SHALL NOT say there are no failures or no agents working, because other batches' settled failures aren't in its read.

#### Scenario: Outside a batch

- **GIVEN** the Batches page, with a failed step in one batch and nothing running
- **WHEN** the masthead summary renders
- **THEN** it doesn't claim no failures or "no agents working", and names only active or waiting work.
