# Capability delta

## MODIFIED Requirements

### Requirement: Agents page

The Agents page SHALL list every agent session in authorised scope, grouped by batch, as one row per session (see "Session rows"). Each row SHALL show its step, subject, latest status line, state and when that state started, and its title SHALL open that session's page. A summary SHALL show slots in use against the limit, the model in use, and how many sessions need attention. Filter chips SHALL be Needs attention, Working, Waiting for you, Queued, Done today and All, opening on Needs attention; counts are sessions, not attempts. Each batch group SHALL link to that batch's Processing.

#### Scenario: Waiting sessions do not count as running

- **GIVEN** three running sessions and two waiting for answers, with a limit of three
- **WHEN** the page opens
- **THEN** it shows 3 of 3 slots in use and 2 waiting for you, and the waiting sessions are labelled as holding no slot.

#### Scenario: Open a session's page

- **GIVEN** the Agents page lists the Research session for the ATmega328P lot
- **WHEN** the operator opens its row
- **THEN** that session's page opens inside its batch's Processing.

#### Scenario: Opens on what needs attention

- **GIVEN** batch Heyyy with one session whose latest attempt failed, one waiting for an answer and one whose failed attempt was followed by a successful one, and batch Spill with one session that can't resume, and another batch with nothing needing attention
- **WHEN** the Agents page opens
- **THEN** the Needs attention chip is selected and counts 3, Heyyy shows those two sessions, Spill shows its session, the recovered session is not listed, and the other batch collapses to one line saying nothing needs attention.

#### Scenario: Archived batches only under All

- **GIVEN** an archived batch with finished sessions
- **WHEN** the operator views any chip other than All
- **THEN** the archived batch is not listed, and under All it is.

#### Scenario: No session support yet

- **GIVEN** any profile the server accepts, with no session queued yet
- **WHEN** the page opens
- **THEN** it shows the session list's empty state. No notice says sessions are unavailable for this setup, and the list read carries no flag for it.
