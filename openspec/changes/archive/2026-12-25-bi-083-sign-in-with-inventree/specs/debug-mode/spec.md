## MODIFIED Requirements

### Requirement: Dev mode popover

In development-key mode, the masthead's Dev mode pill SHALL be a button that opens a labelled dialog popover. It holds a one-line build summary, the debug mode switch, a short readiness summary, Check setup again, Reload app data, Copy debug info and a link to Settings › Developer. Readiness SHALL load only when the popover opens. In InvenTree sign-in mode the masthead SHALL NOT show the pill, and the same switch and tools stay in Settings › Developer.

#### Scenario: Popover contents

- **GIVEN** the masthead in development-key mode
- **WHEN** the operator activates the Dev mode pill
- **THEN** the popover shows the build summary, the debug mode switch, the readiness summary, the three tools and the Developer link, and the readiness read starts only now

#### Scenario: Readiness unavailable

- **GIVEN** the readiness read fails
- **WHEN** the popover opens
- **THEN** it says local setup checks are unavailable, and the switch and other tools still work

#### Scenario: Signed in with InvenTree

- **GIVEN** the app runs in InvenTree sign-in mode and the owner is signed in
- **WHEN** the masthead renders
- **THEN** it shows no Dev mode pill, and Settings › Developer has the debug mode switch and the three tools
