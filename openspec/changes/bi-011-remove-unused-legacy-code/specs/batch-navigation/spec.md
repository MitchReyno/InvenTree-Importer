## MODIFIED Requirements

### Requirement: Second tab row

Processing, Review and Changes SHALL each show their sub-views as a second row of tabs inside the header band, left-aligned with the batch title. Each main tab and sub-tab SHALL show one count at most: usually the thing to act on in its attention tone when there is one, otherwise the total or progress ("8", "7/12"). Capture and Overview SHALL show none; Processing, Review › Map and Changes › Added SHALL show none when they have nothing to act on; Review keeps the plain lots-to-check count; step sub-tabs show lots done of total ("7/12") or their questions; Lots and Records fall back to all lots or records; and Ready to add always shows lots ready. Step sub-tabs SHALL show their status as an icon (spinner while running, ✓ when done):

- **Processing:** Overview · Examine · Research · Images · Match.
- **Review:** Lots · Map · Records.
- **Changes:** Ready to add · Added.

Segmented controls SHALL be used only for different views of the same list (Workspace | Table, By type | Tree), never for separate screens.

#### Scenario: Hidden screen is noticed

- **GIVEN** Review with 3 record decisions pending
- **WHEN** the operator is on Review › Lots
- **THEN** the second row shows Records with a "3" warning count without opening it.

#### Scenario: One count per tab

- **GIVEN** Review has 8 lots to check and 3 record decisions
- **WHEN** the batch header renders
- **THEN** the Review tab shows one count, and no tab shows two badges or a phrase such as "8 to check"
