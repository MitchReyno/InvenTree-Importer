# Capability delta

## MODIFIED Requirements

### Requirement: Examine stage and parallel successors

For `native-agent/2` work under the earlier session profiles, the stage order SHALL be a batch-level Examine lead session (see processing-lot-forming), then per-lot Research and Images in parallel, then per-lot Inventory. For each lot, Examine SHALL propose the markings with citations to its observations, an identity with ranked candidates, and an optional quantity estimate with its basis. Inventory SHALL wait for the lot's current Research and Images proposals.

A batch SHALL follow its Examine lead's sealed input version, or the configuration when it has no lead, at every queueing entry point, including Start and replacement. For work whose effective pipeline version is `bench-intake-input/7` (`shared-vm-agent/4` and `synthetic-session/1`), the stage order SHALL be the Examine lead session, then the app's Match step for each lot (see processing-match), then per-lot Research and Images in the modes Match sets; a lot with Examine evidence and no strong key runs identify-mode Research before Match's key search, and an operator-added lot without one goes to an app question. No Inventory agent session SHALL be queued. Examine SHALL publish the same findings, with the markings verbatim, as one `examine-identity/1` proposal per lot.

#### Scenario: No Inventory session

- **GIVEN** a lot whose Research and Images outputs are current in a batch whose lead input is `/7`
- **WHEN** processing continues
- **THEN** no Inventory session is queued, and the lot's target comes from its Match decision.

#### Scenario: Legacy batch display

- **GIVEN** a request that names a `reading` or `identifying` job, stage or step
- **WHEN** it reaches the API or the Processing route
- **THEN** the API refuses the stage name, and Processing shows no Reading or Identifying step. Only the Examine pipeline exists.

### Requirement: Non-blocking questions with assumptions

An agent question SHALL name the field or fields it affects and, for each of its steps, the assumption the agent is using. After asking, the agent SHALL keep working. An app-owned Match question SHALL hold the affected lot’s Research and Images until the operator decides. Other lots MAY continue.

- A session question SHALL ask one thing. It has one step, or up to four related steps that are answered together. Each step SHALL have one answer kind: a choice among 2–6 options the agent offers, a number that is a lot's quantity, or text.
- Proposals that rely on an open question SHALL show that dependency and be labelled provisional until the question is answered.
- An agent MAY enter waiting-for-input only when no useful work remains without an answer, and SHALL say so in its status line.
- Every open question in a batch SHALL appear in one Needs you list, ordered by the time it was asked, showing its answer kind or step count and the agent's assumptions.

#### Scenario: Unclear quantity

- **GIVEN** the Examine lead session cannot tell whether a reel holds 10 or 12 parts
- **WHEN** it asks a one-step number question assuming an estimated 10
- **THEN** the question appears in Needs you as a number question assuming 10, Examine continues on its assumption, and the quantity proposal shows as provisional on 10. For a `/7` lot, Research SHALL wait until Match permits it.

#### Scenario: Related steps in one question

- **GIVEN** the lead session is unsure whether two packets are one Part, how many are left in one, and where it goes
- **WHEN** it asks one question with three steps: a choice, a number and a choice, each with its assumption
- **THEN** one question is stored with the three steps and their assumptions, and Needs you shows one row, "3 steps", with the three assumptions.

#### Scenario: Agent asks without an assumption

- **GIVEN** a question submitted without affected fields, or with a step that has no assumption
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error, so the agent cannot block silently.

#### Scenario: Malformed steps

- **GIVEN** a question with five steps, a choice step with one option, or a number step about no live lot
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error naming the affected field or step, and no question is stored.
