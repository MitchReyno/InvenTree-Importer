# Capability delta

## MODIFIED Requirements

### Requirement: Stage tool sets

For sessions whose input is `/7`, the intake tool server SHALL add these tools to the common set, which is the list in "Session tool boundary":

- Every stage: flag.
- Examine: read_batch with full readings, inspect_region, match_logo and read_guide, and match_advice and read_match_question for a lead sealed with `native-session-stage-tools/2`.
- Research: read_lot, read_vocabulary, match_logo and read_guide, and read_tags when its input was sealed with Auto tags on.
- Images: read_lot, inspect_region, preview_images, propose_images and read_guide.

This requirement does not change the guest built-in and web tools a shared VM profile adds outside the intake tool server.

#### Scenario: Images has no vocabulary

- **GIVEN** an Images session of `shared-vm-agent/4`
- **WHEN** admission compares its intake tool list
- **THEN** the list holds the common tools plus flag, read_lot, read_guide, inspect_region, preview_images and propose_images, and nothing else.

#### Scenario: Examine lead sealed with the second profile

- **GIVEN** a `/7` Examine lead sealed with `native-session-stage-tools/2`
- **WHEN** admission compares its intake tool list
- **THEN** the list holds the common tools plus flag, read_batch, inspect_region, match_logo, read_guide, match_advice and read_match_question

## ADDED Requirements

### Requirement: Second stage tool profile

New `/7` session inputs SHALL seal `native-session-stage-tools/2`, and the claim of a `/7` session SHALL accept a sealed `native-session-stage-tools/1` or `/2`. A session sealed with `/1` SHALL keep its tools and SHALL NOT receive `match_question` inbox items. Guidance for match advice SHALL be carried in the tool description and the items, so the sealed instructions and their digest are unchanged.

#### Scenario: Two leads across the upgrade

- **GIVEN** two `/7` batches, one whose Examine lead was sealed with `/1` before the upgrade and one sealed with `/2` after it
- **WHEN** both leads are claimed and a match question opens in each batch
- **THEN** both claims succeed, only the `/2` lead is offered match_advice and told of its question, and the `/1` batch's question is answered only by the operator

#### Scenario: Start fresh after the upgrade

- **GIVEN** a `/7` Examine lead sealed with `/1`
- **WHEN** the operator starts it fresh
- **THEN** the new lead seals `/2` and is offered match_advice
