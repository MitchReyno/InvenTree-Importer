# Implementation notes

Task 1 (PR-A) recorded InvenTree 1.5.0's behaviour for the write kinds `/5` adds, as fixtures on the local stack. Tasks 2–9 remain.

## Changes to the plan

- **2026-12-11T06:02+11:00, task 1 (PR-A):** A tags `PATCH` replaces the whole set, a read lists tags in the server's order, and a tag the server already holds in another case keeps the server's spelling. Confirming by an exact match would settle a planned `NOS` as `tags_conflict` on a server holding `nos`. D3 and the `apply-execution` delta now compare the read with the plan as a set, ignoring order and case, with a new scenario "Tag already held in another case".
- **2026-12-11T06:02+11:00, task 1 (PR-A):** A stock create stores every detail but tags, so D2 now says the create carries them. InvenTree accepts an unknown status and replies with 10, rounds a price to six decimal places and replies with it as a JSON number, refuses a currency it doesn't offer, and refuses over-long packaging and batch. D2 records each. The `capture-records` delta now refuses a unit price with more than six decimal places (`price_too_precise`), so the stored price equals the confirmed one. Task 2's validation and tests include it.
- **2026-12-11T06:02+11:00, task 1 (PR-A):** Each catalogue kind has its own uniqueness rule:
  - categories: exact name under one parent;
  - templates: any case, anywhere;
  - links: one per category and template pair;
  - manufacturers: exact name with the same email, whatever the company's roles.

  The plan assumed one rule, "name under the same parent", for every kind. D4 now has a table of the rules, refusal wordings and the read preparation uses for each. The `approval-preparation` delta now blocks any draft InvenTree would refuse as a duplicate, with a scenario for a template name in another case. The `inventory-target-protection` delta and task 5 add the reads the plan lacked: the template search read (the `name` filter misses a case-only clash) and the company list read by name. Review round 1 removed that read's `is_manufacturer` filter (see "Review rounds").
- **2026-12-11T06:02+11:00, task 1 (PR-A):** InvenTree refuses units on a checkbox template. D4 and the `capture-records` delta now say a checkbox template draft has no units, and task 3's tests include it.
- **2026-12-11T06:02+11:00, task 1 (PR-A):** Task 1.3's checks matched the plan: the CLI's conditions use status codes 10, 50, 55 and 75. D4 now gives the duplicate-name wordings, and D10 lists the recorded behaviours the fake must model.
- **2026-12-11T06:02+11:00, task 1 (PR-A):** The design's risks gain two open decisions for task 5, case-only twins and offered currencies, and the media download limit below.

## Unexpected challenges

- **2026-12-11T06:02+11:00, task 1:** Task 1 says to extend BI-042's recording script, but BI-042 committed none; its recordings came from throwaway scripts. This task did the same: a script outside the repository read the tokens from `tooling/inventree-dev`, wrote the fixtures and printed only statuses and timings. No script is committed.
- **2026-12-11T06:02+11:00, task 1:** The shared local stack was running for other work, so it was not reset to a fresh seed as task 1.1 says. Every record was named `bi043-recording-<run>`. A first full run (`6a1c7a`) was replaced by a second (`073aef`) that added the case-variant and location cases; both runs' records remain on the stack. The fixtures come from run `073aef`, and pin the PKs it got. The template search, prefix, rounded-price and unfiltered company-name reads were made after that run, against its records. Review round 1's clash fixtures (`manufacturer_create_clashes_with_supplier`, `company_list_by_name`) come from run `1566a1`, and round 2's `company_list_manufacturer_by_name_supplier_only` reads that run's supplier.
- **2026-12-11T06:02+11:00, task 1:** The local stack serves no media files. A download of an uploaded attachment with the writer token is redirected (302 to `/web`), and without a token is refused (401). The stack runs InvenTree's server without the proxy that serves `/media/`. Download facts couldn't be recorded, and no download fixture is committed. Attachment confirmation compares downloaded bytes, so task 8's qualification, and BI-042's, can't confirm an attachment on this stack as it stands. This is a limit of unbuilt qualification work, not a known issue. BI-042 PR-C, not yet merged, adds the local media proxy to BI-042's plan: `write-to-real-inventree` task 7 builds an authenticating media proxy in `tooling/inventree-dev` (BI-042 PR-F), and task 8 qualifies attachment confirmation through it (BI-042 PR-G).

## Decisions made during implementation

- **2026-12-11T06:02+11:00, task 1:** The facts `/5` relies on are pinned in a sibling test, `intake-server/tests/inventree-1.5.0-parity-recordings.test.ts`. The loader and schema reader moved from BI-042's test into `tests/support/inventree-recordings.ts`, which both tests import. BI-042's test still checks every single case in the folder for its source, leaks and schema operation.
- **2026-12-11T06:02+11:00, task 1:** The sibling test also checks every step of this change's sequences against the schema. It selects them by their source note, because one BI-042 sequence reads a settings path the simple path mapping doesn't cover.
- **2026-12-11T06:02+11:00, task 1:** No success status needed a deviation. Reply bodies are not validated against the schema, so reply deviations are only those noticed. The known ones are decimals returned as JSON numbers where the schema declares decimal strings: a stock `purchase_price`, and `part_detail.pricing_min` and `pricing_max` (`PartBrief`) in the manufacturer and supplier part lists. The tests pin all three.
- **2026-12-11T06:02+11:00, task 1:** Task 1 lists stock `PATCH`es of the details, but D2 sends them in the create. Both were recorded, so either choice rests on evidence.

## Open items

- Case-only twins and offered currencies: open decisions for task 5 (design "Risks and open decisions").
- Media downloads on the local stack: open here until BI-042 PR-C merges, which adds the local media proxy to BI-042's plan (`write-to-real-inventree` task 7, built in BI-042 PR-F; qualification through it in task 8, BI-042 PR-G). This change's task 8 waits for BI-042 PR-F.
- Deferred limits from the plan: automatic IPN numbering, cross-tool duplicates, the archive on the supplier until BI-005, and descriptions until BI-015.

## Review rounds

### Round 1 (PR-A, reviewed head `d8bc6811`), 2026-12-11T06:14+11:00

Findings and fixes:

- **1 (blocking): the manufacturer clash read was narrower than InvenTree's rule.** The read filtered on `is_manufacturer=true`, but `(name, email)` is unique across every company. Fix: new recordings `manufacturer_create_clashes_with_supplier` (a manufacturer refused by a supplier-only company of the same name, run `1566a1`) and `company_list_by_name` (unfiltered). D4's manufacturer row, the `inventory-target-protection` allowlist ("company list read by name without a role filter") and a new `approval-preparation` scenario, "Manufacturer name held by a supplier", now use the unfiltered read.
- **2 (blocking): notes claimed a single reply deviation, though bodies are never validated.** Fix: the decisions entry says bodies aren't validated and lists the known deviations, `purchase_price`, `part_detail.pricing_min` and `pricing_max`. The list test now pins the pricing fields as numbers. Task 1's TDD line no longer says responses are validated against the yaml.
- **3: a test title claimed a CLI check.** Renamed to "the server names status codes 10, 50, 55 and 75, …".
- **4: the category list note misdescribed its reply, and the test didn't pin direct children only.** Fix: the note now says two children; the test asserts the child's `subcategories` is 2 and the top level's (4) exceeds the list's `count` (2).
- **5: "exact" `name` filters were unproven.** Fix: prefix reads `category_list_for_parent_by_name_prefix`, `template_list_by_name_prefix` and `company_list_by_name_prefix` each return nothing, pinned by a new test. D4 now says `name` matches the whole name in the same case.
- **6: the media limit had no owner.** Fix: the design's risk and these notes say it is owned by `write-to-real-inventree` tasks 7 and 8 (an authenticating media proxy in `tooling/inventree-dev`, then qualification through it), a limit of unbuilt work rather than a known issue.
- **7:** task 1.1 and task 1's scope now describe the shared, unreseeded stack and the throwaway script.
- **8:** the tags test asserts item B is touched by no step before `patches[4]`; a fresh item holds no tags, per `sequence_stock_tag_writes`.
- **9:** `stock_read_rounded_price` reads the rounded price back, pinned in the price test.
- **10:** the index says PR-A is in progress.

The new reads were made after run `073aef`, against its records, except finding 1's, which created its own supplier.

Pre-review impact check (searches over `openspec/changes/import-parity-with-cli`, `docs/PLANNED_FUNCTIONALITY.md` and the two recordings tests):

- `manufacturer company list|company list|company name list|is_manufacturer`: design D4 row and D10 (updated, D10 already said "company list reads with D4's filters"); notes line on the added reads (updated); tasks map row 5 and 5.3.6 ("company name list reads", unchanged and still right); the allowlist spec (updated); the parity test's maker assertions (unchanged: they pin the create reply) and the new supplier test.
- `exact`: notes' kind list (manufacturer line updated); the case-only twins risk (still right); other matches are unrelated (tags, price, extract pages).
- `reported|media proxy|serves no media`: design risk and both notes entries, all updated.
- `deviation`: notes decisions entry (updated); task 1's TDD line (updated); task 1.2 (still right).
- `CLI's conditions|one child|freshly seeded`: the test title and fixture note (fixed); task 1 scope (updated); notes 1.3 entry and the proposal's status-code line (still right: the mapping is the CLI's, the labels the server's).
- Index: BI-043's status line (updated); no other line names PR-A's state.

### Round 2 (PR-A, reviewed head `a57d858c`), 2026-12-11T06:18+11:00

Findings and fixes:

- **1 (blocking): the media limit pointed at an unmerged plan.** The proxy text exists only on BI-042's unmerged PR-C branch. Fix: the design risk and both notes entries say its ownership is planned in BI-042 PR-C, not yet merged; the limit is listed in this change's open items until then; task 8's prerequisites (task map, PR-H row and task 8) and BI-043's index prerequisites add BI-042 PR-C.
- **2 (blocking): a test title claimed only an unfiltered read finds a supplier-only company.** Fix: `company_list_manufacturer_by_name_supplier_only` reads run `1566a1`'s supplier with `is_manufacturer=true` and returns nothing; the test asserts it.
- **3:** task 1's prerequisite now names "the fixture folder and recordings test".
- **4:** the run entry names run `1566a1` for the clash fixtures and lists the reads made after run `073aef`.
- **5:** `company_list_manufacturer_by_name*` were removed and re-read without a role filter as `company_list_by_name_same_case` and `company_list_by_name_other_case`; the test asserts their paths carry no role filter.

Pre-review impact check (same scope as round 1):

- `company_list_manufacturer_by_name`: only the parity test read the removed fixtures; it now reads the unfiltered ones. No plan text named them.
- `is_manufacturer|manufacturer company`: remaining matches are round 1's history, task 1's "manufacturer company create" and the capture draft kind, all still right.
- `tasks 7 and 8|BI-042 PR-C`: design risk, notes entries and open item (updated); round 1's entry 6 kept as history; task map, PR-H row, task 8 and the index (updated); PR-D's existing BI-042 PR-C prerequisite (unchanged).
- `script and fixture folder`: task 1's prerequisite only (updated).

### Round 3 (PR-A, reviewed head `fb4a0a12`), 2026-12-11T06:20+11:00

Findings and fixes:

- **1 (blocking): BI-042 PR-C was named as building the media proxy.** PR-C (BI-042 task 4) only adds the proxy to BI-042's plan; BI-042 task 7 builds it in PR-F, and task 8 qualifies through it in PR-G. Fix: task 8's prerequisites (task map, PR-H row, task 8) name BI-042 PR-E, PR-F and PR-G; the design risk, the notes entry and the open item say PR-C adds the proxy to BI-042's plan and PR-F builds it; the index does the same.
- **2: cross-item prerequisites in the index could be read as BI-043's own PRs.** Fix: they now read "BI-042 (`write-to-real-inventree`) PR-…", and BI-043's own PRs read "this change's PR-…".

Pre-review impact check: a search for `PR-C` over this change and the index. Updated: task map row 8, PR-H row, task 8, design risk, notes entry 24 and the open item, and the index's BI-043 prerequisites. Unchanged and still right: PR-D's prerequisite "BI-042 PR-C" (BI-042's fake, task 4), BI-043's own PR-C row, task 3's delivery line and the parallel-delivery line; rounds 1 and 2 kept as history.
