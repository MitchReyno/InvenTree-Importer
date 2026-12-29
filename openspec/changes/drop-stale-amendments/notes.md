# Implementation notes

PR-A delivers the drop, its notices and the brief entry. The archive (PR-Z) remains.

## Changes to the plan

None.

## Decisions made during implementation

- **2026-12-29T18:23+11:00, task 1 (Mitch's decision, 2026-12-29):** drop a stale amendment, and tell each agent that may propose the next identity of the drop, the stale value and why. The alternative was to keep the hold and wake Research to replace the amendment.
- **2026-12-29T18:23+11:00, task 1:** the value is given in the brief, with the item pointing to it, so deleted evidence is withheld in one place at every read (DA-3).

## Unexpected challenges

- **2026-12-29T18:23+11:00, task 1:** the lead's waiting item made an idle lead show as waiting for value notices to settle. `noticesSettling` now counts only value notices.

## Review findings

- **Round 1 (`9aa9b7e95`), Introduced and fixed:** the brief followed an amendment only one output deep to deleted evidence; an observation that only left the lot was told as deleted evidence; a note replaced under both the amendment and Examine's identity started a search; a fixture, a pinned count and the design's account of a search in flight were wrong. Following outputs at any depth also fixes [#1526](https://github.com/MitchReyno/InvenTree-Importer/issues/1526) (Pre-existing).

## Open items

- [#1589](https://github.com/MitchReyno/InvenTree-Importer/issues/1589) (Low, Pre-existing): a lot's label and Match keys can still give a brief what was read from a deleted photo.
- [#1584](https://github.com/MitchReyno/InvenTree-Importer/issues/1584) (Medium, Pre-existing): an amendment that opened a match question instead of being merged can go stale, and the question then can't be answered until Check again.
