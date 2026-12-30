# Capability delta

## MODIFIED Requirements

### Requirement: Shared manual and automatic Part tags

Shared part tags SHALL support explicit manual tags and an independent Auto checkbox, allowing manual-only, automatic-only, both or neither. Manual tags SHALL remain attributable. With Auto on, Research SHALL consider tags for each new Part it researches in full mode, and suggest none when nothing is worth a tag. The Auto checkbox's help text SHALL say that a Part whose Research has finished gets suggestions only after Start fresh. Suggestions SHALL be reviewable, compared by name as InvenTree compares tags, and scoped to the shared Part rather than repeated for its lots. A suggestion SHALL NOT be applied until the operator accepts it. Turning Auto off SHALL stop suggestions being made and offered, and SHALL keep tags already accepted. Existing-Part reuse MUST NOT silently authorize replacement of its tags. Removing a manual or accepted tag SHALL NOT be undone by replaying older automatic output.

#### Scenario: Manual plus Auto

- **GIVEN** manual tags and Auto enabled
- **WHEN** processing proposes additional tags
- **THEN** Review distinguishes human tags from suggestions, deduplicates accepted values and applies only approved supported new-Part effects once per shared Part.

#### Scenario: Auto disabled or existing Part reused

- **GIVEN** Auto disabled or an existing inventory Part selected
- **WHEN** capture context is processed
- **THEN** no automatic tags are added while disabled and no existing-Part tag collection is changed; unsupported requested effects are explained rather than implied saved to inventory.

#### Scenario: Auto turned off after suggestions

- **GIVEN** a Part with the suggestions `audio`, which the operator accepted, and `germanium`, which they didn't
- **WHEN** they turn Auto off
- **THEN** the Part keeps `audio`, and `germanium` is no longer offered.

#### Scenario: Auto turned on after Research

- **GIVEN** a Part whose Research finished with Auto off
- **WHEN** the operator turns Auto on in Batch settings
- **THEN** its help text says finished Parts get suggestions only after Start fresh, and the Part has none until then.

#### Scenario: Migrate capture-only tags

- **GIVEN** existing human capture tags and exact quantities
- **WHEN** the new schema is read
- **THEN** tags map to manual intent with Auto off, old values and provenance remain readable and neither tags nor quantities become newly approved effects.
