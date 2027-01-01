## MODIFIED Requirements

### Requirement: Parameter fills create or update

A gaps fill for a key parameter SHALL create the value when the Part has no row for its template, expecting no row, and SHALL update the row when one exists with an empty value, expecting it empty. Both SHALL be gaps fill effects, admitted by `owned-fake-effects/3` and later and by every `inventree-effects/` capability, and each SHALL re-read its precondition just before the send.

#### Scenario: Value row appears before the send

- **GIVEN** a planned create of MCU-0012's missing tolerance parameter
- **WHEN** someone adds that parameter before the effect runs
- **THEN** the executor's re-read finds the row, refuses the effect as a conflict and records it, and creates nothing.

## ADDED Requirements

### Requirement: Attachments within the server's upload limit

Under `bench-effects-plan/4`, preparation SHALL block any stock attachment, Part attachment, Part image, datasheet or new supplier's logo larger than 10 MiB with `attachment_exceeds_server_limit` naming the file, because InvenTree 1.5.0 refuses larger uploads.

#### Scenario: Photo over the limit

- **GIVEN** a lot with a confirmed 12 MiB stock photo and a `/4` deployment
- **WHEN** the lot is prepared
- **THEN** preparation is blocked with `attachment_exceeds_server_limit` naming the photo, and nothing is planned for the lot.

