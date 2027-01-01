## MODIFIED Requirements

### Requirement: One Examine lead session per batch

When a batch has ready evidence that no observation covers, and no evidence has become ready for a quiet period, the system SHALL queue one Examine lead session for the batch. The default quiet period is 20 seconds. At most one lead session per batch SHALL be active or queued. It SHALL NOT start for an archived batch, or, under a provider profile, when no agent default is saved; a synthetic session needs no saved default. A finished lead session SHALL be resumed, not replaced, when new work arrives for it.

#### Scenario: Photos finish preparing

- **GIVEN** a batch with six ready photos and no lots
- **WHEN** the quiet period passes after the last preview is ready
- **THEN** exactly one Examine lead session is queued for the batch, and Processing and Capture show it.

#### Scenario: More photos arrive during the quiet period

- **GIVEN** a pending quiet period
- **WHEN** another photo becomes ready
- **THEN** the quiet period restarts, and no second lead session is queued.

#### Scenario: Synthetic lead without a saved default

- **GIVEN** the `synthetic-session/1` profile, no saved Agent settings and a batch with ready photos and no lots
- **WHEN** the quiet period passes
- **THEN** one Examine lead session is queued for the batch.
