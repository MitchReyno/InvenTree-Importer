## MODIFIED Requirements

### Requirement: Parameter fills create or update

A gaps fill for a key parameter SHALL create the value when the Part has no row for its template, expecting no row, and SHALL update the row when one exists with an empty value, expecting it empty. Both SHALL be gaps fill effects, admitted by `owned-fake-effects/3` and later and by every `inventree-effects/` capability, and each SHALL re-read its precondition just before the send.

#### Scenario: Value row appears before the send

- **GIVEN** a planned create of MCU-0012's missing tolerance parameter
- **WHEN** someone adds that parameter before the effect runs
- **THEN** the executor's re-read finds the row, refuses the effect as a conflict and records it, and creates nothing.
