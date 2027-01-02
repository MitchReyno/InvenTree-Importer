## MODIFIED Requirements

### Requirement: Processing overview

Processing › Overview SHALL show:

- progress per step from retained step state, never a single percentage, as one bar with each agent step's name and count under its own segment, linking to its step page, beside how many agents work and Pause all;
- a table of lots with each step's state for that lot, linking to that step for the lot, in place of a separate list repeating the step states;
- every agent session for the batch, with its step, subject, state and latest status line;
- Needs you, ahead of the lots and the activity: everything Processing holds that the batch header counts as needing the operator, agent questions first (those marked as blocking approval, then the oldest), each with its step and the assumption in use, and other items with their kind in words; then, for each other tab, how many more wait there, linking to the first;
- an instruction field for the whole batch, one line tall while empty, which offers Save only once something is typed;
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
- **THEN** Needs you says nothing here needs the operator and "2 in Review", which opens the first, and does not say "No open questions" or that nothing needs them.

#### Scenario: Each step's state once

- **GIVEN** a batch of three lots at different stages
- **WHEN** Overview opens
- **THEN** the bar shows each step's count once, the lot table shows each lot's Research and Images state as state pills, and no other card repeats them.

#### Scenario: Truncated Needs you

- **GIVEN** more items need the operator than the attention read lists
- **WHEN** Overview's Needs you renders
- **THEN** it says not everything is listed here, rather than implying the list is complete. It shows no count, opens another tab as "Open Review", and does not say nothing here needs the operator.

#### Scenario: Items on two tabs

- **GIVEN** three open agent questions and two Review decisions, so the batch header says "5 need you"
- **WHEN** Overview opens
- **THEN** Needs you shows 3 and lists the questions, followed by "2 more in Review".

#### Scenario: Nothing to save

- **GIVEN** saved batch instructions
- **WHEN** Overview opens
- **THEN** the field shows them with no Save or Discard, and both appear once the operator changes the text.

#### Scenario: A question on its way

- **GIVEN** an Overview whose Needs you read holds no questions, whether or not it is being refreshed
- **WHEN** an agent's new question reaches the Processing read first
- **THEN** Needs you lists the question after the questions it already has and ahead of other items, and never says nothing here needs the operator while it does. The question takes its usual place once the Needs you read has it.

### Requirement: Activity in the app's words

Processing's recent activity SHALL lead each entry with the app's recorded event in plain words, naming what an agent found or recorded and never claiming that a proposal is settled, linked to what it concerns (its lot or record, or Capture for an observation made before any lot exists), such as "Research proposed S2CN1 for GE S2CN1 diodes", with the agent's status line as a muted "Agent: …" note.

#### Scenario: Proposal in recent activity

- **GIVEN** a Research session that proposed the MPN S2CN1 for the GE S2CN1 diode lot
- **WHEN** recent activity shows it
- **THEN** the entry reads "Research proposed S2CN1 for GE S2CN1 diodes" linking to the lot, with the agent's latest status line as a muted note in the agent's own words, and the app's text shows no internal ID.

#### Scenario: A disputed identity

- **GIVEN** a Research session that proposed an MPN which disagrees with the lot's identity, so the operator is asked to decide
- **WHEN** recent activity shows it
- **THEN** the entry says Research proposed that MPN, not that it was confirmed.

#### Scenario: Earlier work kept

- **GIVEN** an Images session that kept its crops unchanged after the lot's identity changed
- **WHEN** recent activity shows it
- **THEN** the entry says Images reused its earlier work, not that it chose images again.
