# Implementation notes

Task 1 (PR-A) recorded InvenTree 1.5.0's behaviour for the write kinds `/5` adds, as fixtures on the local stack. Tasks 2–9 remain.

## Changes to the plan

- **2026-12-11T06:02+11:00, task 1 (PR-A):** A tags `PATCH` replaces the whole set, a read lists tags in the server's order, and a tag the server already holds in another case keeps the server's spelling. Confirming by an exact match would settle a planned `NOS` as `tags_conflict` on a server holding `nos`. D3 and the `apply-execution` delta now compare the read with the plan as a set, ignoring order and case, with a new scenario "Tag already held in another case".
- **2026-12-11T06:02+11:00, task 1 (PR-A):** A stock create stores every detail but tags, so D2 now says the create carries them. InvenTree accepts an unknown status and replies with 10, rounds a price to six decimal places and replies with it as a JSON number, refuses a currency it doesn't offer, and refuses over-long packaging and batch. D2 records each. The `capture-records` delta now refuses a unit price with more than six decimal places (`price_too_precise`), so the stored price equals the confirmed one. Task 2's validation and tests include it.
- **2026-12-11T06:02+11:00, task 1 (PR-A):** Each catalogue kind has its own uniqueness rule:
  - categories: exact name under one parent;
  - templates: any case, anywhere;
  - links: one per category and template pair;
  - manufacturers: exact name with the same email.

  The plan assumed one rule, "name under the same parent", for every kind. D4 now has a table of the rules, refusal wordings and the read preparation uses for each. The `approval-preparation` delta now blocks any draft InvenTree would refuse as a duplicate, with a scenario for a template name in another case. The `inventory-target-protection` delta and task 5 add the reads the plan lacked: the template search read (the `name` filter misses a case-only clash) and the company list read by name.
- **2026-12-11T06:02+11:00, task 1 (PR-A):** InvenTree refuses units on a checkbox template. D4 and the `capture-records` delta now say a checkbox template draft has no units, and task 3's tests include it.
- **2026-12-11T06:02+11:00, task 1 (PR-A):** Task 1.3's checks matched the plan: the CLI's conditions use status codes 10, 50, 55 and 75. D4 now gives the duplicate-name wordings, and D10 lists the recorded behaviours the fake must model.
- **2026-12-11T06:02+11:00, task 1 (PR-A):** The design's risks gain two open decisions for task 5, case-only twins and offered currencies, and the media download limit below.

## Unexpected challenges

- **2026-12-11T06:02+11:00, task 1:** Task 1 says to extend BI-042's recording script, but BI-042 committed none; its recordings came from throwaway scripts. This task did the same: a script outside the repository read the tokens from `tooling/inventree-dev`, wrote the fixtures and printed only statuses and timings. No script is committed.
- **2026-12-11T06:02+11:00, task 1:** The shared local stack was running for other work, so it was not reset to a fresh seed as task 1.1 says. Every record was named `bi043-recording-<run>`. A first full run (`6a1c7a`) was replaced by a second (`073aef`) that added the case-variant and location cases; both runs' records remain on the stack. The fixtures come from run `073aef`, and pin the PKs it got. The template search case was read after that run, against its records.
- **2026-12-11T06:02+11:00, task 1:** The local stack serves no media files. A download of an uploaded attachment with the writer token is redirected (302 to `/web`), and without a token is refused (401). The stack runs InvenTree's server without the proxy that serves `/media/`. Download facts couldn't be recorded, and no download fixture is committed. Attachment confirmation compares downloaded bytes, so task 8's qualification, and BI-042's, can't confirm an attachment on this stack as it stands. Reported to Mitch, not filed.

## Decisions made during implementation

- **2026-12-11T06:02+11:00, task 1:** The facts `/5` relies on are pinned in a sibling test, `intake-server/tests/inventree-1.5.0-parity-recordings.test.ts`. The loader and schema reader moved from BI-042's test into `tests/support/inventree-recordings.ts`, which both tests import. BI-042's test still checks every single case in the folder for its source, leaks and schema operation.
- **2026-12-11T06:02+11:00, task 1:** The sibling test also checks every step of this change's sequences against the schema. It selects them by their source note, because one BI-042 sequence reads a settings path the simple path mapping doesn't cover.
- **2026-12-11T06:02+11:00, task 1:** No success status needed a deviation. The one reply deviation found is a stock `purchase_price` returned as a JSON number where the schema declares a decimal string. The test pins it.
- **2026-12-11T06:02+11:00, task 1:** Task 1 lists stock `PATCH`es of the details, but D2 sends them in the create. Both were recorded, so either choice rests on evidence.

## Open items

- Case-only twins and offered currencies: open decisions for task 5 (design "Risks and open decisions").
- Media downloads on the local stack: blocks qualifying attachment confirmation in task 8 until the stack serves media. Reported with this task.
- Deferred limits from the plan: automatic IPN numbering, cross-tool duplicates, the archive on the supplier until BI-005, and descriptions until BI-015.
