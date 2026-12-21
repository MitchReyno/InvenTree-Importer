## MODIFIED Requirements

### Requirement: Examine shows each lot's fields

Processing › Examine SHALL list, for each lot, the values of its current identity and its current facts, each with its confidence level and sources summary, and a field Examine could not determine with its reason. Each value SHALL show its outcome as values do in Review, with the question or hold line under its row. A record with an open question SHALL be labelled "Question open". A stale identity or facts record SHALL be shown as stale.

#### Scenario: A lot's fields

- **GIVEN** a lot whose identity has a High candidate from two label photos, a quantity of 500 at Medium from one photo, and a date code Examine could not determine
- **WHEN** the operator opens the lot in Processing › Examine
- **THEN** the candidate shows High with two sources, the quantity shows 500 at Medium with one source as unconfirmed, and the date code shows "Could not determine" with Examine's reason and a question line under it.

#### Scenario: A held MPN

- **GIVEN** a lot whose MPN is Low while Low values hold
- **WHEN** the operator opens the lot in Processing › Examine
- **THEN** the MPN row has a line reading "Holds Research and Images" with Examine's prompt and an Answer button that shows the question in place.
