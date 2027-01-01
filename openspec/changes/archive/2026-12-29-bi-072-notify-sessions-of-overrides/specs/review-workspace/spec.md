## ADDED Requirements

### Requirement: Review shows what sessions flagged

Review SHALL show each open flag on its lot, with the raising stage, its fields and its text. A problem SHALL offer Resolve, which needs a reason, and a suggestion SHALL offer Dismiss. Resolved, dismissed and withdrawn flags SHALL no longer be shown as open.

#### Scenario: Resolving a problem

- **GIVEN** an open problem flagged by Research on lot A
- **WHEN** the operator resolves it with the reason "reel of 500 is fine, extra goes to stock"
- **THEN** the problem is no longer open, and lot A's approval is no longer blocked by it

#### Scenario: Resolve without a reason

- **GIVEN** the same problem
- **WHEN** the operator tries to resolve it with an empty reason
- **THEN** Resolve stays unavailable

### Requirement: An open problem needs the operator

Needs you SHALL list each open problem on a live lot that is neither excluded nor approved, with the problem's text and its lot, and following it SHALL open the lot at the problem. It SHALL NOT list a suggestion. When more items wait than the list holds, every kind of item SHALL keep a share of it, and no lot's second problem SHALL come before another lot's first.

#### Scenario: A problem is all that waits

- **GIVEN** a batch where nothing waits on the operator but one flagged problem
- **WHEN** the batch header shows
- **THEN** it says "1 need you", and following the item opens that lot at the problem

#### Scenario: The problem no longer waits

- **GIVEN** that problem
- **WHEN** it is resolved or withdrawn, or its lot is excluded, approved or retired
- **THEN** Needs you no longer lists it

#### Scenario: Many problems

- **GIVEN** 40 lots with 8 open problems each, two failed attempts and a run that needs recovery
- **WHEN** Needs you lists the first 200 items
- **THEN** both attempts, the run and a problem from every lot are among them

## MODIFIED Requirements

### Requirement: Problems route to their owner

Each problem SHALL carry fix actions that go to the screen owning the fix:

- an inline answer for the lot's open question;
- Resolve on the lot, for a problem an agent flagged;
- a value edit on the lot itself;
- a record decision in Review › Records;
- a reading in Processing › Examine;
- a crop in Processing › Images.

#### Scenario: Part not chosen

- **GIVEN** a lot blocked by “Part not chosen”
- **WHEN** the operator chooses “Answer here”
- **THEN** the answer is queued to the asking session and the problem updates when the answer is accepted.
