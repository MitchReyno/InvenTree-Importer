## REMOVED Requirements

### Requirement: Inventory step page

**Reason**: Only a batch whose Examine lead input is earlier than `/7`, or one with no lead under a configuration that does not seal `/7`, has an Inventory step. After BI-077 every configuration seals `/7` and this change removes `bench-intake-input/6`, so every batch shows Processing › Match, which "Processing › Match" specifies.

**Migration**: None. The development databases hold no `/6` batch after BI-077's wipe; an old `/processing/inventory` link falls under the batch's default step as any unknown step does.

### Requirement: Inventory session drawer

**Reason**: It is the session drawer of the Inventory step page, removed above. No `/7` pipeline queues an Inventory session.

**Migration**: None.

## MODIFIED Requirements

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

### Requirement: The brief on the session page

A session's page SHALL show the brief it started from as the first, collapsible item of its conversation, with the operator's corrections marked as theirs.

#### Scenario: See what Research started from

- **GIVEN** a `/7` Research session that started after a reading correction and an answered question
- **WHEN** the operator opens its page
- **THEN** the first item summarises Examine's findings, the operator's facts and the questions already asked, and expanding it shows the correction.
