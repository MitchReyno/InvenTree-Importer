# Capability delta

## ADDED Requirements

### Requirement: Manufacturer and parameter template list reads

The transport SHALL accept a `list_manufacturer_companies` read and a `list_parameter_templates` read with the bounds of the other catalogue list reads: a fixed path, `ordering=name`, an always-present `limit` of 1–100, an `offset` of at most 10,000 and an optional search of at most 100 characters without ASCII control characters. The first SHALL always ask for manufacturers only, and the second for enabled templates that apply to Parts. Neither SHALL take any other filter.

#### Scenario: Searching manufacturers

- **GIVEN** a `list_manufacturer_companies` read with a limit of 50 and the search "nexp"
- **WHEN** it is sent
- **THEN** the request is a `GET` of the fixed company path with `is_manufacturer=true` and exactly the limit, offset, ordering and search

#### Scenario: Searching templates

- **GIVEN** a `list_parameter_templates` read with a limit of 50
- **WHEN** it is sent
- **THEN** the request is a `GET` of the fixed template path with `enabled=true`, `for_model=part.part` and exactly the limit, offset and ordering

#### Scenario: Malformed read

- **GIVEN** either read without a limit, or carrying an ASCII control character in its search
- **WHEN** it is requested
- **THEN** it is refused before any request is sent
