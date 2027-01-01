# Capability delta

## ADDED Requirements

### Requirement: Research suggests Part tags when Auto is on

A Research session whose input was sealed with the batch's Auto tags on SHALL be offered `read_tags`, a `propose` that takes `tags` on `research/1`, and an instruction to suggest tags for a new Part. No other session SHALL be offered the tool, the field or any text about tags.

`read_tags` SHALL search the configured InvenTree's tags by name, or with no search give the first 100 by name, with InvenTree's total. It SHALL share the other catalogue lookups' limits, write nothing to InvenTree or the batch, and say when InvenTree couldn't be searched, never that it has no such tag.

The server SHALL refuse a `read_tags` call, and an output with `tags`, unless the session's sealed input asks for tags and Auto is still on. It SHALL refuse `tags` outside full mode.

An output SHALL hold at most 8 tags. Each SHALL be 1 to 100 characters, with no comma, control character or space at either end, and SHALL give its confidence and sources. Two that InvenTree would take as one tag SHALL be refused. A tag's sources SHALL be checked, linked and able to make the output stale like those of Research's other values.

On publishing, the server SHALL record for each tag whether the session's own searches showed that InvenTree has it, showed that it doesn't, or didn't settle it.

#### Scenario: An existing tag and a new one

- **GIVEN** Auto on, InvenTree with the tags `audio` and `NOS`, and a Research session in full mode that called `read_tags` with no search
- **WHEN** it publishes `research/1` with the tags `audio` and `germanium`, each citing a delivered note
- **THEN** the output is stored, `audio` is recorded as one InvenTree has and `germanium` as one it doesn't, and the output's links name the note.

#### Scenario: Auto off

- **GIVEN** a Research session of a batch with Auto off
- **WHEN** it lists its tools and reads its opening
- **THEN** there is no `read_tags`, `propose` has no `tags` field, and nothing mentions tags
- **WHEN** it publishes `research/1` with `tags` anyway
- **THEN** the output is refused, naming the field, and nothing is stored.

#### Scenario: Auto turned off while Research runs

- **GIVEN** a session offered `read_tags`, and the operator then turning Auto off
- **WHEN** it publishes an output with `tags`
- **THEN** the output is refused with an instruction to publish without them, and the same output without `tags` is accepted.

#### Scenario: InvenTree can't be searched

- **GIVEN** Auto on and InvenTree unreachable
- **WHEN** the session calls `read_tags` and then publishes the tag `audio`
- **THEN** the answer says InvenTree wasn't searched, and the tag is stored as not settled.

#### Scenario: One tag in two spellings

- **WHEN** a session publishes the tags `NOS` and `nos`
- **THEN** the output is refused, naming the second.

#### Scenario: Filling an existing Part's gaps

- **GIVEN** Auto on and a lot in gaps mode
- **WHEN** its Research session publishes `tags`
- **THEN** the output is refused.

## MODIFIED Requirements

### Requirement: Stage tool sets

For sessions whose input is `/7`, the intake tool server SHALL add these tools to the common set, which is the list in "Session tool boundary":

- Every stage: flag.
- Examine: read_batch with full readings, inspect_region, match_logo and read_guide.
- Research: read_lot, read_vocabulary, match_logo and read_guide, and read_tags when its input was sealed with Auto tags on.
- Images: read_lot, inspect_region, preview_images, propose_images and read_guide.

This requirement does not change the guest built-in and web tools a shared VM profile adds outside the intake tool server.

#### Scenario: Images has no vocabulary

- **GIVEN** an Images session of `shared-vm-agent/4`
- **WHEN** admission compares its intake tool list
- **THEN** the list holds the common tools plus flag, read_lot, read_guide, inspect_region, preview_images and propose_images, and nothing else.
