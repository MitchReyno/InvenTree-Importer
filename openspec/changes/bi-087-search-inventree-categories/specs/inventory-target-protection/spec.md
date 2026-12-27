# Capability delta

## ADDED Requirements

### Requirement: Category list read

The transport SHALL accept a `list_categories` read with the bounds of the other catalogue list reads: a fixed path, `ordering=name`, an always-present `limit` of 1–100, an `offset` of at most 10,000 and an optional search of at most 100 characters without control characters. It SHALL take no other filter, so it covers the whole category tree.

#### Scenario: Searching the tree

- **GIVEN** a `list_categories` read with a limit of 50 and the search "diode"
- **WHEN** it is sent
- **THEN** the request is a `GET` of the fixed category path with exactly the limit, offset, ordering and search

#### Scenario: Another filter

- **GIVEN** a `list_categories` read without a limit, or carrying a control character in its search
- **WHEN** it is requested
- **THEN** it is refused before any request is sent
