# Implementation notes

PR-A delivers the drop, its notices and the brief entry. The archive (PR-Z) remains.

## Changes to the plan

None.

## Decisions made during implementation

- **2026-12-29T18:23+11:00, task 1 (Mitch's decision, 2026-12-29):** drop a stale amendment, and tell each agent that may propose the next identity of the drop, the stale value and why. The alternative was to keep the hold and wake Research to replace the amendment.
- **2026-12-29T18:23+11:00, task 1:** the value is given in the brief, with the item pointing to it, so deleted evidence is withheld in one place at every read (DA-3).

## Unexpected challenges

- **2026-12-29T18:23+11:00, task 1:** the lead's waiting item made an idle lead show as waiting for value notices to settle. `noticesSettling` now counts only value notices.

## Open items

- [#1584](https://github.com/MitchReyno/InvenTree-Importer/issues/1584) (Medium, Pre-existing): an amendment that opened a match question instead of being merged can go stale, and the question then can't be answered until Check again.
