# Capability delta

## MODIFIED Requirements

### Requirement: AI mark at agent touchpoints

The AI sparkle (`AiMark`, `ai` on `ai-weak`) SHALL mark the places where the operator meets an agent: the activity chip, the Agents page and Agent settings, session drawer headers, live agent lists (Proposed lots, Agent sessions) and every free-text Ask, Tell or Instructions box. Per-field Ask buttons don't carry it. It SHALL NOT mark proposed values, source chips, pills, counts or table rows. An option an agent suggests on a match question SHALL carry an "Examine suggests" band with the sparkle, and its border, fill and band MAY use `ai` tints; no other control SHALL use `ai` for its border or fill. It SHALL centre on its label and be hidden from assistive technology, since the label names the agent. Pills SHALL NOT use a sparkle glyph; New uses ＋.

#### Scenario: Marked once per touchpoint

- **GIVEN** Review › Map with the Tell Examine box, and a Part record screen with per-field Ask buttons
- **WHEN** they render
- **THEN** the Tell Examine box carries the mark, and none of the Part's values, source chips or per-field Ask buttons do

#### Scenario: The suggested option

- **GIVEN** a match question where Examine suggests Add as new stock of RES-0144
- **WHEN** it renders, unselected and then selected
- **THEN** the option carries the "Examine suggests" band with the sparkle and an `ai`-tinted border and fill; selected, it takes the accent border like every option
