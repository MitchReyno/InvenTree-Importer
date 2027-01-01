# Implementation notes

Task 1 (PR-A) recorded InvenTree 1.5.0's behaviour for the write kinds `/5` adds, as fixtures on the local stack. Tasks 2 and 3 added stock details and catalogue drafts to Capture and Review. Task 4 models `/5` in the owned fake. Tasks 5–9 remain.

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

- **2026-12-11T05:59+11:00, task 2 (PR-B):** D2 said batch defaults go "through `batch-defaults.ts`". That module holds the app-level values copied into a new batch, not a batch's defaults for its lots, so the stock defaults are `capture_selection` rows with no subject, as the quantity and location defaults are. The batch default set gains a currency, which the spec's "Price without currency" scenario names. Design D2 and its state table rows were updated.

- **2026-12-11T05:59+11:00, task 2 (PR-B):** D2 said Confirm keeps "the proposal's source in the selection's provenance". A stored source would need the server to re-derive and check each claimed proposal value, as confirmed fills do, for every stock detail. Instead a value's source is derived at read time, as it already is for Part fields (`RecordOrigin`: the step whose current proposal it still matches), so a confirmed date code reads as Examine's while Examine still says it. Design D2 was updated. Task 7's provenance basis derives sources the same way, or adds stored attribution then.

## Unexpected challenges

- **2026-12-11T06:02+11:00, task 1:** Task 1 says to extend BI-042's recording script, but BI-042 committed none; its recordings came from throwaway scripts. This task did the same: a script outside the repository read the tokens from `tooling/inventree-dev`, wrote the fixtures and printed only statuses and timings. No script is committed.
- **2026-12-11T06:02+11:00, task 1:** The shared local stack was running for other work, so it was not reset to a fresh seed as task 1.1 says. Every record was named `bi043-recording-<run>`. A first full run (`6a1c7a`) was replaced by a second (`073aef`) that added the case-variant and location cases; both runs' records remain on the stack. The fixtures come from run `073aef`, and pin the PKs it got. The template search, prefix, rounded-price and unfiltered company-name reads were made after that run, against its records. Review round 1's clash fixtures (`manufacturer_create_clashes_with_supplier`, `company_list_by_name`) come from run `1566a1`, and round 2's `company_list_manufacturer_by_name_supplier_only` reads that run's supplier.
- **2026-12-11T06:02+11:00, task 1:** The local stack serves no media files. A download of an uploaded attachment with the writer token is redirected (302 to `/web`), and without a token is refused (401). The stack runs InvenTree's server without the proxy that serves `/media/`. Download facts couldn't be recorded, and no download fixture is committed. Attachment confirmation compares downloaded bytes, so task 8's qualification, and BI-042's, can't confirm an attachment on this stack as it stands. This is a limit of unbuilt qualification work, not a known issue. BI-042 PR-C, not yet merged, adds the local media proxy to BI-042's plan: `bi-042-write-to-real-inventree` task 7 builds an authenticating media proxy in `tooling/inventree-dev` (BI-042 PR-F), and task 8 qualifies attachment confirmation through it (BI-042 PR-G).
- **2026-12-11T06:29+11:00, task 2 (PR-B):** the records projection tests' base Capture snapshots left out the required `notes`, and two set an incomplete `settings_intent`. The stock record reads both, so those fixtures now carry `notes: []` and a complete settings record rather than the projection guarding against snapshots the server can't produce.
- **2026-12-11T06:29+11:00, task 2 (PR-B):** the repository validates every edit against the contract before applying it, so a stock default sent as `inherit` is refused as `invalid_contract` (the defaults schema has no such mode), not with the server's `default_cannot_inherit` code that quantity and location defaults use.

## Decisions made during implementation

- **2026-12-11T06:02+11:00, task 1:** The facts `/5` relies on are pinned in a sibling test, `intake-server/tests/inventory/inventree-1.5.0-parity-recordings.test.ts`. The loader and schema reader moved from BI-042's test into `tests/support/inventree-recordings.ts`, which both tests import. BI-042's test still checks every single case in the folder for its source, leaks and schema operation.

- **2026-12-11T06:02+11:00, task 1:** The sibling test also checks every step of this change's sequences against the schema. It selects them by their source note, because one BI-042 sequence reads a settings path the simple path mapping doesn't cover.

- **2026-12-11T06:02+11:00, task 1:** No success status needed a deviation. Reply bodies are not validated against the schema, so reply deviations are only those noticed. The known ones are decimals returned as JSON numbers where the schema declares decimal strings: a stock `purchase_price`, and `part_detail.pricing_min` and `pricing_max` (`PartBrief`) in the manufacturer and supplier part lists. The tests pin all three.

- **2026-12-11T06:02+11:00, task 1:** Task 1 lists stock `PATCH`es of the details, but D2 sends them in the create. Both were recorded, so either choice rests on evidence.

- **2026-12-11T06:29+11:00, task 2 (PR-B):** the stock record's proposals live in a sibling module, `contracts/src/records-stock.ts`, beside `records-proposed.ts`, which already holds the Part and lot proposals; the shared stock rules (tag normalisation, packaging fit, condition table, CLI note rendering, effective values) are in `contracts/src/capture-stock.ts` so the server, the records read and the frontend use one copy.

- **2026-12-11T06:29+11:00, task 2 (PR-B):** the snapshot carries stock details as a top-level `stock` (defaults and per-lot entries), omitted while the batch has none, rather than as fields on each lot and on `defaults`. Processing inputs embed the lot and defaults objects, so this keeps their bytes, and every existing snapshot's, unchanged.

- **2026-12-11T06:29+11:00, task 2 (PR-B):** a lot edit that names only `stock` does not mark the lot operator-edited, so the Examine lead session may still regroup it. Stock details don't form lots; any other lot field still marks it. **Reversed in review round 1 (2026-12-11T07:28+11:00):** the lead could then move the lot's observations away from the details just set, so a stock-only edit now marks the lot edited, and the brief's `lot_edit` entry follows (design D2 "Lead session").

- **2026-12-11T06:29+11:00, task 2 (PR-B):** migration `0071_stock_details.sql` widens `capture_selection_field_check` and adds `capture_selection_stock_subject_check`: the currency is batch-wide only, and condition, notes, price and the approximate mark belong to a lot only.

- **2026-12-11T06:29+11:00, task 2 (PR-B):** `RecordProposedValue` gains the stock fields, step `context` (the lot's or batch's own context, so `proposal_id` is now optional), `steps` for a value combining sources (the stock note) and `original` for a mapped condition. `RecordConfirmChange` gains a lot edit with `stock` and an optional quantity.

- **2026-12-11T06:29+11:00, task 2 (PR-B):** a stock item's Confirm all is offered only while at least one stock detail is proposed, and then also sets Examine's quantity estimate. A stock item with only an estimate keeps its single Confirm. Since review round 1 (2026-12-11T07:28+11:00) the approximate mark's own Confirm also sets the estimate, so the mark is never confirmed without the count it describes; before, only Confirm all did.

- **2026-12-11T06:29+11:00, task 2 (PR-B):** tags already effective (own or default) are not proposed. Examine's `unknown` seal is left off the packaging. Each proposed tag first confirmed as the lot's own tags plus that tag; since review round 1 (2026-12-11T07:28+11:00) it confirms as `add_tags`, which the server adds to the lot's tags as they stand when it applies (refused past 32 with `tags_too_many`), and once the lot's own tags are set, cleared or unknown every proposed tag is a suggestion, so Confirm all can't re-add a tag the operator removed.

- **2026-12-11T06:29+11:00, task 2 (PR-B):** in Review's editor an emptied field goes back to `inherit` (the batch default, or none). In Batch settings an emptied default is `unset`. `stock_defaults` was first sent only once the batch had a saved default or one was typed; that flag went stale after its own save (review round 1, B4), so since 2026-12-11T07:28+11:00 every settings save sends all four defaults, and the server writes only those that changed. A default set to `clear` or `unknown` through a `defaults` edit is rewritten as `unset` by the next settings save; both mean no default.

- **2026-12-11T06:39+11:00, task 2 (PR-B):** the stock migration is `0071`: `0069` went to the designated InvenTree migration (#608), and BI-042 PR-C, still open, holds `0070`. Commit `aecc31dc`'s message still says `0069`, from before the rebase; the migration is `0071_stock_details.sql`. History is not rewritten for it.

- **2026-12-11T06:45+11:00, task 2 (PR-B):** after rebasing onto task 1's merge, task 2 also refuses a unit price finer than six decimal places (`price_too_precise`), as task 1's capture-records delta added. The price amount has its own contract scalar allowing finer decimals, so the refusal is named rather than reported as a malformed edit; the server, Review's editor and the sequence test check it.

- **2026-12-11T07:28+11:00, task 2 (PR-B), review round 1:** a unit price is stored without trailing fractional zeros (`1.50` as `1.5`, `2.0` as `2`), and zero is a valid price: the CLI parses any number as `unit_price` (`stockfile.py` `_as_number`) and sends it as `purchase_price`, and a free part has one. The contract amount takes trailing zeros; the server and Review's editor canonicalise them.

- **2026-12-11T07:28+11:00, task 2 (PR-B), review round 1:** stock records carry `stock_details_unapplied` until a deployment adds stock with its details, and Review's stock editor then says they are not applied by this deployment yet. The projection takes `stockDetails`; nothing passes it before `/5`, and task 5's scope now says the records reader passes it once the capability applies them.

- **2026-12-11T07:28+11:00, task 2 (PR-B), review round 1:** the stock note also takes the batch's notes, after the lot's, as the `review-records` delta says ("the lot's and batch's context tags and notes").

## Open items

- Case-only twins: open decision for task 10 (design "Risks and open decisions").
- Media downloads on the local stack: open here until BI-042 PR-C merges, which adds the local media proxy to BI-042's plan (`bi-042-write-to-real-inventree` task 7, built in BI-042 PR-F; qualification through it in task 8, BI-042 PR-G). This change's task 8 waits for BI-042 PR-F.
- Deferred limits from the plan: automatic IPN numbering, cross-tool duplicates, no import archive until BI-005, and descriptions until BI-015.
- **2026-12-11T06:29+11:00, task 2 (PR-B):** stock notes count against the 240 KiB snapshot cap like capture notes, so long notes on many lots can make an edit refuse with `capture_capacity`. Not new behaviour, but more text now lands in the snapshot.
- **2026-12-11T06:29+11:00, task 2 (PR-B):** task 7's provenance basis needs the derived attribution recorded above, or stored attribution added then.

## Review rounds

### Round 1 (PR-A, reviewed head `d8bc6811`), 2026-12-11T06:14+11:00

Findings and fixes:

- **1 (blocking): the manufacturer clash read was narrower than InvenTree's rule.** The read filtered on `is_manufacturer=true`, but `(name, email)` is unique across every company. Fix: new recordings `manufacturer_create_clashes_with_supplier` (a manufacturer refused by a supplier-only company of the same name, run `1566a1`) and `company_list_by_name` (unfiltered). D4's manufacturer row, the `inventory-target-protection` allowlist ("company list read by name without a role filter") and a new `approval-preparation` scenario, "Manufacturer name held by a supplier", now use the unfiltered read.
- **2 (blocking): notes claimed a single reply deviation, though bodies are never validated.** Fix: the decisions entry says bodies aren't validated and lists the known deviations, `purchase_price`, `part_detail.pricing_min` and `pricing_max`. The list test now pins the pricing fields as numbers. Task 1's TDD line no longer says responses are validated against the yaml.
- **3: a test title claimed a CLI check.** Renamed to "the server names status codes 10, 50, 55 and 75, …".
- **4: the category list note misdescribed its reply, and the test didn't pin direct children only.** Fix: the note now says two children; the test asserts the child's `subcategories` is 2 and the top level's (4) exceeds the list's `count` (2).
- **5: "exact" `name` filters were unproven.** Fix: prefix reads `category_list_for_parent_by_name_prefix`, `template_list_by_name_prefix` and `company_list_by_name_prefix` each return nothing, pinned by a new test. D4 now says `name` matches the whole name in the same case.
- **6: the media limit had no owner.** Fix: the design's risk and these notes say it is owned by `bi-042-write-to-real-inventree` tasks 7 and 8 (an authenticating media proxy in `tooling/inventree-dev`, then qualification through it), a limit of unbuilt work rather than a known issue.
- **7:** task 1.1 and task 1's scope now describe the shared, unreseeded stack and the throwaway script.
- **8:** the tags test asserts item B is touched by no step before `patches[4]`; a fresh item holds no tags, per `sequence_stock_tag_writes`.
- **9:** `stock_read_rounded_price` reads the rounded price back, pinned in the price test.
- **10:** the index says PR-A is in progress.

The new reads were made after run `073aef`, against its records, except finding 1's, which created its own supplier.

Pre-review impact check (searches over `openspec/changes/bi-043-import-parity-with-cli`, `docs/PLANNED_FUNCTIONALITY.md` and the two recordings tests):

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
- **2: cross-item prerequisites in the index could be read as BI-043's own PRs.** Fix: they now read "BI-042 (`bi-042-write-to-real-inventree`) PR-…", and BI-043's own PRs read "this change's PR-…".

Pre-review impact check: a search for `PR-C` over this change and the index. Updated: task map row 8, PR-H row, task 8, design risk, notes entry 24 and the open item, and the index's BI-043 prerequisites. Unchanged and still right: PR-D's prerequisite "BI-042 PR-C" (BI-042's fake, task 4), BI-043's own PR-C row, task 3's delivery line and the parallel-delivery line; rounds 1 and 2 kept as history.

### Round 1 (PR-B, reviewed head `aecc31dc`), 2026-12-11T07:28+11:00

**Class rule (B1, B2).** A write made from an earlier read must either be refused or change only what it names, so state written between its read and its write is kept or carried over. B1 broke it in the client (the stock editor diffed its draft against the current saved values, not the ones it started from) and B2 broke it in the server (split and merge wrote new lots without the source lots' stock details). The seeded sequence test in `intake-server/src/capture/capture-stock-details.integration.test.ts` now checks the rule directly. Its events are lot edits, `defaults` edits, Batch settings saves with complete defaults (edits and clears), batch and lot notes, Review Confirm and Confirm all (projected from the current snapshot with Examine outputs), stock editor drafts sent later (stale, or reloaded and resent with only their own fields), split, merge and stale revisions. After every step it compares the server's stock details with a model, which states its expected stored forms and refusals in its own tables, not through the contract functions the server uses. Seeds 20261211, 7, 424242, 1 and 99 pass. The editor's half of the rule is covered by frontend interleaving tests, since the editor is client code.

Findings and fixes:

- **B1 (blocking): the stock editor reverted newer values.** `StockDetailsEditor` now keeps the fields the operator changed, each with the saved value it started from (`StockEdits` in `frontend/src/records/stock-details.ts`), shows the current saved value in every other field, and sends only the changed fields. Tests: typing notes, then a Confirm of the batch on the same card, then Save sends only the notes; a refused save, then "Load current values, keep this draft", resends only the draft's own field.
- **B2 (blocking): split and merge dropped stock details.** `carriedStock` copies the lot's own selections to each child and, on a merge, keeps each detail the lots agree on, else `unknown`, as merge does for context; through a new `setStock` on the operator command scope. A stock-only lot edit now marks the lot edited (design D2 "Lead session"), and the brief's `lot_edit` entry follows from it, consistently.
- **B3 (blocking): Confirm all re-added removed tags.** Once the lot's own tags are set, cleared or unknown, every proposed tag is a suggestion. A tag's Confirm is `add_tags`, added to the lot's tags as they stand when it applies.
- **B4 (blocking): Batch settings couldn't clear stock defaults after their first save.** The stale `saved` flag is gone: every settings save sends all four defaults, and the server writes only those that changed. Test: set a default, acknowledge it, clear it, and the next save sends it unset.
- **B5 (blocking): clearing a default currency a price relies on was refused without a reason.** The client checks it with `stockCurrencyRefusal` and names the lot (`currencyProblem`), and the server and contract now skip retired lots. `REJECTION_MESSAGES` maps `nsn_invalid`, `packaging_too_long`, `price_too_precise`, `price_currency_required` and `tags_too_many`.
- **B6 (blocking): stock details read as applied.** Stock records carry `stock_details_unapplied` until a deployment applies them, and the editor says "Not applied by this deployment yet". Task 5's scope now says the records reader passes `stockDetails` once the capability applies them.
- **B7 (blocking): prices with trailing zeros were refused.** The contract amount takes them, and the server and editor store them canonical (`canonicalAmount`). Zero is a valid price, as in the CLI (decisions above).
- **B8 (blocking): plan text and claims contradicted the code.** Design D2 now says packaging is refused, not truncated. The stock note now takes the batch's notes, as the spec says. The approximate mark's own Confirm now also sets the estimate, so the notes' claim holds. The `0069` in `aecc31dc`'s message is corrected in the decisions above.
- **Minors:**
  - the component test's condition is a reachable suggestion, and its Confirm all count is 3;
  - tag Confirms and Confirm all stay within 32 tags, and the editor and Batch settings refuse more than 32 tags or a tag over 100 characters;
  - a settings value the contract refuses with no field of its own to explain it shows a reason (`unsavableSettings`);
  - the orphaned doc comment is gone, and `CaptureStockDefaults` says an omitted default is unchanged in a `defaults` edit and unset in Batch settings;
  - the editor's save is the named `saveStock`;
  - the brief entry is decided with B2;
  - `stockCurrencyRefusal` skips retired lots;
  - an inherited default batch equal to the date code, or inherited default tags Examine also read, are credited to the operator;
  - a control character in a date code has its own message.

RED: the new contract tests failed against `aecc31dc`'s contracts (9 of 13 in the two files), the new PG tests against its server files (5 of 8), the new editor tests against its editor (5 of 9), and the new settings tests against its settings (3 of 44), each for its finding's reason.

Pre-review impact check:

- **Readers of the changed state.** Stock `capture_selection` rows are read by `readStockDetails` (snapshot, `add_tags`, currency check) and the records projection; idempotent retries replay the retained outcome rather than re-reading tags, and a restore is the existing `history_changed` boundary. `capture_lot.operator_edited` and `changed_revision`, now also set by stock-only edits, are read by the lead's write conflict check (`evidence-observations.ts`, which now reports `operator_edited` for such a lot), the brief's `lot_edit` entries, `history-entries.ts` and the synthetic lead; each is the intended effect. `stock_details_unapplied` is read only by `RecordDetail`; the records snapshot projection stores records whole.
- **Siblings, by search.**
  - `markLotEdited(`: `repository.ts` lines 803, 832, 845 (the stock exemption, removed) and 1550; `operator-commands.ts` 101; `evidence-observations.ts` 1006, 1033, 1137, 1423 and 1541. Every other operator lot change already marked it.
  - `insert(captureLots)`: `add_lot` (a new lot has nothing to carry), the operator command scope's `addLot` (split and merge, now carrying) and the lead's agent lot in `evidence-observations.ts` (it can't take observations from an edited lot, and every lot with stock details is now edited).
  - `stockCurrencyRefusal`: contract, server `requireStockCurrency` and client `currencyProblem`; all pass retired lots.
  - `priceFits|canonicalAmount`: contract, server `stored`, client `stockChange`; all canonicalise.
  - `settingsChange(`: the three `BatchSettingsPanel` call sites, all given the batch, and the new unit test.
  - `batch_settings` in tests: `App.feature.test.tsx` pinned the exact settings command and now expects the four unset defaults; the server PG tests send commands without `stock_defaults`, which stay valid and leave the defaults alone.
  - `estimating` and confirms built as `[...ownTags, tag]`: none left.
- **Moved steps.** The stock-only `markLotEdited` now runs before the stock writes, as for every other lot edit. `add_tags` reads the lot's tags inside the locked transaction, just before its write. The projection looks up the estimate before building the stock view.
- **Set and cleared across turns.** The editor's edits are set by input, cleared by a successful save or once the saved values catch up, and dropped on unmount; inputs are disabled while a save is in flight, so no edit lands between the send and its reset.

### Review round 2 (2026-12-11T08:26+11:00)

**Class rule, now enforced by the server (N1).** No accepted write changes a stock field away from a value its writer didn't see. Round 1 kept the rule in each client (B1 in the editor). N1 found it broken again in the same class: an editor read, then a Confirm, a Batch-settings save or "Keep my edits" over a newer revision, then a Save that overwrote the newer value. Patching each client would leave the next path open, so the design changed (D2 "Edits from an earlier read", both state-table rows, and the `capture-records` and `review-records` deltas):

- every stock field an edit sends carries its `base`. Without one the edit is refused (`stock_base_missing`);
- in the locked transaction, `planLotStockEdit` and `planStockDefaultsEdit` (contracts, shared by server and tests) refuse the whole edit with `stock_field_changed` (409, `fields` on the error) when a field would change but no longer holds its base;
- `add_tags` merges only while tags were only added since its base.

Refinement of the brief's "any field differs": a sent field already holding the value sent writes nothing, whatever its base. Refusing it would block a save whose result is already in place, and it can't overwrite anything.

Findings and fixes:

- **N1 (blocking): an edit from an earlier read overwrote a field saved since.** Fixed by the server rule above and by these clients:
  - **Stock editor.** `StockEdits` now holds each stock field's base, taken at its first edit. `stockConflicts` lists fields saved otherwise since; `StockFieldChanged` shows "Changed since you started editing: now X." with Keep mine (`keepStockEdit`, base moves on) and Take the new value (`takeSavedStock`). Save waits while any conflict stands. `settledStockEdits` drops an edit the saved value caught up with.
  - **Confirms.** They send the proposal state they were shown against (`withBase`).
  - **Batch settings.** They send all four defaults with `stockBase`, the defaults as the fields last took them. The lane adds it as it sends (`withStockBase`), so a save acknowledged in between moves it on. The queued payload stays base-free, so equality with the saved payload is by values. A `stock_field_changed` refusal reads the batch and shows each changed default; keep or take resends at the same revision (`SaveQueue.resend`), so a save from another client still meets the 412.
  - **`Batch.edit`.** It treats a stock refusal as definite, clearing the edit's key, instead of "Save not confirmed".
- **N2 (blocking): Batch settings' stock defaults didn't say they aren't applied.** `StockDefaults` shows "Not applied by this deployment yet" while the build constant `STOCK_DETAILS_APPLIED` (contracts) is false. The records projection's `stockDetails` default now uses the same constant. It isn't a snapshot field, because the snapshot keeps its bytes unchanged while optional fields are absent. Task 5's Records bullet replaces the constant with the capability.
- **Minor: Confirm all dropped tags past 32.** No tag is dropped now: a tag past the 32 a lot holds is blocked by name ("The proposed tags before this one fill the 32 a stock item holds; confirm the ones you want first."). A server refusal was not possible here, since a 34-tag `add_tags` fails the contract.
- **Minor: split carried the approximate mark.** `carriedStock` skips it, as the children's counts are typed.

RED:

| Tests                      | Failed on 2161acd8                                                  | Reason                                                                                       |
| -------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Contract tests             | the new edit-planner file didn't import; 6 of 12 in `records-stock` | missing base, truncation                                                                     |
| PG `capture-stock-details` | 5 of 11                                                             | three conflict scenarios accepted, split carried the mark, sequence sent edits without bases |
| Editor                     | 6 of 12                                                             |                                                                                              |
| Settings stock tests       | 5 of 5                                                              |                                                                                              |
| Queue `resend`             | not run before the method was added                                 |                                                                                              |

Sequence tests:

- **PG sequence.** It now sends stale edits, Confirms and settings with older bases. Its model refuses by field, as the server should.
- **Frontend sequence (new).** `frontend/src/records/stock-details.sequence.test.ts` drives the real editor model (`editStock`, `settledStockEdits`, `stockConflicts`, `keepStockEdit`, `takeSavedStock`, `stockChange`) against a simulated server. Other clients' saves, Confirms with current or older bases, Batch-settings saves and no-op saves land between the editor's read and its Save. The server uses the contracts planners, citing `applyLotStockEdit`, `applyStockDefaults` and `stockDetailsFrom`, and validates its edits and snapshots against the contract schemas.
  - Invariant: an accepted Save changes a field only from the value the operator saw, when they started editing it or kept their own over a changed one.
  - Each seed (20261211, 7, 424242, 1, 99, 31337; 400 steps) records accepted saves after other writes, refusals by field, tags at 32 and unchanged saves writing no rows.
  - Mutation check: making `editStock` take the current value as its base fails four of six seeds.

Pre-review impact check:

- **Readers of the changed state.** Stored shape is unchanged; only edits carry `base`.
  - `planLotStockEdit` and `planStockDefaultsEdit` are read by `applyLotStockEdit` (lot edit, `repository.ts` 862), `applyStockDefaults` (`defaults` edit 936, `batch_settings` 1109) and the frontend sequence test.
  - `retainLotStock` (split and merge, 1532) and `carriedStock` (`operator-commands.ts` 162) write without bases, as they create lots.
  - Idempotent retries replay the retained outcome.
- **Siblings, by search.**
  - `grep stock_defaults|CaptureLotStockEdit|CaptureStockDefaultsEdit|add_tags` over contracts, frontend, intake-server and backend: `capture.ts` (`defaults` edit, now with base), `capture-intent.ts` (`batch_settings`, with base), `records.ts` 225 (the Confirm change, fed by `withBase`), `records-stock.ts`, `settings-model.ts`, `stock-details.ts` (both), `repository.ts` and the tests. All now send or check bases.
  - `confirmAllOf(|proposedValue(`: `records-stock.ts` 516 and 519, both with `own`; the `records-proposed.ts` hits are a different function.
  - `kind: 'lot'` stock sends: `StockDetailsEditor.tsx` 112 only. The lead session sends no stock edits.
  - `settingsChange(`: `BatchSettingsPanel` 148, 240 and 307 and the model test. All queue base-free payloads; the lane's `send` adds the base.
  - `IntakeRequestError(`: the new optional `fields` argument leaves every existing caller valid.
- **Moved steps.** Stock reads moved into `applyLotStockEdit` and `applyStockDefaults`, inside the locked transaction just before their writes. The settings base is added at dispatch, after any acknowledgement.
- **Set and cleared across turns.**
  - Editor bases: set at a field's first edit; moved by Keep mine; cleared by Take, a successful save, catching up, or returning to the base text.
  - `stockBase`: set at mount, on a clean follow (`reset`), on Discard and on each acknowledgement; moved by Keep or Take.
  - An uncertain retry resends with the base as it then stands. Round 3 corrected this: Keep and Take could move it while the request was unconfirmed, so they are now disabled then.

### Review round 3 (2026-12-11T08:56+11:00)

Round 3 confirmed the base rule on every stock writer, and that a field already holding the value sent may skip its base check.

Findings and fixes:

- **X1 (blocking): a merged lot's `unknown` stock detail looked inherited and couldn't be resolved.** The editor showed it as empty text under "From the batch: X", and treated emptying it as no edit, because it compared text.
  - The editor now compares selections, not text (`holds`, used by `editStock` and `settledStockEdits`), so an emptied `unknown` or cleared field sends `inherit`.
  - The batch placeholder shows only where the field would save as inherited (`stockFieldModes`). The currency hint is hidden while the price is undecided.
  - Each `unknown` field shows `StockFieldUndecided`: "The merged lots disagreed on this…", with "Use the batch default: X" or "Leave it unset". A cleared field with a default shows the same.
  - The stock record lists each `unknown` detail as `UNDECIDED` instead of omitting it (`stockFields` in `records-stock.ts`).
  - Tests: an editor test with unknown tags and a batch default (no placeholder, the undecided note, then `inherit` with base `unknown`); an editor test for emptying an unknown packaging; a record test.
  - The frontend sequence test now saves `unknown` values too.
- **X2 (blocking): Batch settings flagged defaults the operator never touched.**
  - `stockDefaultConflicts` now counts only fields the operator changed from their `stockBase`.
  - `followedStockDefaults` moves each untouched default, field and base, to the value saved since. "Keep my edits" and a `stock_field_changed` refusal both follow, then queue against the fresh read (`queueSettings`); the refusal then resends.
  - The test that kept an untouched unset currency over AUD now asserts the silent follow (and a second follow after a refusal). Two new tests cover a real conflict, where the operator typed NZD: Keep mine and Take.
- **Minor: Keep and Take could move a base under an unconfirmed request.** They are disabled while the settings save is in flight or unconfirmed, and in the editor while it saves. The round 2 note is corrected.
- **Minor: frontend sequence test.**
  - The docstring says the simulated server leaves out the `expected_revision` check, and why.
  - The Confirm check is now "tags after ⊆ tags before ∪ tags added".
- **Minor: PG sequence test.** Steps default to 300 (`STOCK_SEQUENCE_STEPS`), and `tags_too_many` refusals are counted. With the default seed, each of `afterOthers`, `refusedByField`, `fullTags` and `tooMany` must be reached more than once; seed 20261211 gave 3, 10, 6 and 6.
- **Open item:** default tags plus a lot's own can exceed 32. It is recorded for task 5 in `tasks.md` and the open items, with the `unknown` question.

RED: both new editor tests failed against `e8828ae1`'s editor and model. The two settings conflict tests failed until the fresh read was used for checking (the first attempt sent the draft). The record test needs the new `UNDECIDED`.

Pre-review impact check:

- **Readers of the changed state.** No stored shape changed.
  - The editor's edit and settle rules (`holds`) are read by `editStock`, `settledStockEdits` and, through them, `useStockEdits`.
  - `stockBase` gains a writer, `followDefaults`, called only in `keepEdits` and `refusedSettings`, after `accept`.
- **Siblings, by search.**
  - `grep -E "stockDefaultConflicts\(|followedStockDefaults\(|<StockFieldChanged|settledStockEdits\(|editStock\(|stockFieldModes\(|queueSettings\(|fromBatch\("` over `frontend/src`: `settings-model.ts` 218; `StockDefaults.tsx` 44; `BatchSettingsPanel.tsx` 336, 424, 434, 468 and 724; `StockDetailsEditor.tsx` 63, 83, 121, 144, 179, 189 and 197. Each uses the new rule.
  - `effectiveLotStock(`: `records-stock.ts` 241 (tag candidates: an unknown lot has no effective tags, as before), `records-stock.ts` 438 (now marks unknown) and `capture-stock.ts` 383 (currency refusal: an unknown price resolves none and needs no currency).
- **Moved steps.** `keepEdits` now follows defaults and queues against the read before `rebase`, so a draft with an unresolved conflict is invalid and isn't sent.
- **Set and cleared across turns.** A follow can land only after a read the operator triggered or a refusal. A field touched in the meantime counts as changed and isn't moved.

### Review round 4 (2026-12-11T09:16+11:00)

Round 4 found the change clean against the bar at `5cc46d2c`, with two leftovers, both fixed in `2ebd9667`:

- An undecided field's choice (`StockFieldUndecided`) stayed enabled while the editor saved, so a click during the round trip was lost when the save reset the edits. It is now disabled with the editor's other controls, with a test that holds a save in flight.
- The two task-5 open items (default and lot tags past 32; an unknown detail adding nothing at preparation) were in this file and tasks.md but not in design.md's "Risks and open decisions". Both are there now.

Impact check: `<StockFieldUndecided` appears only in `StockDetailsEditor.tsx`, which passes the editor's `off`.

### Demo follow-up (2026-12-11T10:14+11:00)

The demo showed conditions by their keys ("unopened") in the saved values table, the condition proposal and a changed-since notice, where the editor shows labels. Fixed: `STOCK_CONDITION_LABELS` in contracts now gives the label wherever a condition is shown, and the editor's options use it too. Stored and sent values stay keys. Examine's condition is matched to the saved one by the key its Confirm sends, since unmapped text such as "Needs attention" can read like a label.

Impact check:

- **Readers of the changed value.** `proposed('condition')` compared the shown value with the saved key; it now compares the Confirm's key. No other code compares a condition's display text: `grep -rn "condition" contracts/src/records-*.ts frontend/src/records frontend/src/components/review/records` shows the candidate (`records-stock.ts` 197), the saved field (497), `stockSelectionText` and the editor's options.
- **Siblings.** Batch settings has no condition default, so its conflict text never shows one. The record's `status` field already showed InvenTree's status label.

## PR-C: catalogue drafts in Capture and Review (2026-12-11T11:47+11:00)

### Decisions

- **Draft tables.** Migration `0074_catalogue_drafts.sql` holds an identity per draft (batch, draft ID, kind) and immutable versions stamped with the batch revision that wrote them, protected by the same `reject_authority_change` triggers as `capture_reference_draft`. A draft is retired by a version with `retired`; an ID is never reused. The state table in `design.md` has a row for each table and for Part spec draft references.
- **Capture-side spec.** A Part's capture spec (`CapturePartSpec`) names a draft by `{draft_id, kind}` for its category, a parameter's template and link, and its manufacturer. The plan-side `InventoryPartSpec` is unchanged: `mappedPartSpec` gives null for a spec naming drafts, and the review model blocks such a Part with `catalogue_draft_unplanned` until task 5 plans creates. Match keys use a draft manufacturer's name without a PK.
- **Capability.** `CapabilityKind` gains `catalogue_create`, which no deployment admits yet. `catalogueDraftsDeployed` reaches the records read as `catalogueCreation`. With it off, each draft record says `catalogue_unapplied`, and the unsupported texts say "This deployment can’t create <kind>: that needs the fifth effects version, which isn’t provisioned yet." With it on, a Part's proposals become `draft_offers`, and a proposed manufacturer gets `can_create`.
- **Edits from an earlier read (PR-B lesson 1).** A draft update sends `set` and `base` per field (`catalogueDraftUpdate`, used by the editor); the server refuses with `catalogue_draft_changed` and the fields. A retire sends the version it read. Record edits that choose or leave a draft (`set_category`, `set_parameter`, `set_mpn`) send `base`, refused with `record_field_changed`. Bases compare with sorted keys, since jsonb reorders them. Since review round 1 the editor follows PR-B's stock editor: each typed field keeps the saved value it began from, fields left alone show the value saved now, and "Keep mine" or "Take the new value" settles one field without touching the others.
- **One save to draft and choose.** A `create` may carry `then`, a record edit applied in the same revision, so a refused choice writes no draft.
- **Honest values (PR-B lesson 3).** Every new refusal code has a `REJECTION_MESSAGES` entry. Non-stock 422 record refusals are now definite refusals in `Batch.tsx` (`isDefiniteRefusal`, renamed from `isStockRefusal`): before, they fell into "Save not confirmed". Draft labels read "<name> (new)", and a link "<template> in <category> (new link)".
- **BI-022.** The "Unsupported record changes are honest" text is unchanged since #245, so no rebase was needed.

### Departures

- **Draft creation is built but hidden (review round 1).** The `review-records` delta's behaviour stands: a deployment that doesn't admit `catalogue_create` offers no "create as draft". No deployment admits it until `/5` is provisioned, PR-H (task 8); task 5 (PR-E) adds the `/5` manifests and keeps `/5` unprovisioned outside tests. So this PR's offers, and the drafts they make, are reachable only in tests and through a local switch: `INTAKE_TEST_CATALOGUE_CREATION=owned_test` admits them, and the server accepts it only when `INTAKE_TARGET_PROFILE=fake` selects the owned test fake. Any other value, or the switch with a configured target, refuses to start (`unsupported_catalogue_creation_switch`), and nothing sets it by default: `pnpm dev` forwards it only when the operator sets it, and refuses it with any inventory but the mock (added with the demo, in the launcher commit after round 2). A deployed build targets a configured InvenTree, so it can't reach it. `src/config.test.ts` covers each case. Capture has no create UI: it lists and chooses drafts Review made.
- **TDD order.** The contract, PG and frontend tests were written beside the implementation, not strictly first. Each was confirmed by mutation instead: in contracts, removing the cycle, checkbox, base or stale check fails exactly the intended test; in PG, the retire, base, stale and cycle mutations each fail their test (base and stale also the sequence test); in the frontend, making `rebaseDraft` keep every field fails the editor sequence test at step 28 of seed 20261211.
- **Validation corpus.** `contracts/tests/contract/local/validation-schemas.test.ts` found no accepted `BatchRecord`: its sample repeats the same `steps` choice under `uniqueItems`, and the new fields pushed the deletion that used to rescue it past the first 60 mutation paths. The sampler, now in `contracts/tests/support/schema-corpus.ts`, gives each later item of a unique array the next branch.
- **Migration check removed.** A check that a link has only version 1 was wrong, since a version is the batch revision; links are kept fixed by the update path refusing them.

### Sequence tests

- **PG** (`capture-catalogue-drafts.test.ts`, seed 3, 300 steps, `DRAFT_SEQUENCE_SEED` and `DRAFT_SEQUENCE_STEPS`): three editors, each with its own read, open and later save drafts while others create, rename, change units, reparent, toggle checkbox, retire, choose and unchoose drafts with a base, Confirm, split and merge. After every step: the snapshot validates; the draft set and Part specs pass the contract checks on a fresh read; a retired draft never returns and versions never go back; a stale update is refused with exactly the changed fields, and an accepted one changes only the fields sent; a refused write changes nothing; an accepted choice saw the current field; Parts name only active drafts. Seeds 1–7 pass.
- **Frontend** (`records/catalogue-drafts.test.ts`, `DRAFT_EDITOR_SEED`, 600 steps): two editors drive the editor's own model (`editDraft`, `settledDraftEdits`, `keepDraftEdit`, `takeSavedDraft`, `draftEditChange`), typing text with spaces and commas, keeping, taking and saving against a simulated server that applies `planCatalogueDraftUpdate` and `checkCatalogueDrafts` as `intake-server/src/capture/catalogue-drafts.ts` does. After every step: a field left alone shows the value saved now; a field just typed shows exactly what was typed; a save is refused locally while a conflict stands; a save the model allows is never refused; an accepted save changes only fields that editor typed; Take shows the saved value and Keep clears the conflict.

### Pre-review impact check (sibling searches)

- `grep -rn "validatePartSpec(" intake-server/src`: `capture/repository.ts` 496 (passes the batch's drafts), `review/model.ts` 514 (passes `catalogue_drafts`), `execution/effects/effects-preconditions.service.ts` 61 (plan spec, no drafts by construction).
- `grep -rn "'InventoryPartSpec'"`: `execution/effects/effects-plan.ts` 368, on the plan spec; `applyRecordEdit` now validates `CapturePartSpec`.
- `capture_reference_draft` users: `capture/grants.ts`, `capture/schema.ts`, `capture/settings-intent.ts`. The new tables follow the same grants; settings intent doesn't touch catalogue drafts.
- `useDraft(` callers (7): `SourcingEditor` and `ParameterEditor` send the read value as `base` when a draft is involved; `PartEditor` `CategoryField` sends the category the move started from; `PartDescriptionField`, `PartDecision`, `ParameterFillEditor` and `CompanyEditor` edit no draft field and are unchanged. `CatalogueDraftEditor` is the new caller.
- `isStockRefusal`: `Batch.tsx` 370 only, now `isDefiniteRefusal`.
- Field access on spec references (`grep -rnE "(spec\.category|\.template|manufacturer\??\.company|category_mapping)\.(pk|observation_id)\b"`): the server's execution and preparation uses (`effects-plan.ts`, `effects-body.service.ts`, `effects-preconditions.service.ts`, `review/runs.service.ts`, `review/prepare-selection.service.ts`, `review/preparation/preparation-tree.ts`, `review/manual.service.ts`) read plan specs, which hold no drafts. The contract and frontend matches narrow the union first (`records-projection.ts`, `records-proposed.ts`, `catalogue-assessment.ts`, `part-spec.ts`, `TemplateEditor.tsx`, `ParameterEditor.tsx`, `catalogue-drafts.ts`).
- Split, merge and retirement: Part specs move with the Part choice, so split and merge keep draft references (PG test 5 and the sequence test). Retiring a draft that a Part or another draft names is refused. Undo of media removal doesn't touch Part choices.

### Open items

- Record operations that name no draft (`set_name`, `set_parameter` on observed templates and links, `set_sku`, ParameterMatrix's "Use <value>" on an observed link) still send no base, and `useRecordSave`'s "Load current values, keep this draft" resends a dirty draft without one: #630, a merged-code defect of the same class as PR-B's B1. Since fixed in PR 1347: every record edit sends its base. Edits that choose or leave a draft send one (round 1).
- Draft offers and draft creation stay hidden until a deployment admits `catalogue_create`, which `/5` provisioning (PR-H, task 8) does; until then only tests and the owned-fake switch reach them (see Departures).
- Template twins are found with JavaScript's `toUpperCase`. Where the database's `UPPER` maps a letter differently (full case mappings such as `ß`), a twin may be missed or found where InvenTree wouldn't; InvenTree's refusal at create time stays the last check. Task 5's preparation reads decide whether that needs more (design D4 "Within a batch").

### Review round 1 (PR-C, reviewed head `6e817c5f`), 2026-12-11T12:35+11:00

Fixed in a new commit on `6e817c5f`.

1. **Offers ignored the batch's drafts** (blocking once drafts can be created). Taking a proposal now uses the batch's active draft with the same InvenTree key (`catalogueDraftTwin`, built from `catalogueDraftKey`), drafting only what is missing, and the offer reads "Use <name> (new)…". `CategoryField` and `NewParameter` list draft categories, draft templates and link drafts, as `SourcingEditor` lists draft companies. Component tests: `DraftOffers.test.tsx`; reuse confirmed by mutation (skipping the twin fails three tests).
2. **Choices couldn't take a comma or space.** The editor keeps typed text and parses it on Save; name, units and choices are trimmed, and each refusal names its field ("Enter a name.", "Units can be at most 25 characters.", "Each choice must be different: a is listed twice."). Typing tests cover name, units, choices and parent. Writing them found two more defects, fixed before commit: an edit dropped when its text trimmed to the saved value, so a space typed after a word vanished; and typing back to the value an edit began from, after someone else saved another, dropped the edit and showed theirs. An edit now settles only when the saved text equals the typed text exactly.
3. **Manufacturer draft twin of a supplier draft.** `checkCatalogueDrafts` takes the batch's supplier company draft names; a manufacturer draft with one's exact name is refused `company_draft_name_taken`, and a settings save adding a supplier draft with a manufacturer draft's name is refused the same way (`refuseManufacturerTwins`). PG test covers both orders and a rename; contract test covers the check.
4. **Take discarded other edits.** The editor now uses PR-B's per-field model (see Decisions). The frontend sequence test drives the real model, including Take and Keep.
5. **Hidden draft creation.** Recorded under Departures, with the test-only switch. The state table no longer says Capture creates drafts, and task 3's outcome says the offers stay hidden until PR-H.

Minor findings, all fixed:

- Leaving a draft needs a base, as choosing one does (`set_category`, `set_parameter`, `set_mpn`), and `remove_parameter` takes the parameter it removes as its base, required when it names a draft. Contract tests cover each.
- ParameterMatrix's "Use <value>" sends the parameter it read when it names a draft, and targets a draft template by draft ID. The wider no-base problem was #630, since fixed in PR 1347.
- `map_template` from a template's record leaves out each Part in a draft category, shown checked and disabled with why.
- A category offer is drafted under a parent the operator picks, starting at the Part's category, and the button says where.
- Template keys compare in upper case, matching InvenTree's check; the limit is under Open items.
- `DraftOffers` keys offers by field, template and name; `record.catalogue_draft!` is gone (the editor takes the draft ID); the duplicate `capture_catalogue_draft_latest` index is dropped, as the unique (batch, draft, version) index serves latest reads; #630 is cited.
- The PG sequence generator gains link drafts, draft parameters set and removed on the Part, creates whose `then` is refused, and repeated names. It reports `duplicate`, `refusedThen`, `linkCreated`, `draftParameterSet` and `draftParameterRemoved`. Seed 3: `{"refusedByField":20,"staleDraftUpdate":3,"refusedInUse":7,"acceptedFromOlderRead":115,"cycle":1,"duplicate":13,"refusedThen":6,"linkCreated":7,"draftParameterSet":11,"draftParameterRemoved":1}`. Seeds 1, 2, 5, 11 and 29 also pass.

**Pre-review impact check.**

- Senders of the ops whose base rule changed (`grep -rn "op: 'set_category'\|op: 'set_mpn'\|op: 'remove_parameter'\|op: 'set_parameter'" contracts/src frontend/src intake-server/src`, tests excluded):
  - `contracts/src/records-proposed.ts` 285 (Confirm a parameter) and 359 (Confirm an MPN) would now be refused over a draft link or draft maker. Both send the field as read when it names a draft; `records-proposed.test.ts` covers both and their apply. Confirmed by mutation.
  - `ProposedCompanyEditor` "Use <likely>" (`set_mpn`): sends the maker as read when it is a draft.
  - `SourcingEditor`, `PartEditor` `CategoryField`, `ParameterEditor` (set and remove), `ParameterMatrix` and `catalogue-drafts.ts` (offers): send bases as above.
  - `intake-server/src`: no sender. Agents send no record edits.
- Readers of the changed helpers: `checkCatalogueDrafts` (`intake-server/src/capture/catalogue-drafts.ts`, the PG test, the frontend test); `offerChange` and `makerChange` (`DraftOffers`, `ProposedCompanyEditor`); `editDraft` and `settledDraftEdits` (the editor and its tests); `parameterNamesDraft`, now one copy in `contracts/src/records.ts` used by contracts, `ParameterEditor` and `ParameterMatrix`.
- What moved: both checks run in the locked edit phase (`applyLockedCaptureEdit`) that every Capture edit, settings saves included, goes through, so no other save lands between a check and its write.
- Set and cleared: draft edits are local to the editor, set by typing and cleared by a successful save, Take, or the saved value catching up; none outlive the page.

### Review round 2 (PR-C, reviewed head `e011d26b`), 2026-12-11T12:57+11:00

Clean against the bar, with one minor finding, fixed in a new commit:

- **`map_template` could replace a draft link without a base.** A Part whose parameter for the template uses a link draft (as the "Link X to this Part's category" offer makes) took the observed mapping, and neither side checked a base. Review's template editor now leaves such a Part out, checked and disabled with the reason, as it does a Part in a draft category. `applyRecordChange` refuses one that isn't left out with `record_base_missing`, so the rule holds whoever sends the edit. Tests: `capture-catalogue.test.ts` (refused, and applied with the Part left out; confirmed by mutation) and `DraftOffers.test.tsx`.

**Pre-review impact check.** `grep -rn "map_template" contracts/src frontend/src intake-server/src`: `contracts/src/records.ts` (schema and apply), `TemplateEditor.tsx` (the only sender); no server or agent sender. The new refusal reaches only a Part whose parameter names a draft, which no edit before this PR could make.

### PR-C demo follow-up (2026-12-11T15:00+11:00)

Recording the demo showed that Batch settings, when it refused a supplier draft named like a manufacturer draft (`company_draft_name_taken`), said only "the server refused these values". It now names the draft and what to do, as Review does for the reverse clash: "<name> is already a new manufacturer in Review, and InvenTree keeps one company per name. Use one company for both, or rename this supplier." `supplierClash` in `records/catalogue-drafts.ts` finds the clash by `companyDraftKey`, as the server's `refuseManufacturerTwins` does. Test: `BatchSettingsPanel.test.tsx` (the named message, gone after a rename; confirmed by mutation).

**Pre-review impact check.** `grep -rn "company_draft_name_taken" frontend/src intake-server/src contracts/src`: the server's settings refusal and `checkCatalogueDrafts` send it; `command-failure.ts` holds Review's message for a refused draft, unchanged. The settings message changes only while the settings lane is `rejected` with that code, so other refusals keep the generic text.

## PR-D: the fake follows InvenTree 1.5.0 for `/5` (2026-12-23)

### Decisions

- **2026-12-23, provisioning:** the database refuses an `owned-fake-effects/5` deployment until task 5's migration. The fake's `/5` behaviour, `inventree-1.5.0-fifth`, is usable now: `manualFixture({ fourth: true, fifthFake: true })` runs it under an honest `/4` deployment, and refuses `fifthFake` without `fourth`. Task 5 replaces the option with a real `/5` deployment.
- **2026-12-23, one behaviour for both plans' routes:** the `/5` behaviour answers the routes `/4` uses, so a test needs one fake. It checks every request itself (review round 2, below).
- **2026-12-23, files:** the shared reply and paging helpers moved out of `inventree-1.5.0-fake.ts` into `inventree-1.5.0-shared.ts`, so no fixture imports another that imports it back (checked again in review round 3). `/5` tables and views are created only for the `/5` behaviour, so a retained `/4` mock database gets none of them.
- **2026-12-23, derived lists:** the `/5` lists and detail reads use views over the seeded and created rows, rather than a second stored copy.
- **2026-12-23, extra faults:** `stock_tags_deferred` holds a lost tags update until a test lands or drops it, since D3's resend rule rests on a late first update. `fake.holdTag` seeds a tag spelling another record holds.

### Departures

- **2026-12-23:** D10 said a detail `PATCH` also turns an unknown status into 10, rounds a price and refuses a currency. Task 1 recorded those only for a create, so the fake answers 501 for them in a `PATCH`. D10 now says so.
- **2026-12-23:** the `/5` replay is a sibling test file, `inventree-1.5.0-fifth-fake.integration.test.ts`, rather than an extension of `/4`'s, whose tests must stay unchanged and include checks that `/5` requests get 501.
- **2026-12-23:** replies leave out two kinds of field. `in_stock` for a status other than 10 and `tracking_items` after a `PATCH` were never recorded. Others were, but the fake doesn't work them out for other records, or keeps the owned fake's subset. The fixtures README lists them for each reply.

### Not recorded, so refused with 501

- An exact half at the seventh decimal place, a currency without a price, statuses 60, 65, 70 and 85, two refused fields at once, and a partial detail `PATCH`.
- Units on a new template other than `ohm` (accepted), `bogons` (refused) and `V` or `ohm` on a checkbox (refused), and a template search that finds a name other than the whole one searched for.
- A Part create with a tag spelled other than as the server holds it. For a stock item, a tag whose other spelling is only on a Part, or was only on an item that has since dropped it, and tags that repeat or hold a comma.
- A repeated Part, parameter, location, manufacturer part or supplier part, and one naming a record the fake doesn't hold. An attachment on a manufacturer part, supplier part, company or stock item the fake doesn't hold, an empty file, and a file name already taken on the record. An attachment naming a deleted Part is stored, as `/4`'s behaviour does from the source. Attachment lists for supplier parts and companies.
- A value a template doesn't take, and for a template in ohms any value but a plain number, alone or followed by `ohm`. Values for templates in other units.

### Open items

- **Zero unit price (tasks 5 and 8):** the fake stores it and answers `0`. That is read from 1.5.0's source, not recorded, so task 8's qualification should include a zero-priced lot. Listed in task 5.
- **Order of a tags read:** task 1 recorded one pair only. The fake orders by name, which reproduces it. `/5` compares tags as a set, so nothing rests on it.

### Pre-review impact check (2026-12-23)

Made before round 1. Review round 2 replaced `followsInventree` and the routes this describes.

- Readers of the behaviour value (`grep -rn "'inventree-1.5.0'\|FakeBehaviour" intake-server/src intake-server/tests`): `inventory-fake.ts` and `effects-fake.ts` now ask `followsInventree`; `manual.ts` chooses it; `src/dev/fake-main.ts` stays on `/4`.
- Importers of the moved helpers: `effects-fake.ts` and `part-attachment-fake.ts` took `notFound` and `partDeleted` from `inventree-1.5.0-fake.ts` and now import `inventree-1.5.0-shared.ts`. No test imported them.
- Sibling lists: `MATCH_LIST_ROUTES` all page through `matchList`, so a list with a `limit` has its page links under `/5` and null ones under `/4`. Without a `limit` both answer a bare array. The stock list includes created stock under every behaviour (#1141).
- Set and cleared: a deleted item takes its stored details and tags by foreign key; a held-back tags update for it lands nowhere. `parameter_changes_after_read` clears itself; every other fault stays until a test clears it.
- Adversarial pass, found and fixed: a template search of several words also finds names holding those words in another order; stored templates ignored the owned fake's catalogue read faults; a refused attachment model with an oversized or empty file was answered as if only the model were wrong; attachment lists for supplier parts and companies answered an empty page despite stored uploads (now 501, as unrecorded), and a stock item's left out its uploads.

### Review round 1 (2026-12-23)

Reviewed at `9cd481ab`: 13 findings, 12 accepted and one accepted in part. Most came from three missing rules. Round 2 replaced how each is enforced: `checkOwnedWrite`, `checkedStore`, `knownFault`, `lostReply` and `lockRecords` no longer exist.

**Rule 1: nothing reaches the older handlers unchecked** (findings 2, 5, 6, 10). `effects-fake.ts` stores each write through `checkedStore`, and under `/5` asks `checkOwnedWrite` first. Its table has an entry for every kind of write those handlers store, so a new kind doesn't compile without one.

- 2: a company create is the recorded three-field manufacturer, or the app's four-field supplier in JSON or with a logo. Anything else gets 501.
- 5: a manufacturer or supplier part needs its code, within 100 characters, and a Part and a company of that role the fake holds. A supplier part's manufacturer part must be of the same Part.
- 6: a parameter create and `PATCH` share one value check, and both need the template held. Choices, checkboxes and ohm values cite `Parameter.clean`, `Parameter.save` and `convert_physical_value`. InvenTree rewrites a checkbox's `true` to `True`, so only `True` and `False` are taken.
- 10: notes over 50,000 characters, a null currency, attachment comments over 250 characters or empty, and model IDs outside the schema get 501.
- Found by applying the rule to the sibling writes: Part, location and Part image writes had no check. A repeated Part or parameter, a second spelling of a tag on a Part, `copy_category_parameters: true`, a quantity of zero or beyond five decimal places, a batch or packaging with a line break, an unknown query on any write, and a location or category the fake would read as missing now get 501.

**Rule 2: a lost reply follows a stored write, and only under `/5`** (findings 1, 8). `knownFault` hides the new names from the earlier behaviours in one place, and `lostReply` runs after the write commits. One table test covers all 13 names with a stored and a refused request each, and another sends the shared writes to both earlier behaviours under all 16 new fault names.

**Rule 3: check and store in one transaction** (findings 3, 9, 11). Each create that checks other records, and deletes of Parts and items, take one lock (`lockRecords`). A stock item is stored with its details. A stock `PATCH` holds its item's row until it commits. A file name is compared with seeded and uploaded attachments alike. Removing the lock fails the competing-requests test.

- 4: a list's `part_detail` describes created Parts too. Under `/5`, a list whose Part the fake doesn't hold gets 501 rather than a null detail.
- 7: `parameter_changes_after_read` picks another value the template takes, or answers 501 and stays set. `fake.changeOwnRecord` follows the same rule under `/5`, and throws.
- 12: the README, design D10 and these notes are corrected. Also corrected: that tags read back in the server's order, which one recorded pair can't show, and that the `/5` behaviour is a superset of `/4`'s.
- 13, in part: the new tables live in throwaway test databases, so they aren't persisted application state and don't belong in the design's state table. Task 5's seeded executor sequence test will drive this fake through random event orders. The fixtures README has a table of what sets, clears and reads each one instead.

**From InvenTree 1.5.0's published source.** A unit price of zero is stored and answered as `0`: `MinMoneyValidator(0)` is inclusive, and `to_representation` returns a float. The DRF citations were checked against 3.17.1, which `requirements.txt` pins: `LimitOffsetPagination`, `SearchFilter` and `get_object` behave as the fake says.

**Searches.**

- `grep -n "INSERT INTO\|UPDATE fake_\|DELETE FROM" intake-server/tests/fixtures/*.ts`: every write the fakes store. Each one a `/5` request reaches is in a transaction with its check or is one statement. The rest are seeds, a test's own edits, and the owned fake's `/3` stock attachments, which `/5` answers with 404.
- `grep -n "response.destroy\|lostReply" intake-server/tests/fixtures/*.ts`: every lost reply. The new names go through `lostReply`.
- A search of `intake-server/src` and `intake-server/tests` for `changeOwnRecord` and the new fault names: outside the fakes, only the `/5` replay test uses the names, and the two deleted-Part effects tests, on `/4` and earlier, call `changeOwnRecord`.

**Pre-review impact check.** The `/4` replay, `/4` effects and deleted-Part tests were run on the `/5` behaviour through a temporary edit, to see what it now refuses. Most failures came from parameters on templates the tests don't seed. With templates seeded, the effects and deleted-Part tests pass, so task 5's tests must seed theirs. The `/4` replay test then fails two tests: one creates a parameter on an unseeded template, the other expects 501 for a stock `PATCH`.
That run also found that a `PATCH` on a deleted Part was judged before its 404. Reading the code found that catalogue creates ignored an unknown query. A probe of 33 malformed requests found five that got a 500: a PK beyond the database's range in a path, on four routes, and half a surrogate pair in a name. All are refused with 501 or, for the deleted Part, answered 404, and tested.

### Review round 2 (2026-12-24)

Reviewed at `476901cd`: 11 findings, all accepted. The loop wasn't converging: nearly all were round 1's two classes again, **incomplete request checks** and **checks separated from their effects**. The fake's design changed so that neither can occur, instead of patching the cases.

- **One front door.** `FRONT_DOOR` lists every request the `/5` behaviour answers: method, path, content type and exact query, with a check on each parameter. It is read before any handler or SQL. It replaces `ownedWriteParses`, `FIFTH_ROUTES`, `checkOwnedWrite` and the per-route query checks.
- **One request at a time.** `inTurn` queues every `/5` request, with the read of its fault, and every test helper that changes records. `lockRecords`, the tag locks and the row locks they needed are gone. Transactions stay, so a failed write stores nothing. `/4`'s behaviour has no queue and keeps its barcode lock.
- **One serialiser for each Part, parameter and company part**, for creates, detail reads, updates and lists, over views that join seeds and the run's records. Stock, attachment, link, category and company replies have separate ones for list rows or reads (corrected in round 3). The `/5` branches in `effects-fake.ts` are gone.
- **Seeds can't take generated PKs.** `FIRST_PKS` sets where each range starts, and seeding at or past it throws.

| Finding                                          | Outcome                                                                                                                      |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 1. PKs as text, write-only fields echoed         | Numeric IDs from every serialiser. Each model is replayed as create, read and, where `/5` has one, update                    |
| 2. Explicit nulls on a Part create               | Defaults apply only to fields left out. A template's units and choices and a price's currency were checked for the same slip |
| 3. Content types not checked                     | Front door                                                                                                                   |
| 4. Any `image` field or bytes accepted           | A form needs one PNG or JPEG file whose name, type and first bytes agree. The app sends no WebP, so it gets 501              |
| 5. Filters and ordering ignored                  | Front door. An attachment list needs its model and ID                                                                        |
| 6. Oversized query IDs got 500                   | Front door                                                                                                                   |
| 7. The one-shot parameter fault fired twice      | Queue, which reads the fault in the request's turn                                                                           |
| 8. A seeded parameter's reply raced              | Queue, and one transaction reads the reply it stored                                                                         |
| 9. A deferred tags commit raced a deletion       | Queue                                                                                                                        |
| 10. Seeded and generated PKs collided            | Seeding throws, for every seeded model                                                                                       |
| 11. `shownFields` took its fields from the reply | An explicit field list per serialiser                                                                                        |

**Requests held open or in flight together.** No `/5` test holds a request. `hold_*` faults are used only on the earlier behaviours, and setting one under `/5` throws, since the queue would wait for it. Tests that send two requests at once still do, through HTTP: the queue answers them in arrival order.
Two listeners on one pool share a queue, which a test covers. A second process or pool on the same database would not; no test does that under `/5`.

**Also changed.** The `/5` Part, stock, parameter and attachment lists now hold the run's own records in order. A Part PK in the generated range that no create made is missing. A stock item or attachment seeded only for Match gets 501 on its detail read, which used to answer 404. A repeated location gets 501.

**Searches.**

- `grep -rnE "INSERT INTO|UPDATE fake_|DELETE FROM" intake-server/tests/fixtures/*.ts`: each write a `/5` request or helper reaches runs in its turn. The request log is written there too.
- `grep -n "async \w*(\|change(" intake-server/tests/fixtures/inventory-fake.ts`: every helper that changes records goes through `change`; the others only read.
- `grep -rn "?? "` over the `/5` modules: no other body field has a default that a null would take.
- `grep -rnlE "fault\('hold_|'hold_"` over `intake-server/src` and `intake-server/tests`: the users of held requests, all on earlier behaviours apart from the refusal's own test.
- `grep -rln "fifthFake\|inventree-1.5.0-fifth'"` over the same: only the replay test and `manualFixture` run the behaviour.

**Pre-review impact and adversarial pass.**

- Every row of `FRONT_DOOR` was tried with an unknown, repeated, missing, empty and out-of-range parameter, a PK of zero and one past the database's range, a wrong content type, broken bodies and forms, and two other methods. Each got 501 and stored nothing. This is now a test that fails if a row has no example.
- Every JSON write was tried with each field missing, null, and of eight other types or shapes, and with an extra field. None was stored. This is a test too. The one body it had to allow is an empty tag list on a Part.
- The lists the app's own `matchListPath` builds are all admitted, which is a third test.
- Taking away the queue, a serialiser's field, an ordering check or a row's query check each failed a test.
- The `/4` effects and deleted-Part tests were run on the `/5` behaviour through a temporary edit. The two sequence tests passed as they are. The other two files failed 15 tests, all on templates the tests don't seed or on image files that aren't images. With the templates seeded and the image signature check off, all 134 passed. Task 5's tests must therefore seed templates and send real image bytes, which task 5 now says.

### Review round 3 (2026-12-24)

Reviewed at `c65fdeb6`: 4 blocking findings and 5 minor ones, all accepted and fixed. The front door, the queue, the faults and the earlier behaviours were found sound.

| Finding                                           | Outcome                                                                                                                                                                                            |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Category and company reads in a create's shape | Both answer in the recorded list row's shape, without the counts the fake doesn't work out. A category's `subcategories` is counted. The rule was then checked for every model, below              |
| 2. "One serialiser per model" untrue              | Narrowed to Parts, parameters and company parts in the README, D10 and round 2's notes                                                                                                             |
| 3. Left-out fields incomplete                     | The README has a table, made by comparing each reply's fields with its recording's                                                                                                                 |
| 4. Import cycles                                  | Match's lists and their serialiser moved to `inventory-match-lists.ts`, which both sides import. No fixture is in a cycle now; `main` had one, between the `/4` fake and `part-attachment-fake.ts` |
| 5. `purchase_price` in the link refusal           | A whole price reads `5.0`, as the quantity does                                                                                                                                                    |
| 6. `ordering=part` on the stock list              | Sorts by the Part's name under `/5`                                                                                                                                                                |
| 7. Two list faults ignored by the catalogue       | `list_count_ahead` and `list_duplicate_first` act on the category, template and company lists too, through the same code as Match's lists                                                          |
| 8. A stock detail `PATCH` without `tags`          | The recording says its bodies were trimmed, so it can't show either way. The reply now has the stored tags, from the source rule                                                                   |
| 9. Stricter multipart reader before `/5`          | The old tolerance is back for `/1` to `/4`. The front door still refuses such a field                                                                                                              |

**Optional fields.** `FilterableSerializerMixin.is_field_included` (InvenTree/serializers.py) includes every `OptionalField` in a `POST` or `PATCH` reply. A `GET` has those asked for in the query, then the view's `output_options`, then `default_include`. Read from 1.5.0's source. The recordings agree wherever they show it: a category's create has `path` and `parameters` and its list row has neither, and an attachment's upload has `tags` and its read does not.

| Model             | Optional fields                                                                                                                          | Plain detail `GET` in InvenTree         | The fake's write reply                | The fake's plain read            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------- | -------------------------------- |
| Part              | `category_detail`, `category_path`, `default_location_detail`, `parameters`, `tags`, `price_breaks`, `pricing_min`, `_max`, `_updated`   | The three pricing fields                | `tags`; the rest left out             | None; pricing left out           |
| Stock item        | `part_detail`, `location_detail`, `location_path`, `supplier_part_detail`, `tests`, `tags`                                               | `part_detail`                           | `tests` and `tags`; the rest left out | None; `part_detail` left out     |
| Parameter         | `template_detail`, `updated_by_detail`                                                                                                   | Both                                    | Both left out                         | Both left out                    |
| Template          | None                                                                                                                                     | None                                    | Whole                                 | Whole                            |
| Link              | `category_detail`, `template_detail`                                                                                                     | Both                                    | Both                                  | Both; a list row leaves them out |
| Manufacturer part | `part_detail`, `manufacturer_detail`, `pretty_name`, `tags`, `parameters`                                                                | `part_detail` and `manufacturer_detail` | All left out                          | All left out                     |
| Supplier part     | `part_detail`, `supplier_detail`, `manufacturer_detail`, `manufacturer_part_detail`, `pretty_name`, `price_breaks`, `tags`, `parameters` | None                                    | All left out                          | None                             |
| Location          | `path`, `tags`, `parameters`                                                                                                             | None                                    | All left out                          | None                             |
| Attachment        | `tags`                                                                                                                                   | None                                    | `tags`                                | None                             |
| Category          | `path`, `parameters`                                                                                                                     | None                                    | Both                                  | None (was both)                  |
| Company           | `primary_address`, `tags`, `parameters`                                                                                                  | None                                    | All                                   | None (was all)                   |

Category and company reads were the only ones with a field InvenTree leaves out. The check also found that a stock `PATCH` reply lacked `tests`, which it now has. A test compares the fields of each model's write with its read's.

**Searches.**

- A script that reads every import in `intake-server/tests/fixtures/*.ts` and looks for strongly connected groups: none in 30 files.
- The `OptionalField`, `enable_tags_filter` and `enable_parameters_filter` declarations of the eleven serialisers, and the `output_options` of their views.
- `ordering_field_aliases` for each ordering `/5` sends (`name`, `part`, `MPN`, `SKU`, `template`, `upload_date`). Only the stock list's `part` stands for another field. `ParameterTemplate` has no default ordering, so parameters sort by the template's PK, as the fake does.
- `grep -n pythonText` over the fixtures: only the link refusal spells values as Python does.

**Pre-review impact and adversarial pass.**

- The old and new attachment form readers were given 200,000 generated forms, with names, types and framing right and wrong. They agreed on each, 62,552 of them accepted.
- Undoing each fix in turn failed a test: the stock order, the price's spelling, both read shapes, the `PATCH`'s `tags` and `tests`, and the catalogue's list faults. The front door's refusal of a typed text field had no test, so one was added.
- Readers of the category and company details: nothing in `intake-server/src/inventory` or `intake-server/src/execution` reads `path`, `subcategories` or `primary_address`, so no app code relied on the wrong shape.
- `/4`'s stock list still sorts by the Part's PK, since its replies must not change. A test of Match on `/4` or earlier can't rely on the Part order across Parts.

### Review round 4 (2026-12-24)

Reviewed at `7c7bb756` (`6dfae0e6` merged with `main`): four blocking findings and six small ones, all accepted and fixed.

1. **Refused list filters.** A list filter that names no such record now gets django-filter's 400, `{"<filter>": ["Select a valid choice. That choice is not one of the available choices."]}`, with every refused filter in one body. Read from the source, not recorded: `DjangoFilterBackend.filter_queryset` and `translate_validation` (django-filter 26.1), `ModelChoiceField.to_python` (Django 5.2.16) and InvenTree's `exception_handler`, which passes it on unchanged. `requirements.txt` in 1.5.0 pins both versions. The filters are listed below.
2. **Part tag reads.** Ordered by name, as a stock item's. The image `PATCH` reply is too, which is the fake's own choice (round 5). A create's reply keeps the order sent.
3. **Left-out table.** It now names the item in a barcode reply.
4. **README rule 3.** It says that lists and reads include the run's records, with numeric PKs (reworded in round 5). The catalogue fake's header now says which models read in another shape than they are created in, and why.
5. **The connection probe** takes neither list fault. The README says so and a test checks it.
6. **A seeded link** whose category or template isn't held is in the left-out table.
7. **`fake_tag`** is also set by a deferred tags update when it lands.
8. **The one-field-wrong test** expects 501 for every variant. None of them has a recorded or cited 400, so there are no exceptions.
9. **The list-fault test** covers every `/5` list, and fails if the front door gains a list it doesn't try.
10. **`takeFromItem`** leaving `tracking_items` as it was is under Approximations.

**Every `/5` list filter that names a record.**

| List                    | Filter         | In 1.5.0                                                                                           | A record it doesn't have            |
| ----------------------- | -------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Manufacturer parts      | `part`         | Foreign key in `Meta.fields` (company/api.py), choices `purchaseable=True`                         | 400                                 |
| Manufacturer parts      | `manufacturer` | Foreign key in `Meta.fields`, choices `is_manufacturer=True`                                       | 400                                 |
| Supplier parts          | `part`         | Foreign key in `Meta.fields`, choices `purchaseable=True`                                          | 400                                 |
| Supplier parts          | `supplier`     | Foreign key in `Meta.fields`, choices `is_supplier=True`                                           | 400                                 |
| Stock                   | `part`         | `ModelChoiceFilter` over every Part (stock/api.py)                                                 | 400                                 |
| Categories              | `parent`       | `ModelChoiceFilter` over every category (part/api.py)                                              | 400 (was 501)                       |
| Category-template links | `category`     | Looked up in `CategoryParameterList.get_queryset` (part/api.py), which ignores one it doesn't find | Every link, unfiltered              |
| Parameters              | `model_id`     | A number in `Meta.fields` (common/api.py)                                                          | The rows that name it, usually none |
| Attachments             | `model_id`     | A number in `Meta.fields` (common/api.py)                                                          | The rows that name it, usually none |

The link list had a fault of its own: a category no test seeded, which counts as existing, got every link. It now gets its own. The Part, template and company lists have no such filter.

**Pre-review impact and adversarial pass.**

- Undoing each of these failed a test: the refusal, the supplier role, an unseeded company's role, the tag order and the unseeded category's links.
- Siblings: `FRONT_DOOR` is the search for list filters, since it holds every query `/5` takes. All lists go through `lists`, so a new one that filters by `part`, `manufacturer`, `supplier` or `parent` is checked without more code. A filter by another record needs a row in `CHOICES`.
- Order: a token, then an injected read fault, is answered before the refusal, and the refusal before any list fault.
- The earlier behaviours use none of this: they don't reach `lists`, and their link list still treats every unseeded category as unknown.

### Review round 5 (2026-12-24)

Reviewed at `4f4eb5d6`, on round 4's fixes: one blocking finding, on wording, and five small ones. Nothing found in the fake could hide a fault in the app. All are fixed.

1. **Blocking: README rule 3 and D10 claimed too much.** Not every list reads a view, and the barcode link refusal spells its PKs as text.
2. **Tag order in a `PATCH` reply.** By 1.5.0's source, a Part image's or stock details' `PATCH` lists tags in the order they were added, not as a read does. No recording shows it and the app compares tags as a set, so the README says so and the test compares a set.
3. **Links of an unseeded parent.** A child category's link list left out the links of a parent no test seeded. It now has them under `/5`.
4. **A category list's parent** is among the records that get 501 when not held.
5. **Filtering by a company the run created** had no test. Both roles have one now.
6. **`part_not_found`** changes only the detail read. The README points to `fake.deletePart`.

The reviewer confirmed the fixes on `5e24704d` with nothing blocking. Left open: #1329, a category under an unseeded parent reads as top level.

## PR-E: `/5` plan, stock details and tags (2026-12-24)

### Changes to the plan

- **2026-12-24, task 5 split into three.** Stock details and tags, catalogue creates and existing-Part changes were one PR, too much to review whole. Task 5 (PR-E) keeps the `/5` version, its capabilities and migration, and the stock line. Task 10 (PR-I) takes the catalogue creates and task 11 (PR-J) the existing-Part changes. Tasks 6 to 9 keep their numbers, so the new ones are out of order; the delivery map gives the merge order. Datasheets and provenance wait for task 11, since both attach to manufacturer parts it can create.
- **2026-12-24, open decisions closed.** Merged tags past 32 block preparation. An `unknown` detail doesn't. Offered currencies aren't read at preparation. All three are in design "Risks and open decisions". PR-E and PR-H had the same branch name; each now has its own.

### Decisions

- **Read before every tags update.** D3 and the CLI update the tags without reading first. An update replaces every tag, and the app can resume the step long after the create, so each update now follows its own read. Any tag found before this run's first update is someone else's, the planned set included, and settles as `tags_conflict`.
- **Resends aren't counted.** A link has one resend. A tags update sets the same values each time, so `resend_tags` needs only a newer read-back showing no tags.
- **A deleted item** after an update was sent settles the step. Before one, `targetDeleted` already covers it. The reason was `tags_item_missing` until the merge of #1330 (below).
- **Tags compare without case for every letter,** not only ASCII, as InvenTree does.
- **Text is sealed as InvenTree stores it:** trimmed, without control characters or direction marks, with tabs and no-break spaces turned into plain ones, and no spaces at line ends. Notes that no longer fit after that block with `stock_notes_too_long`.
- **Undecided details** are named in the preview (`not_set`) but not bound in the review, since they write nothing.
- **Preview size.** Long notes can fill the retained preview (240 KiB) before the plan, so `preview_capacity` blocks that instead of failing the insert.
- **Approval waits for the details.** `accountsForPlan` holds approval unless the tree shows exactly the details and tags each `/5` line would write.
- **The capability reaches the UI** as `ConnectionStatus.target.stock_details`. The "not applied" notes appear only once the server has said so.

### Departures

- **`/4` now blocks stock details.** A lot with a date code, packaging, condition, price, stock notes or tags, its own, a default or an accepted agent value, gets `stock_details_unavailable`. Before, `/4` left them out, and only a note in the UI said so. `pnpm dev` runs `/4` until task 8, so such lots can't be prepared there until then.
- **Byte limits.** Migration `0092` also raises `executor_operation.request_bytes` from 8 KiB, and `executor_supported_operation.spec_bytes` and `executor_supported_intent.request_bytes` from 16 KiB, to 64 KiB. The longest notes (8192 characters, four bytes each) failed without it.
- **Refused creates.** The design called an unoffered currency "a known refusal". The executor keeps any 400 on a create as unknown (#1244), so `XAU` leaves the run `recovery_required` with nothing created. An integration test shows it, and the design now says so.
- **`fifthFake` is gone.** `manualFixture({ fifth: true })` runs a real `/5` deployment. The fake gained `tagItem` and `itemTags`.

### Left for later tasks

- **Task 8:** the runner configuration, `deployments.service.ts`, designation and the dev state still name `/4`'s build and capabilities. A zero price's live reply is still unseen.
- **Tasks 10 and 11:** a `/5` deployment refuses catalogue drafts and existing-Part changes as `/4` does.

### Measurement (task 5.5)

One preparation holds at most ten lots, so a 20-lot batch is two. A throwaway script built one through `buildRealServerPlan`: ten lots, each with its own new Part and a manufacturer, supplier, Part photo and two stock photos. Each stock line has every detail and three tags.

| Ten lots                             | Catalogue effects | All steps | Plan bytes |
| ------------------------------------ | ----------------- | --------- | ---------- |
| Nine parameters, 200-character notes | 130               | 180       | 127,894    |
| The same without details or tags     | 130               | 170       | 122,014    |
| The same, 8192-character notes       | 130               | 180       | 207,814    |
| Fifteen parameters                   | 190               | 240       | 164,054    |
| Twenty parameters                    | 240               | 290       | 194,204    |
| Existing Parts                       | 0                 | 50        | 39,906     |

A 20-lot batch is twice each figure, over two plans. The notes were ASCII. The limits are 300 catalogue effects and 262,144 bytes. This task adds only stock steps, which don't count towards the 300. The estimate for tasks 10 and 11 is a Part image, four datasheets, three provenance files and three catalogue creates a lot, which gives about 240 with nine parameters. D9 stays as it is, and those tasks measure again.

### Pre-review impact check (2026-12-24)

Each search ran over `contracts/src`, `intake-server/src`, `intake-server/migrations` and `frontend/src`, leaving out tests.

- **Places that name a plan version, build or capability:** `bench-effects`, `owned-fake-effects/4`, `inventree-effects/1`, `FOURTH_`. Each now covers `/5`, except those listed for task 8. `RoundOutcome.tsx` needed only its comments: it lists the plans that search by import reference, and `/5` isn't one.
- **Places that name a step kind, conflict or recovery:** `link_stock_barcode`, `link_item_missing`, `resend_link`, `settle_without_link`. The tags step is beside each, or the rule is about barcodes only (`link-facts`, `link-recovery`, `stock-attribution`).
- **Checks separated from their write:** `stepRecovery` is asked by Review's offer, recovery selection, the runner's claim and the journal, in the transaction that authorises the send. `applyStockTags` asks `tagsRecovery`, the same rule. The read before the update is the last thing before its intent.
- **Second observers of another screen's read:** `skipToken`. Reading the header's connection through `useQuery`, as `useApprovalTarget` and `useTargetNavigation` did, replaced its read function. The next live refresh failed and locked the page's inputs, which cut off typing in Batch settings once this change read the target there. Both now use `useCachedData`, and no `skipToken` is left. Review and Changes had the same fault before this change.
- **Inputs checked in one route and not its sibling:** `storedStockText`, `approvedTagNamesValid`, `priceFits`. Capture's limits, preparation's issues, the `/5` decoder and the transport use the same constants and functions. Details reach a plan only through `lotStockDetails`, whether an operator, a default or an agent gave them.

### Adversarial pass (2026-12-24)

What can land between the tags step's calls:

| Between                             | Event                            | Result                                                                                    |
| ----------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------- |
| Link confirmed, first read          | Someone tags or deletes the item | `tags_conflict`, or shown as deleted. Nothing sent                                        |
| First read, update                  | Someone tags the item            | Replaced unnoticed: InvenTree has no conditional update (design D3, #1343)                |
| Update's intent, its result         | Crash, stop or lost reply        | Unknown until a check reads the item                                                      |
| Update, read-back                   | Someone changes or deletes tags  | `tags_conflict` if any remain; none offers `resend_tags`; a deleted item settles the step |
| Read-back found none, resend chosen | The first update lands           | The resend's own read finds the planned set and only reads back                           |
| Resend confirmed                    | The first update lands           | Same tags again, unless someone changed them since; then theirs are replaced              |

Also tried:

- **Longest notes, four bytes a character.** Failed on the 8 KiB request limit; fixed in `0092`.
- **Notes full of tabs.** Grew past InvenTree's limit; now blocked.
- **An update proven never sent.** Doesn't make tags found later count as this run's.
- **`resend_tags` chosen, then no longer offered.** The runner withdraws it.
- **`/5` plan bytes with an unknown field, a number, an unlisted status, a price without a currency, or tags on a `/4` line.** The decoder refuses each.

The sequence test ran on seeds 101 to 265 in three parts. Its fixed seeds, 210 to 221, reach each kind of outcome twice. Seeds 149 and 156 failed on the test's own model: a partial read of a one-tag item read as untagged, which InvenTree never does, and a step with a conflict was taken for unwritten. Both are fixed in the test. Seeds 156 to 265 then passed in one run, reaching an update confirmed at once, one confirmed after resends, a conflict before any update and one after.

### Merge of #1330 (2026-12-24)

PR #1330 settles an unknown write whose own record InvenTree has deleted, re-reads a new Part before each write to it, and reports a confirmed write whose Part or stock item went later.

**Decisions.**

- **One outcome for a deleted item.** `tags_item_missing` is gone. Tags are a field of their item, so the item's deleted-record 404 proves an unknown update gone, and `settleDeletedCreate` settles it as `own_record_missing`, as it does a create. Both of the step's reads use that rule, so neither read's order matters.
- **An update never sent** gets no conflict, in either read. Before the merge, a stop that proved the update unsent, then a deletion, then the read-back recorded `tags_item_missing`, while the same deletion before the first read recorded nothing. A unit test failed on it.
- **Confirmed tags** stay confirmed and get `parentDeleted`.
- **A stock create with details** follows the create rule unchanged. Its details name no other record, so nothing more can rule it out. When it settles, its tags and photos are ruled out, and its link has no create to follow.
- **The re-read before each write.** A stock create already read its new Part. A tags update already followed its own read of the item, which is the record it is written to.
- **Changes** says "stock item #7101 was deleted, with any tags this run set on it", since an update may not have landed. An unsent tags step names "its stock item", where it would have said "the Part".

**Migration.** Main has `0089` (#1330), `0090` (#1334) and `0091` (#1350), so this change's is `0092`. Compared with the latest version of each on main, its conflict check adds `tags_conflict` to `0089`'s list, and its capability, kind and recovery checks add only `/5`'s values. Nothing on main since `0069` changes the two functions or the trigger it rebuilds.

**Main's later commits** (#1334, #1340, #1333, #1344) merged without conflicts in a second merge. They change the header, provenance and Match, not the executor. In the header contract and the record reader, their fields sit beside this change's `stock_details`.

**Version checks and kind lists.** #1330 compares no plan version. Its lists by kind are `OWN_MODELS`, which now has `stock_tags`; `READ_MODELS`, which already had the read with tags; `CREATED_MODELS` and `alsoNamed`, which need nothing; and `inspectionTarget` in the frontend, which now has `stock_tags`.

**The `/5` fake** has its own location, company and company part handlers, so #1330's changes to the `/4` fake didn't reach it. A deleted location that no test seeded still read as existing. It now answers each missing record's 404 and refuses a create that names a missing Part, manufacturer part or location, as `/4`'s does. A location's parent is one more related field (`LocationSerializer.parent`, stock/serializers.py). A location moved to a deleted one's parent keeps that PK as a number.

**Tests.** Main's four deleted-record files now also run under `/5`, its created stock line carrying every detail. The `/5` sequence test can leave the create unknown and checks each outcome of a deleted item after every step. Four seeds in seven plan a deletion around the update, after the tags are confirmed or after a misread create, since random events alone reached one of the four outcomes.

Two of main's fixtures failed under `/5` because its fake is stricter: parameters whose templates weren't seeded, and a Part image without a PNG signature. The refused image left its effect unknown for the wrong reason, so its other cases passed from a state no real upload was in. The sequence tests now also fail on any 501 the fake gave the run, but for a link or photo sent to an item deleted after its last read, which nobody has recorded.

**Seeds run on the merge**, all passing: `/5` tags sequence 1–14, 200–259 and 300–389, with the fixed twelve moved from 210 to 339, where they reach every outcome; created records 400–429 and Part writes 400–439, each under `/3`, `/4` and `/5`.

**Adversarial pass: when the item is deleted.**

| When                                                    | The tags step                                                                |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Its create is unknown                                   | Ruled out once the create settles                                            |
| Before the first read                                   | Ruled out, no conflict                                                       |
| Between the read and the update                         | InvenTree answers 404, which leaves it unknown; the read-back settles it     |
| After the update, before the read-back                  | Settled                                                                      |
| After a stop proved the update unsent                   | Ruled out, no conflict                                                       |
| After a crash that may have sent it                     | Unknown until a check settles it                                             |
| After a read-back found no tags                         | The resend's own read settles it, and nothing is sent                        |
| While unknown, and another step's check finds it gone   | Unknown until its own check settles it                                       |
| After the read-back's receipt, before the settle        | A resend is offered; its own read settles it, and nothing is sent            |
| After the tags were confirmed, or settled as a conflict | Unchanged; confirmed tags also say their item went, once a read has shown it |

### Review round 1 (2026-12-24)

Reviewed at `1b2b0969` by a fresh Claude Opus 5.6 reviewer: nothing blocking, six findings.

1. **Several large preparations** pass the workspace reply's limit. Already on main; filed as #1363.
2. **Text InvenTree refuses as HTML.** Checked with 1.5.0's `helpers.py`, its Markdown settings and `nh3`. A no-break space is refused in any detail, and so is a line of notes that ends in two spaces, so both are now cleaned. `<` before a letter (`If<Imax`) and entities (`&deg;`) block with `stock_text_unsupported`. So do the entities HTML reads without a semicolon, found when the fix was checked: `series&parallel` is refused as `&para`. The decoder refuses them too, and the fake gives 501, since no reply is recorded.
3. **Tags compare in upper case,** as InvenTree does, so `10µF` typed with a micro sign matches one typed with a Greek mu.
4. **A tag's length** is counted by character, as Capture counts it.
5. **Rows before approval:** a tag with a comma is quoted, notes keep their line breaks and come last.
6. **An unknown tags step** says that tags set by hand settle it too.

Main then brought #1346, which attributes an interrupted write to the record its saved request names. That covers a tags update too, so this change's own `interrupted-sends.service.ts` and its state rule are gone, and links and tags both use main's `closeInterruptedWrites`.

### Open items

- **Tags added between the read and the update** are replaced unnoticed, and a late first update can replace someone's later tags. Filed as #1343 (Low), with a `TODO` in `stock-tags.service.ts`.
- **Refused creates (#1244)** are easier to reach under `/5`: a currency the server doesn't offer, or notes with Markdown it doesn't allow. Task 8 now needs it fixed before `/5` is provisioned.
- **A new Part's long tag list** can exceed the 256 characters a preview input holds. This predates `/5`, whose tags step names its tags by digest.
- **Several large preparations** can make a batch's Review and Changes unusable (#1363, High). Fixed on main by #1371, which lists the newest preparations that fit.

## PR-I: `/5` catalogue creates (2026-12-24)

### Decisions

- **Case-only twins get a note, never a block.** The draft's preview row names the existing category or company. Its search is best effort, so a failed read leaves no note.
- **Text is planned as InvenTree stores it.** 1.5.0 cleans every string of the four creates and exempts none (`CleanMixin.SAFE_FIELDS` is empty and no serializer overrides it). The rule PR-E wrote for stock text moved to `inventory/stored-text.ts`, and both use it.
- **A refused create stays unknown** (#1244). Its result names the fields InvenTree objected to (`refused_fields`), so the interface can point at the draft. The spec had called refused units "a known refusal", and now says this.
- **A refused, partial or unreadable list blocks.** Lists are read in full, up to five pages of 100. A category used as a filter is read itself afterwards, since a deleted category's link list holds every category's links.
- **Reads are journalled per draft** in Match's list-read tables, told apart by `subject_kind`. A preparation reopens only with exactly the reads its new drafts need.
- **Every create reads what it names just before it is sent.** A Part's create therefore proves its category, templates, links and companies still exist, whether the run made them or not.
- **A deleted record rules out what needs it, through the whole chain.** `namedCatalogueRecords` gives what each `/5` effect names and `neverMade` follows the creates. This closes #1335 for `/5`'s companies and templates. `/4`, and stock in a reused location that only an earlier run found deleted, stay as they were.

### Departures

- **Four kinds, not one.** The design named one `catalogue_create` operation. Each draft kind now has its own (`create_category`, `create_template`, `create_category_link`, `create_manufacturer`), so a result row, a confirmation and a deleted-record proof each know their model. All four are admitted as `catalogue_create`.
- **Refused text blocks at Review,** before preparation, as unsupported stock text does.
- **Task 12 split off.** Contracts, plan, preparation and executor are task 10 (PR-I). The Changes, preview and Added rows are task 12 (PR-K), so nothing shows the notes, `refused_fields` or the links to drafts until it merges. Nothing provisions `/5` outside tests.

### Known consequences

- A draft whose create was settled without a record, or never sent, still belongs to that run. Later rounds that need it block with `prior_record_unconfirmed`, and the way on is a new draft.
- A draft whose text is edited after a run created it blocks with `prior_record_spec_changed`, as an edited location or supplier draft does.
- Two rounds prepared before either applies can't both create a draft: the second approval is refused, and preparing it again uses the first's record.
- Deleting a category moves its child or Part to its parent. A confirmed child then no longer reads as planned, so what needs it waits. An unknown one settles only once deleted (#1328).
- An existing category that is renamed after Capture read it blocks a new link to it with `target_choice_changed`. One an earlier run made may be renamed.
- A template search splits words at quotes, so a name mixing quotes and backslashes could miss its twin. InvenTree then refuses the create.
- A disabled template, or one for another model, still blocks a draft of its name, because InvenTree's rule ignores both.

### Review round 1 (2026-12-24, `2d684fd9`)

Nothing blocking, eight smaller findings. All are fixed except the units half of the first (#1380).

1. A value outside its drafted template's choices was refused only when sent. It now blocks its lots.
2. Records an earlier run made were read again only for a new link. Each one the plan uses now is.
3. A changed or unconfirmed draft refused the preparation without saying which. Both are now issues that name it.
4. A parameter or manufacturer part was offered for resuming after the record it names was found changed, though it could never be sent. Its dependencies list only its Part. `neededCatalogueCreates` now also takes the creates its input names.
5. The sequence test never renamed a record, had one Part a run, and let any moved record excuse every step left waiting. It now renames, has a run of two Parts in one new category, and excuses only what needs the changed record. With the old rule of finding 4 put back it fails on seed 22. Seeds 200 to 289 pass.
6. A name matching over 500 templates said to prepare again, which can't help.
7. The decoder let a Part made earlier name another kind of draft as its category.
8. A comment now says a company with no email, stored as null, blocks as a blank one does.

**Impact of the fixes.** Searched `intake-server/src` for `knownCatalogueBindings`, `catalogueDetailReads`, `waitsForCatalogue`, `prior_record_` and `dependencyUnconfirmed`.

- Preparation names an unusable draft, and approval still refuses with its code.
- `retainedPreparation` works out the same reads as preparation, in the same order, so an existing record observed by Capture under the same PK keeps the stricter check in both.
- Locations and suppliers keep their refusal by code.
- Ruling out still follows `dependencies` alone: what names a record also waits for a Part that needs it.
- `/4` plans hold no catalogue, so none of these rules apply to them.

### Review round 2 (2026-12-24, `e2ae75a4`)

Nothing blocking, five small findings, all fixed.

1. The same class as round 1's fourth: a step waiting for a held one, such as a supplier part behind a held manufacturer part, was still offered. The hold now follows the whole chain, by the walk that rules out what a deleted record leaves (`withDependants`). The sequence test has a supplier part, and excuses only stock whose Part moved.
2. The choices check also blocked a Part an earlier run made, which sends no values. It moved from Review to preparation, which knows those Parts.
3. A record that couldn't be read now says to prepare again first.
4. A test covers one record that one lot names by its draft and another by its PK, in one preparation, and its rename.
5. The fake's rename cites InvenTree. #1380 notes that a value is compared as InvenTree would store it but sent as typed (#1377).

### Measurement

A throwaway script built one preparation through `buildRealServerPlan`: ten lots, each with its own new Part, new manufacturer, supplier, stock details with 200-character notes and three tags. No photos.

| Ten lots, each with                            | Drafts | Catalogue effects | Plan bytes |
| ---------------------------------------------- | ------ | ----------------- | ---------- |
| Nine parameters, no new category               | 10     | 130               | 86,501     |
| Its own new category, six parameters, two new  | 100    | 190               | 118,291    |
| Its own new category, nine parameters          | 110    | 230               | 137,401    |
| The same, one template new                     | 120    | 240               | 144,421    |
| The same, nine new templates the lots share    | 119    | 239               | 154,582    |
| Two new categories, nine parameters, three new | 150    | 270               | 163,971    |
| Its own new category, eleven parameters        | 130    | 270               | 159,521    |
| Its own new category, twelve parameters        | 140    | 290               | 170,591    |
| Its own new category, thirteen parameters      | 150    | Refused           | Refused    |

The limits are 300 catalogue effects and 262,144 bytes, so effects run out first. Lots that share a new category share its links too. Task 11 adds an estimated eight a lot, which would take the 230 case to 310. Preparation already asks for fewer lots past a limit. Task 11 measures again and decides whether to raise it.

### Pre-review impact check

Each search ran over `contracts/src`, `intake-server/src`, `intake-server/migrations` and `frontend/src`, leaving out tests.

- **Lists of effect kinds** (`create_company`, `create_location`): the capability, body, sent-body, state, deleted-record, result, preview and tree code each cover the four kinds. The frontend's `EffectOutcome.tsx`, `RoundOutcome.tsx` and `changes/model.ts` don't, and are task 12's.
- **Readers of a Part spec's observations** (`observation_id`, `.pk`): the type makes each tell a draft from an observation first. Most use `partSpecReferences`, `plannedPartSpec` or `isDraftReference`.
- **Readers of `manual_list_read_intent`:** a lot's receipts and Match's validation digest take only `lot` rows. A draft's reads have their own check.
- **`/1` to `/4` plan bytes:** `catalogue` is absent from their plans, and the decoder refuses it there. Their existing plan and digest tests pass unchanged.

### Adversarial pass

What can land between a catalogue create's calls:

| Between                               | Event                                 | Result                                                                                   |
| ------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------- |
| Preparation's list, approval          | Someone makes the same record         | InvenTree refuses the create; it stays unknown and nothing that needs it is sent (#1244) |
| Approval, first create                | Another round creates the draft       | Refused at approval; prepared again, it uses that record                                 |
| A named record's read, its create     | The record is deleted                 | InvenTree refuses the create with `Invalid pk`; unknown, as above                        |
| The create's intent, its reply        | Crash, stop, cancel or lost reply     | Unknown without a PK; never sent again or looked for by name                             |
| The reply, its confirmation           | The reply holds only a PK, or a crash | Unknown with a PK; a check confirms it, or settles it once deleted                       |
| One create confirmed, the next        | The made record is deleted            | The next create's own read proves it; everything that needs it is ruled out              |
| A category deleted, its child's check | InvenTree moves the child             | The child reads as changed and waits until it is moved back or deleted                   |
| The Part confirmed, its parameters    | The template or company is deleted    | The parameter or company part is ruled out; the Part stays                               |

Also tried: a `/5` plan with a missing, extra, reordered or cyclic draft, a draft under a `/4` plan, a create naming a PK where the plan has a draft, and choices whose digest doesn't match. The decoder or the sent-body check refuses each.

The sequence test ran on seeds 1 to 131. It gives each create a lost reply, a reply with only a PK, a twin made just before it and the deletion of each record it names, then random events between any two calls. It checks that each create is sent once, only after its needs are confirmed and read, and that whatever is offered settles the run unless an unknown has no PK. Two deliberate faults, a link sent without reading its template and a ruled-out create that didn't rule out its dependants, each failed it at seed 12.

### Open items

- **`part_category.add` isn't checked yet.** InvenTree 1.5.0 needs it to create a category or a category link (`users/ruleset.py`), and answers 403 without it, which leaves the create unknown. Designation and sign-in share `WRITE_ROLES`, which would then refuse `/4` writers for a permission they never use. Task 8, which designates `/5`, adds it. A template needs only a signed-in user, and a manufacturer needs `purchase_order.add`, already listed.
- **Refused creates (#1244)** can be reached under `/5` by a unit InvenTree doesn't know, or by someone making or deleting a record after the last check. Task 8 needs it fixed first.
- **`/4`'s text gap:** Part names, descriptions, part numbers and parameter values, and company and location names, are still sent as typed, though InvenTree cleans them or refuses them as HTML. Filed as #1377 (Medium), with a `TODO` in `effects-body.service.ts`.
- **A new supplier's clash** with a company InvenTree already has isn't looked for at preparation. Filed as #1378 (Medium), with a `TODO` in `effects-plan.service.ts`.

## `/5` catalogue creates in the interface (2026-12-24)

What Changes, Review and Added show for the four creates. No server code changed; `contracts` only exports `DRAFT_RECORD_TYPES`, so a draft's link and its record use one list.

### Decisions

- **Names.** The rows use Review's words: "Parameter templates", "Template links". A link's name gives its parameter and category, so its row only says which are "new too". A category's row says what it is under, or "Top level".

- **New companies are in the category tree.** That view left out every company, so a new manufacturer had no row there. It now leaves out only companies InvenTree has. New supplier companies from Batch settings show there too. New templates and companies follow the categories and Parts. The location tree still holds only locations, stock and attachments.

- **The case-only note** is part of its record's row, in both views. Nothing reads it to hold approval.

- **Links to a draft** use the Records address with `draft:<id>`, which the page already used for categories and templates. A retired draft has no link.

- **An Added row names what was sent**, not what the draft says now, since the two can differ.

- **A refusal that names no field** says InvenTree may already have the record. The three such refusals recorded in design D4 are all duplicates.

- **What an unknown create holds back** is listed on that create's row: the catalogue records and Parts not sent, at most eight by name. A Part stands for its records and stock.

- **A ruled-out Part** said "Not created yet", and its parameters said the Part was deleted, though it never existed. Both now say a record the Part needs was deleted. A stock result doesn't say which Part it is of, so its text covers its Part, its location and what the Part needs.

- **Parameters, manufacturer parts and supplier parts never sent** now name each record that could have gone, because a `/5` round also rules them out for a deleted template or company.

- **A value its new parameter would refuse** (`catalogue_value_refused`) links to the draft and to the lot's Part, because either can be changed. With the draft retired, only the Part is linked.

- **Refusals that carry only a code** (`prior_record_unconfirmed`, `prior_record_spec_changed`) still come from approval, and from preparing a new location or supplier. The text sends a location or supplier to Batch settings. For any other record it says to prepare the lots again, since preparation names the draft.

- **An unsent effect waiting for a changed record** names it and offers no resume. As in the server's `withUnconfirmedDependencies`, the hold passes on through steps never sent, and each names the changed record rather than the held step between. The stock line says so on its step and in the lot list. The record's own row offers the inspection that can release it.

- **A stock result names no Part**, so its lot does. The reason is left out when that lot has moved to a Part of another name since.

- **Parameters, manufacturer parts and supplier parts** are named in Added as in the preparation's rows: "Access time: 150 ns", "DQ27C256-15 · SEEQ". This applies to earlier versions' rounds too. A record another round made is named by that round's result, found by its number. The Part's draft isn't used: it can have been edited since, such as to another manufacturer with the same part number, and would then name the wrong record. When nothing names the record, the label stays as it was.

### Found and fixed

- A template link opened in Records was lost when the page reloaded: Records lists it as a parameter template but keys it by its own kind. `recordForKey` now also finds a record by its draft.

### Open items

- **Refused creates (#1244)** still can't be settled from the page. The row names the refused fields and links to the draft, and the round stays open.
- Unticking a lot leaves new templates and companies counted until the lots are prepared again, as companies already were. The tree doesn't say which lots use them, and approval waits meanwhile.

### Pre-review impact check

Searches ran over `frontend/src`, leaving out tests.

- `create_location'|create_company'`: only `EffectOutcome.tsx` lists create kinds, and it now covers the four. `RoundOutcome.tsx` picks a refused value's link by kind and does too.
- `kind === 'company'|kind === 'category'`: the matches outside `changes/` read drafts or observations, not tree rows.
- `chosenKey|initialRecord`: only `RecordsStage.tsx` compares the address with a record, through `recordForKey`.
- `issue.message`: `ApprovalCheck.tsx` and `PreparationIssues.tsx` are the two lists of preparation issues, and both use `issueText`. Review's own lot list carries no draft.
- `STATE_LABELS`, `SECTIONS` and `KIND_LABELS`: every kind in `PREPARATION_NODE_KINDS` but `attachment` has a label; an attachment's falls back to its kind, as before.

### Adversarial pass

| Tried                                                            | Result                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A draft renamed after its round                                  | Its Added row and its links keep the names sent                                |
| A draft retired after a refusal, or before an issue is opened    | No draft link; the issue opens its lot                                         |
| A link to a template an earlier round made, never observed       | Named by its draft, or "template #640" once the draft is retired               |
| A link label that doesn't end with its category                  | No "new too" line, rather than a wrong one                                     |
| A new supplier from Batch settings, whose key looks like a draft | No link, since it isn't one of the batch's catalogue drafts                    |
| The note's create missing from the preview                       | No note                                                                        |
| A lost category three creates above a Part                       | Everything in between is listed, in the order it would be sent                 |
| A held-back create that is also ruled out                        | Left out of the list; its own row says it never will be sent                   |
| A deployment before `/5`                                         | The lot is blocked with the server's reason, and Records keeps its own wording |

The fixture `catalogue-round.ts` is checked against the contracts, and its effects were compared once by hand with `supportedEffectsPreview` of the server's `cataloguePlan` fixture: the same kinds, labels, input names, order and dependency rule. Its node keys follow `preparation-tree.ts`. The existing `changes` proof page renders the same as before this change.

### Merge of the server half (`0c3dc65e2`)

Only `notes.md` conflicted. The other files merged without overlap, and `design.md`, `tasks.md` and the specs are the server half's.

**Impact check**

- `git grep "resumable\|recovery_action"` over `frontend/src`: the only offer of a resume is the button in `EffectOutcome.tsx`, shown when the server sends `recovery_action`. A held effect sends none, so its row needed only the reason.
- `git grep "\.issues"`: `ApprovalCheck.tsx` and `PreparationIssues.tsx` still are the two lists that link to a draft. Review's lot panel shows `ManualIssue` messages without links only when the operator review is unavailable, and the message names the draft.
- `git grep "target_choice_changed\|inventory_read_unavailable"`: no code branches on them, so an issue links to its draft by its `catalogue` field, whatever its code.
- `git grep "category parameter"`: only the issue fixture still used the old noun. It now says "template link", as the server does.

**Adversarial pass**

| Tried                                                                   | Result                                                                                                                          |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| A template changed after its Part was made                              | Only the value that names it waits. The Part's other values keep their resume                                                   |
| A record inspected as unreadable, or as matching                        | Unreadable waits, matching doesn't                                                                                              |
| A waiting effect that is also ruled out                                 | It says it never will be sent, not that it waits                                                                                |
| A needed record whose create is unknown                                 | The effect doesn't say it waits; the create's own row lists what it holds back                                                  |
| A refused value whose lot has left the batch, or whose draft is retired | The link that still leads somewhere stays; with neither, the lot's link is used                                                 |
| The proof rounds against `supportedEffectResultState`                   | They offered no action on any effect, which an inactive round never does. The fixture now derives each offer as the server does |
| Approval refused for a draft another round used meanwhile               | The text's way on works: preparing again returns the issue that names the draft                                                 |

### Merge of the server half's round 2 (`91464ddc4`)

No conflict.

**Impact check**

- `git grep "effectTitle\|waitingFor\|heldRecords"` over `frontend/src`: only `RoundOutcome.tsx` works them out, for every effect of a round. `EffectOutcome.tsx` only shows them.
- `git grep "Not added yet"`: one place, now in `notAdded` with the reasons that come before it.
- `git grep "earlier run"`: the issue fixture and two test names followed the server's change to "round". What is left belongs to Match and the header.
- `git grep "catalogue_value_refused\|its lot is reviewed"`: one fixture comment said Review raises it. It now says preparation.

**Adversarial pass**

| Tried                                                        | Result                                                                             |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| A supplier part behind a held manufacturer part              | Names the manufacturer that changed                                                |
| Two changed records above one Part                           | The Part and everything after it name both, once each, in the order they were made |
| A changed category whose Part was already sent, or was lost  | Nothing on the Part waits for it                                                   |
| A held step that is also ruled out                           | It says it never will be sent                                                      |
| A stock line whose lot has moved since                       | "Not added yet", rather than another Part's reason                                 |
| A manufacturer corrected in the draft after an earlier round | Still named as that round made it, not as the draft is now                         |
| A round before `/5`                                          | It has no catalogue create, so nothing is said to wait                             |

`prior_part_spec_changed` now has a message beside `prior_part_unconfirmed`, which closes that open item. The proof fixture has a supplier part, and its offers follow the longer hold. Round 4 shows it held.

### Merge of the server half's final head (`2a5d45735`)

This brings #1354, which lets sessions block approval with questions and problems. `ApprovalCheck.tsx` and its test conflicted. Both kinds of issue keep their links: a catalogue draft's come from its `catalogue` field, and the rest go by code. A lot can have both at once, since `review/model.ts` raises `catalogue_draft_refused` beside the sessions' two. A test covers that.

**Impact check**

Searched `frontend/src` with `git grep` for the four agent codes and every `catalogue_*` and `prior_record_*` code, then for `issue.code`, `issueFilter`, `countsEach` and `blockingLabel`.

| Place                                                          | Needs the other's codes?                                                                                                                                                                                                |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operator/review-model.ts`, `countsEach`                       | No. A catalogue issue is raised once per draft and lot, or once per value, so each counts as one. Beside a question the lot says "To settle", without a number                                                          |
| `operator/problem-actions.ts`                                  | Yes. Review lists `catalogue_draft_refused` as a blocking problem, and had no action for it. It now offers "Change it in Records". `catalogue_draft_unplanned` stays without one, since no edit to the draft settles it |
| `changes/model.ts`, `ISSUE_FILTERS`                            | Yes. Review lists `catalogue_draft_refused` and `catalogue_draft_unplanned` under Blocking, so their lots now open there. Preparation finds the other codes, and Review can't list them, so those stay under All        |
| `components/review/records/RecordDetail.tsx`                   | No. It shows a lot's questions and problems on its stock item. A draft's record has no lot of its own, and shows no issues                                                                                              |
| `components/review/PreparationIssues.tsx`                      | Not needed. It lists the issues of a selection with more than 100, grouped by lot and reason. A question or problem there is text without a link, as main leaves every other lot issue; only a catalogue draft has one  |
| `IssuePanel`, `DecisionPanel`, `ReviewTable`, `LotStatusChips` | No. They count with `countsEach` and take their actions from `problemActions`                                                                                                                                           |

**Adversarial pass**

- A refused draft that has since been retired, beside a question: the draft's issue opens the lot, and the question keeps its own link.
- An issue with a `catalogue` field can't be taken for a question or problem, since the sessions' issues never carry one.
- Review's problem has no `catalogue` field in the contract, so its link opens Records rather than the draft. Linking to the draft itself needs a server change.

### Coordinator's pass before review

Read every product line of the change and each screen of the proof page. Two gaps were found and fixed: a step further down a held chain said only "No effect confirmed", and a Part's parameter rows all had one name. The merge of main after the server half (#1379) brought only main's files; the one conflict, in this file, was the squash repeating this branch's text.

### Review round 1 (2026-12-24, `c1486b90`)

One blocking finding, five minor and a nitpick, all fixed.

1. **Blocking.** After a deleted category ruled out a Part and its stock line, the line's barcode, tags and photo steps said they waited for that category. The server doesn't mark those steps (`neverMade`), and `heldRecords` walked through the ruled-out line. A step ruled out now holds nothing, and a step on such a line says it never will be sent, in any version's round.
2. A held Part's reason was only on its step, headed "Create one shared Part". The Part's own row now gives it, and the step names the Part.
3. The lists of what waits, or is held back, name a link's records as `effectTitle` does, from every round.
4. A record read more than once is named by its latest read.
5. While the runner works, a create without a result no longer says to look for it in InvenTree, or lists what it holds back.
6. In a round before `/5`, a value or part number that never will be sent blames only the Part, or the manufacturer part, as before. A new supplier's row in the category tree stays for every version.
7. The fixture's `effect_certainty` is `none`, as the server works it out.

**Impact check.** `git grep "target_deleted"` over `frontend/src`: `heldRecords`, `dependantsOf`, `partNeverMade`, `stockNeverAdded`, `EffectOutcome` and `RoundOutcome`. Only `heldRecords` followed needs without stopping at it. `git grep "observations.find("`: the other uses look a read up by its ID, so only `inputName` needed the latest.

**Adversarial pass.** Tried a deleted category beside a changed manufacturer, a barcode step whose line is only waiting, a `/4` line ruled out by its location, a running round after a create was lost, and a Part result without a name.

### Review round 2 (2026-12-24, `4c623a8a`)

One blocking finding, brought in by round 1's sixth fix, and two nitpicks, all fixed.

1. **Blocking.** The page chose which records to blame by whether the round creates any. The server follows them for every `/5` plan, so a round that only uses existing records could say "the Part was deleted" of a Part never made. It now goes by the plan's version (`CATALOGUE_PLANS`), and a test covers a `/5` round without catalogue creates.
2. A refused create keeps its list of what it holds back while the runner is at work, since it already has its answer.
3. The running-round test uses the state the server reports, `recovery_required`.

**Impact check.** `git grep "isCatalogueCreate\|capability"` over `frontend/src/components/changes` and `frontend/src/changes`: every other use of `isCatalogueCreate` asks about one effect, not the plan.

**Adversarial pass.** Tried a ruled-out Part and value without any catalogue create, on `/5` of the owned fake and of a designated server, and on `/4`. A run that names no plan keeps the older text.

### Review round 3 (2026-12-24, `dda54a2e`)

Nothing blocking. The reviewer went through every text for a deleted record, and one nitpick is fixed: a supplier part can be ruled out by the company its manufacturer part names, and its text now covers that.

### Demo recording (2026-12-24)

Recording the demo showed four things in the real app.

- **Fixed here.** A template link's row repeated its name in a sentence too long for the tree, so it wrapped away from its label. It now says only which of the two records are new too.
- **Pre-existing, left open:** a finished round counts as needing attention (#1401), and Changes says for a moment that a new round or preparation is unavailable (#1402).
- **Pre-existing for Parts, left open:** Records still marks a record New after a round creates it (#1403). Catalogue drafts show it too since #1379.

## PR-J: `/5` changes to existing Parts (2026-12-24)

Task 11, the server half. The pages are task 13 (PR-L). The design is D5 and its state table rows.

### Findings before the build

- **Silently dropped.** Records listed Research's name, description, category and MPN for an existing Part as not supported, but left out a value for a parameter InvenTree already fills, which `review-records` forbids. `research/1` has no supplier field, so a supplier part is always the operator's choice.
- **No new list path.** The transport already listed a Part's parameters, manufacturer parts and supplier parts, but didn't check company part rows against the Part and company asked for. It does now, so such a list can prove absence.
- **A refused update stays unknown.** Only a 200 with the planned row confirms, and a 400 stops the run before its stock. So preparation and the executor check first what they can. Units stay with #1380.
- **Locked Parts.** InvenTree refuses to save a locked Part's parameters while `PART_ENABLE_LOCKING` is on (`check_parameter_save`, part/models.py). Company parts have no such check.
- **CLI.** A stock import never changes an existing Part's parameters. Only supplier imports do, with `--update-parameters` and no expected value.

### Decisions

The coordinator took these on 2026-12-24.

1. **Absence is per company.** When InvenTree has another number for that company, preparation blocks and names it, so the operator can drop the choice.
2. **Something already there** at preparation plans nothing; at apply it is a conflict. Values compare exactly as InvenTree returned them. If only the manufacturer part exists, the supplier part names that row.
3. **Three kinds, one capability kind** (`existing_part_change`).
4. **`expected` from the page proves nothing.** Preparation and the executor rely on their own reads.
5. **Any decision that adds to an existing Part** can carry changes, a Part the operator chose included.
6. **Choices, checkbox values and the lock** are checked by one helper at preparation and in the executor. `/5` fills went through it cheaply, so they are checked too.
7. **Two PRs.** Task 13 is new, and task 8 waits for it.

### Departures

- **More conflicts than planned:** `part_locked` and `parameter_value_refused`, since the executor makes the same checks as preparation.
- **A supplier part whose manufacturer part conflicted** has its own result field, `dependency_conflict`, and a refused change names what InvenTree holds in `existing_record`, so a page needn't guess what to blame.
- **`GET …/records/existing/parts/{part_pk}`** gives what a Part holds, rather than adding lists to the mapped-record read, which is limited to names and descriptions.
- **The fake** now gives InvenTree's 400 for a value outside a template's choices and for a company without the role, both read from 1.5.0's source. It also gives `template_detail` with a parameter whose template is held.
- **No baseline run.** Task 11.1 is unticked: the gaps fill, records and `/5` tests were first run with part of the change in place.

### Deferred limits

Follow-ups for the PR body. None is built behaviour that breaks.

- **A second number for one company.** The CLI adds a second MPN beside an existing one; the app blocks. Task 13's page says which number is there.
- **A SKU already on another Part** isn't looked for, for new or existing Parts. The CLI skips that line.
- **A template with a selection list** can't be used for a change: its allowed values aren't in the template's reply, so the change is refused.
- **A locked Part is refused even where `PART_ENABLE_LOCKING` is off**, since the app doesn't read InvenTree's settings.
- **More than 100 rows** can't be proved in one page, so a Part with more parameters can't be changed. The same limit holds for fills.
- **A batch without the Match step** can't use changes, since that step's validation makes the reads.
- **A planned value someone else set** counts as this run's when the run crashed between its intent and its send, since that can't be told from a lost reply. InvenTree holds the approved value either way. A fill of an empty row does the same.
- **The write window.** An edit made between the last read and the write is overwritten, or gains a second company part. InvenTree has no conditional update.

### Measurement

A throwaway script built one preparation through `buildRealServerPlan` and read it back with `decodeEffectsPlan`: ten lots on ten existing Parts, each adding a manufacturer part and a supplier part, with 200-character notes and two tags.

| Ten lots, each with                                             | Catalogue effects | Plan bytes |
| --------------------------------------------------------------- | ----------------- | ---------- |
| No parameter change, no draft                                   | 20                | 22,247     |
| Three changes                                                   | 50                | 35,147     |
| Nine changes and a drafted manufacturer                         | 120               | 66,576     |
| The same, new values of 256 characters over old ones of 256     | 120               | 155,856    |
| The same, new values of 256 characters over old ones of 500     | 120               | 199,776    |
| Fifteen such changes and a drafted manufacturer                 | 180               | Over       |
| Twenty-seven changes of 8 characters and a drafted manufacturer | 300               | 143,976    |
| Twenty-eight                                                    | 310               | Over       |

The limits stay at 300 effects and 262,144 bytes. Past either, preparation asks for fewer lots (`effects_capacity`). A lot targets a new Part or an existing one, so these replace the 230 of a new-Part lot's plan and don't add to it. Changes have their own section, since fills allow 32 a preparation.

### Pre-review impact check

Each search ran over `contracts/src`, `intake-server/src`, `intake-server/migrations` and `frontend/src`, leaving out tests.

- **Places that name a step kind** (`parameter_fill`, `create_manufacturer`). In `contracts/src`: `effects.ts`. In `intake-server/src/execution`: `schema.ts`, and in `effects/` `catalogue-plan`, `catalogue-records`, `deleted-parent.service`, `deleted-records`, `effects-capability`, `stage-effects-apply.service`, `stage-effects-scope` and `state-rules`. In `inventory/`: `transport.ts`. In `review/`: `effects-preview`, `preparation/preparation-tree` and `stage-plan.service`. Each covers the three kinds, except `stage-effects-scope`, which is gaps fills only, and `catalogue-plan`, which is creates only. `frontend/src/changes/catalogue-results.ts` is task 13's.
- **Places that name a conflict** (`parameter_filled`, `part_missing`, `own_record_missing`): `effects.ts`, `schema.ts`, the migration, `effects-state.service`, `deleted-parent.service`, `stage-effects-apply.service` and the frontend's `EffectOutcome.tsx`, whose type makes it name all five new ones.
- **Places keyed on the plan's version** (`FIFTH_EFFECTS_VERSION`): the encoder, decoder, capability, fill checks, plan builder and preparation tree. None asks whether a plan has any changes to decide what its version allows.
- **Readers of a parameter confirmation** (`fillConfirmations`, `parameterConfirmations`): a change is not a fill, so the readers of fills (field questions, datasheet material, Match's confirmed fills) leave it out. The records read, Capture's edit check and review facts read both.
- **`/1` to `/4`:** their plans have no `existingPartChanges`, and the decoder refuses one. Their byte and digest tests pass unchanged, a lot without changes has the same review facts, and a `/4` fill makes the same reads as before.
- **Rules shared by preparation and the executor:** `parameterFinding`, `absenceFinding` and `valueRefusal`. Neither has its own copy.

### Adversarial pass

What can land between a change's calls:

| Between                                  | Event                                            | Result                                                                      |
| ---------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------- |
| Review, preparation                      | The value, lock, template or company changes     | Blocked, naming which                                                       |
| Review, approval                         | The operator edits or clears the choice          | The review no longer counts; the lot is reviewed again                      |
| Review, preparation                      | The lot's Part is changed                        | The choice waits; it counts again if the Part is chosen again               |
| Approval, the step's reads               | Anyone changes, deletes or adds the record       | A conflict naming what InvenTree holds; the stock is still added            |
| The same                                 | Someone sets the very value planned              | `existing_value_changed`: this run didn't write it                          |
| The last read, the write                 | Someone edits the value                          | Overwritten; no conditional update                                          |
| The same                                 | Someone adds a company part with another number  | InvenTree keeps both                                                        |
| The same                                 | Someone locks the Part or deletes a named record | InvenTree refuses the write; unknown, and the run stops                     |
| The write, its confirmation              | Crash, stop, cancel or lost reply                | A change is settled by reading its row; a create without a PK stays unknown |
| Manufacturer part settled, supplier part | The manufacturer part conflicted                 | Ruled out as `dependency_conflict`, never sent without its maker            |
| The same                                 | The manufacturer part this run made is deleted   | Ruled out as `target_deleted`                                               |

Also tried:

- **Two lots** with one value, different values, a fill beside a change, one company by observation and by draft, and different numbers.
- **Values** with outer spaces, HTML, the value already there, and 256 and 500 characters.
- **Lists** refused, miscounted, repeating a row, longer than a page, or holding another Part's or company's row.
- **`/5` plan bytes** with a change missing its step, a repeated target, an unselected Part, an unknown field or a missing draft. The decoder refuses each.
- **`expected` from a page** that names another row, or a value InvenTree never had. Preparation blocks it.

What it found, each fixed: the fake answered 501 to a value outside a template's choices and to a company without the role, where 1.5.0's source gives a 400, so a race the test reached could not be told from a gap in the fake; and the sequence test stopped following recovery offers once a changed row was deleted.

### Guards proved by removing them

Each was taken out alone, the named test failed, and it was put back.

| Guard removed                                                       | Fails                                                                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The executor's value comparison                                     | Scenario and sequence tests                                                                |
| Its lock check                                                      | Scenario and sequence tests                                                                |
| Its company part list                                               | Scenario and sequence tests                                                                |
| The complete-list proof                                             | Scenario test                                                                              |
| Ruling out after a manufacturer part's conflict                     | Scenario test; sequence test by coverage                                                   |
| A supplier part waiting for its manufacturer part                   | Unit test                                                                                  |
| The `/5` fills' lock and template checks                            | Sequence test                                                                              |
| Preparation's value comparison, lock check and template check, each | Preparation tests                                                                          |
| Preparation's unread list, another number and company role, each    | Preparation tests                                                                          |
| Two lots having to agree                                            | Preparation tests                                                                          |
| Approval's rebuild from the retained reads                          | Preparation tests                                                                          |
| The changes in a lot's review facts                                 | Unit test. The preparation tests still pass, since an edit also moves the batch's revision |

### Seed search

The sequence test (`apply.service.existing-parts-sequence.integration.test.ts`) lands 31 kinds of event before the run or between a step's last read and its write, then random ones between any two calls. Its default seeds, 1 to 39 then, reach every kind of outcome.

The wide search ran seeds 29 to 68 and 101 to 458, in parts. Two failed, both on the test's own model, and both pass since:

- **Seed 266:** a crash before the send, then someone set the planned value. The check confirmed it (see the deferred limits).
- **Seed 399:** the Part was deleted between its own read and its parameter list. InvenTree deletes a Part's parameters with it and doesn't check the Part in that list, so the change settles as `parameter_missing`, which is true, and sends nothing.

### Coordinator's pass before review (2026-12-24)

Read the executor's rules, the plan decoder, Capture's edits, the migration, preparation's scope and the review facts, then tried to break them.

- **A change on a lot that isn't selected** can't block the others: material holds only the selected lots' changes.
- **A manufacturer draft an earlier run made,** beside another lot that names the same company by its record: both have one key, so they become one step.
- **A lot whose Part is changed after a choice:** the old choice can't be cleared from the new Part, but it counts for nothing until that Part is chosen again.
- **A manufacturer draft in use** by a choice can't be retired, retired lots aside.
- **A deleted template with an expected row** goes on to the parameter list, which settles it as `parameter_missing`. A fill of a new row has nothing to name, so nothing is sent and the run stops.

Nothing needed a fix. The sequence test's 39 default seeds took about four and a half minutes on a loaded machine, in line with the longest sequence tests in the integration tier.

### Review round 1 (2026-12-24)

On `b97dbc1fc`. One blocking finding and four smaller ones, all introduced by this change except where said.

| Finding                                                                                                                                                       | What was done                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 🟠 A parameter change InvenTree refuses never settles ([#1417](https://github.com/MitchReyno/InvenTree-Importer/issues/1417)).                                | Left, with its reason and owner in the open items below. D5 no longer says a change's own read settles every reply. The sequence test counts a refused update apart from a lost reply.                                                                                                                 |
| 🟡 Preparation read a list of up to 512 KiB, and the executor 64 KiB, so a Part between them stopped every run without a reason. Pre-existing for gaps fills. | One bound, `LIST_BODY_MAX_BYTES`, and one function for the executor's list reads (`performListRead`), fills included. The journal already keeps the size and digest alone of a reply over 64 KiB, so a conflict found on one has no `existing_record`.                                                 |
| 🟡 A company that lost its role, or a Part no longer purchaseable, stopped the run without a reason, before its stock.                                        | `company_role_missing` and `part_not_purchaseable`, recorded against the read that showed it. The run goes on. New-Part creates still stop.                                                                                                                                                            |
| 🟡 A Part that isn't purchaseable got `absence_unproved` and "prepare again".                                                                                 | Preparation reads the flag by the executor's rule (`company-part-target.ts`) and blocks with `part_not_purchaseable`, a drafted manufacturer's part included. The changes are now read even when the lot's Match validation is incomplete, or this Part's would never be reached (see the open items). |
| ⚪ A fill whose template was deleted was called a changed value.                                                                                               | Its own state and issue, `parameter_template_deleted`, for a change too.                                                                                                                                                                                                                               |

**Impact check.** Each search ran over `contracts/src`, `intake-server/src`, `intake-server/migrations` and `frontend/src`, leaving out tests.

- **Places that name a conflict** (`manufacturer_part_present`, `EffectConflict`, `SupportedConflictReason`): `effects.ts`, `schema.ts`, migration 0098 and `EffectOutcome.tsx` name both new reasons. `existing-record.ts` gives them no record, since the cause is the company or the Part itself. `effects-state.service`, `effects-journal.service`, `supported-assessments.repository`, `parameter-change`, `company-part-absence.service` and `stage-effects-apply.service` pass any reason through, or name only their own.
- **The executor's list reads** (`matchList`): the fills, the parameter change and the company parts all go through `performListRead`. No other call remains. Their retained request bytes are the same.
- **Readers of a kept reply:** `existing-record.ts` treats a missing one as nothing to name. The rest read replies to creates, scans, tags and 404s, whose bound hasn't changed.
- **Callers of the create preconditions:** `effects-apply.service.ts` alone. A `/1` to `/4` plan and a new Part's company parts can't get a conflict from it, since the rule asks for the two new kinds.
- **Readers of a Part's flags** (`partLock`, now `partFlags`): what Records shows of a Part, and preparation. Both take the flags from one Part detail read.
- **Order.** The company is read before the Part, and both before the list, as before. Preparation reads the Part once, before any company, also for a lot with only company parts, which didn't read it before.
- **What clears a conflict:** nothing, as for the others. Giving the role back no longer resumes the step, and a later round plans it again.

**Adversarial pass.**

- **The role or flag goes between the detail read and the list:** the list is refused, nothing is sent, and resuming reads the cause. **Between the list and the create:** InvenTree refuses it and it stays unknown (#1244).
- **A drafted manufacturer** this run made loses its role before its manufacturer part: a conflict, and the supplier part is ruled out as `dependency_conflict`.
- **The supplier loses its role** after the manufacturer part was added: only the supplier part conflicts.
- **A Part detail without `purchaseable`** is unusable, so the run stops and preparation can't prove anything.
- **A list of 97 parameters of 500 two-byte characters** proves a change and a fill, and shows a changed value.
- **One byte over 512 KiB** is lost in the executor and unavailable in preparation.
- **A Part Match itself found.** This is where preparation still said `absence_unproved`: Match's own lists are refused, the validation is incomplete, and the changes weren't read. Fixed as above.

**Guards proved by removing them.** Each was put back.

| Guard removed                                             | Fails                       |
| --------------------------------------------------------- | --------------------------- |
| The executor's role conflict                              | Scenario and sequence tests |
| Its purchaseable check                                    | Scenario and sequence tests |
| Going on after such a conflict                            | Scenario tests              |
| The shared list bound                                     | Scenario tests              |
| Preparation's purchaseable check                          | Preparation test            |
| Reading the changes when Match's validation is incomplete | Preparation test            |
| The deleted template's own state                          | Unit test                   |

**Seed search.** The test gained two events, the manufacturer losing its role and the Part no longer being purchaseable, and an outcome for a refused update. It no longer waits for a role to be given back: once nothing is unknown, nothing may be left to resume. The default seeds, now 1 to 42, reach every outcome in about five minutes, and seeds 43 to 132 pass.

**Open items, introduced:**

- **#1417** (closed by the merge with task 14, below). An operator changes a value to `4.7 kV` where the template's unit is `ohm`. InvenTree answers 400, the step stays unknown, its check finds the old value, and the stock isn't sent. The task that fixes #1244 adds one rule for refused writes and will cover updates; a second one here would break "one rule, one place". Task 8 needs it before `/5` is provisioned.

**Open items, pre-existing:**

- **Match can't read a Part that isn't purchaseable.** It lists the Part's manufacturer and supplier parts to say what it lacks (`partGaps`, #305), InvenTree refuses both lists, and the lot's whole Match is unavailable, for stock alone too. A Part the operator chose by hand is not affected. Filed as #1419, pre-existing: Match has no way yet to say that company parts don't apply, and leaving them out would tell the operator the Part has them.

### Coordinator's pass on the round 1 fixes (2026-12-24)

- **A conflict found before the list read** settles the step as the list's own conflict does, so a supplier part waiting for its manufacturer part is still ruled out.
- **New-Part creates** pass through the same function, now with three outcomes. Only the two new kinds can get a conflict from it; the others still stop the run.
- **A company deleted, or a Part detail without the flag,** still stops the run, since neither proves a role or a flag.
- **Reading the changes when the rest of the validation failed** can't make a lot ready: the validation stays unavailable, which blocks it whatever the changes say.
- **The larger list bound** covers the gaps fills of `/3` and `/4` too. Their requests are the same; only a reply between 64 and 512 KiB is now read instead of stopping the run.

Nothing needed a fix. Match's own trouble with a Part that isn't purchaseable is #1419.

### Review round 2 (2026-12-24)

Nothing blocking on `8eb2b7ea0`. All the round 1 fixes hold, and #1417 is gated by task 8. Two nitpicks:

- **The way out of a refused change** was put too narrowly: a check also confirms once someone enters the approved value in InvenTree. The design, `effects.md` and #1417 now say so.
- **#1417 names task 14,** which arrives with the branch that fixes #1244. That branch's sequence test must assert that a refused update is never left unknown, since the one here deletes the parameter to get past it.

### After review: unit coverage (2026-12-24)

CI's Coverage job holds each new file to 80% from unit tests alone. `existing-part-choices.service.ts` had 27.5% and `company-part-absence.service.ts` 52%, since database tests cover them. Unit tests now run every line of both. No product code changed.

## PR-L

Task 13, the pages for changes to existing Parts. The server half is task 11 (PR-J).

**Departures.**

- **`match_target.lot_ids`** joins the Records contract. A Part's record also covers lots whose Match isn't decided, and the record didn't say which lots its decision was for. The page offers changes only for those lots.
- **`purchaseable`** joins the read of what a Part holds, null when the Part wasn't read.
- **A confirmed change's label** falls back to the batch's latest read of the template. Research may propose nothing for it, and Records then had only `Parameter 211`.
- **Confirming reads the template first** when the batch hasn't. If that read fails, nothing is confirmed and the value stays in the box.
- **`parameter_value_refused`** now reads "InvenTree would now refuse this value, or keep it differently". The server also gives it for a value InvenTree would convert.
- **A proof page**, `frontend/tests/fixtures/changes-existing-part.html`, shows the Changes states, since no deployment runs `/5` until task 8.

**Surprises.**

- **The refusals of a parameter fill** weren't listed as definite, so a refused one was treated as a write that may have landed. The changes use the same command, so both now have a message and are definite.
- **A supplier part whose manufacturer part conflicted (`dependency_conflict` then, `not_sent_because` since task 14) needs no rule in the holds or in "Not sent, because they need it".** Its manufacturer part has a conflict of its own, which ends both chains. A guard for it was written and removed, since no state could reach it.
- **`inventory_read_unavailable` and `target_choice_changed`** are shared codes. With a draft they open the draft. With a lot and no draft they are only ever about its existing Part (`existing-part-scope.ts`). Without a lot they link nowhere, as before.

**Impact check.** Searches over `contracts/src`, `intake-server/{src,tests}`, `frontend/{src,tests}` and `e2e`.

- **`match_target`:** made in `records-projection.ts` alone. Its readers are `RecordDetail`, `ExistingPartFills` and the new components. The server's `match_target_*` codes are something else. The tests that build one have `lot_ids` now.
- **`ExistingPartHoldings`, `existingPart`:** made in `holdings.ts` alone, read by `useExistingPart` alone.
- **`isCatalogueCreate`, `PART_VALUES`, `heldBack`, `effectTitle`:** `catalogue-results`, `catalogue-holds` and `RoundOutcome`. The holds and `heldBack` now ask `madeForOthers`, which adds the manufacturer part. `refusalText`, the lost-create text and `fixPlace` keep asking for a catalogue create, so refused and lost writes read as they did.
- **`draftIssueLinks`:** `ApprovalCheck` and `PreparationIssues`, which both get "Open Part".
- **`companyChoices`:** moved out of `SourcingEditor`, which uses it with the new editor.
- **`DEFINITE_REFUSALS`:** read through `isDefiniteRefusal`, by every batch edit.

**Adversarial pass**, by when something changes and what the operator then sees.

- **Between the read and the confirm.** InvenTree's value moves: the server can't know, preparation gives `existing_value_changed`, and the issue opens the Part. Reopening the record, or "Read InvenTree again", shows the new value beside the draft with Keep and Take. Another tab confirms first: the server refuses the old `base` and the draft stays, with the same choice.
- **During the confirm.** The template read or the save is under way: the box, Confirm and Clear are disabled. A failed template read confirms nothing.
- **After the confirm.** InvenTree's value moves again: the record says what it is now and asks for the value to be confirmed again or cleared. It moves to the confirmed value: the record says approval changes nothing, and preparation plans nothing.
- **The Part is locked, deleted, not purchaseable, has over 100 rows or can't be read.** The page says which, offers nothing that depends on it, and still lets a confirmed change be cleared.
- **Between the review and the approval.** Each blocking code opens the Part's record. A lot with no Part, or an issue with no lot, gets no wrong link.
- **Between the approval and the run.** Each conflict names what InvenTree held, or only its record number when the value couldn't be sent, or neither when the reply wasn't kept. The row links to the Part in InvenTree and to the choice in Review.
- **During the run.** A lost manufacturer part names the supplier part it holds back once the runner has stopped. One found changed is named as what the supplier part waits for. One that conflicted is blamed by name, and the supplier part is never shown as waiting.
- **A supplier part of no manufacturer part** no longer blames one when what it needs was deleted. Found in this pass.

**Guards proved by removing them.** Each was put back, and each removal failed a test: a hold stopping at a conflict, the manufacturer part as a holder, the company parts in what is held back, a shared code on a draft opening the draft, the Review link on a conflict, and the supplier part of no manufacturer part.

**Limits.**

- A batch holds a bounded number of observations. At that bound a template it hasn't read can't be, so its change can't be confirmed.
- Refused and lost writes kept their earlier texts here. Task 14's merge gives them their own (#1244, #1417).

**Open item, pre-existing (#1424).** `ParameterFillEditor` leaves its Clear button enabled while another save on the record runs. The new editors disable theirs.

### Coordinator's pass before review (2026-12-24)

Read every page rule against the server code it relies on, then tried to break them.

- **The live wiring.** The app's Records client has the Part read, and the inputs the Added texts use (`expected`, `data`, `MPN`, `SKU`, each `..._operation_key`) are the ones `existingPartEffects` writes.
- **A value that moves while a draft is open** turns Confirm off until the operator keeps or takes it, and what is sent as `expected` is then the value last shown.
- **A deployment without `/5`** makes no Part read. It shows only choices confirmed earlier, so they can be cleared.
- **An issue with a shared code and no lot,** such as a target read that ran out of time, gets no link to a Part it isn't about.
- **A company part from a drafted maker** has no record to compare with what the Part holds, so nothing is refused early. Preparation still checks it.

Nothing needed a fix.

### After review, round 1

**The rule.** Once an editor in "Changes to …" holds an unsaved change, no read of InvenTree or of Records unmounts or resets it. It stays shown, disabled, with the reason, until it is saved or discarded. `useLastShown` keeps the rows a later read leaves out, and `useDirtySources` says which of them still have something unsaved. The Part is in each key, so a draft is never taken for another Part's.

**Findings and fixes.**

1. **A read that says less dropped a typed company part.** The editor and its picker now stay, disabled, with "Discard".
2. **Match looking again dropped the whole section.** The section now stays for every Part record. The record gives no reason for a missing target, so the page says only that Records has no Match decision for that lot now, and that what was confirmed is shown again if Match decides for the same Part. For another Part the old draft stays under its own lot and Part name, beside the new Part's own editors.
3. **"Open Part" on `/3` and `/4` too.** `parameter_choice_required` is given for those targets as well, so their issue also gains the link. Kept, since the choice is made on the same record.
4. **A confirmed change's detail contradicted what InvenTree has now.** The moved text replaces it. A chosen company part had the same fault with "already has".
5. **A stale fill and a change blocked each other.** The change is disabled while a fill is confirmed for that lot and parameter, and says where to clear it.
6. **Focus and announcements.** A clear or discard moves focus to the section unless the operator has moved it. The reasons are in one status region that is always there.
7. **The lot is named** whenever the record covers more than one.

**Found by the same rule.**

- **Fills** had the first fault (pre-existing, #316) and are fixed with the same helper.
- **A record that leaves the batch's records** closed with its drafts. It now stays open, disabled, with "Discard changes".
- **A late reply cleared another editor's guard.** A clear was under way when Match withdrew the lot, and its reply came after the operator typed in the editor that replaced it. An editor that has closed no longer reports (`useFieldDraft`). Found by a deep run of the sequence test.

**Impact check of the fixes.** Searches over `frontend/src`, leaving out tests.

- **`match_target`, `part_changes`, `fills`:** read by `RecordDetail`, `ExistingPartChanges`, `ExistingPartFills` and `part-lots`. All now go through the kept rows.
- **`reportFor(`:** the two sections report as one source each, and nothing reads those names.
- **`useFieldDraft`, `useDraft`:** nine editors use them. The hook is the one place that reports after a reply, so all nine get the fix.
- **`selected` in `RecordsStage`:** a kept record is disabled, and only its own key can bring it back.

**Adversarial pass.** `ExistingPartChanges.sequence.test.tsx` mixes edits with reads that say less, Research and Match running again, another Part and another tab, some of them while a save's reply is still to come. CI runs 12 seeds, which reach every event; 30 took twice its time limit there. 300 passed locally at first, and 120 with the seeds it has now. A further pass by hand:

- **A returning target** is read again before anything can be confirmed.
- **The proposal behind a draft leaves Records** and InvenTree can't be read: the editor keeps its value and its name.
- **One lot of two loses its decision:** only that lot is disabled, and only it is named.
- **Guards proved by removing them:** ten, one at a time. Each removal failed a test.

**Limits.**

- A record first opened while Match has no decision says nothing about changes confirmed earlier, since the record doesn't carry them.
- **Pre-existing (#1426), from #1347.** `useFieldDraft` shows an accepted value until it reads something other than what it was saved over. If another tab puts the old value back before that read, the field goes on showing the accepted one until the record is reopened. No unsaved work is lost.
- **Pre-existing (#1427), from #108.** `PartEditor` and `SourcingEditor` close with their drafts when another tab maps the Part to an existing one.

**Coordinator's pass before round 2.** Read each fix against what now mounts for longer.

- **The Part changes while the section stays.** The read's key holds the Part, and `useFreshRead` mounts again for a new key, so nothing can be confirmed over a read made for the last one.
- **The target goes and returns.** The read is off meanwhile, and must succeed again first.
- **A record that leaves and another is opened.** The kept record is held by its own key, and leaving it asks about the unsaved changes as before.
- **A reply after the editor closed.** It no longer reports, and the closing itself has already cleared its guard.

Nothing needed a fix. The two older faults above were filed.

### After review, round 2

All six findings held. Each has a regression. All but the fourth's were seen to fail first; the fourth's was written with its fix.

1. **An away lot was called "this lot".** With Lot 2 gone and one lot left, the message read as Lot 1's. A lot is now always named, even a record's only one, and each sentence names only the lots it is true of. A record's only lot is headed too while another lot's changes are still shown.
2. **The dropped record's alert promised too much.** It now says the record is shown as it was last read, and to copy anything still needed. "Unsaved record changes stay" is left out of the stale banner for such a record. The stock editor's own loss is #1427, marked where it is.
3. **A dropped Part was still read.** It isn't now. The lookup of current values stays: the server leaves out a record the batch no longer has, and the page then shows nothing.
4. **The undecided warning said too much.** What was confirmed is mentioned only where something was. With nothing confirmed or unsaved the tone is `info`.
5. **Focus fell to `body`.** A section that goes while focus is in it hands it to the record's title (`useFocusOnLeaving`). "Discard changes" moves it to the title, or to the record list when the record goes.
6. **A confirmed change blocked a fill.** The fill is now disabled until the change is cleared. One helper, `waitsFor`, holds the rule for both directions. The confirmed one never waits, so its Clear button is always there.

**Every sentence, by state.** "P" is the Part the lot was decided for, and "names" are the lots the sentence is true of.

| State                              | Nothing done                                  | Confirmed                                                  | Unsaved                                                        |
| ---------------------------------- | --------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------- |
| Undecided: P is still the record's | No Match decision to use P for names (`info`) | Also: shown again if Match decides for P                   | Also: kept below                                               |
| The lot left, and the record has P | Nothing                                       | No longer uses P for names; isn't applied from this record | No longer uses P for names; kept below, can't be confirmed now |
| The record uses another Part       | Nothing                                       | The same, and which Part it uses for which of the lots     | The same, and which Part it uses for which of the lots         |
| The record uses no Part            | Nothing                                       | As for a lot that left                                     | As for a lot that left                                         |
| The record is gone                 | It closes                                     | It closes                                                  | Shown as last read; copy what you need                         |

One lot or two changes only the names. With one confirmed and the other unsaved, each sentence names its own. The table is a test (`part-lots.test.ts`).

Reading them against the code found five more, all fixed:

- **"Isn't applied" may be untrue** of a lot that uses P in another record, so it says "from this record".
- **"One approval changes …" and "Confirmed"** still showed in the editor of a lot that is away. It now says "Confirmed; not applied here now".
- **"One approval makes the changes confirmed here"** showed where the deployment can't apply them, and over away lots alone.
- **The section's heading** could name a Part whose draft is only being kept, over a lot headed without its Part.
- **A fill no longer listed** didn't name its lot.

**Impact check.** Searches over `frontend/src`, `contracts/src` and `intake-server/src`.

- **`part-lots`:** read by `ExistingPartChanges`, `LotPartChanges`, `ExistingPartFills` and the two change editors.
- **Places that say "One approval":** the contracts' `detail` texts and `ExistingPartChanges`. Each editor that shows a `detail` now checks that its lot is current.
- **`confirmed` on fills and changes:** both directions go through `waitsFor`. Company parts have a table of their own, so nothing else shares a confirmation.
- **`readPart`, `titleRef`:** passed by `RecordsStage` alone. A `RecordDetail` without a title ref uses its own.
- **`discardChanges`:** used by both alerts, and no other caller.

**Adversarial pass.**

- **The sequence test** now has a lot leave and return. It checks that a message never names a lot Records decides for, that later sentences name only lots the first does, and that a lot headed without its Part is under its own Part's heading. 300 seeds pass.
- **A fill and a change** can't both wait, whatever the server sends.
- **A section that renders again with focus in it** doesn't give it up, nor does one that goes while focus is elsewhere.
- **Guards proved by removing them:** sixteen, one at a time. Five weren't covered at first and have tests now.

**Limit.** When a clear is accepted and Match withdraws the lot before the next read, the message still counts the cleared change as confirmed, since that is what Records last said.

**Coordinator's pass before round 3.** Read each sentence in `awayNotice` for one lot and two, and each caller of what moved.

- **`waitsFor` compares the Part,** as the server's `requireFillBase` does, so a confirmation for the last Part holds nothing up on this one.
- **Opening another record with focus in a section** moves focus to a title that then goes too, which leaves it where it was before this change.
- **A lot retired as well as away** is named "a retired lot", which reads in each sentence and heading.

Nothing needed a fix.

### After review, round 3

Nothing blocked. Three of its four points are fixed, and one is filed.

1. **A fill confirmed before the lot was decided again can block a change,** and Records doesn't list it for an "Add stock" lot. Filed as #1428 (introduced here, Low): it needs a value set outside the app and a second decision on one parameter, and showing it needs a new field on the Records contract. Deciding "Fill what's missing" again and clearing it gets around it.
2. **An editor's own Discard could close a dropped record** and leave focus on `body`. It now goes to the record list.
3. **A dropped Part's record still said approval applies its changes.** It now shows only what is unsaved, for changes and fills alike.
4. **A comment in the sequence test** is back above the line it explains.

**Impact check.** `dropped` is set by `RecordsStage` alone and read by the two sections. `RecordDetail` has no other caller that can keep a record the batch lost.

**Adversarial pass.** Four breaks were tried one at a time, and each failed the new test: no focus on the list, lots or fills left current, and the approval line kept. The focus moves only when nothing else has it.

### After the first look in a browser

Six texts contradicted each other or the page. Findings 1 and 6 are partly older than this change, and the rest came with PR-J and PR-L.

1. **A value to fill was also "Not supported yet".** `saysChange` skipped values offered as changes, but not those offered as fills. It now reads both. (Pre-existing.)
2. **A change already made still read "Confirmed".** The pill is now "InvenTree has this already", and its sentence "Nothing is left to do here." Clear stays.
3. **The pill stayed green once InvenTree moved.** It is now amber: "Needs confirming again", "Needs choosing again" for a company part, or "Needs clearing" when the parameter is gone or can't be changed here.
4. **Ready to add said "Supplier part · none → …"** of a Part that has another. A new company part is now only its own row, and the Part isn't an update for it. What a Part does gain says "Adds Image: …". Other attachments had the same fault. (Pre-existing for attachments.)
5. **Blocked messages gave IDs.** They now name the parameter as the batch last read its template, and say what InvenTree has now when one other value was read. The older fill message, "no longer lists parameter 7 as missing", does too.
6. **Ready to add said a value twice and ran changes together.** A parameter's row is now "Tolerance", then "5% → 1%". A Part's changes each have a line. By type, a row says which existing Part it is on, since the Part's own row no longer lists it.

A dropped record also showed an empty "Changes to …" section when its only unsaved change was elsewhere. It now shows only lots with unsaved changes.

**One rule for the pill and its sentence.** `changeStanding` gives both from one state, for parameters and company parts, and `ChangeHead` shows them together.

| State                            | Pill                                                           | Sentence                                                           |
| -------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------ |
| Not decided for this record now  | Confirmed; not applied here now                                | None                                                               |
| The deployment can't apply it    | Confirmed; not applicable here yet                             | Why                                                                |
| The section says why it can't be | Confirmed; can't be applied now                                | None                                                               |
| This page couldn't check it      | Confirmed; not checked here                                    | Preparing checks InvenTree again                                   |
| InvenTree has it                 | InvenTree has this already                                     | Nothing is left to do here, or what still uses a manufacturer part |
| InvenTree has something else     | Needs confirming again, Needs choosing again or Needs clearing | What it has now, and what to do                                    |
| As it was confirmed, or not read | Confirmed                                                      | What one approval does                                             |

**Impact check.** Searches over `frontend/src`, `contracts/src`, `intake-server/src` and `intake-server/tests`.

- **`saysChange`:** one caller. Images and datasheets are never listed as unsupported.
- **`parameterStateIssues`, `parameterChoiceIssue`:** called for changes and for fills, and both pass the names. A company's issues already named it.
- **`ChangeFacts`:** `held` is retained with a lot's validation. Only the first `changed` parameter has one, and that blocks the lot, so no plan is built from it.
- **`changes` on tree rows:** written for changes, fills and attachments, and read by `changeLines` alone. `accountsForPlan` goes by row keys, which are unchanged. Plans and previews are too, so no stored plan's bytes move.
- **`heldFrom`:** used for the choice and for a draft. A maker drafted here and made by an earlier round is now found by its name.

**Adversarial pass.**

- **Many values moved at once.** A lot's retained findings hold at most 64 KiB, and forty long values would have passed that and failed the preparation. Only the first moved value is kept, since the message names only that one.
- **The longest name and value, with 299 others,** still fit the issue's 256 characters.
- **Two rows for one template, an emptied value, or the same value in a new row** give no value, and the message says only that it changed.
- **A draft beside a choice.** The pill and its sentence stay about what is chosen, and the draft has a note of its own by its input.
- **Guards proved by removing them:** eighteen, one at a time. Two weren't covered at first and have tests now.

**Limits.**

- A fill, Part image or datasheet still counts as new and as an update to its Part. That is older than this change, and `/3` and `/4` show it too (#1432).
- A confirmed fill still says one approval applies it after a round did, until Match looks again. The fills don't read the Part. (Pre-existing, #1432.)
- A value to fill keeps its ID in a message when the batch never read its template.
- Records doesn't count confirmed changes to an existing Part (#1431), and its page jumps after each save (#1430, pre-existing). A batch's attention read can use up the web process's database connections (#1429, pre-existing).
- While the Part can't be read at all, a confirmed change stays "Confirmed", since nothing says otherwise, and the section's alert says it couldn't be read.

**Coordinator's pass (2026-12-25).** One more case of finding 3 was left as a limit, and is fixed here. A confirmed change stayed green on a locked Part, on one that isn't purchaseable, on one InvenTree no longer has, and where a list wasn't whole, though preparation blocks each (not every company part, see round 4). The pill is now "Confirmed; can't be applied now", in amber, and the section's banner gives the reason. A value InvenTree has already comes first, as in `heldState`, since a lock can't stop what is done. Each list is judged alone: a lock leaves a company part "Confirmed". Checked too: a draft's company with no name can't match an InvenTree company, whose name is always text; and only a list the read gave decides a pill, so a lot that has left the record keeps "Confirmed; not applied here now".

**Round 4 (2026-12-25, `595cd0868..8c556cdbf`).** Nothing blocking. Five smaller findings:

1. **Some texts change for `/1`–`/4` too.** Accepted: each says the same thing more clearly, and no plan, preview or row key moves. An added image or file reads "Adds Image: …". A value filled on `/3` and `/4` has the row label "Power", and "· on RES-0144" by type. The two fill messages name the parameter. A value offered as a fill is no longer listed as unsupported too.
2. **"Choose that number" couldn't be done** for a supplier part, which Records refuses as nothing to add, or where InvenTree has no number. Records and the blocked message now offer it only for a manufacturer part with a number. Otherwise the pill is "Needs clearing".
3. **"Can't be applied now" could be wrong for a company part.** Preparation reads only the parts from the chosen company, so it can plan one the page couldn't check. Where the page's read failed, or a company list wasn't whole, the pill is now "Confirmed; not checked here", with "Preparing checks InvenTree again." A part InvenTree has already still says so. Another one from that company doesn't: a list that isn't whole can show that a number is there, never that it's missing.
4. **A blocked value said only "confirm it again"** where Records allows only clearing it. It now says "Confirm it again in Records, or clear it."
5. **Ready to add could use an older name** of a parameter or company read twice (pre-existing for templates). Both now use the latest read.

One more limit from it: Records can't see that a chosen company was renamed, deleted or lost its role, that a template was deleted, or that it now refuses the value. The change stays "Confirmed" there, and preparing blocks the lot and says why.

**Check of these fixes (`afd7740f7`).** Nothing blocking. One smaller finding, fixed: a partial list with another part from the company said "Needs choosing again", where Records can't choose and the number chosen may be among the rows left out. It is the rule in point 3, now applied to every row but the one chosen. One nitpick, left as the limit above: a page whose own read failed keeps "Confirmed", with the section's alert.

**Pass over these fixes.** Every reader of `Held`, `blocked` and `whereBlocked` was searched: the section, its two editors and their tests. A Part InvenTree no longer has, a locked one and one that isn't purchaseable keep "can't be applied now". A parameter list that wasn't whole does too, since preparation reads that same list. A list that failed gives no rows, so it can't say the parameter is gone. Of the other `observations.find` calls in `review/`, each looks an observation up by its ID, so order can't matter, except the location parent's in `runs.service.ts` and `prepare-selection.service.ts`. Those two must pick the same row as each other, since one checks what the other retained, so they stay as they are.

## Settling a create with no record ID: investigation for #1244 (2026-12-24)

Design D11. Read from the code and from InvenTree 1.5.0's source; nothing was run. Paths are under `intake-server/src` unless they name InvenTree.

### When an effect ends unknown with no ID

- **A thrown send, a timeout, a reply over 64 KiB or an unreadable one** is kept as `transport_loss` (`execution/effects/effects-request.service.ts`).
- **Any other reply that isn't a confirmed create,** 400 included, is kept as unknown (`checkpointSupportedRequest` in `effects-journal.service.ts`). The 400 isn't singled out because the spec says an error status alone leaves the effect unknown.
- **A crash before the result is kept** leaves an intent with no result. `closeInterruptedWrites` needs an ID, so a create stays open.
- **By kind:** every create and the three uploads. A Part image and an update of an existing row keep their target's ID (`updatedPk`), so they are never in this state.

**What follows.**

- The run stops at the unknown (`effects-apply.service.ts`), reports `recovery_required` and keeps its source. Later rounds get `source_history_unsettled`, or `source_reserved` while the guard is held (`execution/authority.service.ts`).
- Recovery refuses a check without an ID (`unattributed_effect_not_verifiable`) and refuses to resume other steps (`effects-recovery.service.ts`).
- A cutover retires such a run as `unattributable_unknown` (`execution/cutover.service.ts`). That exists only on the owned fake.

### Whether InvenTree 1.5.0 can answer 400 after saving

There is no `ATOMIC_REQUESTS`. `InvenTree/exceptions.py` turns any Django `ValidationError` raised in a request into a 400, so each kind was read separately.

- **Atomic, so a 400 undoes the row:** stock (`stock/api.py:1266-1317`), Part (`part/serializers.py:1033`), company (`company/serializers.py:201`), manufacturer part (`:273`) and supplier part (`:576`).
- **One save, validated before it:** parameter (`common/models.py:2876-2890`), parameter template (`:2819-2834`) and category link (`part/models.py:352-429`).
- **Two saves, but nothing that answers 400 after the first:** category and location (`InvenTree/models.py:904` and `1124-1148`). Plugin validation runs before the first save only.
- **A 400 can follow a saved row and file:** attachments (`common/models.py:2005-2047`, `common/tasks.py:210-224`). The row is saved again for its size and thumbnail, each time through plugin validation, with no transaction.

### Surprises

- **The page already overstates a refused upload.** `refusalText` says nothing was created for any 400, which InvenTree doesn't guarantee for an attachment. Pre-existing. PR-M fixes it.
- **A refused lot can't be prepared again** even once its run settles: approval refuses any lot an earlier run approved, and `executor_operation` is unique on it. Settling alone frees the source, not the value, so D11 has a second task.
- **`requirePriorPart` compares the stored `remote_pks`,** not the derived state, so a Part whose ID the operator named would fail there. `selectContributionApprovals` (`processing/match/local-reads.repository.ts`) reads stored certainty the same way.
- **Before `/5`, only a new location rules out what needs it** (`neverMade` in `state-rules.ts`). A refused Part on `/4` would otherwise leave its values and stock shown as resumable.

### Open items

- D11 is approved (2026-12-24). Tasks 14 and 15 build it, and #1251 and #1328 are planned with #1244 in task 14.
- A 400 whose body is a JSON list isn't accepted as a refusal. None of the recorded 1.5.0 refusals has that shape, and it stays with the operator's answer.

### Added after approval: an item's age

- **Finding.** InvenTree 1.5.0 formats every date and time as `%Y-%m-%d %H:%M` (`InvenTree/settings.py:514`) in the server's zone (`:735`), and no read the app may use gives that zone. So the five-minute age check D11 first had can't be made: an item is proven older only when it is more than about 12 hours older.
- **Decided.** The operator can overrule a contradicted "Nothing was made" by the exact IDs shown, which the recovery row keeps.
- **Proof without clocks.** Preparation already keeps the IDs that Match's validation listed for an existing Part's stock (`listReceipt` in `review/match/match-gate.service.ts`), so an ID there is proven older at no new cost.
- **Stock list.** `creation_date` is an ordering field (`stock/api.py:1344`). A list returns whole items, notes included (`StockItemSerializer`, `stock/serializers.py:315-398`), so a page can pass the journal's 64 KiB. The list therefore only says which items to read, and each item's own retained read is the evidence.

## Settling a create with no record ID: task 14 (2026-12-24)

### Departures from D11 as first approved

- **A contradicted "Nothing was made" can be overruled.** The second answer names exactly the IDs shown, and the recovery row keeps them with every ID ruled out before (at most 1,000). Decided by the coordinator, since the clocks can't prove an item older.
- **Two proofs of age.** An ID that the run's own preparation read is older whatever the clocks say. InvenTree's creation time proves it only past 12 hours.
- **The stock list only picks what to read.** A page is kept by digest, because it can pass 64 KiB. Each item's own read is the evidence.
- **`stock_unread`** says a look through the stock didn't finish, so the answer settled nothing.
- **`effect_answers` replaces `manual_inspection`.** It carries every answer the run takes, the wait and the last check.
- **Match reads the derived state only for approvals the operator may read.** Another actor's run, or one under an earlier target context, stays "approved" with no detail. The API role gains `SELECT` on the journal tables that state needs. `approvedStock` doesn't check the deployment, since a finished run of an earlier build must still be readable.
- **The page doesn't say an answer was lost.** A 500 or a 403 did answer. A lost and a refused upload share one text, because the operator's choice is the same.
- **Links** go to InvenTree's own API list for records whose page shows no ID.
- **Scenario wording** in `changes-commit` follows the page: the runner may still be sending, and a refused upload may have kept its file.

### Issues

- [#1244](https://github.com/MitchReyno/InvenTree-Importer/issues/1244), [#1251](https://github.com/MitchReyno/InvenTree-Importer/issues/1251) and [#1328](https://github.com/MitchReyno/InvenTree-Importer/issues/1328): their TODOs are gone. Every unknown create now settles and frees its source. Sending a corrected value for the same lot is task 15's.
- [#1417](https://github.com/MitchReyno/InvenTree-Importer/issues/1417) and [#1252](https://github.com/MitchReyno/InvenTree-Importer/issues/1252) close with it too ("Refused updates" below).

### Limits

- Only a Part's newest 100 stock items are looked through. An item deleted between two pages can shift one out of view.
- A create can still finish in InvenTree after "Nothing was made" settled it. The page says so.
- After a cutover, an earlier run's answers may be offered and then refused by `requireEarlierWriteOpen`.
- A create reply naming two records has no answer. InvenTree 1.5.0 never gives one for the stock this app sends.
- A link to InvenTree under another address isn't read as an ID. The page asks for the ID instead.
- An attachment whose file InvenTree answers 404 for can be kept as it is, though the 404 may pass. "Check again" stays beside it.

### Pre-review impact check

Searches ran over `intake-server/src`, leaving out tests: `certainty`, `rejected\b`, `executor_supported_effect|supportedEffects\b`, and `settle_without_link|own_record_missing|verify_effect|'part_missing'` (also over `contracts/src` and `frontend/src`).

**Reads stored rows, so each was decided:**

| Reader                                                 | Decision                                                                                        |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `effects-state.service.ts`                             | The one derivation: refusals, answers, the named record, what is ruled out                      |
| `supported-journal.repository.ts` (four reads)         | Feed that derivation, or ask only whether a write was sent                                      |
| `effects-index.service.ts`, `identities.repository.ts` | Were comparing the stored IDs of a prior Part. Now ask the derived state                        |
| `match/local-reads.repository.ts`                      | Was reading stored certainty. Now asks the derived state through `approvedStock`                |
| `lost-creates.repository.ts`                           | Asks who already has a record: a write's own reply, a matching check, or a record kept as found |
| `grants.ts` (execution and processing), `schema.ts`    | Grants and constraints. The API role gained what `approvedStock` reads                          |

**Reads the derived state, so it follows by itself:** `authority.service.ts`, `cutover.service.ts`, `apply.service.ts`, `verification.service.ts`, `effects-apply`, `stage-effects-apply`, `effects-body`, `effects-output`, `effects-recovery`, `deleted-parent`, `stock-attribution`, `stock-tags`, `link-recovery`, `tags-recovery`, `link-facts`, `tags-facts`, `state-rules`, `part-attachment-index`, `part-attachment-apply` and `stock-attachment-apply` under `execution/`; `runs.service.ts` and `supported-effect-result.ts` under `review/`; `attention/projection.ts`; `header/imports.service.ts`.

**Not about supported effects:** `stock-journal.repository.ts`, `attachments/model.ts`, `attachment-journal`, `attachments.repository.ts`, `attachment-state`, `attachment-apply` and `attachment-recovery` keep the journal of plans before `/1`. `credential-command.ts`, `session-runner.service.ts`, `access/`, `child-lifecycle.ts`, `database.ts`, `server.ts`, `ownership.service.ts`, `transaction.ts`, `image-stage-tools.service.ts`, `drain.ts` and `figure-renders.service.ts` use the words for something else.

**`rejected`** is read in `state-rules.ts` (`waiting`, `settledWithout`, `resumable`), `effects-apply.service.ts`, `supported-effect-result.ts` and `runs.service.ts`. All read the derived flag.

**Recovery kinds and conflict reasons** reach the migration's constraints, `schema.ts`, `effects-recovery`, `effects-journal`, `effects-apply`, `stage-effects-apply`, `run-commands.service.ts`, `verification-entry.service.ts`, `supported-effect-result.ts`, `contracts/src/effects.ts`, and `EffectOutcome.tsx` and `RoundOutcome.tsx` on the page. The two maps over kinds (`REFUSAL_SAYS`, `MODELS`) don't compile without every kind.

### Adversarial pass

| Tried                                                                               | Result                                                                                                                        |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| An equal item added by hand, before or after the send, now or days old              | Contradicts "Nothing was made" once, unless proven older. The operator then uses it or rules it out                           |
| Another equal item landing between the contradiction and the second answer          | Contradicts again, by the new item. A stale set of IDs is refused as `matching_stock_changed`                                 |
| The real item landing between the stock read and the settle, or after it            | Settles as not made and the item stays in InvenTree: the accepted limit. Nothing is sent again                                |
| Naming the item another line's create made                                          | Refused when selected, and again under the target lock when recorded                                                          |
| A cancellation, stop or crash between any two calls of an answer                    | Settles nothing, or settles once. The same answer can be given again                                                          |
| "Keep #1", then a check of #2, then the first answer dispatched                     | Found no test proving it does nothing; added one                                                                              |
| A 400 with a list, a page, a cut-off body or over 64 KiB                            | Stays unknown and takes an answer                                                                                             |
| An upload whose file InvenTree answers 404 for                                      | Can be kept or checked again. A file gone for good would otherwise leave no answer                                            |
| Match searching for a lot approved by a run of an earlier build, or as the API role | Failed: the state read checked the deployment and a table that role can't read. `approvedStock` replaces it, with a role test |
| An approved item whose check differed                                               | Not reported as the lot's confirmed stock                                                                                     |
| A plan from before `/1` in Match                                                    | Reads its own journal, through the same function as the run's snapshot                                                        |
| A `/3` or `/4` Part refused, with values, uploads and stock after it                | Every later step is ruled out by "not made", and the run frees its source                                                     |

**Guards.** 22 guards were removed one at a time, and each removal failed at least one unit test. They cover the refusal's three conditions, the five-minute wait, a lost record, a differing check, "already attributed" at selection and at recording, both proofs of age, the exact set shown, the IDs ruled out before, unread items, the settle's fresh look, the cancellation version, the record a "keep" names (twice), and the rules for refused, ruled-out and earlier-version steps and Match's approvals. Two had no failing test at first ("keep" at recording and an unconfirmed approved item), so tests were added.

**Seed search.** 270 seeds past the default ones for each of the answers sequence (37 to 306) and the catalogue sequence (137 to 406). It found one gap in the tests, not the code, by seeds 89 and 396: a link sent just after its item was deleted gets the fake's 501, since nobody recorded InvenTree's reply. The `/5` stock sequence already allowed for that, and the three now share the reason. Seeds 396 to 406 were then run again.

**Fake.** An item now keeps its real creation time, so the three recorded-reply tests of the `/4` fake compare that field by its form. Nothing else that reads the fake's items uses the time.

### Refused updates (#1417)

The review of the existing-Part branch found that D11 left updates out: a 400 to one stayed unknown for good, since each check read the old value and reported a difference.

**What a 400 to each kind means in 1.5.0.** Read from the source, not run. `exception_handler` (`InvenTree/exceptions.py:136-138`) turns a `ValidationError` into a 400.

- **Parameter fill or change:** `run_validation` runs the model's `full_clean`, with the template's choices and units and the plugins (`common/models.py:2897-2946`). `save` checks a locked Part and the plugins before it stores the row (`InvenTree/models.py:148-154`).
- **Part image:** `Part.save` (`part/models.py:606-641`) runs `full_clean` before the save that writes the file. Nothing after it raises a validation error, so the image stays as it was.
- **Stock tags:** `StockItem.save` (`stock/models.py:494-567`) validates before it saves. The tags are set after that save (`InvenTree/serializers.py:867-881`), and nothing raises once they are.
- **Barcode link:** the view refuses a known barcode first (`plugin/base/barcodes/api.py:268-325`), and `assign_barcode` raises before it saves (`InvenTree/models.py:1494-1525`). The serializer refuses a deleted item.

**Decisions**

- `effects/write-refusals.ts` replaces `create-outcomes.ts`. Its record covers every kind, and the state asks it once, as before.
- An update keeps the ID it was sent to, so the page can say "wasn't changed" and not "nothing was created".
- A refused link or tags step no longer offers a resend. InvenTree would refuse it again.
- A refused link is still read back. That names the other item holding the barcode, as before.
- `refused_fields` names an update's fields. A link's refusal lists its reply's own headings, so none are shown.
- A refused parameter or image links to its Part record, and a refused barcode or tags step to its lot.
- What a refused link rules out says the item was never linked to its intake barcode.

The existing-Part branch's three kinds follow the same rule since [the merge](#merge-of-the-existing-part-changes-2026-12-24).

**Limit.** A tags update that is lost and then refused stays unknown, since the first send may have landed. It offers another read or resend. It needs both to happen to one step.

**Impact check.** Searched `rejected\b`, `refusedFields|refused_fields`, `remotePks|remote_pks`, `createRefused|canLoseRecord` and `OWN_MODELS|kindsOfModel` over `intake-server/src`, `contracts/src` and `frontend/src`:

- `rejected` with an ID attached is new. `state-rules.ts` (`waiting`, `settledWithout`, `resumable`), `supported-effect-result.ts`, `effects-apply.service.ts`, `stock-attribution` and `runs.service.ts` ask `rejected` or certainty first, so none treats the ID as a made record.
- `verifyPartImage` and the tags step read back straight after a send. Both now stop at a refusal.
- `lost-creates.repository.ts` asks who made a record. Kinds that only change one are left out by `{ changes }`, not by name.
- On the page, "Attributed IDs" and "Latest inspection" aren't shown for a refused step.

**Adversarial pass**

| Tried                                                               | Result                                                                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A lost update, then a refused resend                                | Stays unknown, since the first may have landed                                                                 |
| A refused link whose barcode is on another item, or on its own      | A conflict naming that item, or confirmed. Without a test for the first, removing its guard went unseen; added |
| Someone tagging the item just after a refused tags update           | The step stays refused, and isn't blamed on their tags                                                         |
| A refused step met again by a later attempt or an old recovery      | Skipped, and a check of it is refused                                                                          |
| A 400 that names a record                                           | Not a refusal; it stays unknown                                                                                |
| A lost parameter create named as the row a refused fill was sent to | Refused as already taken. The row was there before the run, so it isn't that create's                          |
| A photo or tags step a refused link stopped, on the page            | Said "a record it needs was never made" though the item exists. Now names the item and its barcode             |
| A refused parameter or image's link on the page                     | Led to Capture, where nothing can be fixed (#1252). Now leads to the Part record                               |

**Guards.** 12 were removed one at a time. Nine failed a unit test at once. Three had none: a conflict before a refusal, no read-back of a refused image, and no answer offered for tags. Each now has a test that fails without it.

**Sequence tests.** Every effect sequence test now checks, after each step, that a write answered only with refusals is over and offers nothing. The deleted-Part sequence refuses fills and images, and the `/5` stock sequence refuses tags updates, resends included.

**Seed search.** Seeds 351 to 460 of the `/5` stock sequence and 13 to 122 of the deleted-Part sequence, on `/3`, `/4` and `/5`. Seeds 73 (`/5`) and 95 (`/4`) found two gaps in the deleted-Part test, not in the code:

- it edited a parameter that had gone with its Part;
- it expected one check to settle a link, which can also need a resend and then a read-back.

**Fakes.** A link to a deleted item is now refused as 1.5.0's source says, where the fake answered 501. New faults refuse a parameter update, a Part image and a tags update. The three are read from the source, not recorded.

### Merge of the existing-Part changes (2026-12-24)

Task 11's branch (`3e59ff058`) merged into task 14's, with everything past the conflicts in a second commit. Its last unit tests (`c524b1087`) followed.

**A 400 to each new kind stores nothing.** Read from 1.5.0's source, not run.

- **`parameter_change`:** `run_validation` runs `full_clean`, whose `Parameter.clean` checks choices, units, uniqueness and plugins (`common/models.py:2896-2946`). `Parameter.save` calls `check_save`, which refuses a locked Part (`part/models.py:579-582`), before `super().save()` (`common/models.py:2876-2889`), which runs the plugins before it stores the row (`InvenTree/models.py:148-154`).
- **`add_manufacturer_part`:** the serializer's `create` is atomic (`company/serializers.py:273-274`), and `ManufacturerPart` has no `save` of its own (`company/models.py:489`).
- **`add_supplier_part`:** `SupplierPart.save` runs `clean` and `validate_unique` first, and after the save only updates other rows (`company/models.py:717-760`). Its `create` is atomic too (`company/serializers.py:576-577`), so a later failure undoes the row.
- **Signals:** the only receivers in `company/models.py` are for price breaks (`:1042`, `:1070`). The general one queues an event (`plugin/base/event/events.py:293-309`).

**Found by the merge**

- **Migration 0099 dropped 0098's conflict reasons.** Each rewrites the same constraint, and 0099 was written before 0098 existed on its branch. No existing-Part conflict could have been recorded. Fixed in 0099, which no database outside the tests has run. A test now compares the migrated constraints with the contract's effect kinds and conflicts.
- **A run of refusals was titled "A run needs recovery"** in the needs-you list. Pre-existing for conflicts, and common now that refusals settle. It says "Some changes weren’t made", unless a step can be resumed, a check found a record changed or unreadable, or the run still waits for an answer.

**Decisions**

- **One rule for what is ruled out.** `dependencyConflict`, its pass and the result field `dependency_conflict` are gone. `ruledOutBy` covers them: any create that settled without a record rules out what needs it, whatever settled it.
- **It reaches one more case.** A `/4` or `/5` stock line whose barcode is already taken now rules out its own link, tags and photos. They were held as unconfirmed for good, so nothing is sent or offered that wasn't before, but the result now says why.
- **`existing-part-changes.md`** is a new guide. Together the two branches took `effects.md` past its 5,000 words, so its section on existing Parts moved out.
- **The page's text goes by kind.** A supplier part blames its manufacturer part, and a manufacturer part its manufacturer.
- **No read level** for the new kinds, conflicts and `existing_record`: no `/5` target is provisioned, so no open tab can be sent one. Task 8's list of what needs a level before the switch now names them.

**Impact check.** Searched `dependencyConflict|dependency_conflict|withDependencyConflicts`, `neverSent|ruledOutBy|not_sent_because`, `rejected\b` and `A run needs recovery` over `intake-server`, `contracts/src` and `frontend/src`, and `#1417|#1244|#1328` over the whole tree.

- **Every reader of the dropped field** was in `state-rules.ts`, `effects-state.service.ts`, `effects-apply.service.ts`, `supported-effect-result.ts`, the contract and their tests. None is left.
- **`neverSent`** now decides apply's skip, `resumable` and the hold on a waiting step. `resumable` is the only reader of `dependencyUnconfirmed`, and refuses a ruled-out step first, so no longer setting it on one changes nothing else. `linkRecovery` and `tagsRecovery` take only unknown steps.
- **The page's readers** of `not_sent_because` are `EffectOutcome.tsx`, `RoundOutcome.tsx`, and `catalogue-results.ts`, whose `ruledOut` `catalogue-holds.ts` asks. A line's step whose stock was ruled out still says its stock item can't be added.
- **Order.** `withDeletedTargets`, then `withUnmadeNeeds`, then the hold. A step both ruled out and on a deleted record says it was deleted, as before.
- **The title** is only text: the item's group, route and the tab's counts are the same.

**Adversarial pass**

| Tried                                                                             | Result                                                                                        |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| The Part locked, or a company's role or the Part's flag lost, just before a write | Refused and settled; the stock is still added and a later round is accepted                   |
| A lost manufacturer part named, kept as another number, or answered as never made | Its supplier part is made on the named record, or ruled out for that reason                   |
| A drafted manufacturer refused                                                    | Rules out its manufacturer part and, through it, the supplier part                            |
| A value edited after its update's reply was lost                                  | The check shows the difference, and the operator keeps it. The test no longer deletes the row |
| A deleted create (`own_record_missing` with its ID)                               | Left to the deletion rule, not called "never made"                                            |
| A confirmed record's optional check beside refusals                               | Still nothing to recover                                                                      |

**Guards.** 13 were removed one at a time: the three parts of the ruled-out rule, the hold and `resumable` asking `neverSent`, apply's skip, the refusal entry of a new kind, the five conditions of the title, and a reason in 0099. Each failed a unit test, or the migration test for 0099. One had no failing test at first (only a create can have made nothing, so a link's conflict still holds its photo), so a test was added.

**Sequence test.** The existing-Part sequence no longer deletes a row to get past an unknown.

- **It gives each answer,** between attempts and once events stop, with other events landing while an answer is applied. It checks that an answer's outcome is one the operator gave.
- **It ends with nothing unknown** and a later round accepted, for every seed.
- **It must reach** a refusal of each of the three kinds, a named, a not made and a kept record, and a supplier part made on a named manufacturer part.

**Seed search.** Seeds 101 to 210 of that sequence passed, giving answers throughout. None found a new problem.

**Unit coverage.** Measured with `written-lines.cjs` after main was merged: unit tests run 97.4% of the lines task 14 writes, and over 80% of each file it adds.

**`uncertain()` in `RoundOutcome.tsx`** was suspected of counting a stock photo twice, as a result and as an attachment. It doesn't: `attachmentOperations` gives none for `/4` and `/5`, the only plans whose photos are effects, and earlier plans' photos are attachments alone.

**Main's tests of a refused round (#1422)** merged without a conflict but failed. They were written for the page before refusals settled, and gave a refused result as still unknown in a round that needs checking. The server no longer sends that. Five tests now use a settled round. Their expected text changed only where this change removed it: the round is summed up as stopped, with no banner. The case of a refused upload went, since an upload is never refused.

### Merge of the existing-Part pages (2026-12-25)

Task 13's branch (`1bccff19e`) merged into task 14's. The merge moves its readers to `not_sent_because`, and a second commit holds the round's heading and the sequence test's cost.

**Every way a change to an existing Part can end,** and what its Added row says. Each row is a test in `Added.test.tsx` or `existing-part-results.test.ts`.

| Ending                          | New value                                                                                             | Manufacturer part                                                         | Supplier part                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Made                            | Changed from the old to the new value                                                                 | Added, with its number                                                    | The same                                                                       |
| Refused by a 400                | The value wasn't changed. Change it on the Part in InvenTree                                          | This manufacturer part was refused. Add it to the Part in InvenTree       | The same, as a supplier part                                                   |
| Stopped by the re-read          | What InvenTree held, or the lock, or that the value would be refused                                  | The part the Part had, the lost role, or that the Part isn't purchaseable | The same                                                                       |
| Lost, not checked yet           | It isn't known whether it changed. An inspection reads it, and entering the value yourself settles it | Look on the Part for this manufacturer part number                        | The same, by its supplier part number                                          |
| Checked, and differs            | The parameter differs in its value. Keep it as it is                                                  | It may have been added. Keep the record as it is                          | The same                                                                       |
| Named by the operator           | Can't be: its row is known                                                                            | Added, with its number and when it was answered                           | The same                                                                       |
| Kept as it is                   | You kept it as it is                                                                                  | The same                                                                  | The same                                                                       |
| Nothing was made                | Can't be: its row is known                                                                            | You said nothing was made                                                 | The same                                                                       |
| What it needs isn't known yet   | Needs nothing                                                                                         | It waits until it is known whether the manufacturer was added             | The same, naming the manufacturer part, or its manufacturer                    |
| What it needs was never made    | Needs nothing                                                                                         | Never sent: its manufacturer was never added                              | Never sent: the manufacturer part, by name, was never added                    |
| What it needs was kept as it is | Needs nothing                                                                                         | Never sent: its manufacturer was kept as it is                            | Never sent: the manufacturer part was kept as it is, or was itself never added |
| The Part or a record deleted    | The Part, or its template, was deleted                                                                | The Part, or the company, was deleted                                     | The Part, its manufacturer part, or a company was deleted                      |

A row that is over links to the choice in Review. One that is lost, or waits, doesn't.

**What the reading changed.**

- **A lost value** said "no create retry is allowed". Nothing was being created.
- **A refused value** said to add it to the Part, which already has the parameter. A refused company part was called "this value".
- **A supplier part held by a lost record** said "No effect confirmed". It now says what it waits for.
- **A supplier part of a kept manufacturer part** said the manufacturer part was never added.
- **The check of a value** said "record" and "data". It says "parameter" and "value".

**The round itself.** In the running app, a round with one change stopped by the re-read was headed "Stopped before every record was added", over "0 uncertain" and "0 refused by InvenTree". Nothing in the summary said a change wasn't made.

- **The heading and Activity** say "Some changes weren’t made" when nothing is left to recover. The rule, `recoverable`, moved from the needs-you list to the contracts package, so the two can't differ. A cancelled round that can be resumed keeps the old heading.
- **A "not made" pill** counts every change that is over without being made: refused, stopped, ruled out or said never to have been made. A record the operator kept isn't one. "Refused by InvenTree" stays, and counts those among them.
- **The header still says "Import failed" (#1433).** It is left: the header read sends only a run's state, and `header-workflow-status` requires those words for any run settled incomplete. Pre-existing (#255, required since #1333).

**Fixtures.** `partRun` now works out what is ruled out and offered with the same helper as `catalogueRun`, refuses a refusal that is unknown, and adds the stock once every change is made or over.

**Sequence test cost.** CI took 162 s for #1416's 42 seeds, the fifth longest of 214 files, in a shard that ended after 6 of its 20 minutes. Task 14 adds two seeds, and answers to each. Locally, fixture setup is about 1 s of a seed's 7 s and the rest is its own attempts, so only fewer seeds saves much.

- **CI runs 26 seeds:** the 22 whose focus is inside a run, and four that reach the outcomes those miss. It must still reach every listed outcome.
- **What it leaves out** is a change made before the run, which the scenario tests cover.
- **Local runs keep all 44,** and the seed variables still widen the search.

**Impact check.** Searched `dependency_conflict|manual_inspection|PART_VALUES`, `recoverable\(|BAD_CHECKS`, `settled_incomplete`, `roundStatus|roundSummary|notMade`, `neverSentBecause|neededPart|awaitedRecord` and `partRun\(` over `frontend`, `contracts` and `intake-server`.

- **The dropped fields** have no reader left.
- **`recoverable`** has two callers, the needs-you title and the round's state text.
- **`neverSentBecause`** is also asked for a stock line, which passes no manufacturer part and reads as before.
- **`settled_incomplete`** is also read by the header, the tab counts and `needsAttention`. None of them changes.

**Adversarial pass**

| Tried                                                                | Result                                                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A drafted manufacturer kept, so its manufacturer part was never sent | The supplier part says its manufacturer part was never added, not that it was kept           |
| A drafted manufacturer lost                                          | Both company parts wait for the manufacturer, not for each other                             |
| A link with a conflict that a sent request may still overturn        | Unknown, so counted as uncertain and not as not made                                         |
| A stopped round whose optional checks are still offered              | "Some changes weren’t made": a check of a record last seen as made recovers nothing          |
| A stopped round whose check found a record changed                   | Keeps "Stopped before every record was added", and the needs-you list says it needs recovery |
| A waiting catalogue create                                           | Reads as before; only changes to an existing Part gained the waiting text                    |

**Guards.** 16 were removed one at a time from the row texts. Fourteen failed a test. One was redundant and is gone, and the other, which keeps catalogue rows as they were, has a test now. Eight more, on the heading, the summary and the pill, each failed a test.

### Second merge of the existing-Part pages (2026-12-25)

Task 13's branch at `8c556cdbf`, with its round 3 and the fixes from the first look in a browser, then its last two fixes, `afd7740f7` and `0d7722f0b`. Only these notes conflicted.

**After the coordinator's read of the pages**

- **A lost record on a Part with no known name or number** read "on Part it is for". It now reads "the Part it is for".
- **A kept record was counted as not made,** though it is in InvenTree and the operator chose to leave it. It no longer is. What it rules out still is.
- **A round short only of kept records** would then have said "Some changes weren’t made" over "0 not made". Its heading is now "Finished; you kept what InvenTree had", and the needs-you list says "You kept what InvenTree had". `notMade` and `onlyKept` sit beside `recoverable`, so the pill, the heading and the list can't differ.

**The new outcomes beside Records' pill and sentence,** which `changeStanding` works out from what InvenTree has now.

| Outcome in Added                | Records then says                                    | Reads well together |
| ------------------------------- | ---------------------------------------------------- | ------------------- |
| Made                            | InvenTree has this already                           | Yes                 |
| Stopped, since the value moved  | Needs confirming again, with what InvenTree has now  | Yes                 |
| Kept as it is, with other data  | Needs confirming or choosing again, or clearing      | Yes                 |
| Refused, or said not to be made | Confirmed. One approval changes it, or adds the part | No                  |

**Open item, introduced by task 13's pages.** The last row: the Added row says the change isn't sent again and to make it in InvenTree, while its "See in Review" link leads to a green "Confirmed" that promises one approval will do it. Records isn't told what a round did, so this needs a fact added to its contract. It is the same gap as #1432's second point, for changes instead of fills. Task 15 owns it: it changes what follows a refusal, and merges before anything turns `/5` on, so no operator can meet it before then.

**Impact check.** Searched `partOf\(`, `notMade|onlyKept|recoverable\(`, `Some changes weren` and `record_kept_as_found` over `frontend`, `contracts` and `intake-server`.

- **`notMade`** is read by the pill and `onlyKept`. **`onlyKept`** is read by the heading, Activity's line and the needs-you title.
- **`partOf`** in `lost-records.ts` gives text to four sentences, all "on" or "of" the Part, and its number to the list link, which is unchanged.
- **The needs-you item's** group, route and count are the same; only its title differs.

**Adversarial pass.** Tried a kept record beside a refused change, one that rules out its supplier part, one beside a step to resume, a round still running, and an older plan with no results for its effects. Only a round with nothing else unmade or left to do says it finished.

**Guards.** Nine were removed one at a time, and each failed a test.

**Coordinator's pass before round 1 (2026-12-25).** Read the server half, then the pages, over the whole diff from task 13's head. Two things were wrong, and are the first two points of this section. Also looked for:

- **A result the pages can't name:** a kept manufacturer beside a supplier part it ruled out is still short, since the supplier part counts as not made.
- **A finished round that still asks for something:** one short only of kept records stays in the needs-you list, as every stopped round does. Its title no longer says that anything failed.
- **A dead end:** the refused row above, now task 15's.

### Review round 1 (2026-12-25)

On `f3b0158e0` ([#1434](https://github.com/MitchReyno/InvenTree-Importer/pull/1434)). Three blocking findings and one minor.

| Finding                                                                                                                | Origin                                                                                      | What was done                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🟠 A lost stock create whose Part is then deleted could never settle. InvenTree refuses its stock list for good.       | Introduced                                                                                  | When the list isn't a 200, the Part is read. Its own deleted-record 404 finishes the look with nothing found. Anything else is still `stock_unread`.       |
| 🟠 A lot with no location: InvenTree puts its item in the Part's default location, so the answers called it different. | Introduced for the answers. Pre-existing for the create: its own 201 never confirmed (`/4`) | From `/4`, a null location is met by any the reply gives. Added says where InvenTree has the item, and what to look for names the Part's default location. |
| 🟠 "Nothing was made" stayed disabled past the time the page gives.                                                    | Introduced                                                                                  | The page reads the run again just after that time, and retries while the server says not yet. Only the server's answer opens the button.                   |
| 🟡 100 items with no creation date could hide the new one.                                                             | Introduced                                                                                  | The list asks for items created since the day before the send. That leaves out only items the create can't have made, so it adds no limit.                 |

**The class.** The first two share one cause: the comparison and the fakes both assumed InvenTree's replies and lists echo what was sent. So every write was read against 1.5.0's source for what it can change, and every list for how it answers when the record it names is gone. All text also goes through `CleanMixin.clean_data` (`InvenTree/mixins.py:91`), which trims it, drops control characters and refuses HTML: that is [#1377](https://github.com/MitchReyno/InvenTree-Importer/issues/1377), pre-existing, and not repeated below.

| Write                                                   | What InvenTree 1.5.0 may change                                                                                                         | Our comparison                                                                                                                                                                                                                                              | The fake                                          | Source                                                       |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------ |
| `create_stock`                                          | A null location becomes the Part's own default one, not its category's                                                                  | Was exact. **Fixed**                                                                                                                                                                                                                                        | Kept null. **Fixed**                              | `stock/api.py:1150`                                          |
| `create_stock`                                          | A null expiry becomes today plus the Part's default; a missing batch is generated. Tags are echoed and not stored                       | None is sent, or is compared: tags are their own step                                                                                                                                                                                                       | Doesn't add an expiry                             | `stock/api.py:1156`                                          |
| `create_stock`                                          | Quantity and price come back as numbers                                                                                                 | Compared as decimals; only six places are ever planned                                                                                                                                                                                                      | As recorded                                       | `sequence_stock_create_details.json`                         |
| `parameter`, `parameter_fill`, `parameter_change`       | A checkbox's value is stored as `True` or `False`, and any word it doesn't know as `False`                                              | Was exact. **Fixed**, and a word it doesn't know still differs. `/5` refuses that word before it sends (`valueRefusal`)                                                                                                                                     | Answered 501 for other words. **Fixed**           | `common/models.py:2884`, `InvenTree/helpers.py:343`          |
| `parameter`, `parameter_fill`, `parameter_change`       | Units and choices never change the value: a poor one is refused ([#1380](https://github.com/MitchReyno/InvenTree-Importer/issues/1380)) | Exact                                                                                                                                                                                                                                                       | As InvenTree                                      | `common/models.py:2878`                                      |
| `create_part`                                           | A tag takes the spelling of one that exists, matched in upper case, so the micro sign finds Greek mu                                    | Folded ASCII only. **Fixed**: one key for Part and stock tags                                                                                                                                                                                               | Answered 501 for another spelling. **Fixed**      | `InvenTree/settings.py:1207`, `InvenTree/serializers.py:867` |
| `create_part`                                           | `copy_category_parameters` is never answered                                                                                            | Skipped                                                                                                                                                                                                                                                     | As InvenTree                                      | `part/serializers.py:1001`                                   |
| `stock_tags`                                            | As a Part's tags, in any order                                                                                                          | As sets, by the same key, from a read-back                                                                                                                                                                                                                  | Compared lower case. **Fixed** to upper           | `InvenTree/settings.py:1207`                                 |
| `create_company`, `create_manufacturer`                 | The image is renamed; a currency is filled in                                                                                           | Any image will do; the currency isn't sent                                                                                                                                                                                                                  | As recorded                                       | `company/models.py:34`                                       |
| `create_location`, `create_category`                    | A path is worked out from the name and parent, which are kept                                                                           | Name, description and parent, exactly                                                                                                                                                                                                                       | As recorded                                       | `InvenTree/models.py:1251`                                   |
| `create_template`                                       | Choices are trimmed at both ends, and none becomes empty text                                                                           | Exact: the app sends them joined and trimmed already                                                                                                                                                                                                        | As recorded                                       | `common/models.py:2700`                                      |
| `create_category_link`                                  | Nothing that is sent                                                                                                                    | Exact                                                                                                                                                                                                                                                       | As recorded                                       | `part/models.py`                                             |
| `manufacturer`, `add_manufacturer_part`                 | Nothing that is sent                                                                                                                    | Exact                                                                                                                                                                                                                                                       | As recorded                                       | `company/models.py`                                          |
| `supplier`, `add_supplier_part`                         | A pack size of 1 and its native quantity are filled in; the first may become the primary one                                            | None of these is sent                                                                                                                                                                                                                                       | Leaves them out                                   | `company/models.py:703`                                      |
| `part_attachment`, `datasheet_fill`, `stock_attachment` | The file name loses some characters. A suffix is added when the Part or item already has that name                                      | The app's names have no such character. A name repeats only when a file is sent again, which task 15 allows for                                                                                                                                             | A name already taken gets a suffix, as in task 15 | `common/models.py:1920`                                      |
| `manufacturer_datasheet`                                | As those. The comment is trimmed and loses control characters and newlines (`InvenTree/mixins.py:53`). No tag is sent                   | Manufacturer part, comment, size and file name exactly, then the downloaded bytes. Both comments are fixed text that this leaves alone. A name repeats only when one batch sends the same file to the same manufacturer part again: see PR-F's second merge | A name already taken gets 501                     | `common/models.py:1920`, `:2005`                             |
| `part_image`                                            | The file may be renamed                                                                                                                 | By the bytes downloaded, never the name                                                                                                                                                                                                                     | Its own name                                      | `part/models.py:336`                                         |
| `link_stock_barcode`                                    | Nothing; only a hash is kept                                                                                                            | By a scan                                                                                                                                                                                                                                                   | As recorded                                       | `barcode_scan_miss.json`                                     |

| List that names a record                      | When the record is gone                                                                                                      | What the app does                                                                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Part's stock                                | 400 for good (`stock/api.py:644`)                                                                                            | **Fixed** above. It was the only list whose refusal could hold a run                                                                                    |
| A Part's manufacturer and supplier parts      | 400, also for a Part that isn't purchaseable or a company without the role (`company/models.py:530`, `:539`, `:766`, `:774`) | The Part and the company are read first, and settle the step. Match's own list is [#1419](https://github.com/MitchReyno/InvenTree-Importer/issues/1419) |
| A Part's or item's parameters and attachments | 200 with whatever rows still name it                                                                                         | The Part or item is read first                                                                                                                          |
| A manufacturer part's attachments             | 200 with whatever rows still name it, which a cascade can leave (`common/api.py:754`)                                        | The manufacturer part is read first                                                                                                                     |
| A category's template links                   | Not filtered at all when the category is gone                                                                                | Each row's own category is checked                                                                                                                      |

**Surprises.**

- The no-location lot never needed a lost reply to go wrong. On a Part with a default location, an ordinary create on `/4` or `/5` ended unknown. No test met it, since no fake Part had one.
- A checkbox word such as `Yes`, and a tag whose micro sign InvenTree holds as Greek mu, left a new Part's create unknown in the same way.
- InvenTree reads a checkbox word it doesn't know as `False` and answers 201. That is still called a difference, since it isn't what was approved.
- InvenTree's `created_after` takes a day in its own zone, which it never names. The day before the send, in UTC, starts before the send in every zone.

**An earlier run's retained replies.** Certainty is kept as it was judged when the reply arrived, so a create left unknown by these rules stays so until **Check again**, which now matches. What a kept check says differs is worked out from its retained bytes, so a location or checkbox it called different no longer is, and the row offers the check or the ID again. A record already kept as found stays kept. The bytes and digests of `/1` to `/5` plans and the review fingerprints didn't change: their tests pass untouched, and `/1` to `/3` still compare a create exactly. Their check of a filled value knows the checkbox words too, which no row of the owned fake meets.

**Impact check.** Searches over `contracts/src`, `intake-server/src` and `frontend/src`, leaving out tests.

- **The comparison** (`differingFields|fieldsMatch|supportedResponseEvidence|mayBeSent`): the create's reply, a check, an answer's check, the stock list's rows and each item's own read all pass the same rules, so they can't disagree.
- **A written value** (`holdsValue`, `\.data (=|!)==`): two of the six comparisons are of a value sent with one read back, and both use the rule now. The others compare two of InvenTree's own replies, or the operator's own two values.
- **Tags** (`approvedTagsPresent|tagSetsMatch|asciiTagKey`): a Part's create, its later identity check and the tags step share `tagKey`. `asciiTagKey` only refuses a repeated tag in Review, before anything is sent.
- **A gone record's 404** (`recordGone\(`): six callers, all with the record's own model. The new one asks about the Part.
- **The list** (`listNewestStock|list_newest_stock`): one caller. Its retained request gains the day; nothing reads that request back but its bytes.
- **Order:** the Part is read only after its list failed, and nothing is sent after either. The settle still judges from a fresh read of the run under its locks.
- **The run's `unplaced`** has two readers, both pages, and joins read level 11, which this change adds.
- **The page's timed read** adds no request to a batch with no lost create.

**Adversarial pass.**

| Tried                                                                                        | Result                                                                       |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| The Part deleted before the list, between two pages, or before the items' own reads          | Settles, since its stock went with it                                        |
| The Part's read failing, or a proxy's own 404 for it                                         | Settles nothing, and the answer is offered again                             |
| A location that was sent, answered as another; and a reply with no location at all           | Still differ                                                                 |
| An equal item in any other location, for a lot with none                                     | Contradicts "Nothing was made" once, and the operator rules it out           |
| The default location given, changed or deleted between the send and the check                | Matches, and the page names where the check read the item                    |
| An item found changed or deleted by a later check                                            | The page had still said where it was. It now says nothing of its location    |
| A page left open past the time, with the browser's clock right, an hour slow or an hour fast | The button opens within 3, 61 and 11 seconds. The reads stop once it is open |
| A page whose read fails at that time                                                         | Reads again ten seconds later                                                |
| The time given to the minute, for an answer that opens at 10:05:30                           | Said 10:05. It now says 10:06                                                |

**Guards.** 30 were removed one at a time. Five removals failed no test. Three were of guards that nothing needed, which are gone, and two gained a test: a filled checkbox read back, and a later check of a placed item.

**Seed search.** 300 seeds of the answers sequence past its default 36 (37 to 336) pass. The default ones reach every outcome. The first run of the other PostgreSQL files then found one fault in the round's own fixtures: a deleted location clears the Parts that default to it, and `/3`'s fake had no table for that. Every effects fake makes the table now.

**Coordinator's pass before round 2**, on `6ab30d501`, reading the fixes against InvenTree's source:

| Tried                                                                                             | Result                                                                                                                    |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The date filter hiding the item the send made: `created_after` is `gt` from midnight in its zone  | At UTC-12 that midnight is noon UTC on the day before the send at the latest, so the item is after                        |
| The page's timed read never stopping                                                              | An effect that waits is one whose answer is held back by time alone, so the server ends it                                |
| The page saying where an item is after a check found it moved to another Part, changed or deleted | Says nothing of its location                                                                                              |
| The Part's own page and preview for such a lot                                                    | The preview still says "No location": pre-existing, [#1449](https://github.com/MitchReyno/InvenTree-Importer/issues/1449) |
| `TimeoutOverflowWarning` in the page tests                                                        | In runs before this change too. It counts down to a fixed date in test data                                               |

### Review round 2 (2026-12-27)

On `62b6db58a`. Nothing blocking, and all four findings of round 1 are closed. One minor finding, Introduced by round 1's fix: Added could say where InvenTree has an item that the run's own link, tags or photo step had since found deleted. `placedStock` asked only the create's own check. It now also leaves out a record any step proved deleted. Confirming that fix found the sibling: an item whose Part was deleted, which takes its stock with it (`parentDeleted`). It is left out too.

**Impact check.** `recordDeleted` and `parentDeleted` over `intake-server/src`: the readers that use a made record (`recordUsable`, the link and tags recoveries, the effect rows, the Part's own row) ask `recordDeleted` already, and the effect rows say `parentDeleted`. `placedStock` was the one that asked neither, and `runs.service.ts` is its only caller.

## PR-F: datasheet extracts, Fetch PDF and placement (2026-12-24)

Task 6. The design is D6 and its state table rows, rewritten against the code before the build.

### Findings before the build

- **`pdf-lib` fails the maintenance check.** Version 1.17.1 (MIT) is its latest release, from 2021-11-06, with one maintainer and 320 open issues. No advisory names it. That is too little for a parser of untrusted files, so D6's fallback applies. `@cantoo/pdf-lib`, a fork, and WebAssembly builds of `qpdf` were considered and not chosen.
- **`qpdf` 12.4.4** (Apache-2.0, 2026-12-20) comes from its official release, by digest for each platform. Debian's 11.3.0 has two unpatched CVEs, CVE-2024-24246 and CVE-2026-147285.
- **The CLI attaches to an existing Part too.** A stock line's datasheet goes on its Part and the line's manufacturer part, whether the import made them or found them, with the whole document beside an extract. Only a file of the same name is left out (`stockimport.py`, `datasheets.py`). The specs settle this differently for an existing Part: one gaps fill, when it has no datasheet. Its manufacturer part follows the same rule.
- **A PDF over 30 pages had no usable state.** The decoder opened it, gave no previews and marked it `limit_exceeded`, so a data book couldn't be linked or cut.
- **Nothing says which manufacturer part a lot means** when its existing Part has several. The company chosen in Records is the only sign.

### Decisions

1. **`qpdf` runs in the decoder container,** under its limits and without network. It has its own toolchain name, so the digests of image and preview results don't change.
2. **Any encrypted PDF is refused,** including one that opens without a password.
3. **A range is one run of up to 30 pages.** Annotations, links, actions and forms are dropped.
4. **A refusal has a reason.** A range past the last known page is refused when it is asked for, and one only the decoder can find is kept on its result.
5. **One rule for a usable version** (`isUsableVersion`). A PDF over 30 pages can now be linked, cut and chosen whole. Examine's lead still isn't given it.
6. **A fetched copy isn't linked to its lot,** since new input would run the lot's agents again. The record names it, and the operator selects it in Lots.
7. **The address must be the lot's current one** before the fetch and again after it. A protected host whose name can't be resolved refuses the fetch.
8. **One datasheet for each manufacturer part.** One with a datasheet gets none, silently, and a list that couldn't be read whole blocks the lot. Lots that share one must choose the same PDF.
9. **The comment is in the plan** because approval shows it, but not in the transfer's key, so an upload made earlier is still found and checked against the comment its own run gave.
10. **An extract may be a `/3` or `/4` fill or attachment.** No existing plan holds one, so their bytes don't change.
11. **Read level 12** keeps extracts, their reasons, a copy's source and the Fetch PDF offer from older tabs.

### Departures

- **`qpdf` instead of `pdf-lib`,** and 30 pages a range, the decoder's own page limit.
- **Less than the CLI on existing Parts,** as the specs say: no second datasheet, no whole document on the Part, and an existing manufacturer part only when its company is chosen in Records. The CLI finds it by its number.
- **`ipaddr.js` 2.5.0** (MIT) is a new direct dependency. It was in the lockfile through another package.
- **Tests were often written after the code they cover,** not before it. The guards below were proved by taking each out.
- **The fake deletes a manufacturer part's attachments with it,** from `InvenTreeAttachmentMixin.delete` (InvenTree/models.py), and stores an upload that names a deleted company part, as `AttachmentSerializer.save` and `Attachment.save` don't look the record up. Neither is recorded from a server.

### Deferred limits

Follow-ups for the PR body. None is built behaviour that breaks.

- **CLI lists such as `3, 5-6`** can't be cut in one extract.
- **Redirects are refused,** as the plan says. The operator opens the address, or chooses no attachment.
- **A PDF with anything before its header** is refused by Fetch PDF, as by an upload: the app and its decoder read a PDF by its first five bytes. The CLI looks in the first 1,024.
- **A server with another upload limit** (`INVENTREE_UPLOAD_MAX_SIZE`) isn't read. A larger one still gets no book over 10 MiB, and a smaller one refuses the upload when it is sent.
- **A Part an earlier approval made** gets no datasheet on its manufacturer part from a later one.
- **A fill lot whose Part has a datasheet** is blocked with `datasheet_present`, as before, so its PDF can't go on the manufacturer part alone.
- **A whole document uploaded earlier as `Datasheet`** keeps that comment when an extract is chosen later, since a file is never uploaded twice.
- **The write window.** A datasheet someone, or another batch's run, adds between the last list and the upload stays beside this one. InvenTree has no conditional create.

### Decoder checked by hand

The decoder image was run with its production limits. Cut and ready: ranges of a 190-page PDF, a truncated file whose pages survive, and two pages of 19 MiB (5.3 seconds). Refused by name: a range past the end, a PDF with either kind of password, one whose page count lies, and junk. The `amd64` image was only asked for `qpdf --version`, under emulation.

### Pre-review impact check

Each search ran over `contracts/src`, `intake-server/src`, `intake-server/migrations` and `frontend/src`, leaving out tests.

- **Readers of a version's state** (`state === 'ready'`, `limit_exceeded`, `shownVersion`): Capture's attachment choice, `inputs.service`, `edit.service`, the evidence repository's SQL and `media-plan` follow `isUsableVersion`. `readyEvidence`, which feeds Examine's lead, stays with `ready`, since it reads previews. Image recipes need a ready original. `EvidenceViewer` opens a ready extract when no version is named, and names its pages.
- **Readers of derived versions** (`media_derivation`, the recipe version): each takes any recipe or names its own. The field questions' material (`fills.service`) accepts any PDF version, an extract included.
- **Places that name a step kind** (`datasheet_fill`, `part_attachment`, `stock_attachment`, `add_supplier_part`). In `contracts/src`: `effects.ts`. In `execution/`: the schema, `effects-capability`, `effects-plan`, `effects-request`, `effects-apply`, `state-rules`, `stage-effects-apply`, `deleted-parent` and `part-attachment-index`. In `inventory/`: `transport.ts`. In `review/`: `effects-preview`, `supported-effect-result` and `preparation-tree`. In the frontend: `EffectOutcome` and `RoundOutcome`. Each covers `manufacturer_datasheet` or can't get one: `part-attachment-index` is about Part uploads, `effects-body` and `effects-sent-body` about steps whose body is built from an earlier create, and `stage-effects-scope` about `/3` sections.
- **Readers of a plan's sections** (`existingPartChanges`, `gapsFills`): the encoder, decoder, upload limit, evidence names and preparation tree read `manufacturerDatasheets`. `media-preparation` doesn't need to: every file there is already in a lot's retained manifest, so leaving it out is the stricter check.
- **Callers that build a Part upload** (`partAttachmentMultipart`, `verifyPartAttachment`): Part transfers, datasheet fills, stock files and manufacturer parts all give the comment they send, and a transfer without one sends the bytes it always did.
- **`/1` to `/4`:** the decoder refuses a `comment` or a `manufacturerDatasheets` in one. Their byte, digest and fingerprint tests pass unchanged.
- **Rules shared by preparation and the executor:** `isDatasheetAttachment` for the comment. `datasheetFinding` for a list is shared by the fill and the manufacturer part in the executor; preparation uses it for the manufacturer part.

### Adversarial pass

What can land between a datasheet's calls:

| Between                               | Event                                                 | Result                                                                                        |
| ------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Asking for Fetch PDF, the copy's save | Research gives another address, or the lot changes    | Refused, and nothing is kept                                                                  |
| The same                              | The same address is fetched twice                     | One evidence entry for each request. The record shows the newest                              |
| Selecting an extract, preparation     | It fails, or isn't ready                              | The lot is blocked                                                                            |
| Review, approval                      | Another PDF is selected                               | The review no longer counts                                                                   |
| Preparation, the manufacturer's list  | Someone adds a datasheet                              | `datasheet_present`; nothing is sent, the whole document included, and the stock goes on      |
| The pages, their whole document       | Someone adds a datasheet                              | The pages stay, and the whole document is `datasheet_present`                                 |
| The last list, the upload             | Someone adds a datasheet                              | Both stay; no conditional create                                                              |
| The same                              | The manufacturer part is deleted                      | InvenTree keeps a file on nothing. The check finds the parent gone                            |
| The upload, its confirmation          | Crash, stop, cancel or lost reply                     | Unknown, never sent again, and the run waits for someone to look                              |
| An upload, its check                  | The file is deleted, renamed or given another comment | Its check says so; the file isn't uploaded again                                              |
| Two rounds of one batch               | A later round while this one is unsettled             | Refused: the batch's guard is still held                                                      |
| Two batches                           | Both add a datasheet to one manufacturer part         | Whichever lists second finds the first's. If both list before either uploads, both files stay |

Also tried:

- **Placement:** two lots on one manufacturer part with the same file, other files, and one with none; a manufacturer drafted in the batch; a Part from an earlier approval; an image chosen instead of a PDF.
- **Lists** refused, miscounted, longer than a page, and naming another record's file.
- **Plan bytes** with a target not in the plan, an extract without its whole document or beside another's, two datasheets on one target, an image, and the section in a `/4` plan. The decoder refuses each.
- **Fetch PDF:** a redirect, a private address behind a public name, a protected host by name and by address, a reply that is HTML or lies about its type, one that is too long with and without a stated length, and one that stalls. Each has its own reason.

What it found, each fixed before the first review: the plan encoder threw on a whole document without its pages instead of leaving that to the decoder; a new Part's early return skipped the web address check; and the fake answered 501 to an upload naming a deleted manufacturer part, where 1.5.0's source stores it.

### Guards proved by removing them

Each was taken out alone, a unit test failed, and it was put back.

| Guard removed                                                                                                          | Fails in                                           |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| The executor's datasheet conflict, whole-list proof, own uploads and stop on an unknown, each                          | The `manufacturer-datasheet-apply.service` tests   |
| Its read of the manufacturer part                                                                                      | The same                                           |
| Ruling out after a conflict                                                                                            | The same, and `state-rules.existing-parts.test.ts` |
| The plan decoder's rules: a whole document beside its own pages, one datasheet on a target, a target in the plan, each | `manufacturer-datasheets.test.ts`                  |
| Preparation's rules: a datasheet there already, an unread list, lots that disagree, a Part made earlier, each          | `datasheet-placement.test.ts`                      |
| Its block on a web address alone                                                                                       | `stage-plan.service.test.ts`                       |
| The fetch's public address, protected name, protected address and redirect refusals, PDF check and deadline, each      | `source-policy.test.ts`, `source-fetch.test.ts`    |
| The check that the address is still the lot's                                                                          | `datasheet-fetch.service.test.ts`                  |
| The extract's refusals: encrypted, too many pages, past the end, too large, a second reader's page count, each         | `extract.test.ts`                                  |
| Dropping what a page doesn't need to draw                                                                              | `extract.test.ts`                                  |

Two had no test until this pass: a protected server refused by name before any lookup, and pages beside a book they weren't cut from.

### Seed search

`apply.service.existing-parts-sequence.integration.test.ts` gained a plan that puts pages and their book on a manufacturer part it adds, an event that adds a datasheet at any point, and five seeds that aim at those steps. The default seeds, then 1 to 48, reached every outcome. They took 12 minutes on a machine running two other agents' suites, against 6 for the 43 before, so the time isn't comparable; CI's is the one to watch.

### Changes after the coordinator's first read (2026-12-25)

Main's #1423 was merged first; it touched only tests and `gaps.txt`.

1. **A datasheet nobody can get no longer holds a lot.** Research's datasheet blocks only while the Part's attachment is not chosen, by one rule for a new Part and a fill (`awaitsDatasheet`). "No attachment for this Part" answers it. So does another file, such as a photo, which used to leave the lot blocked. Records then drops the fill row and Fetch PDF for a declined Part, and shows both as optional beside a photo.
   - The Part's choice counts, not the lot's. A lot's attachment is for its stock item.
   - `mediaInputs` leaves a declined choice out, and still does, so no digest or review changes. `ManualMaterial.partAttachments` carries it instead, from the same media read under the same lock. From a file to none, the review and preparation are stale. From not chosen to none they aren't, as the plan is the same. Approval reads the choice again, so taking it back is refused with `datasheet_file_required`.
   - The rule covers `/3` and `/4` fills too. Only a lot that was blocked is affected, so no plan, read or review changes.
2. **A book over 10 MiB no longer blocks its pages.** `wholeDocument` decides it for both placements, both halves of the plan decoder and Review. The book stays in the plan's evidence, which gives the decoder its recorded size.
3. **A fetched file is judged by its bytes.** Only `text/html` and `application/xhtml+xml` are refused by type. The first five bytes are checked once they arrive, and the rest of another file isn't read.
4. **The request keeps its error listener.** No second error could be produced in a test, so this has none.
5. **The page alone words a refusal.** The page's own words for a code are the pattern, and the media routes' message is a general one. The codes are listed once in `contracts` (`DATASHEET_FETCH_REFUSALS`), and the page must word each to compile.

**State.** Nothing new is stored, so the state table is unchanged.

**Impact check.** Searches over `contracts/src`, `intake-server/src` and `frontend/src`, without tests:

- `'declined'` and `mode === 'selected'`: `selectedDatasheet`, `datasheetVersions`, `selectedPartTransfers`, `mediaSupportedSubjects` and `scopeMediaInputs` want a file, and stay as they are. Removing a file appends `unset`, so the lot asks again.
- `researchDatasheet`: its two callers were the two blocks, now one rule. `currentDatasheetUrl`, for the fetch, doesn't look at the choice.
- `derived` PDFs and `full_document`: the planners, decoder and tree use `wholeDocument`. The step builder and its keys read what the plan holds.
- `SERVER_UPLOAD_LIMIT_BYTES`: read only in its own file, through `overServerLimit`. The message's `10 MiB` now comes from it.
- `FETCH_REFUSALS`: only the media routes read the server's copy.

**Adversarial pass.**

| Tried                                                                | Result                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------- |
| The choice is taken back between preparation and approval            | `datasheet_file_required`, nothing approved                   |
| It changes from a file to none in the same gap                       | `stale_preparation`                                           |
| The chosen file is removed from the batch                            | The choice is unset, so the lot asks again                    |
| None is chosen on the lot, or on another Part                        | Still blocked                                                 |
| None is chosen while a fetch runs                                    | The copy is kept in Capture, and its record stops offering it |
| A book of exactly 10 MiB, and one byte more                          | Beside its pages, and left out                                |
| A plan with pages alone and a book that fits, or with one that can't | Refused                                                       |
| Pages over the limit, or such a book chosen whole                    | `attachment_exceeds_server_limit`                             |
| A reply in pieces smaller than the header, an empty one, `%PDF`      | Read once five bytes are there; the other two refused         |

**Guards proved by removing them.** Fourteen, each failing a unit test: the two choices in the fill row and the one on Fetch PDF (`records-projection.proposed.contract.test.ts`); the block's rule (`stage-plan.service.test.ts`); unset and lot choices left out (`fills.service.test.ts`); the size rule, its exact limit and the decoder's two uses (`manufacturer-datasheets.test.ts`); Review's sentence (`existing-part-tree.test.ts`); and the web page refusal, the header check and stopping at it (`source-fetch.test.ts`). A fifteenth, a second check of the pages beside a book, changed nothing when removed, so it is gone.

### Changes after the coordinator's second read (2026-12-25)

1. **Fetch PDF is no longer cut off after 10 seconds.** The server drops a silent connection after 10 s, and nothing is sent while the fetch runs. `holdConnection` moved from the credential routes to `api/hold-connection.ts` and takes its time as an argument. Both use it, and the credential times are unchanged.
   - **The order** is the fetch at 30 s, its connection at 50 s and the browser at 60 s, as before. The two margins are new constants beside the fetch's in `contracts/src/media.ts`, and the browser's deadline is their sum. The connection's 20 s covers the transactions before and after the fetch, each of which may wait 3 s for a connection and 5 s for a statement.
   - **The path between.** The real development proxy (`tooling/dev/ui.cjs`) passed on a reply that took 35 s. The tailnet gateway sets no time limit on a request, by reading. `tailscale serve` in front of it wasn't tried. A Codex sign-in, which may take 95 s, already uses the same path.
2. **A repeat answers with the copy that was kept.** Before, a repeat whose own fetch was refused said so even when the first had kept the file meanwhile. The refusal is now thrown under the command's lock, after its receipt is looked for.
3. **A hidden layer stays hidden in a cut page.** With the real `qpdf` 12.4.4, a cut showed every layer the source hides, since the catalogue's `/OCProperties` was dropped. Now the pages are cut from the source itself, which keeps the layers' object numbers, and the catalogue keeps the list of layers and their default state (`/BaseState`, `/ON`, `/OFF`, `/AS`, `/Intent`). The trailer and the page tree are reduced to what drawing needs as well, since they now come from the source. The hidden content is still in the file, as it is in the source.

**When the browser gives up or the page is closed.** The fetch goes on and keeps its file, and Records shows the copy when it next loads or hears of it.

- The same command sent again after that finds the receipt, and doesn't fetch.
- Sent while the first still runs, it fetches a second time. Whichever finishes first is kept, and both get its answer. If the second is refused first, the page gives that reason, and the copy still appears if the first then keeps it.
- **Limit:** a closed page, or "Stop trying", forgets the command. Fetch PDF pressed again before the first has finished is a new command, so the batch may hold the same PDF twice. Nothing is overwritten, and either can be removed in Capture. `Introduced`, filed as #1435.

**State.** Nothing new is stored.

**Impact check.** Searches over the repository, without this change's own files:

- `holdConnection`, `CREDENTIAL_SOCKET_MARGIN_MS`: the six credential routes, and `generate.cjs`. All six give the same times as before.
- `FETCH_MILLISECONDS`: only the fetch and its test. It is now `DATASHEET_FETCH_BUDGET_MS`.
- `connectionTimeout`: `createServer` only. No other media route waits on another server.
- `NotFetchedYet` and `idempotentMedia` in the fetch: the first transaction is unchanged, so a repeat after the copy is kept still sends no request.
- `extractPages`: the decoder's entry point only. The toolchain's name is unchanged, as no extract has been kept by a released build.

**Adversarial pass.** The layered and damaged documents were cut with the real `qpdf`, and each page was then rendered with `pdfjs-dist`.

| Tried                                                                              | Result                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| A layer off by `/OFF`, by `/BaseState`, by its usage, and through a membership     | Hidden, and the layers that are on still show           |
| A form that belongs to a hidden layer                                              | Hidden                                                  |
| `/OCProperties`, `/D` and `/OFF` each as a reference, with a script beside them    | Hidden, and no script in the cut                        |
| `/OCProperties` that is a number, or refers to itself                              | Everything shows, as it does in the source              |
| A hidden layer in a file cut short                                                 | Still cut, and `qpdf` finds no fault in the result      |
| Outlines, structure tree, embedded file, metadata, scripts by name and on the tree | None in the cut                                         |
| Nested page trees, object streams, a linearized file, one page listed twice        | The same pages and sizes as before the change           |
| 19 MiB in two pages, one page of forty in 19 MiB, the last of 5,000 pages          | 0.6 s or less each                                      |
| No catalogue, or one without pages                                                 | `pdf_malformed`, as before                              |
| The maker's site replies after the server's own limit                              | The page gets the reason                                |
| The page is closed while the fetch runs                                            | One copy and its receipt                                |
| Three sends of one command at once: one kept, one later and different, one refused | One copy, and all three get its answer                  |
| The address changes, or the lot is retired, while two sends run                    | By reading: neither is kept, as each checks again first |

One fault of my own was found this way: a file cut short has no `/Size` in its trailer, and `qpdf` then wrote a cut without one, which readers must repair. The trailer is now given one.

**Guards proved by removing them.** Thirteen, each failing a test: the hold, its end and its check for an injected request (`hold-connection.test.ts`); each of the three limits (`datasheet-fetch.service.test.ts`, one test); the late refusal (the same file); the route's hold (`routes.integration.test.ts`); and the layers, their kept keys, the page tree, the trailer's size and cutting from the source (`extract.test.ts`).

### Merging the settling of refused and lost writes (2026-12-25)

PR-M's rules now cover `manufacturer_datasheet`. Each was decided from InvenTree 1.5.0's source.

- **A 400 may follow a kept file.** `Attachment.save` stores the row and its file, then saves again, where a plugin may refuse, with no transaction around both (`common/models.py:2005-2047`). A refused upload stays unknown and takes the operator's answer.
- **A lost upload** takes all three answers. A named attachment is compared by its manufacturer part, its comment and its downloaded bytes.
- **What rules it out:** its manufacturer part refused, in conflict, said never to have been made, or kept as found. The same goes for the pages a whole document goes beside. A manufacturer part or pages deleted since rule it out as deleted. A lost manufacturer part that the operator names gets its files.
- **What it makes** is an `Attachment`, so an ID another upload already has can't be named for it.
- **The page's maps.** `CORRECTED_BY` and `SET_IN` have nothing for it, since an upload is never called refused. `MODELS` says attachment, and the row names the manufacturer part and the start of the file's name.
- **A file names what it needs:** the manufacturer part, or the datasheet it goes beside, as never added, kept, awaited or found changed. A new Part's own manufacturer part is named only to its files, since nothing else followed it before.
- **Other uploads.** A `/5` Part attachment has a comment, so a named one is compared with it too.
- **`/5` stays without a read level of its own.** Level 12 is this change's, after PR-M's 11.
- **Migrations.** 0099 and 0100 change no common constraint or column. The test that compares the migrated constraints with the contract's lists covers both.

**What InvenTree answers for a manufacturer part's attachments**

| Question                                     | Answer in 1.5.0's source                                                                                                                                                                                                                     |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The list, once the manufacturer part is gone | 200, never a 400. `AttachmentFilter` compares `model_type` and `model_id` as plain values (`common/api.py:754-761`)                                                                                                                          |
| What it then holds                           | Nothing if the manufacturer part itself was deleted, since `InvenTreeAttachmentMixin.delete` deletes its files first (`InvenTree/models.py:694-702`). Its files, if its Part or company was deleted, since a cascade doesn't call `delete()` |
| An upload to a deleted one                   | Stored. Neither `AttachmentSerializer.save` nor `Attachment.save` looks the record up                                                                                                                                                        |
| Whether a lost upload can still settle       | Yes. No answer reads the list. A named ID is read by itself, which works after its record is gone, and "Nothing was made" needs only its five minutes                                                                                        |
| The comment                                  | Trimmed, and control characters and newlines removed (`CleanMixin.clean_string`, `InvenTree/mixins.py:53`). Markup is a 400. The two comments sent are fixed text that this leaves alone                                                     |
| The file name                                | Characters it can't store are dropped (`rename_attachment`, `common/models.py:1920`), and Django's storage adds a suffix when the record already has the name. `bench-<step key>.pdf` loses none. The check compares the name and the bytes  |
| Tags                                         | None is sent                                                                                                                                                                                                                                 |

The executor reads the manufacturer part before its list, since an empty list doesn't prove it is there. The fakes answer the same way and cite the source. None of this is recorded from a server.

**Found by the merge**

- **A whole document went on after its pages were deleted.** The pages are not what the document is written to, so nothing marked it. It now settles as deleted (`alsoNamed`), and is no longer held for good.
- **"Nothing is left to do here" beside a manufacturer part InvenTree has** was wrong, since approval may put a datasheet on it. It now says approval doesn't add it again, and what may still use it.
- **`Pre-existing`, left open:** a Part InvenTree no longer has shows that nothing on it can be changed, beside a fill row that says one approval applies it. Every fill does this, and Prepare refuses the lot. Filed as [#1438](https://github.com/MitchReyno/InvenTree-Importer/issues/1438) (Low), with a `TODO(#1438)` at its text in `ExistingPartFills.tsx`.

**State.** Nothing new is stored.

**Impact check.** Searches over `contracts/src`, `intake-server/src`, `frontend/src` and the server's test support, without tests:

- `dependency_conflict` and `manual_inspection`: only this file's history and archived changes.
- `may_be_kept`, `OWN_RECORDS`, `CREATED_MODELS`, `CORRECTED_BY`, `SET_IN` and `MODELS`: each has the new kind. All but `CREATED_MODELS` don't compile without it.
- `READ_MODELS`: tracking a deleted `Attachment` adds entries on every plan version. Only a whole document looks one up, so `/1` to `/4` settle as before.
- `recordDeleted` can now be true of a manufacturer part's datasheet. `recordUsable` then holds what needs it, which only a whole document does. `runs.service` reads it for Parts only.
- `expectedAttachment`: the datasheet's own check and the operator's answer share it.
- `madeForOthers`, `isCatalogueCreate(` and `isPartChange(`: the readers are the two modules above, `EffectAnswers`, `EffectOutcome` and `RoundOutcome`. `EffectAnswers` asks only how to word a check, which a file's own noun covers.

**Adversarial pass**

| Tried                                                                            | Result                                                       |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Pages refused with their file kept, then named                                   | Confirmed, and the book goes on                              |
| Pages refused with nothing kept, then "Nothing was made"                         | The book is never sent, and the stock is still added         |
| Pages kept as found under another comment                                        | The book is ruled out for that reason                        |
| An ID of a file on another record, or with other bytes, comment or type          | Nothing is attributed; the row says what differs             |
| An ID that answers 404                                                           | Settles nothing, and both answers stay                       |
| The manufacturer part deleted between a lost upload and its answer               | A named file is still read and compared                      |
| The same, deleted between the pages and the book                                 | The book is ruled out as deleted                             |
| The pages' attachment deleted between them                                       | The same                                                     |
| A lost manufacturer part, named, kept, or never made                             | Its files go on it, or are ruled out for that reason         |
| The refused upload's answer given within five minutes                            | Refused, as for any create                                   |
| Another step still unknown while a new Part's manufacturer part is found changed | Only its files name it. The supplier part doesn't, as before |

**Sequence test.** The plan with files now has a supplier part too, and its seeds lose, refuse and refuse-but-keep an upload, and delete a file already made. The operator's answers settle each. Seeds 1 to 195 found no fault. The default set is 1 to 48, and CI runs 26, as before the merge: each focus inside a run but one that another repeats, and two that reach what those miss.

**Speed.** Measured with CI's own report on a busy machine, whose run-speed factor was 1.00. Of the test files this change adds or grows, the closest to its limit was the manufacturer part's datasheet service, at 1.89 s of 2.6 s, so its answers are now a file of their own. The next were `part-attachment-index.service.test.ts` at 1.3 s, already allowed over the limit, `hold-connection.test.ts` at 1.14 s, and the component file `MediaWorkspace.groups.test.tsx` at 6.2 s of 15.9 s. PostgreSQL files have no limit; the sequence test's 26 seeds took 258 s, and its 48 took 330 s when the machine was quieter.

**Guards proved by removing them.** 24, each failing a unit test. In the server: the meaning of a 400 (`write-refusals.test.ts`); what an upload makes (`record-models.test.ts`); tracking a deleted attachment, the pages as a made record, and a whole document naming its pages (`manufacturer-datasheet-apply.service` tests); the record it is written to and what holds it (`state-rules.existing-parts.test.ts`); and the comment, model and transfer comment of the expected file (`expected-attachment.test.ts`). In the page: what a file waits for, names and looks for (`catalogue-results.test.ts`, `catalogue-holds.test.ts`, `existing-part-results.test.ts`, `lost-records.test.ts`, `Added.test.tsx`, `EffectOutcome.test.tsx`), and what a held manufacturer part is still used for (`change-standing.test.ts`). One had no failing test at first, naming a new Part's manufacturer part only to its files, so its test now has a step whose result is unknown.

### Second merge of the settling of refused and lost writes (2026-12-27)

PR-M's head after its first review, `62b6db58a`, which had already joined main's sign-in (#1394).

**A reply is compared by what InvenTree makes of what was sent.** `manufacturer_datasheet` has its row in the write table above. Its own check and the operator's answer both build the expected file with `expectedAttachment`, so they compare the same fields. Nothing in the comparison had to change.

- **Correction.** The first merge's notes said the check compares bytes, not the name. It compares both, and InvenTree adds a suffix to a name the record already has.
- **Limit, `Introduced`.** A datasheet's key comes from the Part, the manufacturer part and the file, so it isn't new in each round. A second upload under the same name needs an earlier round of the same batch to have put the file there, and its comment to have been changed in InvenTree since. While the comment starts with "Datasheet", the list shows it and nothing is sent, even after a wrong "Nothing was made". The second file would then be found to differ, and the operator could keep it. Task 15 allows for the suffix in the function both kinds share, and its risks now name this one.

**The page's timed read** looks at every effect of every run, so a lost datasheet's answer opens on time too. A test holds it.

**Read levels.** `unplaced` joins 11. This change's fields stay at 12. No migration came with the merge, so 0100 still follows 0099.

**The fakes.** The default-location table, tag spelling, checkbox words and `created_after` came whole from PR-M, and nothing here had its own copy. An attachment list now gives `filename`, worked out in the one function that writes a listed row, as `Attachment.basename` does (`common/models.py:2185`).

**Fetch PDF when access is refused or ends**

| When                                              | What happens                                                                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before it is sent                                 | The page or the gate refuses it. Nothing was fetched, the key is dropped, and the page says why                                                                |
| While the server fetches                          | Access is asked for once, before the route runs. The fetch finishes and keeps its file, as any command already let through does. The page is paused or covered |
| The reply is lost, and the repeat is refused      | The key is kept. The page now says why, and that the earlier try may have kept the copy. It said only that nothing was saved, which may be untrue              |
| Access returns                                    | The same key gets the first reply, without another request to the site                                                                                         |
| Signed out in another tab while it runs or waits  | It counts as unsaved work, so the page is covered and the key kept                                                                                             |
| Signed out here, or the kept work discarded there | The key is forgotten, as when the page is closed: #1435's limit                                                                                                |

The connection is held only once the gate has let the request through, so a refused one keeps the server's usual ten seconds. The gate's own check takes three at most. The idempotency record is the operator's, not the session's, so signing in again finds it.

**Impact check.** Searches over `contracts/src`, `intake-server/src` and `frontend/src`, without tests, and over the server's fixtures:

- `differingFields|holdsValue|tagKey\(`: no attachment goes through them. `attachmentDifferences` has two callers, the check and the answer.
- `refetchInterval|answerReadIn`: one read of the runs, in `ManualWorkspace`.
- `unplaced`: its two page readers are PR-M's, and only a stock line has it.
- `useRetainedCommand`: nine other files use it. A repeat refused for access keeps its key in all of them. `Pre-existing` (#1394), and left: the others still say only that this wasn't saved, without saying that the earlier try may have been. Their button still sends the same request, so nothing is applied twice.
- `api/attachment/` in the fixtures: one function writes a listed row, for every effects version. The app's decoder doesn't read `filename`.
- `holdConnection`: Fetch PDF and the shared machine's credential routes, each with its own time.

**Adversarial pass**

| Tried                                                                         | Result                                                           |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| A role removed, then the session deleted, while the site is still being asked | Both repeats are refused, and the first still keeps its one file |
| The same key after signing in again                                           | The first reply, and the site was asked once                     |
| A repeat the page itself won't send                                           | The key is kept, with the page's own reason                      |
| A first send refused for access                                               | Says only why, and nothing counts as unsaved                     |
| A link in an attachment list, which has no file                               | `filename` is null, as in InvenTree                              |
| An unanswered datasheet beside runs with none                                 | The page reads again when its answer opens                       |
| A lost datasheet ruled "Nothing was made" that InvenTree did keep             | The next round's list shows its comment, so it isn't sent again  |

**Guards proved by removing them.** The text for a refused repeat (`DatasheetFetch.test.tsx`); keeping a sent command's key through an access refusal (`DatasheetFetch.test.tsx`, `useRetainedCommand.test.tsx`); counting a running fetch as unsaved (`DatasheetFetch.test.tsx`); answering a repeat from the first reply under the lock (`access.integration.test.ts`); and the file name a list gives (`inventree-1.5.0-fifth-fake.integration.test.ts`).

### Third merge, and what a page says of a deleted record (2026-12-27)

PR-M's head after its second review, `844dc74af`. A page that says InvenTree has a record must ask whether any step proved that record deleted, and whether what it is on was.

**Fixed, `Introduced`.** A confirmed file on a manufacturer part said so when the manufacturer part was proven deleted, but not when its Part was. InvenTree deletes the one with the other (`company/models.py:525`), and a step on the Part may be all that is told. The file's row then said only "Historical effect confirmed". It now says that the manufacturer part was found deleted, and that the file may be on nothing. A file not sent yet isn't ruled out by its Part: it reads the manufacturer part first, which someone may have moved to another Part.

**The other places**, found by searching the pages for `manufacturer part`, `datasheet` and `remote_pks`:

| Text                                                                  | Why it holds                                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| "Added to the Part as manufacturer part #88"                          | Says what happened. Once the Part is deleted the row says so. A manufacturer part deleted alone shows in its files' rows |
| "manufacturer part #88 had a datasheet in InvenTree before this run…" | In the past, from the list that stopped it                                                                               |
| What to look for after a lost upload                                  | Names the record it was sent to. A cascade leaves the file, and its list still answers, so it is still where to look     |
| "Approval doesn't add it again…" and Review's "InvenTree has…"        | From a read of the Part as it is now, not from a run                                                                     |
| The datasheet's copy in Records                                       | About the batch's own file                                                                                               |

**Limits.** A manufacturer part also goes with its company, and a file's row doesn't follow that. `Pre-existing`: a confirmed photo or tags step on a stock item says nothing when only the item's Part was proven deleted. Both rows then say only that InvenTree confirmed them at the time.

**Impact check.** `parentDeleted` has one setter, `withDeletedTargets`, and two readers: the row's `parent_deleted`, and `placedStock`, which asks it of stock lines only. `datasheetStep` is null for every other kind, so plans before `/5` are marked as they were. The mark changes no recovery, claim or send.

**Adversarial pass.** Tried the manufacturer part deleted, its Part deleted, and another Part deleted, for a manufacturer part that is held, added to an existing Part, or made with a new one, with one file sent and one not. Removing the new check fails `state-rules.existing-parts.test.ts`.

**The merge of `48a23de73`** followed, which joins main `7f57070f0`. It changes test files, CI and archived plans, and no code this change reads. CI's slowest runs take about five times an idle run here, so the datasheet service's tests are now five files by subject, the largest at 0.8 s. The case for a new Part's own files joined the first one, which ran the same plan.

### The coordinator's pass before the first review (2026-12-27)

On `91f8793ba`, over the whole change since `48a23de73`.

**Fixed, `Introduced`.** The fetch let through IPv6 addresses outside `2000::/3`, such as `::127.0.0.1`, since `ipaddr.js` calls them unicast. A machine here has no route to one, so nothing was reached. Only `2000::/3` is allowed now, as the agent VM's own policy has it (`guest_destinations.py`).

| Tried                                                                                 | Result                                                                                      |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 29 addresses: decimal, hex, mapped, NAT64, 6to4, link-local, carrier, other ports     | Refused, but for the fault above and the public ones                                        |
| A host with one public and one private address; a name for InvenTree's own IP address | Refused                                                                                     |
| The fetch ends while a name lookup still runs                                         | The refusal is given, and the late answer starts no request                                 |
| The same command sent again while the first still fetches                             | Both may ask the site, and one file is kept (by reading)                                    |
| The same pages asked for again after a cut failed                                     | A new cut, since only a queued or made one is reused (by reading)                           |
| A manufacturer part with more attachments than one page lists                         | A datasheet among those shown counts; otherwise preparation blocks and says so (by reading) |
| A datasheet added in InvenTree between preparing and sending                          | The list just before the upload stops it (by reading). One added after that list isn't seen |
| `INTAKE_INVENTREE_URL`, which the fetch doesn't read                                  | The dev script passes it on as `INTAKE_READ_ORIGIN`, which it does                          |

**Filed, all Low.** `Pre-existing`: a repeat refused for access says nothing was saved ([#1457](https://github.com/MitchReyno/InvenTree-Importer/issues/1457)), and a stock item's photo or tags row doesn't say when the item's Part was deleted ([#1458](https://github.com/MitchReyno/InvenTree-Importer/issues/1458)). `Introduced`: a datasheet's row doesn't say when its manufacturer was deleted ([#1459](https://github.com/MitchReyno/InvenTree-Importer/issues/1459)). Each has its `TODO` in the code.

**Impact check.** `publicSourceAddress` has one caller, `pinSource`. IPv4 addresses are judged as before.

### Review round 1 of the datasheets PR and its fixes (2026-12-27)

On `e7da4bca8`. All `Introduced`, all fixed here. The rule behind 1, 2 and 4: advice about a datasheet was fixed text that didn't look at the file's size, whether there is a Part or what Research gave. `contracts/src/datasheet-advice.ts` now makes that decision for every page and for preparation.

| Finding                                                                 | Fix                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. A PDF over 10 MiB was offered whole                                  | One limit in contracts (`INVENTREE_UPLOAD_LIMIT_BYTES`). `datasheet_fetch.copy` gains `too_large`. Capture, the fetched copy, the attachment picker, the fill and preparation's block all say to cut pages. A fill whose chosen PDF is too large was shown as ready; it is `needs_file` now |
| 2. "The attachment" led to the lot's own                                | Always "the Part's attachment". With no Part: confirm it first. That is the order the app allows: `select_attachment` answers 404 for a Part the batch doesn't have. The advice shows before the fetch too                                                                                  |
| 3. A failed cut stayed after its retry worked                           | `unfinishedDerivations`, used by the evidence card and the workspace, which now names the file. Crops get it too                                                                                                                                                                            |
| 4. "Use Fetch PDF" for a file of the batch                              | The block looks at the same offer the record makes, over all of the Part's active lots, copies included                                                                                                                                                                                     |
| 5. A fetched PDF woke Examine's lead                                    | `isLeadEvidence`, and `leadEvidenceSql` for the queries. See the readers below                                                                                                                                                                                                              |
| 6. Cut pages called a "Documentary crop"                                | `versionKindText`, used by the Images card and the evidence viewer                                                                                                                                                                                                                          |
| 7. The site was blamed when our own server's name didn't resolve        | Its own code, `datasheet_check_failed`, and a log line naming the host                                                                                                                                                                                                                      |
| 8. Pages up to 9999 were accepted; a whole document's row said "before" | `PDF_SOURCE_MAX_PAGES` with its own message; for a whole document, "had a datasheet in InvenTree that this run didn't add"                                                                                                                                                                  |

**Impact check: texts about a datasheet.** Searched `datasheet`, `Fetch PDF`, `attach`, `cut` and `10 MiB` in the message strings of contracts, server and frontend.

| Text                                                                                                                                                  | Result                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `records-proposed.ts` fill details; `stage-plan.service.ts` `datasheet_file_required`; `DatasheetFetch.tsx`                                           | Now from `datasheetAdvice`                                                   |
| `prepare-selection.service.ts` `attachment_exceeds_server_limit`; `SubjectAttachmentChoice.tsx`                                                       | Now share `smallerFileAdvice`. The picker said nothing of size before        |
| `MediaEvidenceCard.tsx`                                                                                                                               | Now `documentSizeText`, for cut pages over the limit too                     |
| `change-standing.ts` `MAKER_PART_USED`                                                                                                                | Said "chosen for this lot"; now "as its Part's attachment"                   |
| `stage-plan.service.ts` `datasheet_present`; `datasheet-placement.ts` `datasheet_choice_required`, `datasheet_unknown`; `datasheet_transfer_conflict` | Name the Part's attachment or the record already; none depends on size       |
| `PageRangeForm.tsx` help; `page-extract.ts` failures; `command-failure.ts` fetch refusals                                                             | True for any file; "add it in Capture" is right with or without a Part       |
| `existing-part-tree.ts` "The whole document isn't sent"; `part-attachments.service.ts`; `part-attachment-index.service.ts`                            | Describe a prepared plan, so the size is already decided                     |
| `MediaUpload.tsx` "up to 20 MiB each"                                                                                                                 | The upload limit of this app, which is right: a larger file can still be cut |
| `EffectOutcome.tsx`; `ProcessingJobCard.tsx`; agent tool rules (`handlers.service.ts`, `server.ts`)                                                   | Outcomes, or text for agents. None asks the operator to choose a file        |

**Impact check: readers of evidence the lead has not covered.** Searched `readyUnobservedOriginals`, `kind='original'`, `scopeMediaInputs`, `mediaSnapshot(`, `evidenceRestored`, `evidenceRemoved` and `unused`.

| Reader                                                                                    | Now                                                                                                                        |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `selectExamineCandidates` (starts or wakes the lead), `selectUncoveredVersions` (notices) | Leave it out, through the shared SQL                                                                                       |
| `selectAwaitingFirstExamine` (Start's `match_waiting`)                                    | Leaves it out, so Start never waits for a lead that won't come                                                             |
| `scopeMediaInputs` at batch scope (the lead's manifest, brief notes, start fresh)         | Leaves it out. A lot's scope still takes a linked one                                                                      |
| `evidenceRestored`                                                                        | Skips it                                                                                                                   |
| `evidenceRemoved`                                                                         | Tells the lead only if an item was its to examine, or it relied on one                                                     |
| A skipped batch (`media_batch.revision`)                                                  | Linking and grouping raise the revision, so it is looked at again                                                          |
| The quiet period                                                                          | Still counts its decode, so a fetch can delay a sweep by up to 20 s                                                        |
| The Map's "in no lot" count and the batch's tab count (`review-map.ts`)                   | Leave it out: it warned about a file that is where it should be. **Decision:** it stays in the Map and can be linked there |
| Records, preparation, image selection, attachment choice (`mediaSnapshot`)                | Unchanged: any file of the batch                                                                                           |

**Impact check: the rest.** `INVENTREE_UPLOAD_LIMIT_BYTES` replaced the constant in `stock-steps.ts`; its readers are the plan decoder, `existing-part-tree.ts` and preparation. `effects-capability.ts` keeps its literal, which is retained bytes. `FULL_DATASHEET_COMMENT` moved to contracts for the outcome text, and its bytes are the same. Versions named by kind: `identity-labels.ts` already used `extractedPages`.

**Tests.** `stage-preparation.integration.test.ts` gives a new Part each of file, file with address, and address, at 2 KiB and 12 MiB, not chosen, chosen whole, chosen as pages and declined, and checks the block's advice against what preparing then does. A Part that isn't confirmed can't be prepared, so that half is in `datasheet-advice.test.ts` and `DatasheetFetch.test.tsx`. `examine-trigger.integration.test.ts` checks that the two forms of the lead's rule agree.

**Limits.** Preparation checks the 10 MiB only for a `/4` or `/5` plan, so on a `/3` fake target the advice is stricter than preparation. A failed cut shows until any newer cut of the same file is asked for.

**Adversarial pass over the fixes.**

| Tried                                                                         | Result                                                                                                                                                         |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The longest advice in an issue's 256 characters                               | The over-limit file's was 259. Shortened, and the test checks every one                                                                                        |
| A 256-character file name in `attachment_exceeds_server_limit`                | Over the message's limit, `Pre-existing` and made likelier by the longer text. **Fixed:** `quotedLabel`, shared with the photo issue that already cut its name |
| A proposed Part before any fetch                                              | The page said nothing of confirming the Part until a copy was there. **Fixed**                                                                                 |
| A lead that relied on a fetched file since unlinked, then the file is deleted | It is told, though the file is no longer its to examine, and in the lead's own words                                                                           |
| A fetched file linked, unlinked, grouped, ungrouped, deleted and restored     | The two forms of the rule agree at each step, and the lead hears only while it is linked or grouped                                                            |
| Linking after a sweep has skipped the batch                                   | The next sweep tells the lead                                                                                                                                  |
| A cut queued twice, failed twice, or failed after one that worked             | The queued one or the newest failure is shown. A later failure still shows after an earlier success, as the operator asked again                               |
| A fetched copy deleted between the record's read and preparing                | Both read the batch's present files, so preparing says to fetch it again                                                                                       |
| A copy fetched for one lot of a shared Part, with another lot's block         | Both look over all of the Part's lots, so the block names the copy the record shows                                                                            |
| Many addresses for one of our own hosts                                       | All are compared. Before, more than the fetch's own limit refused the address as unsafe                                                                        |

**Between calls.** Nothing here adds a call between a read and a write. Restoring now reads the media after it has regrouped the item, in the same transaction and under the batch's media lock.

**Coordinator's pass before round 2**, on `0fe6fff21`, reading all the fixes:

| Tried                                                                  | Result                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Two PDFs cut at the same pages, one failing                            | Each keeps its own failure: the recipe names its source version              |
| The order "newest failure" relies on                                   | The read sorts by recipe, then time, so tries of one recipe are oldest first |
| The operator uploads a PDF that was also fetched                       | Two items. The upload is the lead's to examine, the fetched one isn't        |
| The advice when the lot shown and the lot that gave the address differ | The block asks `datasheetFetch` over the same lots as the record             |
| `main`'s #1463, which gives a batch with no lead its Research values   | Meets none of these rules: Records and preparation both gain the values      |

**Guards proved by removing each.** The copy's and the chosen file's size, "confirm the Part", the block's file text, the newest failure, the page limit, Capture's and the picker's size text, the version names, our own host's code, the whole document's outcome, the Map, the lead's manifest, the trigger's SQL, restore, and both halves of removal. Each failed a test named for it; the size in preparation's block failed only the combination test.

### Review round 2 of the datasheets PR and its fixes (2026-12-27)

On `9f5ff1c41`. All `Introduced`, all fixed here.

| Finding                                                                        | Fix                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1. A datasheet with neither an address nor a file was described as an address | Confirmed it can be stored: `ResearchV1.datasheet` requires only `sources`, in the published schema too, and the handlers refuse only an address in a session without web access and sources that weren't delivered. `FoundDatasheet` has a third kind, `neither`, with its own advice. The advice is a `switch` and the fill's state a `Record`, so a new kind fails to compile |
| N1. "Only a web address" when another lot's Research named the batch's file    | One order for all of a Part's lots: a file, else the first address, else neither. `foundDatasheet` alone decides it, and gives the record's `datasheet_fetch`, the fill and the block                                                                                                                                                                                            |
| M2. A fetched PDF linked again after Start fresh never reached the lead        | `leadHasVersionSql`, used by both queries: the current attempt's pins, or a notice to the job                                                                                                                                                                                                                                                                                    |

**Decisions.**

- **A file ends the offer to fetch.** A record offered Fetch PDF while another lot had the file, so its text would have contradicted the fill. One lot with both a file and an address already offered no fetch. Now a Part's lots are treated as one.
- **Among files,** one InvenTree takes is named before one it refuses for its size.
- **A photo named as the datasheet counts as neither.** The schema and the handlers let `version` be a photo, and the advice then said to cut pages from it. With an address beside it, the address is named and offered.
- **An existing Part's fill and offer look at all its active lots,** as the block does. Before, the fill looked only at the lots filling it, and the offer only at the lots deciding for it.

**Impact check: "pinned once" taken as "the lead has it".** Searched `media_command_pin`, `mediaCommandPins`, `lockBatchMediaInputs`, `kind='evidence'`, `selectEvidenceItems`, `selectDeliveredVersions`, `evidenceRestored` and "opening manifest" in the server.

| Match                                                                                                                            | Result                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `selectExamineCandidates`, `selectUncoveredVersions`                                                                             | Both took any attempt's pins. **Fixed**                                                                             |
| `pins.repository.ts`, `locked-inputs.service.ts`                                                                                 | One command's own pins                                                                                              |
| `blobs.repository.ts`                                                                                                            | Keeps bytes any command pinned, which is right                                                                      |
| `selectAwaitingFirstExamine`                                                                                                     | Asks only what is observed                                                                                          |
| `evidence-scope.service.ts`, `brief-read.service.ts`, `selectEvidenceItems`, `selectEvidenceVersions`, `selectDeliveredVersions` | Read the current attempt's manifest, and the job's notices                                                          |
| `evidenceRestored`                                                                                                               | Tells the lead whatever it had before, since it was told of the removal. Its comment said "pinned" and is corrected |
| `releasedPages`, `deliveredPages`                                                                                                | By attempt already                                                                                                  |

**Attempts and notices.**

- A lead gets a new attempt only through Start fresh. A resumed session or a restarted worker keeps its attempt, so its pins still count. A superseded attempt is never the current one, and the lead's job always has a current one.
- A notice belongs to the job. A later attempt that isn't given it again, because an earlier one acknowledged it, still has the file: its brief lists it and `fetch_evidence` allows it. So notices of any attempt count, and nothing is told twice.
- The trigger holds the batch's lock and the job's row before it reads the current attempt, and Start fresh takes the same lock, so neither can land between the other's read and write.

**Impact check: callers of the datasheet's rule.** Searched `foundDatasheet`, `datasheetFetch`, `datasheetAdvice`, `existingPartFills`, `datasheet_fetch` and `LargeVersions`.

| Match                                                             | Result                                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `records-projection.ts` (new, unset, existing and proposed Parts) | All through `foundFor`                                                    |
| `records-proposed.ts`                                             | Given what was found, and no longer picks                                 |
| `lot-fields.ts`                                                   | Reads only parameter fills, so it passes none. The type named this caller |
| `stage-plan.service.ts`                                           | Names each Part's once, over all its lots, and reads their Research once  |
| `DatasheetFetch.tsx`                                              | Shows the advice for the address it offers                                |
| `SubjectAttachmentChoice.tsx`                                     | Uses only `smallerFileAdvice`                                             |
| `datasheet-fetch.service.ts`                                      | Checks the lot's own address, which the offer still names                 |

**Tests.**

- `stage-plan.datasheet.test.ts` runs the whole product for two lots of one Part, 1,080 cases: what each lot's Research gave (nothing, neither, address, file, both, a photo), five states of the first lot's copy with another for the second's, three pairs of sizes, and a new or existing Part. Records and preparation run on the same inputs. For each case the block, the fill and the record's own text must be the same words, and name only what the app offers. A second test runs the same 540 inputs for lots with no Part.
- `stage-preparation.integration.test.ts` gains neither, and another lot's file.
- `examine-trigger.sequence.integration.test.ts` has the finding's sequence, and 4 seeds of link, unlink, group, ungroup, remove, restore, observe, read, Start fresh and sweep over three fetched files and an upload.
  - **At the start and at Start fresh:** the manifest is exactly the ready evidence that is the lead's.
  - **After each sweep:** the lead was told of exactly the files that are its own, unobserved and in neither its manifest nor a notice. The notices held are exactly those and one for each restore.
  - Without the fix, seed 3 fails.

**Adversarial pass over the fixes.**

| Tried                                                                                     | Result                                                                                             |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A Part with many lots, each blocked                                                       | The first draft read every lot's Research for every block. **Fixed:** once for a Part              |
| A lot adding stock whose Research found the only datasheet, beside a lot filling the Part | The record offered the fetch while the fill named none. **Fixed:** the fill names it               |
| Match moving on after validation, so no lot's current Research has one                    | The block names the lot's own                                                                      |
| Another lot retired or excluded                                                           | Left out by Records and preparation alike                                                          |
| The two lots' addresses in different copy states                                          | The text follows the first address, which is the one offered                                       |
| A file removed after Research named it                                                    | Its proposal goes stale, so it is no longer named                                                  |
| A notice unread when the file is unlinked and the lead started fresh                      | The new session still reads it, though the file isn't its to examine then. Told once, and harmless |
| Linked again before any sweep                                                             | Same as a sweep after both: told once if the new manifest lacks it                                 |
| Start fresh between the trigger's candidate read and its transaction                      | The files are chosen again inside the transaction                                                  |

**Coordinator's pass before round 3**, on `958a0d5e2`, reading the fixes:

| Tried                                                                                                | Result                                                                   |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A photo and an address in one lot's Research: the page offers the fetch, and the server must take it | It checks the lot's own address and doesn't look at the file, so it does |
| A named file whose kind isn't known                                                                  | Stays a file; only a known photo is passed over                          |
| A Part whose named file is chosen for no lot and whose other lot adds stock only                     | The offer, the fill and the block all look at the Part's active lots     |
| `main`'s #1468 and #1399 beside these fixes                                                          | Neither touches datasheets, pins or notices                              |

**Between calls.** Nothing here adds a call between a read and a write.

**Limit.** With media turned off, the texts still name Capture and Fetch PDF, as they did. No attachment can be chosen there at all.

**Guards proved by removing each.** Neither's words, its place after an address, a file before an address, the photo, "any file InvenTree takes", the block's look at all lots, neither's fill state, the end of the offer, the fill's look at all lots, the current attempt in each query, the earlier notice, and the manifest. Each failed a test. The candidate query's own guard failed only the finding's sequence, since a batch usually has another file due.

### Review round 3 of the datasheets PR and its fixes (2026-12-27)

Round 3 read `958a0d5e2` with `main` merged, and found two nitpicks.

| Finding                                                                                                                                                                                                            | Fix                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-1. A fetched file the lead had was deleted with its group's other files gone by `ungroup`, restored and linked. The restore was silent, so the lead last heard that the file was deleted. Introduced by this PR | `toldToLead` decides for removals and restores alike: the file is the lead's own, or the lead knows of it. One query asks the second part, with `leadHasVersionSql`                                                  |
| R3-2. Test Research values had empty source lists, which the contract refuses                                                                                                                                      | `researchDatasheet` builds a whole `research/1` and checks it against the schema. The product test checks each shape it gives. That also found a name without its confidence. No `sources: []` this PR added is left |

**The rule goes one step past what the coordinator asked for.** Asked: its own, or it already has it. A file deleted before the lead was given it, then ungrouped and restored, is neither, so the restore was silent. Linked and then sealed by Start fresh, it isn't told by the next check, while the new session still reads the unread notice that it was deleted. So a notice of its deletion counts as knowing of it. The cost is that the lead can be told a file is back that isn't its own then.

**The lead's notice names only what it is told of.** It listed every file deleted together, so an unlinked fetched file was named too, and would then have counted as known. A lead told only because it relied on a file it no longer has gets its stale proposals and no file names. A lot's sessions still get every name.

**Impact check.** Searched `evidenceRemoved`, `evidenceRestored`, `tellsLead`, `isLeadEvidence`, `leadHasVersionSql` and "to examine" in the server, its docs and the specs.

| Match                                                                                   | Result                                                                                     |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `removal-edit.service.ts`                                                               | The only caller of both. It passes the lead's own files, and the shared rule adds the rest |
| `selectExamineCandidates`, `selectUncoveredVersions`                                    | Unchanged. A notice of deletion doesn't count as having the file there                     |
| `inputs.service.ts`, `examine-evidence.service.ts`, `leadEvidenceSql`                   | What is the lead's own is unchanged                                                        |
| `synthetic-lead-batch.ts`, `synthetic-lead.sequence.test.ts`, `host-releases.sequence…` | Model photos, which are always the lead's own, so what they cite still holds               |
| `media.md`, `processing/ARCHITECTURE.md`, `design.md`                                   | Said "its to examine". **Corrected**                                                       |
| Specs                                                                                   | None said when a fetched file's removal is told. **Added** to `processing-stage-pipeline`  |

**Grants.** The query reads `media_version`, `media_command_pin`, `processing_job`, `processing_attempt` and `agent_session_inbox`. `grantMedia(…, 'api')`, which every media edit needs, gives the first two, and `grantProcessing(…, 'api')` the rest. The hooks ask `processingVisible` first, so without Processing the query never runs. The unit test for that now passes real files and still counts one query each.

**Tests.** The sequence generator gains ungrouping the whole group, and now runs a `/7` lead, since only its notices name files. After every event it checks that the lead was told of exactly the deletions it should have been, and that its notices don't last say "deleted" of any present file.

**Adversarial pass.**

| Tried                                                                 | Result                                                                                                                                                     |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deleted before delivery, ungrouped, restored, linked, Start fresh     | Failed under the rule as asked. **Fixed**, and a regression                                                                                                |
| Several files deleted or restored together, with only some the lead's | Named and told by file. A unit test                                                                                                                        |
| Removed, restored and removed again                                   | The revision keys each notice, as before                                                                                                                   |
| A `/6` lead                                                           | Its notice names no file, so only its own and what it has count                                                                                            |
| The lead's session cancelled between the removal and the restore      | Nobody is told of the restore, so a lead then started fresh can still read that the file was deleted. Same for a photo on `main`, so Pre-existing and left |
| A check or Start fresh between the rule's read and the notice         | Neither can land: the edit, the check and Start fresh each lock the batch first                                                                            |

**Guards proved by removing each.** The lead's own files, what it has, the notice of deletion, the names, the restore's filter, and telling the lead only when a file qualifies. Each failed a test. Asking the restore only what is the lead's own, as before, failed the regression and seed 3.

### Problems filming found on the pages, and their fixes (2026-12-27)

The coordinator filmed `9f5ff1c41` on the real app and listed nine problems. All are Introduced by this PR or made common by it.

| Problem                                                                                     | Fix                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. A data book too long to preview read "The preview couldn't be made" and "limit exceeded" | `versionStateText` and `isUnpreviewed` word it once for every surface                                                                                                                               |
| 2. A refused cut stayed after a cut of other pages worked                                   | `tryKey`: a cut is forgotten once any newer cut of its file is asked for. A crop still goes by its recipe                                                                                           |
| 3. The record said nothing of the choice still to make                                      | The advice always shows. The lot's readiness is **not** changed, see below                                                                                                                          |
| 4. "The Part's record", read on that record                                                 | `readOn` in `datasheetAdvice`                                                                                                                                                                       |
| 5. "The Part's attachment in Lots" was hard to find                                         | The advice names "Edit shared Part". No route opens that form, so there is nothing to link to                                                                                                       |
| 6. The Part's two files swapped between runs                                                | `part-attachments.service.ts` sorted every transfer by `partTransferKey`. It now sorts selections and keeps each one's files together, pages first. `stage-plan.service.ts` sorts stock photos only |
| 7. Changes didn't tell the files apart                                                      | Role, name, pages and record on each row. Added's box now lists only files an earlier round had sent, which have no row of their own                                                                |
| 8. A fetched copy didn't say so                                                             | "Fetched from", with its link and time                                                                                                                                                              |
| 9. Previews of cut pages were numbered from 1                                               | `documentPage` gives the source's number in labels only                                                                                                                                             |

**Not kept: the document's page count.** The decoder throws only the reason when a range is past the end, and the table stores only a reason from a fixed list. So the refusal can't say how many pages there are.

**What counting the lot as needing the operator would take.** Readiness is worked out in `review/model.ts` from what Review holds, with no Match facts. Everything `stageScope` finds is found on preparing only: a required stock or Part image does the same. Counting this one needs a new decision code in the Records contract, a `choose` state for a Part that is otherwise new or existing, and the same rule in `materialize`. That needs each lot's Match decision, the target's datasheet, the current Research, the attachment choice and whether `/5` is on, read for the workspace, the operator's review and marking reviewed. It is about ten files and a decision on whether marking reviewed is then refused. Left for the coordinator.

**Impact check: a file's state.** Searched `.state`, `state !== 'ready'`, `limit_exceeded`, `isUsableVersion` and "preview couldn" in the frontend.

| Match                                                                                            | Result                                             |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `EvidenceTile`, `EvidenceFileTile`, `MediaEvidenceCard`, `EvidenceViewer`, `ProcessingImageCard` | **Changed** to the shared words                    |
| `RegionStage`, `BriefObservations`, `BriefStageLists`, `PhotoViewDetails`, `images-review.ts`    | Photos and crops, or no version at hand. Unchanged |
| `RemovalDialog`, `DeletedFiles`, `SubjectAttachmentChoice`, `MediaCropDialog`                    | Show no state                                      |

**Impact check: page labels.** Searched `page.page`, `Page ${` and "Document page". `MediaEvidenceCard` and `EvidenceViewer` changed their words. The picker's values, evidence references and `extractedPages`' other readers keep the extract's own numbers or already gave the source's.

**Impact check: the order.** Searched `partTransferKey`, `partAttachments` and `part_attachments`.

| Match                                                                                             | Result                                                                                            |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `effects-plan.ts` decoder, `partTransferEffects`, `partAttachmentsPreview`, `preparation-tree.ts` | Follow the plan's order and check none                                                            |
| `manufacturerDatasheetEffects`                                                                    | Already pages first                                                                               |
| `/1` to `/4` plans                                                                                | One file for each selection, so the order and bytes are the same. The golden plans pass unchanged |
| `lost-records.ts`                                                                                 | Finds a file by its key                                                                           |

**Impact check: Added.** `partTransferEffects` gives a step to every file but one already sent, so every file is in the box or has a row, never both, under any plan. Added now reads the batch's media, without polling. `ReadyToAdd` still doesn't.

**Pre-existing, filed and not fixed here:** #1482 (a running import says it failed while a write waits, `TODO` at `reportedRunState`), #1483 (files lose their names in InvenTree) and #1484 (small texts).

**Adversarial pass.**

| Tried                                                    | Result                                                                       |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Cut A asked, cut B asked before A finishes, then A fails | A's failure never shows, by the rule as decided. **Limit**                   |
| A crop of a photo beside a failed crop with other bounds | Both still show: only cuts go by file                                        |
| A file that failed for good, with the "too long" words   | They need a usable file, so a malformed PDF still says it failed             |
| Advice with the button named, at its longest             | It passed 256 characters at first. Shortened, and the test checks every case |
| Two Parts with two files each, over eight seeded batches | Pages first each time, though a whole document's key sorts first in some     |
| The batch's files not read, or refused, on Added         | Rows keep the words they had, and the box says "Selected file"               |
| A sent file since deleted from the batch                 | Still named, from the deleted files' versions                                |
| A manufacturer part known only by its number             | "manufacturer part #88", not "manufacturer part Manufacturer part #88"       |
| A new Part's image step, whose Part is empty             | Named by the Part's own create                                               |
| A fetched address the browser shouldn't open             | Shown as text                                                                |

**Between calls.** File names and pages are read in the transaction that reads the plan, and no write follows them. Added's media and run reads are separate, so a name can appear a moment after its row.

**Stock photos** in Added also gain their file's name, since the batch's files are read there anyway.

**Guards proved by removing each.** A cut going by its file, the "too long" words and the tile's, the source's page number in the helper, the card and the picker, "Fetched from", `readOn`, the advice shown before a fetch, the order, pages in the server's names, By type's record, the title's file and the record in Added, the box's filter, and Added reading the batch's files and passing them on. Each failed a test. The last two failed none at first, so the workflow test gained a case.

**Coordinator's pass before round 4**, on `e643aee70` merged with `main` after #1453 moved the tests:

| Tried                                                          | Result                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A refused cut hidden by an older one, if the list has no order | The server lists cuts by the time they were asked for, so a later one is newer        |
| Two files deleted together, one the lead's and one not         | The notice names only the lead's. A relied-on file is in its manifest, so it is named |
| A long file name in a row's label or change                    | Clipped where the label and the change are added                                      |
| Page lookups on a plan with no cut pages                       | No read is made                                                                       |
| Added, with the batch's files read there                       | Read once and not polled. Approve still doesn't read them                             |
| Tests this branch added in the old folder                      | None after the merge: only shared helpers remain under `tests/`                       |

**Left, Pre-existing:** #1492. A lot counts as ready though preparing it stops on its datasheet. `main` does this too, and counting it needs new reads for each lot and a new decision in the contract.

### Review round 4 of the datasheets PR and its fix (2026-12-27)

Round 4 read `aebd5dfd9`, `e643aee70` and `e311ef745`. Round 3's two nitpicks are closed. One new finding, from earlier in the PR:

- **R4-1, Important, Introduced, fixed.** A `/5` plan can put two files on each of ten new Parts, but the preview and the run each listed at most ten. Six or more such Parts failed to prepare with a general error and no way on. Both lists now share one limit, `MAX_PART_FILES` for each selected lot, and the plan's own check uses the same constant.

**Siblings.** Every `maxItems` of `manual.ts` against what a `/5` plan can hold:

| List                                                           | Most a plan holds                                 | Result                                        |
| -------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------- |
| `part_attachments`, preview and run                            | 20                                                | Was 10. Fixed                                 |
| `evidence` (64), `attachments` (80), `supported_effects` (410) | The same, each checked before the preview is made | Unchanged, and over it says what to do        |
| `effects`, `part_outputs`, `operations`                        | 10 lots                                           | Unchanged                                     |
| `catalogue_notes` (200)                                        | One for each new catalogue record, at most 200    | Unchanged                                     |
| Recovery's key lists (10)                                      | 410 effects                                       | Shorter, but the page sends one key at a time |

**Coordinator's pass on the fix.** The new test failed on the old limit with a general error. It prepares ten new Parts with cut pages, approves them and reads the round, since a limit raised only on the preview would have failed there. Retained previews hold ten or fewer, so they stay valid, and no plan bytes change.

Round 4's follow-up on `f525c81c7` found nothing blocking. A later round that uses 20 files again re-reads them within the same 30 seconds, so on a slow link it can stop before sending anything, and fewer lots gets past it.

### After the datasheets PR's first full CI run (2026-12-27)

- **Table ownership.** The policy check failed: `leadEvidenceSql` read only media's tables from Processing's repository, and the map lacked the round 2 to 4 reads. The fragment moved to `media/lead-evidence.repository.ts`, and its comparison with `isLeadEvidence` moved beside it as a test. The statements' text is the same. The map gains one entry, for `selectEvidenceLeadKnows`, and drops one, as `selectUncoveredVersions` now names only Processing's table itself.
- **Missed locally** because `pnpm test:policy` wasn't among the checks run before each push. It is now.
- **By type.** The second film showed a long "on manufacturer part …" wrapping to the left edge, under the pill, as if it were another row. A row's label and detail now wrap together beside the pill.
- **Left:** "Inspect known original effect: …" buttons wrap when a title is long. Longer titles already did.

## Preparing again: tasks 15 and 16

### Approved with changes (2026-12-27)

D12 was approved, with every open question answered as proposed. The changes asked for are in the design:

- **Split.** Task 15 (PR-N) is the server and the page texts that would become untrue. Task 16 (PR-O) is the pages, on facts task 15 adds.
- **The mark in Ready to add** carries the reason.
- **Five cases written down:** a partly made round on an existing Part, "Nothing was made" for a company part, a released record someone else makes, a lot released twice, and the item a second look found.

What the code already did for the first case differs from what was expected. A changed value and an added company part that InvenTree still has already plan nothing (`held` in `change-reads.service.ts`). What blocked was a filled parameter (`parameter_fill_no_longer_missing`) and a placed datasheet (`datasheet_present`). And a change someone undid would have been sent again unasked, which `made_change_undone` now stops.

### Readers of a claim (2026-12-27)

On `844dc74af`. Searched `intake-server/src` for the four claim tables by SQL name and by Drizzle name, for `selectApprovedContributions`, `selectSourceContributions`, `stockSourceHistory`, `sourceHistory`, `historyIssues`, `contributionApprovals`, `selectSourcePartIdentity`, `selectSourceRecordIdentity`, `selectPartTransfers`, `priorPartTransfer`, `findPriorRecord`, `knownPartBindings` and `.approved`, then `frontend/src` for `approved`, both `already_approved` codes and the prior codes. Every match:

| Where                                                                                                  | What it asks                            | Changes                                                                        |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------ |
| `execution/authority.service.ts` `reserveApprovedStock`                                                | Is any selected lot approved            | Yes: any live claim                                                            |
| `execution/authority.service.ts` `loadRun`, `selectRunOperations`                                      | This run's own lots                     | No: by run                                                                     |
| `execution/source.service.ts` `stockSourceHistory`                                                     | Lots of the source with an approval     | Yes: with the claim. Its five callers follow                                   |
| `review/authority.service.ts` `historyIssues`; `selection`, `prepare-selection`, `approve-preparation` | Why a lot can't be prepared or approved | Through the source history                                                     |
| `review/manual.service.ts` workspace and tree                                                          | The lot's issue; lots left unticked     | Through the source history                                                     |
| `operator-review/projection.service.ts`; `inbox`, `attention`                                          | `approved`, and counts from it          | Through the source history                                                     |
| `operator-review/operator-review.service.ts` `requireUnapproved`                                       | May a lot be split, merged or moved     | Yes: a live claim, or for a split or merge one released on the operator's word |
| `capture/capture.service.ts` lot exclusion                                                             | May a lot be left out                   | Yes: a live claim                                                              |
| `review/effects-plan.service.ts` `knownPartBindings`, `findPriorRecord`                                | The earlier Part or record to reuse     | Yes: the live claim, before the values are compared                            |
| `review/catalogue-bindings.service.ts`                                                                 | The same for catalogue drafts           | Through `findPriorRecord`                                                      |
| `execution/effects/effects-index.service.ts` `requireSupportedIndex`                                   | This run's own Parts and records        | Yes: it takes the first row of the subject, so it must name the run            |
| `execution/effects/effects-index.service.ts` `retainSupportedIndex`                                    | Adds rows                               | Yes: names the claim it follows                                                |
| `execution/effects/effects-index.service.ts` `requirePriorPart`, `requirePriorRecord`                  | The run a `prior` names                 | No: by run                                                                     |
| `execution/attachments/part-attachment-index.service.ts` `confirmedTransfer`                           | The earlier upload of a file            | Yes: skips a released one                                                      |
| `execution/attachments/part-attachment-index.service.ts` `requirePartTransfers`                        | This run's own uploads                  | No: by run                                                                     |
| `processing/match/local-reads` `contributionApprovals`                                                 | Was this lot approved                   | Yes: a live claim                                                              |
| `processing/match/local-reads` `selectCompetingLots`                                                   | Other batches' lots with no approval    | Yes: a second bounded read, then the helper                                    |
| `execution/effects/answer-facts.service.ts` `takenRecords`                                             | Records attributed to another step      | No: a record made keeps its claim                                              |
| `frontend` `ReviewTable`, `DecisionPanel`, `LotStatusChips`, `proposed-lots`, `batchState`             | `approved` from the review              | No code change; a released lot gains a mark                                    |
| `frontend` `changes/model.ts`, `ReviewQueue`, `ManualWorkspace`, `command-failure`, `match-view`       | The two codes, and Match's words        | Texts                                                                          |
| `frontend` `catalogue-results.ts`, `existing-part-results.ts`, `lost-records.ts`                       | The way on after a refusal              | From the claim                                                                 |

### Facts checked for the design

- **A gap in migration numbers is fine.** `migrate` runs every file in the folder that isn't recorded, in name order, and compares only the digests of recorded ones. So a later number can be applied before an earlier one exists, and the earlier one after it. Both may list the conflict reasons again, so whichever merges second must hold both sets; `migrate.integration.test.ts` fails if a reason is lost.
- **InvenTree refuses a second Part of the same name.** The model only refuses when neither IPN nor revision is null (`part/models.py:1061`), but the create serializer defaults both to empty text (`part/serializers.py:813`), and the app sends neither. The name is compared exactly.
- **A company** is refused for the same name with the same email (`company/models.py:122`), and the app sends no email. **A location or category** is refused for the same name under the same parent (`InvenTree/models.py:1265`). **A template** is refused for the same name in any case (`common/models.py:2720`). **A category link** is refused for the same pair (`part/models.py:374`).
- **A create can outlast five minutes.** D11 already has this limit, and it is why the new round looks for the item again.

### Building task 15 (2026-12-27)

**Refinements to D12,** each now in the design:

- **Over means not holding the source.** The first text said "settled". A run recovering another step holds its source again, so its last claims are live until it is done. A claim already followed stays released.
- **`claim_name_changed` is a refusal, not a live claim.** The record was never made, so no round has it.
- **Two more limits.** A landed Part or record renamed in InvenTree, or given an IPN, isn't refused a second time by name. And the look before a new stock create gives up past 1,000 newer items, sending nothing.

**What the contracts say, and why:**

- `may_prepare_again` needs three things: the step was never made, no round has its Part, draft or file, and a lot that needs it is free and not split or merged since.
- `prepared_again` names the latest later round whose plan has the same step, and wins over it. An upload is matched by its Part and version, since its key also names the Part's details.
- Neither means there is no way on in the app, so the page says to do it in InvenTree.
- A round's run is null when the reader may not open it. Contribution keys are random for each lot, so a claim never crosses batches.
- `claimed_by` on something for the whole Part is given only when rounds have every lot that could bring it.
- `refused_fields` now covers every refused write but a barcode link, whose reply lists its own headings. The pages show the fields only where they did before.
- The facts have read level 13. Task 8's note on levels for the `/5` kinds still stands.

**Behaviour to know in task 16:**

- A lot whose stock waits on another step is still that round's. It must be resumed there first.
- A changed value whose parameter row was deleted gives `existing_value_changed`, not `made_change_undone`.
- An uploaded datasheet deleted in InvenTree shows both `known_attachment_changed` and `datasheet_transfer_conflict`.
- A lot the operator already left out as `already_imported` stays left out when its claim is released.
- Another batch's claimed lots count towards Match's limit of 10,000 rivals, since they are read before the helper drops them.
- Each lot of the operator review can take about 600 bytes more, of its 245,760-byte limit.
- A new Part refused for its name, because a round that "made nothing" did make it, keeps being refused until someone takes that Part out or the lot uses it.

**Joined statements.** Two entries of `table-ownership.json` changed: the source history reads the claim, and Match's drift read also reads `processing_match_question`, to search again once an approval it asked about is released.

**Readers of a claim, searched again** on `cfa062743`, by the four tables' SQL and Drizzle names and by `claimsReader`:

- **Reads for one run,** by its ID: `operations.repository.ts` and `effects/identities.repository.ts`, which also insert at reservation.
- **Reads across runs:** `claims.repository.ts`, only through `claims.service.ts`.
- **In Match:** `local-reads.repository.ts` finds the approvals of a lot, and marks rivals that have any. `local-reads.service.ts` asks `claimsReader` before it uses either.
- **Callers of `claimsReader`:** reservation, the source history, the index of new Parts and records, uploads, preparation, the look for earlier stock, Match, what earlier rounds changed, and what the pages are told.
- **The rest** are grants and the schema. No other reader decides from a row.

**The sequence test** (`prepare-selection.service.released-sequence.integration.test.ts`) runs five fixed openings and two seeds. The openings hold what chance seldom reaches: a denied item that lands, a denied category renamed, a waiting preparation approved later, two approvals at once, and a refused round whose change is undone. Searches of up to 24 seeds ran while it was built, and no seed broke a rule once the test's own mistakes were fixed. Those were that its operator:

- denied a Part or named another round's item, where a truthful one wouldn't;
- never took back a rename;
- left a crashed round unsettled, which the runner does.

**Found while testing.** The page fact `confirmed_since` compared with a round's approval, while preparation compares with the send. A value confirmed between the two would have read as confirmed again while preparation counted it done. Both now use the send.

**Impact check before review.** Each guard was removed in turn, and tests failed for: the look before a new stock create, the kept name, the undone change, the live check at reservation, the finality of "nothing was made", and "held while the run isn't over". Only a unit test catches the last. In the sequence test the source guard refuses first.

**Pass to break it.** Tried, each with its result:

- A preparation from before the settle, approved after it: stale if the round made anything, else approved once.
- Another approval during a settle: refused while the source is held.
- Denying a create, then resuming the rest of its round first: the later round waits for it (`prior_record_unconfirmed`).
- A file denied and sent again: the Part has two copies, as accepted.
- A released lot split or merged after a denial: refused.

**Its time.** Eight seeds took 240 s here. Applying rounds was 45% of that, preparing and approving 21%, setup 11%, and the test's own reads 12%. One seed makes about 18,000 queries, since every step reads its run's journal again. So fewer rounds was the only large saving: a shared database would save at most a tenth. It now takes 76 s, on a machine where the `/4` sequence test takes 48 s against 36 s in CI. `TEST_PROFILE=deep` runs 20 seeds.

### Coordinator's pass before round 1

On `52f3acff0`, reading the claims, guards, approval, preparation and page facts. No fault found. Tried:

- **A followed claim whose run recovers another step:** stays released, since `neverMade` is final.
- **Two approvals at once:** the source guard refuses one, and behind it the database's unique key.
- **A found item that isn't the lot's:** nothing is sent. The way on is to add the lot as a new one.
- **A file stored under a changed name:** matched by its suffix.

### Review round 1 of task 15 (2026-12-27)

On `52f3acff0`. Nothing blocking. All are Introduced by task 15, and all are fixed or recorded here.

| Finding                                                                                                         | Decision                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **N1.** On `/3` and `/4` a value an earlier round filled still blocked the lot                                  | Fixed. Preparation reads the Part's parameters on every version, but where a deployment can't change existing Parts only for fills an earlier round made. Approval uses the same stored read. Plan bytes are unchanged. A failed read now says InvenTree couldn't be read, not that the value isn't missing |
| **N2.** `made_change_undone` said to confirm again, but the editors turn the button off for an unchanged value  | Fixed in words: clear it, then confirm it. A fill also needs "check Match again", since Records takes a fill only for a parameter Match's last search found missing. The page change is in task 16. The message could also pass 256 characters, so its value is cut shorter                                 |
| **N3.** A refused new supplier never said it can be prepared again                                              | Fixed. The batch's supplier goes with every line. It is the only draft that does: a new location is in the plan only for a line that uses it, and a catalogue draft only for a Part or change that needs it                                                                                                 |
| **N4.** The look for earlier stock misses an item someone moved, used some of or rebatched                      | Accepted, and written down as the fourth gap in `claims.md` and D12                                                                                                                                                                                                                                         |
| **N5.** Each part of a preparation made its own claims reader, and the look before a create decoded every claim | Fixed, with counts below. Reservation still reads afresh, since it is the last check before the write                                                                                                                                                                                                       |
| **N6.** `last_round` brings the operator review nearer its 245,760-byte limit (`operator_review_capacity`)      | Accepted for now. About 600 bytes a lot. Tracked in [#1487](https://github.com/MitchReyno/InvenTree-Importer/issues/1487) (Pre-existing)                                                                                                                                                                    |

**Shared cause of N1 and N3:** a rule checked only for the kinds and versions the tests drove. `prepare-selection.service.released-kinds.integration.test.ts` now runs `/3`, `/4` and `/5`, with an existing and a new Part, and every kind of step each version plans. After each of two rounds it compares, for every step, "never made" with `may_prepare_again`, the next plan, approval, `prepared_again` and Records' `last_planned`. It failed for N3 in all six cases and then for N1 on `/3` and `/4`, before the fixes. The kinds are a typed record, so a new kind needs a row to compile.

**Images and datasheets don't have N1's gap.** Whether the Part has one is read with the lot's Match facts, on every version. The table shows it.

**Found by the table:** when a round made a new Part that Match searches for by number, and not its stock, the next preparation gave `match_part_not_covered`. Fixed below.

**Kept as found.** An image or changed value whose write was lost and then kept as found isn't "never made", so its run doesn't offer it again. The next round still sends it while it is confirmed and InvenTree lacks it, as D12's table says.

**Searches,** each over `intake-server/src`:

- `existingPartChangesAdmitted`, `isRealServerVersion`, `FIFTH_EFFECTS_VERSION` and `changesExistingParts`: only the change reads limited a rule about earlier rounds to one version.
- `linesNeeding`: one caller, the page facts.
- `undoneIssue`: three callers. Values and company parts keep "confirm it after that"; fills add the Match check. `Confirm it again` elsewhere is `existing_value_changed`, where the changed value turns the button on.
- `claimsReader(`: preparation now makes one for each of its two transactions, and approval one for its own. The rest make one for a read of their own.

**N5's counts,** in queries for ten lines of one Part on `/5`, with the test's fake server's own included. A first round isn't changed by the reader, except for the look before a create.

| Step of the round            | First round, before | First round, after | Eleventh round, before | Eleventh round, after |
| ---------------------------- | ------------------- | ------------------ | ---------------------- | --------------------- |
| Prepare                      | 1,827               | 1,827              | 3,347                  | 3,257                 |
| Approve                      | 319                 | 319                | 929                    | 839                   |
| Apply (first round: refused) | 4,347               | 4,257              | 92,317                 | 91,436                |

So a claims reader costs about nine queries for each earlier round, and sharing one is a small saving. Applying costs far more, and not because of claims: a first round of ten accepted lines takes 19,127 queries, and 10,680 of those check the gate's witnesses against the database. Each health check reads every witness the gate holds, so the cost grows with every write ever made. That is Pre-existing.

**Impact check and pass before round 2.** Readers of what changed: approval reads the stored change facts and the same "made" answer, so it agrees with preparation. The page facts take their lines from `linesNeeding`. Tried:

- **A made fill whose Part can't be read, on any version:** blocked with `inventory_read_unavailable`, not told to clear it.
- **A made fill someone changed to another value:** still `parameter_fill_no_longer_missing`.
- **A fill checked in Match while filled, then emptied:** clearing and confirming is refused with `fill_template_not_missing`, and works after another check. So the message names the check.
- **Changes confirmed on `/5`, then prepared on `/4`:** not read, and refused by `existing_part_change_unavailable` as before.
- **One claims reader across a transaction:** the source is locked before its first read, and reservation makes its own.
- **One reader across the lines of an apply:** only earlier rounds are used from it. "Nothing was made" is final, and no earlier round can recover while this one holds the source.
- **A refused supplier whose lines are all in InvenTree:** no `may_prepare_again`, though a lot not yet in any round would bring it. Task 16 must not say there is no way on.
- **A Part with more than 100 parameters:** a made fill beyond the first page is still called no longer missing. Clearing it is safe, since InvenTree has it.

**Times.** The table test takes 96 s here with the machine at a load of 10, so perhaps 50 to 70 s in CI, where it hasn't run. Each new unit test file takes under 0.8 s alone.

### The lot's own Part in Match (2026-12-27)

The coordinator decided that Match's validation accepts the Part an earlier round made from the lot's own draft. The gap is Pre-existing for a second lot on the draft. Task 15 made it the usual next step after a refused stock line.

**A second gap on the same path, found while building it.** A lot decided **New Part** was told the Part its own round had made was one it had declined, and to give the lot a new draft. The new draft would have made a second Part, or been refused for its name. The rule was written for a lot whose question showed that Part, and it didn't look at whether it had. It now does: `DecidedTarget` carries what the question showed, and `targetAgrees` refuses only those. Pre-existing, since [#316](https://github.com/MitchReyno/InvenTree-Importer/pull/316).

**Impact check.** Searches over `intake-server/src`, `contracts/src` and `frontend/src`:

- `targetAgrees`: preparation, approval and two uses in the contracts package. Those two compare existing Parts only, so neither changes.
- `decidedTarget`: called once now, in `validationStanding`. The stored validation holds its result, and approval reads that.
- `.covered` on a standing: only `validationFindings`.
- `match_part_not_covered`, `match_target_disagrees`: no page has its own text for either.

**Pass to break it.** Tried, each with its result:

- Another Part with the same number beside the lot's own: blocked, and only that one is named.
- The made Part deleted in InvenTree: blocked, since preparation reads it (`inventory_read_unavailable`).
- The draft's number changed since: refused with `prior_part_spec_changed`, as before.
- Another lot's stock on the Part with the same batch code: blocked with `match_stock_not_covered`. Checking Match again and adding stock is the way on.
- Match checked again, and New Part answered for the Part it now shows: blocked with `match_target_disagrees`.
- A lot prepared as a new Part, whose Part another lot's round then makes: approval builds the plan again, so it is stale.

**For archive.** [BI-049](../../bi-049-match-outcome-levels/) also changes the requirement "Validation compares the resolved target". Whichever is archived second must keep both changes.

### Review round 2 of task 15 (2026-12-27)

On `8619c72f1`. Nothing blocking. All are fixed.

| Finding                                                                                                                                        | Fix                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1 (Pre-existing).** With the Part an earlier round made deleted in InvenTree, preparation said only that a target read couldn't be verified | `review/made-record-issues.ts` words this for drafted records and new Parts. It names the Part and the lot, and says to prepare again, or to move the lot to a new Part proposal |
| **K1.** The table test didn't check that its first round made nothing, and a `SINCE` row could be empty                                        | It checks, and an empty row doesn't compile                                                                                                                                      |
| **K2.** `earlier-stock.service.ts` read the claims table itself                                                                                | `claimsReader` has `lotOfOthers`, which still reads no run for a lot only this one claims                                                                                        |
| **K3.** These notes said preparation makes one claims reader                                                                                   | Corrected above: one for each transaction                                                                                                                                        |
| **K4.** N6 had no issue                                                                                                                        | [#1487](https://github.com/MitchReyno/InvenTree-Importer/issues/1487), with a `TODO` where the limit is checked                                                                  |

**The same fault beside M1.** A made Part that someone renamed, retagged or moved to another category gave "An existing-record identity changed. Read it again in Capture", which nobody can do for it. It now names the Part and lot, and says to put it back or choose that Part.

**The way on works.** A test deletes the made Part, moves the lot to a new Part proposal with the same details, and runs the round: one new Part, one item on it. Review's "Move lots to a Part proposal" does the same.

**Impact check.** Searched `madeRecordIssue`, `inventory_read_unavailable`, `target_choice_changed` and `selectLotClaims` over `intake-server/src` and `frontend/src`. The codes are unchanged, so no reader of them changes. `selectLotClaims` is now read only by `claims.service.ts`.

### Merge of the datasheets PR (2026-12-27)

Main at `c48fc74ce`, with 20 files in conflict. The branch had no datasheets code, so it is an ordinary merge. Main also brought the server version check ([#1479](https://github.com/MitchReyno/InvenTree-Importer/pull/1479)) and the tests moved beside their code. Generated contracts were generated again.

- **Read level.** Main took 12, so the facts of task 15 are 13. `earlier_stock_found` moved with them.
- **Migration `released_claims`** needs nothing for datasheets: 0100 already lists the new kind, and it adds no conflict reason. Our list has `datasheet_present`. Only the file's own name has its number, since other open PRs may take it first.
- **Tests.** Main moved `match-validation.integration.test.ts` beside its code, and git carried this branch's cases with it. Nothing of this branch is left in `intake-server/tests` but supports, fixtures and one functional test.
- **Table ownership.** The policy project passes with no change to the map.
- **Sequence tests.** `profile.ts` keeps this branch's two released seeds and both of main's.

**The new kind in every list.** Searched `add_manufacturer_part`, `datasheet_fill`, `stock_attachment` and `manufacturer_datasheet` over the migrations and sources of all packages, and compared the files that name one and not the other. Then `datasheet_present` and `earlier_stock_found` for lists of reasons.

| List                                                                       | Result                                                                                                                                                                                                      |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `needing-lines.ts`                                                         | **Wrong.** It took the manufacturer part's ID for a Part's, so a datasheet belonged to no line, or to a line whose Part has the same ID. Fixed, with a test for each way a plan names the manufacturer part |
| `ownClaims` in `round-outcomes.service.ts`                                 | **Missing.** A new Part's was offered again after its Part was made. It now follows the Part's claim                                                                                                        |
| `plansAgain` there                                                         | **Missing.** The step's key names the manufacturer part, by the step that adds it in one round and by ID in the next. It is now matched by Part, document and file                                          |
| `plannedKeys` in `earlier-rounds.service.ts`                               | Left out on purpose: Records has no row for one. What was made is read beside it                                                                                                                            |
| `neverMade`, `rulingStep`                                                  | Right: `datasheet_present` settles a step never sent, and rules out its whole document                                                                                                                      |
| `SINCE` in `every-kind-batches.ts`                                         | Didn't compile until it had a row: both batches, from `/5`                                                                                                                                                  |
| `WRITTEN_TO`, `CONFLICTS`, `SET_IN` in the frontend                        | Main and this branch agree: a refused upload settles nothing, so it has no way on there. `CONFLICTS` has both reasons, and names the manufacturer part for this kind                                        |
| `deleted-records.ts`, `effects-preconditions.service.ts`, `stock-steps.ts` | Not for uploads, or main added what they need                                                                                                                                                               |

**A datasheet and earlier rounds.** Decided as the new table in D12 says, and tested in `prepare-selection.service.released-datasheets.integration.test.ts`: attached, refused, landed after "Nothing was made", left alone for another, and each on a new Part. Nothing is attached twice, and none of them blocks the lot. Sending one again after someone deleted it would undo what they did, and nothing in Records can confirm it again, so it isn't sent.

**The version check.** A round it holds is `queued` and holds its source, so every claim is live and no other round can be prepared. Stopping it settles it with nothing sent. Its lots then wait to be resumed, as those of any round that never started, so they can't be left out or prepared again. Resuming is held by the same check until InvenTree runs a supported version. So is an answer such as "Nothing was made", since the runner settles it, so a lot with an unknown step can't be released until then. A finished round that is only checked again holds the lots it had released while it waits, and releases them once stopped. Tested in `runner.service.released.integration.test.ts`. No code changed.

**Pass to break the merge.** Tried:

- **A manufacturer part ID equal to a Part's ID:** found the `needing-lines.ts` fault above.
- **The manufacturer part added in round 1, and named by ID in round 2:** found the `plansAgain` fault.
- **Two lots of one Part, where only the other lot's round attached the file:** the list read finds it. Once deleted, this lot sends it, as it does a fill another lot made.
- **Pages attached and the whole document never made:** a manufacturer part gets no document alone, so it was wrongly offered again. It no longer is. On the Part itself the document is sent in the next round, beside the pages the first one made.
- **An unreadable list for a file an earlier round attached:** no `datasheet_unknown`, since it is done.
- **Another file chosen since:** sent if the manufacturer part has no datasheet.
- **An upload's comment against the run that made it:** `priorTransferComment` reads that run's plan through the same read the claims use.

**Checks on the merge.** 30 PostgreSQL files (190 tests), the unit tests of every server folder this branch touches, the policy project, the frontend, contracts and test-kit files it touches, types in every package, ESLint, contracts, obligations and strict OpenSpec all pass. The released sequence test passes with the datasheets its new Parts now bring. Whole suites and functional tests are left to CI. Removing the rule for a made datasheet, or for a document whose pages were attached, fails its test.

### Coordinator's pass before the third review of released claims (2026-12-27)

I read the round 2 fixes, the merge of the datasheets PR and its three fixes on `37f12e86b`, then merged `main` at `a0ebc7a5c`. That took migration number 0101, so `released_claims` is 0102. Main had moved this branch's Match validation cases to `validation.service.integration.test.ts`, which now has their new field.

| Tried                                                                    | Result                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| A manufacturer part's datasheet whose Part was made and whose lot wasn't | Isn't offered again, and InvenTree is the way on                                            |
| One an earlier round attached and someone then deleted                   | Isn't sent again, and doesn't block                                                         |
| A manufacturer part's ID equal to some Part's ID                         | `partOf` uses the datasheet's own Part, so no other lot is taken for one that needs it      |
| A reader at level 12                                                     | Gets none of the round facts, and `earlier_stock_found` is hidden from it                   |
| A round held by the version check, then stopped                          | Keeps its claims, as any round that can still be sent. **Limit**, and so before this change |

### Round 3 of released claims (2026-12-27)

On `b23438b42`. Nothing blocking. All three are Introduced, and all are fixed.

| Finding                                                                                      | Severity | Result                                                                                                   |
| -------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| A manufacturer part's datasheet kept as found, whose comment was edited, could be sent again | Minor    | It counts as given. D12 has the row, and a test fails without the rule                                   |
| One left alone for another datasheet says it may be prepared again, with no condition        | Nitpick  | Task 16 says it goes only once the other is gone. The fact stays, since the next round does send it then |
| The version check also holds answers                                                         | Nitpick  | Stated above                                                                                             |

**Impact check.** `madeSteps` has one caller, `madeByEarlierRounds`. The other kinds keep their rule: `NOTHING_MADE`, `parameter`, `company` and `datasheet` are as they were. A changed or added value kept as found is still sent again while it is confirmed and InvenTree lacks it, as D12's table says. A file on a Part has its own claim, which a kept one keeps live.

### CI on released claims, first full run (2026-12-27)

On `4b0e7f2c9`. Three cases of the `/5` fake's own test failed. The branch had made the fake store a repeated file name under another name and refuse a repeated Part name with a 400, both read from InvenTree's source, and its test still expected a 501. The test now expects what the fake cites. No code outside the test changed. The fake's test wasn't among the files run locally, though the branch changed the fake.

**For the merge into provenance files.** That branch stores a repeated name with Django's random suffix, and this one counts (`_copy001`). Keep one.

### Planning the pages (2026-12-27)

The plan is in D12, [what the operator sees](design.md#what-the-operator-sees-task-16). It departs from D12's first page texts in these points:

- **Match needs no visit** for the Part the lot's own round made, since preparation now accepts it.
- **Conflicts, "nothing was made" and steps ruled out** get a way on in Added. The first text covered only refusals.
- **A value a round made** reads "Undone in InvenTree" when InvenTree has something else, not only when it is gone. The old row would have named the value from before the round.
- **Rows added in Records:** not known, waiting, kept as found, and fills a round already made.
- **`earlier_stock_found`** never says to prepare again, since the next round would stop on the same item.

**Readers of the reported run state,** searched as `manualRunSnapshot`, `reportedRunState` and `effect_certainty` over `intake-server/src`, `contracts/src` and `frontend/src`:

- **Display:** the workspace and command replies, the header's imports, the batch list's latest round, and attention.
- **Deciders:** `run-commands.service.ts` reads it for start and cancel, and neither changes for a running dispatch. The rest use the journal's state.

### Building the pages (2026-12-27)

On `4b0e7f2c9`. D12 has the final texts. These differ from the approved plan, each because the advice named a control that was off or a page that had none:

- A lost, waiting or unfinished round says what is known and links to the round. It no longer says to settle or continue it there.
- A change whose parameter is gone can only be cleared, so it no longer says to confirm it again.
- A refusal says to confirm another value only while the field for it is on.
- Excluded lots and archived batches get the reason without the advice. `may_prepare_again` doesn't count either.
- A value InvenTree has already says so, even for an added lot, in place of "Can’t be sent from this lot".
- The mark in Ready to add isn't a link, since the row is a checkbox's label.

**Searches.**

- "sent again", "never sent", "never will" and "never creates" over `frontend/src`: the sentences of a step that was never made leave the claim out or limit it to the round. Those of a record that was made, or may have been, stay, since no round makes it again. "This step is then never sent again" beside the answers for a lost create was untrue, and now speaks of the round.
- "Confirm it again" over `frontend/src` and `intake-server/src`: each names a button that is on.
- `approved` over `frontend/src`: the lot page's button and its stock item's mark said a lot was added while its round still had it. The Map joined the newest review with an older one, so it now takes the newest alone.

**Adversarial pass.**

| Tried                                             | Result                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| A value cleared or changed after the round        | The round says nothing of it                                              |
| A read that fails after one that worked           | "Confirmed; not checked here", and nothing can be confirmed               |
| A Part locked since a value was refused           | It said to confirm another value with the field off. **Fixed**            |
| A company that has another number by now          | Names it, and offers only Clear                                           |
| A draft typed before a round took the lot         | Kept, and can only be discarded                                           |
| An added lot with no confirmed change             | Its picker still took one. The page now has the round from the lot review |
| A round the reader can't open                     | Named, not linked                                                         |
| A cancellation older than the check now running   | Reads as running                                                          |
| A dispatch that ended with a result still unknown | Still needs checking                                                      |

**Closed by this.** [#1482](https://github.com/MitchReyno/InvenTree-Importer/issues/1482), [#1211](https://github.com/MitchReyno/InvenTree-Importer/issues/1211), and the Records half of [#1432](https://github.com/MitchReyno/InvenTree-Importer/issues/1432). Its count in Ready to add stays open, with its `TODO`.

**A confirmation for an added lot** is Pre-existing on the server: `confirmFill` and `confirmCompanyPart` record it and nothing sends it. A lot whose round never makes it is freed later, when the confirmation counts, so refusing it would need the claim's state and not only that there is one. The page stops it.

### Coordinator's pass before round 1 on the pages (2026-12-27)

On `ac9b511b9`, by reading the whole change.

| Tried                                                                  | Result                                                                                       |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| "Confirm it again" on a filled value InvenTree still has               | Nothing is sent. The server counts it as made, and only a missing one needs the confirmation |
| A round number inside a longer one ("round 2" in "round 20")           | Can't happen. A sentence names only its own round                                            |
| A confirmed step's row given a way on                                  | None. By hand needs a step never made, and the other two facts are absent                    |
| Cancelling a running round while a result is outstanding               | Off, as before                                                                               |
| A stock item that may be the lot's already, in a round that isn't over | Its advice waits until the round is over. The row still names the item                       |
| A lot added by an older review and released in the newest              | The newest decides, so the Map unlocks it                                                    |
| A stock item that wasn't added                                         | Its step and its line both give the way on, in the same words. To be judged on screen        |

### Review round 1 of the pages (2026-12-27)

On `095599eba`, Codex's findings on [#1500](https://github.com/MitchReyno/InvenTree-Importer/pull/1500).

| Finding                                                                | Severity  | Origin       | Fix                                                                                                                                    |
| ---------------------------------------------------------------------- | --------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `attribution_key_taken` had no way on, or ran into one, on three pages | Important | Introduced   | Each reason's row says whether it stops the next round too, and the lot page and Ready to add read that. Added's line names the reason |
| An added lot counted as open when the others were excluded             | Minor     | Introduced   | `wayOnNow` leaves out lots a round added or still has, and retired ones                                                                |
| An image or datasheet sent the operator to InvenTree too soon          | Minor     | Introduced   | Said only once every lot is added. `claimed_by` was the newest round, not one that may give a lot back, so `withRounds` changed        |
| A dispatch left `running` by #1352 reads as working                    | Minor     | Introduced   | In D12's limits. The fault itself is Pre-existing                                                                                      |
| Records and Added differed for a record kept as found                  | Minor     | Introduced   | `onceNeeded` gives both                                                                                                                |
| "Unlock the Part" after it was unlocked                                | Nitpick   | Introduced   | "Prepare again." once the page's read shows it                                                                                         |
| A deleted datasheet had no way on                                      | Nitpick   | Introduced   | The next round adds it again. Wrong, see round 2                                                                                       |
| "Not included" left out released lots                                  | Not given | Pre-existing | Uses the workspace's own issue for a claimed lot, from the same read as the rounds                                                     |

**Checked, and right as they are.**

- **Drafts.** A refused confirm-again leaves the value, the sentence and the button as they were, and the second press sends the same. A typed value survives a refusal and a new read of InvenTree. If the value there moved, the operator is asked which to keep. Tests cover all but the last, which had one.
- **"Approved"** in the lot's chips and the table is the server's `approved`, a live claim. A lot whose round hasn't added it was approved, so the word is true. A released lot has no such mark.
- **Split and Move** stay on for a lot released on the operator's word. The server takes a move. It refuses a split or merge with `lot_said_not_made`, in words that say why. The page can't tell every such lot, since `last_round` is only the last of its rounds.

**Impact.**

- **Readers.** `sameItemAdvice`, `earlier_stock_found` and `attribution_key_taken` over `frontend/src`: the words module, `EffectOutcome`'s own sentences, which name the item, and Added's line. `claimed_by` over `contracts/src`, `intake-server/src` and `frontend/src`: the server fills it for each lot, `withRounds` joins it, and Records reads it. Outside tests, only `RoundOutcome` calls `wayOnNow`, and only Added renders `RoundOutcome`.
- **Siblings.** `ON_THE_PART` and "on the Part there" over `frontend/src/records`: a filled value for a lot its round may still give back also sent the operator to InvenTree, and now doesn't. `alreadyAdded` was about to be written twice, so it moved to the contracts.
- **Order.** The claimed lots and the rounds come from one read of the workspace. The batch is another read, so where they differ for a moment the server's fact stands.

**Adversarial pass.**

| Tried                                                              | Result                                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------- |
| Every conflict as a stock step's own, and as what ruled it out     | Advice on both lot pages exactly where the row says so      |
| A new reason with no answer for the next round                     | Doesn't compile                                             |
| Two lots of one Part: one added in round 3, one waiting in round 2 | Round 2 speaks for both, so InvenTree isn't named           |
| An excluded lot of a Part whose other lots are added               | Records never counts excluded lots, so the added ones speak |
| A Part whose lock the page couldn't read                           | Still says to unlock it                                     |
| A deleted datasheet whose PDF was since cleared                    | Its choice is newer than the round, which then says nothing |
| A step row without a stock line                                    | Keeps its own way on                                        |

### Coordinator's pass before round 2 on the pages (2026-12-27)

On `1549aa907`, then merged with main at `d5e044296`, which holds released claims and the change to refused answers. The merge had no conflict, and the branch differs from main in this change's files only.

| Tried                                                                      | Result                                                                                   |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A lot ruled out by a step with a reason that stops the next round too      | The lot page and Ready to add give that reason's advice, not "Correct it if you need to" |
| "Nothing was made" on a stock line                                         | One reason, then one way on, on the line only                                            |
| A released lot added again by a later round                                | Left out of "Not included", since the later round claims it                              |
| A Part-level image whose lots are in two rounds, one added and one waiting | The waiting one speaks, so nothing says to change it in InvenTree                        |
| A filled value of a lot its round may still give back                      | The pill stands alone                                                                    |
| A shared step whose lots are all added, retired or claimed                 | Keeps the server's way on. `may_prepare_again` is false there, so nothing is shown       |

### Review round 2 of the pages, and the first browser pass (2026-12-27)

On `0cece3ceb`. The browser pass is the coordinator's, over the states of D12.

**Round 2.** All fixed.

| Finding                                                              | Severity  | Origin                                  | Fix                                                                                                                                                    |
| -------------------------------------------------------------------- | --------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A deleted datasheet said the next round adds it again                | Important | Introduced                              | Says to clear the PDF or choose another. The upload keeps its claim, so preparing stops. The test that passed because the block was outside it is gone |
| An added lot whose inherited location was removed was "Not included" | Important | Pre-existing read, Introduced on a page | The workspace looks claims up for every lot. `round-outcomes.service.integration.test.ts` removes the batch's location after a round                   |
| A datasheet kept as found said nothing, and blocks                   | Minor     | Introduced                              | The same sentence, with the warning tone                                                                                                               |

**The browser.** All Introduced unless marked, and fixed.

| Seen                                                                        | Fix                                                                                                                              |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| "Correct it in Review" led to a page without the control                    | `placeOf` names the page for each kind and field, and `placeHref` links to it. The stock item's record says the same             |
| A batch whose second round added all still read as failed                   | `needsSomebody`, one rule for Added, attention and the header                                                                    |
| "Import failed" led for the whole of a running round                        | An ordering change: a working import leads, and a failed one is its detail                                                       |
| What InvenTree has was said two or three times                              | Said once, by `saysHeld`                                                                                                         |
| A filled value lost its pill once confirmed again or taken by another round | A made value keeps it. The new sentence fits `stage-plan.service.ts`: made and still there is done, whatever was confirmed since |
| An added lot warned on fields where nothing was confirmed                   | One neutral sentence for the lot                                                                                                 |
| The claim's own issue counted as blocking (Pre-existing)                    | Left out where the round's sentence says it                                                                                      |
| "It is never sent again" on a stock item whose reply was lost               | Limited to the round                                                                                                             |
| "InvenTree refused its all ."                                               | `__all__` and `non_field_errors` name no field, and have their own words                                                         |
| A fill already there said only that preparing checks again                  | Names the value and says to clear it. Its issue opens the Part's record                                                          |
| An excluded lot's steps opened Records with nothing selected                | They link to the lot                                                                                                             |
| An item that turned up: ticked, "Ready, not prepared yet", "sends this too" | `stopsAgain` decides all three                                                                                                   |
| A Part unlocked since: the fill still said to unlock it                     | The fill reads the Part, as the changes do                                                                                       |
| The step's row and the stock line both explained the reason                 | The row says only "Not added by this round."                                                                                     |
| "Confirm it again" for a parameter that is gone                             | `existing_value_gone`, which says to clear it. The page and the server follow the same rule for a value                          |
| Advice in an archived batch                                                 | Each sentence is kept with its facts apart from its advice, and an archived batch shows the facts                                |
| "Change it on the Part" where nothing is there                              | "Add it" there, in both pages                                                                                                    |

**Why the tests passed.** Each sentence was tested alone. The pages now have tests for pairs: heading and sentence, pill and list, note and issue panel, header and round.

**The search that missed one.** "sent again" was searched to find the endings of steps never made. "It is never sent again" on a step whose result is unknown was listed as staying true, since the run never sends it again. A later round can, once the operator says nothing was made. Searched again as `never|again` over `frontend/src/changes` and `frontend/src/components/changes`:

| Match                                                          | Result                                                      |
| -------------------------------------------------------------- | ----------------------------------------------------------- |
| `EffectOutcome.tsx`, an unknown stock item and an unknown file | Limited to the round                                        |
| `existing-part-results.ts`, two unknown updates                | Limited to the round                                        |
| `RoundOutcome.tsx`, the note over recovery                     | "Nothing is created again" now speaks of the round          |
| Those of a record that was made, or that a rule never remakes  | Right. They moved to `never_again`, which has a server case |

**The class: a page promising what the server doesn't do.** Every such sentence is now in `frontend/src/changes/promises.ts`, keyed by `ROUND_PROMISES` in the contracts. A key without words or without a server case doesn't compile, and `promises.policy.test.ts` finds sentences written elsewhere. The server's cases found these false or impossible to follow, all fixed:

- A company part or value already there said "Check it in Review". Only clearing it lets the lot be prepared.
- An existing Part's datasheet or image already there had the same advice. The PDF is cleared in Lots, and preparing leaves the image as it is.
- A fill whose parameter is gone needs nothing done, since preparing checks InvenTree again.
- A record kept as found that others need must be replaced by another, or preparing stops with `prior_record_unconfirmed`.
- A deleted Part or location sent the operator to the record, not to where it is chosen.
- A refused barcode linked to a page with no control for it.
- "Correct it if you need to" after a refusal, which stops again unless corrected.
- "Preparing again sends this too" for the steps of a stock item that stops the next round.
- "One approval sets…" for a filled value InvenTree still has.

**What was searched.**

- `needsAttention`, `notMade(`, `settled_incomplete` and `effect_certainty` over all sources: Added, attention and the header use the rule. The batch list's round is the newest, which nothing takes up. Commands and claims read the journal and don't change.
- `original_contribution_already_approved`: preparation and approval still refuse by it. On the pages, `review-model.ts` leaves it out where a round speaks for the lot, `ManualWorkspace` keeps its lots out of "Not included", and `ReviewQueue` and `model.ts` tell an added lot by it. All now get it for a claimed lot that can't be prepared.
- `refused_fields` and `refusedFields`: both headings are dropped where the server reads the reply, so no page can meet them.
- `existing_value_changed`: the preparation issue, the journal's conflict, which stays one reason, and the pages' lists. `existing_value_gone` is in each list that names the issue.
- `last_planned` and `claimed_by` over `frontend/src`: the two standing modules, and the four components of Records that ask them.

**Pass to break it.**

| Tried                                                                        | Result                                                                                  |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| A clean second round, both lots in and nothing kept                          | Nothing left in attention or the header                                                 |
| One step taken up and one not                                                | Still listed                                                                            |
| An unknown step beside steps taken up                                        | Still listed                                                                            |
| A second round still running over a failed first with something not taken up | The header leads with the running one                                                   |
| A parameter emptied, or longer than the page can hold                        | `existing_value_gone` too. Before, the page had no Confirm and the blocker asked for it |
| A value changed by a round, then its parameter deleted                       | Clearing it frees the lot                                                               |
| A fill someone else made, then cleared                                       | Planned without it                                                                      |
| A parameter gone and a value confirmed for another                           | Only the gone one is named                                                              |
| An archived batch, for every standing                                        | A test fails on any fact that says what to do                                           |

**Left open, all Pre-existing.** Each has a `TODO` where it lives.

- [#1501](https://github.com/MitchReyno/InvenTree-Importer/issues/1501), from [#109](https://github.com/MitchReyno/InvenTree-Importer/pull/109): Added still says a stock item was added after it was deleted.
- [#1502](https://github.com/MitchReyno/InvenTree-Importer/issues/1502), from [#309](https://github.com/MitchReyno/InvenTree-Importer/pull/309), repeated on main at `d5e044296`: one lookup for the revision before a save.
- [#1503](https://github.com/MitchReyno/InvenTree-Importer/issues/1503), since [#58](https://github.com/MitchReyno/InvenTree-Importer/pull/58): a Part an earlier round made is still shown as new and editable.

A round that only kept what InvenTree had also stays in attention. That is Pre-existing, no issue has it, and it isn't changed here.

It has one now: [#1505](https://github.com/MitchReyno/InvenTree-Importer/issues/1505). [#1504](https://github.com/MitchReyno/InvenTree-Importer/issues/1504) was filed from the same look: Records lists parameters a round already set as not supported yet, seen in an archived batch.

**[#1401](https://github.com/MitchReyno/InvenTree-Importer/issues/1401) is fixed here.** Added counted any round with an optional check. `needsSomebody` goes by `recoverable`, which counts a check only once it found something missing or changed.

### Coordinator's pass before round 3 on the pages (2026-12-27)

On `c44d7e6bd`. The product code was read, except the rendering of Records' editors.

| Tried                                                                      | Result                                                                                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| A confirmed effect found missing or changed, in a round otherwise finished | Still needs somebody, by `recoverable`                                                                       |
| A round cut short with nothing listed as not made                          | Still needs somebody: `takenUp` is false with nothing to take up                                             |
| Every step taken up, one of them only never sent                           | Nobody is needed. A later round's own state speaks for it                                                    |
| A claimed lot with no complete effect, once claims are looked up for it    | Preparing and approving already refused it. Only the pages learn of it                                       |
| A value of spaces where a change expects one                               | `gone`, as in Records, which has no Confirm for it                                                           |
| The reason words of each conflict against the promises' server cases       | 50 PostgreSQL tests in the seven files on promises and released claims pass, with 2,203 frontend and 83 unit |

### Review round 3 of the pages, and the second browser pass (2026-12-27)

On `c1b00f116`. All Introduced by this PR except where it says otherwise.

| Severity              | Finding                                                                                                                        | Fix                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Important             | A round approved but not queued was in nobody's attention once it had taken up what the last round left                        | `neverStarted` in the contracts, which `needsSomebody` reads. Attention has its own title, doesn't count it as uncertain, and the header says it waits for you                                                                                                                                                                    |
| Minor                 | "The next round sets one" for an image whose Part was deleted                                                                  | Says the Part was deleted, and to choose another in Lots                                                                                                                                                                                                                                                                          |
| Minor                 | A fill kept as found was promised again while the Part has it, though preparing stops there                                    | Records reads the Part for `kept` too, and says to clear it                                                                                                                                                                                                                                                                       |
| Minor                 | "Isn’t sent again" for a change, fill or company part whose record was deleted, though the next round sends it                 | Only "This round doesn’t send it again." for kinds no claim holds                                                                                                                                                                                                                                                                 |
| Minor                 | `target_deleted` always sent a fill to Lots and a company part to Records                                                      | One sentence with both ways on, since the server doesn't say which record it was                                                                                                                                                                                                                                                  |
| Minor, Pre-existing   | A fill's row in Added said the Part was deleted when its template was                                                          | Its own row in `DELETED_CATALOGUE_TARGETS`                                                                                                                                                                                                                                                                                        |
| Minor                 | A Part image's link could open an added or excluded lot                                                                        | `openLots`, which `wayOnNow` uses too                                                                                                                                                                                                                                                                                             |
| Minor                 | A manufacturer part's datasheet had no link in Records                                                                         | The Part's record, with a test over every place of every kind                                                                                                                                                                                                                                                                     |
| Minor                 | The policy test let whole files by and read one line at a time                                                                 | Sentences are listed with a reason, over whole files, approval promises included                                                                                                                                                                                                                                                  |
| Browser               | A new location whose parent was deleted: its lot said Lots, and its barcode and photo said they never would be sent            | `deletedNeed` names the create that lost its record. `preparedAgain` counts the steps of a stock line that was ruled out                                                                                                                                                                                                          |
| Browser, Pre-existing | On every running round the barcode step said "Effect is unknown; no create retry is allowed", since it has its stock item's ID | One rule: any step still being sent says InvenTree may be adding it now, or saving it where its request names a record (`writeTarget`), with an ID or without. A changed value and an added company part had words of their own there too. A stopped round says what isn't known in place of the old words. Tested for every kind |
| Browser               | Only Added said a refused new record may be there already                                                                      | The lot page and Ready to add say it too                                                                                                                                                                                                                                                                                          |

**Every promise, by the states a page shows it in and those its case sets up.** "Same" means the case sets up each of them.

| Promise                                            | Shown for                                                                                                                                                                                                                                                                                                  | Case                                                                                                                                                                                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `corrected`                                        | A refused step, or in Added a value InvenTree wouldn't keep                                                                                                                                                                                                                                                | A stock line refused its price. The value's cases are under `other_or_fixed`                                                                                                                                                    |
| `correct_if_needed`                                | A lot said not made                                                                                                                                                                                                                                                                                        | Same                                                                                                                                                                                                                            |
| `another_chosen`                                   | A stock line's Part or location deleted, a new record whose parent was, an image whose Part was, a company without its role                                                                                                                                                                                | The location of a lot, the parent of a new location, the category of a new Part, and a company without its role. The Part is under `deleted_replaced`, and the image under `part_replaced`                                      |
| `deleted_replaced`                                 | A fill, change, company part or manufacturer datasheet with a deleted target, or a step that needs one of those                                                                                                                                                                                            | A fill's template, the Part of a company part, and a supplier part whose manufacturer part lost its company. The datasheet's manufacturer part has a test of its own beside the file promises. A change's template isn't set up |
| `said_not_made`                                    | A create said not made                                                                                                                                                                                                                                                                                     | A supplier part. A stock line said not made is under `correct_if_needed`                                                                                                                                                        |
| `barcode_freed`, `added_as_new`, `looked_for`      | The two reasons preparing misses, and the answer to "Nothing was made"                                                                                                                                                                                                                                     | Same                                                                                                                                                                                                                            |
| `needed_decided`                                   | A step under a record kept as found                                                                                                                                                                                                                                                                        | A new category kept                                                                                                                                                                                                             |
| `needed_made`                                      | A step under one that made nothing, or on a stock line that lost a record                                                                                                                                                                                                                                  | A Part said not made. The barcode under a deleted location is in `another_chosen`                                                                                                                                               |
| `round_finished`, `lot_included`                   | A live round's lot, an excluded lot                                                                                                                                                                                                                                                                        | Same                                                                                                                                                                                                                            |
| `never_again`                                      | A made record of a claimed kind, deleted since. A file, note, tags or barcode whose record was deleted, and tags other than those sent. A stock item or Part kept as found, a Part its last check didn't find as made, and a file an earlier round sent. A refused or stopped step no later round can send | A stock item deleted since. The others aren't set up here                                                                                                                                                                       |
| `confirmed_or_cleared`                             | A change over a value that moved, before its round wrote it. In Records, also one whose moved value was kept                                                                                                                                                                                               | Same                                                                                                                                                                                                                            |
| `cleared`                                          | A change whose parameter is gone or empty, a fill someone else made, a company part already there. In Records, also a fill kept and still there                                                                                                                                                            | The parameter gone, the fill made by someone else and the fill kept. An empty value has the same code, and a company part is under `cleared_first`                                                                              |
| `cleared_first`                                    | A company part beside another number, or one kept with another number. A made change whose parameter is gone                                                                                                                                                                                               | A manufacturer part beside another number, a supplier part kept with another, and that change                                                                                                                                   |
| `number_chosen`, `held_already`, `one_per_company` | A manufacturer part InvenTree has, under another number or the same                                                                                                                                                                                                                                        | Same                                                                                                                                                                                                                            |
| `part_unlocked`, `part_purchaseable`               | Those two refusals                                                                                                                                                                                                                                                                                         | Same                                                                                                                                                                                                                            |
| `other_or_fixed`                                   | In Records, a refused value or company part, a value InvenTree wouldn't keep, and a company without its role                                                                                                                                                                                               | A value refused, a value its template no longer takes, and a company without its role. A refused company part isn't set up                                                                                                      |
| `checked_again`                                    | A change or fill to be looked at again, and a fill whose empty parameter was deleted. In Added, a value or company part kept as found                                                                                                                                                                      | A value that moved back, and that fill. A kept one is under `confirmed_or_cleared`, `cleared`, `cleared_first` and `kept_sent_again`, by what InvenTree has                                                                     |
| `kept_sent_again`                                  | In Records, a company part, fill or changed value kept, which InvenTree lacks                                                                                                                                                                                                                              | A company part and a fill deleted since, a company part that is another company's, a change InvenTree never saved, and a fill over an empty value it never saved                                                                |
| `undone_confirmed`                                 | A made change that InvenTree has otherwise, a made company part deleted                                                                                                                                                                                                                                    | Same                                                                                                                                                                                                                            |
| `matched_again`, `sent_if_gone`                    | A made fill, before and after it was confirmed again                                                                                                                                                                                                                                                       | Same                                                                                                                                                                                                                            |
| `image_left`                                       | An image the Part had already                                                                                                                                                                                                                                                                              | Same                                                                                                                                                                                                                            |
| `image_set`                                        | A made image taken off its Part, or in Records an image kept as found                                                                                                                                                                                                                                      | The made one. A kept one isn't set up                                                                                                                                                                                           |
| `part_replaced`                                    | A value, company part or file sent to a Part that was deleted                                                                                                                                                                                                                                              | A datasheet never sent. The image beside it goes as it is                                                                                                                                                                       |
| `pdf_cleared`                                      | A datasheet kept as found                                                                                                                                                                                                                                                                                  | Same                                                                                                                                                                                                                            |
| `pdf_cleared_if_there`                             | A datasheet its round found on the Part                                                                                                                                                                                                                                                                    | Same: while it is there, and once it was taken out                                                                                                                                                                              |
| `pdf_replaced`                                     | In Records, a datasheet deleted since                                                                                                                                                                                                                                                                      | Same                                                                                                                                                                                                                            |
| `other_gone`                                       | A manufacturer part's datasheet beside another                                                                                                                                                                                                                                                             | Same                                                                                                                                                                                                                            |

**What the comparison found,** beyond the review. Each has a case now.

- A Part's values, company parts and PDF don't go with another Part, since choosing one gives the lot a new Part record. Only the image is the lot's own. `part_replaced` says to set the rest again.
- A kept fill, then deleted in InvenTree, is sent again. Before, only a company part was tried.
- A made company part deleted since, and a fill whose empty parameter was deleted, had words and no case.

**Searches.**

- `target_deleted` and `targetDeleted` over the contracts, server and browser: `whyNotMade`, `beforeAgain`, `onceNeeded`, `placeOf`, `nextFor`, `wayOn`, `EffectOutcome` and `ruledOut` in the browser. On the server, `neverMade`, `rulingStep`, `supportedEffectResultState` and the claims. Only the display readers changed.
- `neverMade(` over the server: claims read it, so it keeps its rule, and `onLineNeverMade` is asked only for the display.
- `ruled_out_by`: `whyNotMade`, `stoppedBy` and `nextFor`. All three take a deleted record now.
- `updatedPk` and `linkedPk` over the server: a Part's image, a value changed or filled over an empty one, tags and the barcode. No other request names its record.
- "no create retry is allowed" over the browser: one place, and one test.
- "It may already have the same record": one place, which shares `mayBeThere` with the lot's words.
- `.find((lot) => !lot.retired` over `frontend/src`: the image's link was the only one.

**Impact.** `deleted_need` and `target_deleted` under `ruled_out_by` are optional and only shown. No plan, claim, approval or write reads them. The order of steps and the journal don't change.

**Pass to break it.**

| Tried                                                                 | Result                                                                 |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A deleted category under two new ones                                 | The first of them is named, as its record is the one to change         |
| A new location's own step                                             | Names no other, so it keeps its own way on                             |
| A lot whose location and new Part both lost a record                  | The first in plan order is named. The next preparation names the other |
| A barcode of an added lot, in a round where another lot was ruled out | Its own stock line decides, so nothing changes for it                  |
| A stock line ruled out, with its barcode already in another conflict  | Left as it was                                                         |
| An existing location deleted with no new one                          | Still Lots, now with a case                                            |
| A refusal that names a field                                          | No word of a record that may be there                                  |
| A supplier part or value refused without a field                      | None either. A value's refusal isn't a clash of names                  |

**A test that failed by chance.** "each page says what a refused round did" read the round's steps by kind though it has two lots, so it depended on their random order. It reads only the first lot's now.

**Left as they are.** A step the operator clears as told stays unanswered, so its round stays in attention: [#1505](https://github.com/MitchReyno/InvenTree-Importer/issues/1505). The batch list says "Working in InvenTree" for a round approved but not queued, since it has only the round's state.

### Before round 4 of the pages: what each step costs (2026-12-27)

`deletedNeed`, Introduced, listed the plan's steps before it looked at whether the step had lost a record. A run's read asks it of every step, so a round cost its steps squared. It returns first now, and where a record was lost it follows the plan once. `rulingStep`, Pre-existing from [#1485](https://github.com/MitchReyno/InvenTree-Importer/pull/1485), did the same and returns first too.

The other calls made for each step:

- `onLineNeverMade` looked each unsent stock step up in the plan. `onLinesNeverMade` works the lines out once for the round.
- `wayOn` searched the round for a `deleted_need` that wasn't there. It asks only when there is one.
- `openLots` reads the batch's lots and the round's stock lines, at most ten. That grows with the lots and not with the steps, and only for a step with a way on.

### Main merged into the pages: stock notes and session notices (2026-12-27)

Main at `cc570dc5a`, which brings [#1495](https://github.com/MitchReyno/InvenTree-Importer/pull/1495) (a `stock_note` step), [#1469](https://github.com/MitchReyno/InvenTree-Importer/pull/1469) (sessions told of overrides) and [#1509](https://github.com/MitchReyno/InvenTree-Importer/pull/1509). This branch adds no migration.

**Conflicts.**

- `catalogue-results.ts`: main added a note to `FIELDS`, `IN_INVENTREE`, `WRITTEN_TO` and `refusalText`. The first three had moved here, so the note went to `round-words.ts` and `way-on.ts`. This branch's `refusalText` stays, with "stock note" among its nouns. `mayBeThere` already leaves out a kind that isn't a `create_` one, as main's special case did.
- `RoundOutcome.tsx`: main added the note to `SET_IN`, which `placeOf` replaced here. Dropped.
- Main's test of a refused note expected the way on inside the reason. The row shows it after the reason here, so a test of the row covers it.

**Every place that names `stock_tags`,** from `git grep stock_tags` without recordings, generated files and archived changes:

| Place                                                                                                                     | Does a note follow the tags' rule?                                           |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `round-words.ts` `KINDS`                                                                                                  | Yes: "its notes weren’t added", set in Records                               |
| `fix-place.ts` `RECORDS`                                                                                                  | Yes: the stock item's record                                                 |
| `way-on.ts` `WRITTEN_TO`                                                                                                  | No: "Add it to the stock item", as a photo, where tags are set on it         |
| `way-on.ts` `UNCLAIMED`                                                                                                   | Yes: neither is there. Both stay with their lot's claim                      |
| `catalogue-results.ts` `UNCHANGED`                                                                                        | No: a note is a create, so its refusal says nothing was created              |
| `EffectOutcome.tsx` `UPDATE_KINDS`, and the words of a tags update that isn't known                                       | No: a note being sent is being added, and a lost one takes the three answers |
| `EffectOutcome.tsx` `inspectionTarget`                                                                                    | Yes: its stock item                                                          |
| `lost-records.ts` `MODELS`                                                                                                | No: tags are never lost, and a note can be                                   |
| `effects.ts`, `effects-capability.ts`, `effects-preview.ts`, `record-models.ts`, `write-refusals.ts`, `transport.ts`      | Its own row or branch, from main. A refusal stores nothing for either        |
| `stock-steps.ts` `isStockStepKind`, so `onLinesNeverMade`, `needing-lines.ts`, `followedSteps` and the run's `stock_item` | Yes: it goes again only with its stock line                                  |
| `state-rules.ts` `writtenTo`                                                                                              | Yes: the item its line made                                                  |
| `state-rules.ts` `dependencyMet`                                                                                          | No: a note needs the item still usable, as a photo does                      |
| `effects-request.service.ts` `replyConfirms`, `effects-state.service.ts` (what its reply proves, and `tagsFacts`)         | No: a note is confirmed as a create                                          |
| `effects-apply.service.ts`, `stock-tags.service.ts`, `tags-facts.service.ts`, `tags-recovery.ts`, `stock-line-details.ts` | No: how tags alone are sent, read and sent again                             |
| `preparation-tree.ts`                                                                                                     | Yes: shown with the stock item's details                                     |
| `capture/schema.ts`, `records.ts`, `records-stock.ts`, `stock-details.ts`                                                 | These name a lot's detail or an issue code, not a step. Notes have their own |
| Fixtures and tests: `every-kind-batches.ts`, the released kinds, `RoundOutcome.test.tsx` `UNKNOWN`, `fix-place.test.ts`   | Yes: a row each                                                              |
| `catalogue-round.ts` `CHANGES_ONLY`, `write-refusals.test.ts` `UPDATES`                                                   | No: a note makes a record                                                    |
| `stock_handlers.py`, and the tags faults of the fake                                                                      | No: the CLI's own check, and tags' own replies. Main gave notes their faults |

**Rounds tried on PostgreSQL,** in `round-outcomes.service.integration.test.ts`:

| Round                                                       | What the pages are given                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| A note refused on stock that was made                       | No `may_prepare_again`. The lot stays added and claimed, and the row says to add the note to the stock item in InvenTree |
| Its reply lost, then named, kept as found, or said not made | Settled by each answer and never sent again. The round stays listed for the last two, as for any other step              |
| Its stock refused                                           | The note may go again, goes in round 2 with the stock, and round 1 names round 2                                         |
| Its item deleted before it                                  | Ruled out as its target being deleted, with nothing promised and the lot still claimed                                   |
| A new location that lost its parent, under stock with notes | The note may go again with its lot                                                                                       |

A named note that differs leaves the run stopped before the lot's photo. Keeping it as found doesn't send the photo, which is then offered as any stopped step is.

**What the two do together.**

- **[#1469](https://github.com/MitchReyno/InvenTree-Importer/pull/1469) in a second round.** Review, preparation and approval each tell sessions of overrides. A lineage is told a pair once (`toldOverrides`), so preparing again repeats nothing. A price, currency or location isn't a value it compares, so correcting one tells nobody. A corrected date code, packaging, condition or quantity is told when it is edited. Read, not run: no fixture has both an agent's facts and an import round.
- **Attention and the header.** Neither reads the notices. A session a notice wakes shows in the header as any working session does. The only new page text is that session's, "once the notices of the operator’s recent changes settle".
- **New parameters on a designated server** are now blocked in preparation. No round there can hold a `create_template` step, so no page offers to send one again. The block names the draft and what to do.
- **An approximate quantity** is written as a note, so a lot with that mark has a note step without any notes of its own. Its row and place are the same.

**What looks different in an ordinary refused, corrected and added round.** Only a lot with stock notes or an approximate quantity: its round has one more row in Added, "Add the stock item’s notes". Ready to add still shows the notes among the stock item’s details, and drafted notes no longer carry Markdown headings and bullets.

**Impact check.** Readers of a step's kind were found with `git grep` for `stock_tags`, `stock_attachment` and `isStockStepKind`. The tables typed over every kind don't compile without the note. `OTHER_NOUNS`, `UNCLAIMED`, `UPDATE_KINDS`, `STOCK_FIELDS_IN_LOTS` and the fixtures' sets do, so each was read. A note's fields aren't set in Lots, so `STOCK_FIELDS_IN_LOTS` needs none.

**Pass over the merge.** Tried: a refused note with its item, without it and with it deleted since; each answer to a lost note with the lot's photo still unsent; the note's row in each state for a promise its lot can't keep; a second preparation after each. No fault was found in the pages. Each fault was in a new test, which had left the photo unresumed and expected a round with a kept record to be off the list.

## PR-G: provenance and the import archive, design (2026-12-27)

Task 7, before any code, on `e7da4bca8`. D7 and D8 are rewritten. D7 was approved the same day. The maintainer then left the archive out ("Import archive left out" below).

### What the old D7 and D8 got wrong

| They said                                             | Now                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each file is an effect of the plan                    | `snapshot` makes a run `recovery_required` for any unknown effect, so a lost JSON upload would hold the source, the lot and every later round. It would also be the only effect whose loss has a harmless second try                                                  |
| The bytes are made again on recovery and compared     | A later answer or a new app version changes them. The run would then hold a file it could never send                                                                                                                                                                  |
| The file is sent once its record is confirmed         | The record's other steps come later, so the file couldn't say what became of them                                                                                                                                                                                     |
| The basis holds each value "with its sources"         | Sources are stored only for agent values the approval accepted. For a value the operator confirmed, `originsFor` compares values, which shows agreement and not origin                                                                                                |
| Named `provenance-<batch>-<kind>-<pk>-<digest8>.json` | InvenTree's file field sets no length (`common/models.py`), so Django's 100 characters apply to the whole path. With eight characters of the batch ID, this name's path is 95 for a manufacturer part with a seven-digit ID, and 103 with the suffix for a taken name |
| The archive holds the approval bytes                  | An archive made at preparation comes before its approval                                                                                                                                                                                                              |
| The archive is planned "on the batch's supplier"      | A selection can have several, and several approvals would each add one                                                                                                                                                                                                |

### Sources

- **The CLI:** `provenance.py` (`compile_records`, `import_header`), `inventree/ledger.py`, `inventree/archive.py`, `inventree/stockimport.py` and `execution/stock_finalization.py`, all in `backend/src/invimport`.
  - One file for each record the run created or changed, compiled after the last write, named from its bytes. Earlier files stay. A failed one is reported and fails nothing.
  - The archive goes on every purchase order used, and on the supplier only for lines with no order. It zips the whole import folder and checks no size.
- **InvenTree 1.5.0** (upstream source, read only):
  - attachments on companies (`company/models.py:79`), manufacturer parts (`:490`), supplier parts (`:605`), Parts (`part/models.py:468`) and stock items (`stock/models.py:427`). No such class was found on locations, categories or templates;
  - the name's characters and folder (`common/models.py:1920`), the 250-character comment (`:2150`), and a second save with no transaction (`:2005-2047`), so a 400 can follow a kept file;
  - the size limit, 10 MB unless set (`common/validators.py:81-95`);
  - the list's filters by model and ID, and its order by `upload_date` (`common/api.py:754-761`, and `AttachmentList`). The date has no time, so files of one day have no order among themselves;
  - `change` on the target's model (`common/serializers.py:849`). `part` covers both company parts and `purchase_order` covers companies (`users/ruleset.py`), and `WRITE_ROLES` already asks for both.
- **Django's rule for a taken or long name,** from the source of 5.2.16, which InvenTree 1.5.0 pins (`src/backend/requirements.txt:477`): `db/models/fields/files.py:267` and `:99`, and `core/files/storage/base.py:67-115`.
- **Not found:** no real CLI import folder is in the checkout, so no archive of one was measured.

### Measured

Throwaway scripts, outside the repository.

**Plan.** Ten lots through `buildRealServerPlan` on `/5`: each a new Part with a manufacturer, a supplier, two stock photos and a datasheet cut from a book, so four datasheet files. A 20-lot batch is two such plans. Limits: 300 effects and 262,144 bytes.

| Ten lots                              | Effects | Bytes   | Effects, a file each | Bytes, a file each |
| ------------------------------------- | ------- | ------- | -------------------- | ------------------ |
| Nine parameters, 200-character notes  | 160     | 172,349 | 190                  | 185,772            |
| Fifteen parameters                    | 220     | 209,069 | 250                  | 222,492            |
| Nine parameters, 8192-character notes | 160     | 252,269 | 190                  | 265,692 (over)     |

"A file each" is the old design: 40 more steps, of which the stock items' ten wouldn't count as catalogue effects. Task 10's costliest case has 230 effects without datasheets. With them it is 270, and 310 with a file for each Part, both company parts and each new manufacturer, which is over.

**Files.** 40 for these ten lots, and at most 60, with a new manufacturer and supplier for every lot.

| Document                                        | Bytes     |
| ----------------------------------------------- | --------- |
| Stock item, 8 values                            | 5,783     |
| Part, 12 values with 3 sources each             | 11,281    |
| Part, 24 values with 8 sources each             | 64,837    |
| 64 values, 8 sources each, 2,000-character URLs | 1,013,997 |

The last can't be reached in practice, so a file is capped at 256 KiB by leaving sources out and saying so.

**Archive.** The local development store holds 13 JPEG files (median 4.0 MiB, largest 4.4) and 17 PNG files (mean 9.6 MiB, largest 27.4, 8 over 10 MiB). Only sizes and types were read. Zipping 64 random files of 4 MiB, already in memory, took 0.35 s and 257 MiB more memory.

### Open questions

1. **The archive:** leave it to BI-005 (recommended), or build it here? Left to BI-005.
2. **Which records:** all five kinds, as the CLI (recommended), or only Parts, stock items and companies, at half the files? For the maintainer.
3. **What a confirmed value came from** isn't stored. Is "the operator gave it, and these proposals agree" enough for now? Recommended, with the rest as its own change.
4. **#1353** gets likelier, since a crash while files are sent is a wider window. Fix it in PR-G, or leave it? Recommended: fix it there if it stays small.
5. **Every health check reads every witness.** 40 more a round makes that slower. No issue was found for it by searching "witness". Should one be filed?

### Impact check and adversarial pass on the design

Readers of `snapshot` and `supportedStates` were listed by search in `intake-server/src`, tests left out. None would read the files' journal. The two that must are the witness lookups in `stock-journal.repository.ts`.

| Tried                                                              | Result                                                                                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A round's file witnesses, then a new round                         | Without the two readers, every later write stops with `restore_history_missing`. Now in D7 and tested first (7.5)                                      |
| A stock item made days after the Part's file                       | A first draft gave the Part, both company parts and the company a second file each. Only a record's own steps do now, as in the CLI                    |
| A file refused with a 403 for all 40 records                       | The first stops the rest until asked                                                                                                                   |
| The record deleted between the last step and its file              | InvenTree would keep the file for a record that isn't there, so the record is read first                                                               |
| A round cancelled after its writes                                 | No file is sent until the operator asks                                                                                                                |
| A second round for a lot task 15 released                          | Its stock item gets its own file. The Part the first round made isn't written to, so it gets none                                                      |
| "Apply attachment confirmation", which never sends an upload again | It contradicted **Try again**. The new requirement says it doesn't apply to these files                                                                |
| A plan before `/5`                                                 | It has no `recordFiles`, so nothing is written, shown or offered                                                                                       |
| A new agent proposal between preparing and approving               | A first draft worked the basis out again at approval, so a proposal that merely agreed made the preparation stale. Approval now checks the stored one  |
| An approval while files are being sent                             | Allowed. The settle is committed before the source is released. D11 and D12 said an active dispatch holds the source, and D7 now says which dispatches |

### Answers, and what changed when building (2026-12-27)

The coordinator approved D7 and D9. The archive (D8) was with the maintainer, and nothing in PR-G depends on it.

- **Questions 2 to 5:** all five kinds. "The operator gave it, and these agree" is enough, with the origin itself a deferred limit. #1353 is fixed here if it stays small. The health check is measured in 7.8.
- **Files left the round's dispatch.** The first design sent them at its end. There is one worker, so the round approved next would have waited for about 160 requests. The runner now sends them between dispatches, and stops them for the next one (D7 "Files give way"). This also means a crash among them can't leave a round asking for a check, so #1353 gets no likelier.
- **A web page's read time is left out.** Records doesn't carry it to a value's sources, and it was only the agent's word.
- **Task numbers.** Task 15's change adds a task 16 and PR-O, so this one's pages are task 17 and PR-P, and the archive was task 18 and PR-Q until it was left out.

### Import archive left out (2026-12-27)

The maintainer left it out of this change and gave it to purchase orders (BI-005). D8 has the reasons.

- **Removed:** task 18, PR-Q, "Import archive in the plan", "Apply the import archive", and the archive in "Target effect capability gating". That requirement's company scenario now uses a provenance upload, which `inventree-effects/1` doesn't admit either.
- **Moved to BI-005's README:** how it would be built.
- **Still named here:** the CLI's behaviour in the proposal and D8, and the measurements above.

### Building PR-G: the runner and its commands (2026-12-27)

What 7.6 changed from the plan, and what trying to break it found. All of it is in unmerged code, so nothing here is filed.

| Tried                                                                      | Result                                                                                                                                                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stop** before the runner has asked for the files                         | It was accepted and did nothing. It now makes the request the runner ends as `stopped`                                                                                       |
| Files give way, a step is resumed, then **Stop**                           | The request still named the dispatch before, so the runner asked again once the new one ended. An ended request now covers the round's latest dispatch, except one cut short |
| **Try again** after **Stop**, with the last request still out              | It takes the stop back, instead of answering that they are being sent and then ending                                                                                        |
| A round whose stored plan can't be read                                    | It ends as `unavailable`. Otherwise the runner would try it for ever, before every later round                                                                               |
| The runner's connections lost while files are sent                         | The request stays `sending`, and the next pass ends it as `interrupted`. The round's state doesn't change                                                                    |
| Another dispatch queued while files are sent, and the check for it failing | Files stop in both cases, so an unreadable queue never holds a round back                                                                                                    |
| The deployment's own record changed                                        | The run's read already refuses this (Pre-existing, `checkDeployment`), so **Try again** only compares the deployment's ID                                                    |
| A stop sent to a child that has just exited                                | `child.send` would emit an error nothing handles. It is now sent only over an open channel                                                                                   |

- **A Stop pressed just as the runner takes the request up** can answer 412, as cancelling a run does. The page reads again and it can be pressed again.
- **One runner for each deployment is assumed,** as the writer claim already does. Two would end each other's requests as `interrupted`.
- **A queued dispatch that can never be delivered** holds files back. One with a delivery conflict isn't counted.
- **#1353** is fixed in the inspection it names: `/2` and later runs only, since earlier plans have no steps that can be ruled out.
- **Impact.** Readers of a run's snapshot (`manual.service.ts`, `run-commands.service.ts`, `imports.service.ts`) take the new optional field unchanged. Older pages lose `record_files` and `record_file_counts` through read level 13. `endRequest`'s callers are the pass and the test helper. The two new joined statements are listed in `table-ownership.json`.

### Building PR-G: sequences and measurements (2026-12-27)

**Sequence test.** 7.7 asked for the answers and fifth-effects tests to be extended. A test of its own does it instead (`record-files-apply.service.sequence.integration.test.ts`), since those two check one create and one tags update and a third subject would have made each seed slower for all three. Its two rounds of one source have effect faults, file faults, crashes, stops, **Try again**, a Review edit, a deleted item and the second round's approval, each between any two requests. Before every upload it compares the file with the journal and with what InvenTree holds. After every step it checks kept bytes, repeated uploads, duplicates in InvenTree, and that sending files left twelve tables of effects, sources and claims as they were.

- Twelve default seeds must reach all eleven outcomes. Forty more passed (25 to 64), after one was traced to the test leaving its planned fault set while it settled the rounds.
- With the look before a repeat upload taken out it fails at seed 5. With a second file for a resumed step taken out it fails at seed 1.
- A download that serves other bytes than were stored isn't injected. The app would then send the file again, and InvenTree isn't known to do that.

**Measured** on a laptop running other sessions (load 11 to 20), against the fake and the test database. Compare the numbers with each other, not with a server's.

| Measured                                   | Result                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------- |
| Ten new-Part lots' files                   | 40 files, 160 requests, 12.1 s. The round's own 60 steps took 210 requests and 84 s |
| The health check, 100 witnesses            | 271 to 504 ms before, 16 to 21 ms after                                             |
| The health check, 2,000 witnesses          | 7.5 to 13.1 s before, 169 to 240 ms after                                           |
| The health check, 10,000 witnesses         | 29.7 to 46.9 s before, 748 to 926 ms after                                          |
| The next round's wait while files are sent | 130 to 398 ms over five tries, from its approval to the files' child ending         |

- **The health check was fixed here** (Pre-existing: BI-042's rounds paid it too). It ran two statements for each witness, before every request. Ten-lot rounds with files leave about 100 witnesses each, so 2,000 is about twenty rounds, when each file would have waited over half a minute for its checks, and the next round for at least one of them. It now reads witnesses 200 at a time, with one statement for each 200. It still checks each one whole.
- **What is left grows with the count:** at 10,000 a request waits just under a second. Stopping that needs a rule for not reading old witnesses again, which weakens the check, so it isn't done here.
- **The wait was measured with the child in this process,** so a real child's exit isn't in it. `supervisor.functional.test.ts` covers the real one in CI and wasn't run locally.

**Trying to break the batched health check.** An intent kept twice, or one missing while another is kept twice, is still refused, since both the rows and the different IDs are counted. A changed witness is refused in the first batch and in the last. A witness file that can't be read refuses as it did. Its other callers, the cutover's two checks, pass a client inside their own transaction, and still run one statement at a time. The sequence, fourth-effects, fifth-effects and activation tests pass with it.

**7.4's proposal cases have no test of their own.** A basis holds when it was made, so one built again at approval would have another digest and be refused. `preparations.repository.integration.test.ts` approves a preparation, which shows that approval only reads the kept one. A proposal that agrees later, or an output replaced since, therefore can't reach it.

**7.1's baseline** was run for preparation, approval and fifth effects. The attachment, stock-journal and sequence files were first run after the code.

**Docs.** `execution/record-files.md` is new. The intake-server README has nothing about effects, so its architecture guide links to it instead.

### Coordinator's pass before the first review of provenance files (2026-12-27)

On `2f8a3c094`, reading the pass, the child, the documents, the basis, the commands, the migration and the health check:

| Tried                                                                  | Result                                                                                                    |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| The run is cancelled while its files are sent                          | The cancel asks the open request to stop, so the child ends after the request it has out                  |
| **Stop**, then **Try again** before the child has ended                | The stop is taken back. The child still ends, and the request goes back to `queued` and is taken up again |
| A dispatch of the same round ends between taking a request and its end | The request keeps the older dispatch's number, so the round is due again                                  |
| A round whose basis or run can't be read                               | It ends as `unavailable` or `interrupted`, so later rounds aren't held up                                 |
| The same round always gives way                                        | Only to a waiting dispatch, which then runs, so it makes progress between dispatches                      |
| The runner is told to stop                                             | The pass is tracked, so the runner waits for the child and the claim is released                          |
| Two witnesses for one intent, or one missing, in a batch of 200        | Fewer rows than intents, or a repeated one, is refused as before                                          |
| A download address on another host in a listed attachment              | Not requested, and it counts as not the file                                                              |
| A credential in a web address's path rather than its query             | Kept. **Limit:** only the user, the query and the fragment are cleaned                                    |
| Hidden or reordering characters, and markup, in a batch name           | Removed from the file and its comment                                                                     |

### First review of provenance files, on `e515058e3` (2026-12-27)

One finding blocks. All are Introduced by this change, and all are fixed here.

| Finding                                                                                                              | What was done                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1. Stock notes and tags always read as not recorded, because the basis asked Records for names it never uses        | The names are right. One typed table, `review/record-basis-givers.ts`, now says who gives each value each kind of step sends, so a new kind doesn't compile without an entry. Its test compares the table with what each step really sends, and each name with a real projection. The basis tests use real Records too                                                           |
| G2. A new Part with no tags said the operator gave its tags. Locations, photos and new companies were never credited | Empty tags are left out, and a value Records doesn't have credits nobody. Locations, photos, documents and a new company's details say the operator gave them, since only the operator can choose them and each choice keeps its actor. Which stage suggested one is a limit in D7. A value Records doesn't compare with proposals has no `agrees_with`, instead of an empty one |
| G3. A short outage ended files as `unavailable`                                                                      | The writer is checked before the request is taken up, and an outage changes nothing. Checking first, not putting it back afterwards, means an outage doesn't move the run's revision twice a second. The runner's passes now wait two seconds after a failure, doubling to a minute, as dispatches do                                                                            |
| G4. A listed file whose download answered 404 was sent again                                                         | A 404 counts as no answer, before a send and after a 201 alike, so the file stays not known and the pass stops. A media server that is set up wrongly answers 404 for every file, so calling it `changed` would be a guess, and would send the file again at the next try                                                                                                        |
| G5. A long opaque name in a query, `hmac=` and `access=` were kept                                                   | The whole query is left out for these. The path stays a limit: datasheet addresses often have long opaque parts in it                                                                                                                                                                                                                                                            |
| G6. The supervisor's functional test could race                                                                      | The dispatch is queued before the child is started, so the pass's first look finds it. Not run locally                                                                                                                                                                                                                                                                           |
| G7. No index for a round's latest dispatch                                                                           | `manual_dispatch_run` in this change's migration                                                                                                                                                                                                                                                                                                                                 |
| G8. **Try again** just after a cancellation was accepted, then ended as `cancelled`                                  | Taking a stop back makes the request the operator's. **Try again** before the runner has asked at all had the same fault, and now makes a request with an actor                                                                                                                                                                                                                  |
| G9. One record that always fails held up the rest                                                                    | Files are tried in the order they were last tried, those never tried first. It still stops at the first that gets no answer                                                                                                                                                                                                                                                      |
| An accepted estimate read as an ordinary value                                                                       | `estimate: true`                                                                                                                                                                                                                                                                                                                                                                 |
| `stopped` for a write that was sent                                                                                  | `may_have_been_sent: true`, and the sequence test checks these files too                                                                                                                                                                                                                                                                                                         |
| A basis too large for its values said nothing was recorded                                                           | `given_by: left_out`                                                                                                                                                                                                                                                                                                                                                             |
| The child was started after a stop                                                                                   | Both the turn and the runner's own stop are checked first                                                                                                                                                                                                                                                                                                                        |
| A 412 when a round's request changes under an open page                                                              | Said in `record-files.md`. The revision has to move, since the round's own read does                                                                                                                                                                                                                                                                                             |

**Found while fixing:**

- **A basis over 256 KiB was stored but never read.** The table takes 1 MiB, and the decoder kept the shared JSON limit, so ten lots with long sources would have prepared and then been refused at approval. Introduced, fixed.
- **An attachment listed at another server's address was sent again,** as in G4. It now counts as no answer.
- **`record-files.md` said a cancelled round's files are sent once a step is resumed.** They wait for **Try again**, as D7 says.
- **The sequence test's Try again broke a constraint and so acted as a crash.** It has moved to the new sequence below.
- **The sequence test couldn't see a second copy of a file.** It compared names, and InvenTree gives a second copy another name. It now compares the bytes, and fails when a 404 download is taken as an answer.

**Searched for siblings,** in `intake-server/src` without tests:

| Search                                                                     | Matches and what was decided                                                                                                                                                  |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `strictJson(` in `execution` and `review`, against each table's size limit | Only the basis is kept larger than the decoder's limit                                                                                                                        |
| `404` in `execution`                                                       | The effects' own checks read a download's 404 as missing or changed. None sends anything again without the operator, so they stay. The files' child was the only one that did |
| `sameOrigin(`                                                              | The files' child only                                                                                                                                                         |
| `waitReason(`, `requireDesignatedWriter(`                                  | Dispatches already wait. The files' pass was the only other caller                                                                                                            |
| `request_actor`, `setOpenRequestStop`, `stopFiles(`                        | Stop, cancel and taking a stop back. Both ways to ask while a cancelled round's request is open or not yet made are fixed                                                     |
| `.aborted` in `review/runner`                                              | The two in the files' pass                                                                                                                                                    |
| `=== 'stop'` in `execution`                                                | The effects stop at a create that isn't known, which D11 needs, so their order stays                                                                                          |
| `searchParams`                                                             | Two readers of database addresses, which aren't shown                                                                                                                         |
| Reads of `manual_dispatch` by run                                          | The other reads by run can use the new index too                                                                                                                              |

**Sequences.** `record-files-pass.service.sequence.test.ts` is new: cancel, Stop, **Try again**, a resumed step and a taken turn land between passes and in each gap of one, with an unreadable writer, a refused file and a lost child. No accepted **Try again** may end as stopped or cancelled. It fails with each half of G8 undone, and it found that **Try again** during a waiting dispatch was accepted after the first version of that fix and then lost. The apply sequence now has a second record in its first round, a 404 download, and a record whose files always fail. It checks the order files are tried in, and fails without that order.

**Trying to break the fixes:**

| Tried                                                                    | Result                                                                                                                     |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| The round is cancelled, or a dispatch is queued, during the writer check | The round is decided again under its lock before it is taken up, so it ends as `cancelled` or waits                        |
| **Stop** while InvenTree is down                                         | It ends at the next pass, which can be a minute away: a request with nothing to send is ended before the writer is checked |
| A round with no files left, while InvenTree is down                      | The same                                                                                                                   |
| InvenTree comes back just after a failed look                            | **Try again** can wait up to a minute. Accepted, and in D7                                                                 |
| An actor set, then removed, by a direct statement                        | The trigger refuses it                                                                                                     |
| The database lost between the two decisions                              | The pass fails and the request is as it was                                                                                |
| An attachment whose stored file is really gone                           | It stays not known until someone deletes it. Accepted, and in `record-files.md`                                            |
| A file that is over, or one just made, in the new order                  | The first is skipped, the second goes first                                                                                |

### Merge of datasheets and main (2026-12-27)

The datasheets head with main was merged, then main's squash of the datasheets PR as already merged.

| Conflict                    | Resolved                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/src/manual.ts`   | Both: this change's provenance schemas, and main's shared list of Part files                                                                       |
| `records/reader.service.ts` | `recordsIn` stays split out for the basis. Main's datasheets and large files are passed inside it, so the basis reads the same Records as the page |
| `review/manual.service.ts`  | Imports only                                                                                                                                       |
| `notes.md`                  | Main's datasheets notes come first                                                                                                                 |

- **Read level 14** is this change's. Prepare again takes 13 and merges first, so 13 reads as 12 here.
- **Main's new step values need no giver:** every step it sends is still in the table, which its test compares.
- **The migration kept its number.** No test of this change has a name main moved, apart from the fifth fake's, which Git followed.

**The server's version is checked before files too.** Main put that check in `requireDesignatedWriter`, which the files' pass already called, so an unsupported server got no files after the merge alone. What was missing was the reason: the run said `queued` and nothing else, for as long as the server stayed unsupported. The request now keeps the reason (`wait_code`), and the run returns it as `record_files.waiting_on`. No page shows files yet; task 17 shows the reason in a waiting round's words.

This replaces the first review's answer to G3 in one respect: a failed writer check now records its reason, so the run's revision moves once for each reason. It still doesn't move at each look.

| Searched                                          | Matches                                                                            | Applies                                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `requireDesignatedWriter`                         | The dispatch attempt and its test entry (`executeManualDispatch`), the files' pass | All make the check, and a test sends the pass through the real function                            |
| `isWriterWait`, `WriterWait`                      | `dispatch-wait.ts`, `run-state.ts`, `runner.service.ts`                            | One list of reasons, now also used by the files' pass and read                                     |
| `moveRequest`, `endRequest`, `setOpenRequestStop` | `record-file-requests.service.ts`                                                  | The first two clear the reason. A stop leaves it, and the read then says `stopping` with no reason |

| Tried                                                                          | Result                                                                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| **Stop**, a cancellation or the round's next dispatch during the failing check | The round is decided again under its lock before the reason is recorded, so it ends, or records nothing |
| The reason changes from one check to another                                   | The new one replaces it, and the revision moves once more                                               |
| The database lost during the check                                             | Nothing is recorded                                                                                     |
| The API's role writes a reason                                                 | Refused by its grants                                                                                   |
| The reason isn't written                                                       | The sequence test fails                                                                                 |
| **Stop** while the runner waits to look again                                  | The run says `stopping` for up to a minute. Accepted, and in D7                                         |

**Open: provenance files are shown on 1.5.0 only.** Main now lets `inventree-effects/2` write to InvenTree 1.7.8 or later in 1.7 and no longer to 1.5. What D7 says of attachments, and the fake, come from 1.5.0. BI-085's task 3 has since moved the `/5` fake to 1.7.8. "Merge of stock notes and InvenTree 1.7.8" below says what its recordings confirm, and this change's task 8 proves `/5` there. The second review's section below settles the two questions this left: lists the writer may not view, and BI-085's note step.

### Coordinator's pass before the second review of provenance files (2026-12-27)

On `64332c94f`, reading the fixes, the merge of `main` and the version wait:

| Tried                                                            | Result                                                                                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Try again** after a cancel, before the child ends              | The stop goes and the request becomes the operator's, which the trigger allows one way only |
| A file that always stops the pass, with others never tried       | The never-tried ones go first, then the one tried longest ago                               |
| The writer check fails, passes, then fails for the same reason   | The reason is cleared as the request is taken up, so it is written again, once              |
| A step kind or a sent value with no giver                        | Doesn't compile, or the givers' test fails                                                  |
| A server that stores files at another address                    | **Limit:** the file stays "not known", since only its own server's downloads settle it      |
| InvenTree 1.7 listing nothing because the writer may not view it | Settled in the next section: the record's own read answers 403, and comes first             |
| The stock notes step BI-085 adds                                 | It needs a target and a giver, which the types ask for. The next section says which         |

### Second review of provenance files, on `cbc7e40bd` (2026-12-27)

Nothing blocking. Five small findings, all `Introduced` by this change:

| Finding                                                                       | Done                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1. A stop pressed before a step was resumed also stopped that step's files | **Stop** and a cancellation record the dispatch they cover, and ending the request moves it no further. **Stop** is offered again for a step resumed since                                                                                                                                                           |
| R2-2. With no media served, each **Try again** uploaded one more file         | After a send, a 404 download or another server's address goes on to the next file. A look before a send still stops. The test sends one round's six files, one or more of every kind, in one try and none twice. A ten-lot round's 37 did the same once, but applying it takes six seconds, too long for a unit test |
| R2-3. The wait's reason could outlast its cause, and one round alone shows it | A dispatch that passes the check ends the files' wait. What is left, a minute at most and no reason on later rounds, is a limit in D7 and task 17                                                                                                                                                                    |
| R2-4. These notes said **Stop** while InvenTree is down ends at once          | Corrected above                                                                                                                                                                                                                                                                                                      |
| R2-5. Read level 13 has no line                                               | Waits for the merge of prepare again, which brings it                                                                                                                                                                                                                                                                |

**Searched for siblings.**

| Searched                          | Matches                                                             | Applies                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stopFiles`, `setOpenRequestStop` | **Stop**, the cancel command, **Try again**                         | The first two say which dispatch they cover, through one helper. The API's role may now write that column                                                                    |
| `endRequest`, `putBackRequest`    | `endUnsent`, `finishRound`                                          | A stop can now move a request's dispatch while its files are being sent, so `finishRound` says which dispatch was sent, and ends as `stopped` if the stop covers a later one |
| `can_stop`, `stopRequested`       | `record-files-read.service.ts`, `record-files.service.ts`, the pass | Only the read changed. The command follows it                                                                                                                                |
| `holdsFile`                       | `find`, `confirm`                                                   | Each decides for itself what an unserved download means                                                                                                                      |
| `requireDesignatedWriter`         | The dispatch attempt, the files' pass                               | Both now go through `recordFilesPasses` in the runner                                                                                                                        |

**Tests.** The pass sequence had accepted R2-1, since `resume` kept the operator's stop as the last word. It now tracks which dispatch's files are due, and fails if a request's end covers files never sent. Two orders that chance seldom reaches are openings. Its fake run now moves its revision when a request changes, as the migration's trigger does. Undoing the stop's part of `endUnsent`, or the dispatch `finishRound` gives, fails it. A stop as the last file is sent has a test of its own.

**Trying to break the fixes:**

| Tried                                                                         | Result                                                                                                              |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Stop** twice, with a step resumed between                                   | The second covers the resumed step as well                                                                          |
| A step resumed, then **Stop**, as the last file is sent                       | The request ends as `stopped`, and the resumed step's files aren't sent                                             |
| The same with a cancellation, then **Try again**                              | What was sent covers only its own dispatch                                                                          |
| A runner killed while sending, after a stop was taken back and a step resumed | The request keeps the later dispatch, so all its files wait for **Try again**, as after any killed runner. Accepted |
| A dispatch passes the check just as the database fails for files              | One early look, then the wait starts again                                                                          |
| A record the writer may not view, whose file may be in InvenTree              | The record's 403 stops the pass: no list is asked for, and nothing is sent                                          |

**From BI-085's owner.** Neither needs a change here.

- **InvenTree 1.7.8 answers an empty list for a record type the writer may not view,** with 200. The record's own read answers 403. A file's record is read first, so an empty list follows only a 200. Their recordings have the list for a Part and the 403 for a stock item. The other models are read from neither, so task 8 checks one of each.
- **The `stock_note` step** comes once for each stock line with notes, after its tags and before its photos. Its target is the stock item. The operator gave its content, and the app its title, always "Import notes".

### Confirmation of round 2's fixes for provenance files (2026-12-27)

On `fcb44c9bb`. Nothing blocking, and four of the five findings are fixed. Level 13 waits for released claims to merge. One new nitpick, Introduced: D7's row for `stop_requested` left out a request whose runner was killed, which ends as `interrupted`. Added. Task 8 now names the check of empty lists on 1.7.

**Impact check.** Documents only. No code reads them.

### Test speed of the provenance files' unit tests (2026-12-27)

Five of this change's unit files were over their speed budget (Introduced). With coverage on, as CI measures, each took more than twice as long as without it.

**Where the time went.** Most of it was applying the round: about 130 ms for two stock lines and 550 ms for every record, repeated by each test, against 15 ms to send the files. The first check of each contract costs another 350 to 500 ms, once in each file. Imports aren't counted.

| File                                                | Before | After | What changed                                                                                                  |
| --------------------------------------------------- | ------ | ----- | ------------------------------------------------------------------------------------------------------------- |
| `record-files-pass.service.sequence.test.ts`        | 15.1 s | 1.4 s | 8 seeds of 3 passes in a pull request, and 80 in Deep, whose later seeds make 6; fewer reads of the whole run |
| `record-files-apply.service.test.ts`                | 9.1 s  | 1.0 s | Each round applied once; one record of each kind, where every record was made; later tries in their own file  |
| `record-files-apply.service.retries.test.ts`, split |        | 0.8 s | The cases of a later try                                                                                      |
| `record-files-pass.service.test.ts`                 | 5.9 s  | 1.6 s | Each round applied once                                                                                       |
| `record-basis.test.ts`                              | 4.6 s  | 1.6 s | Fewer, longer lines reach the table's limit, and short sources where their length isn't what is tested        |
| `record-files.service.test.ts`                      | 2.4 s  | 1.2 s | Each round applied once                                                                                       |

These are the best of several runs on one machine, with coverage. CI took 1.6 to 2.5 times as long before the change.

- **`appliedFilesRun` applies each round once in a test file** and gives every test copies of the rows, records and files it left. New rows are numbered after those copied.
- **It refuses a round that didn't settle.** That found a fault in `runs.service.test.ts` (Introduced): it installed no clock, so its round was half applied and the test didn't notice. It installs one now.
- **The basis size test is stricter:** it names the three sources kept, where it accepted any number under eight.

**Faults put back, at a pull request's eight seeds.** Each was made in the code alone, and the sequence test run on it:

| Fault                                                             | Caught                                                                              |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A stop also ends the files of a step resumed since                | Seed 5                                                                              |
| What was sent covers a later dispatch                             | Seed 6                                                                              |
| A stop always covers the first dispatch                           | Seed 4; it took 29 seeds before                                                     |
| The reason files wait isn't kept                                  | Seed 1                                                                              |
| **Try again** leaves the stop, or leaves the request the runner's | Seed 1, each                                                                        |
| A stop as the last file is sent is ignored                        | Not by this test, as before; by its own case in `record-files-pass.service.test.ts` |

**Impact check.** Tests and their support only, and one count in the test kit's table.

| Searched                                       | Matches                                                   | Applies                                         |
| ---------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------- |
| `recordFilesRound(`, its old `instead`         | Six test files; four gave the first stock create's answer | All four now give `firstStock`                  |
| `recordFilesRun(`                              | Three test files                                          | The two quick ones still apply their own rounds |
| `fakeExecutor`, `effectsRun`, `newRecordsPlan` | 97 unit files, through every support module               | All run: a run given no rows is made as before  |
| `CI_COUNTS`                                    | The test kit's table and its test                         | Both have the new harness                       |

| Tried                                                           | Result                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A test changes a row, record or file of a copied round          | Rows and records are copied for each test, and a file is replaced whole, so the next is unchanged |
| A lost create, copied, whose recovery then makes the other line | The loss isn't repeated: only the round applied first was given it                                |
| 550 lines, then 800, in the size test                           | It fails at each: too few to leave out who gave each value, and too many even then                |
| Two passes for each seed                                        | "Cancelled" isn't reached, and the test says so. Three reach every outcome                        |

### Merge of released claims (2026-12-27)

`main` at `d5e044296`, which lets a later round prepare again what a settled round never made.

| Conflict                                         | Resolved                                                                                                                   |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Migration number                                 | This change's file moves up by one and holds the only mention of its number. It shares no table or constraint with main's  |
| Read levels, both lists and their test           | 13 is main's and 14 this change's. This settles R2-5. Main's two tests that took 13 as the latest level now compare values |
| `records/reader.service.ts`                      | Main's rounds of each lot are read inside `recordsIn`, so the basis still reads the same Records as the page               |
| `review/approve-preparation.service.ts`          | The plan names its basis, and its record bindings take main's one claims reader                                            |
| `tests/fixtures/inventree-1.5.0-uploads.ts`      | Main's `_copy001` and its test. Ours is gone. It fits both name checks, which take `_` and seven letters or digits         |
| `tests/support/fake-executor.ts`                 | Main's identity keys, which now hold the run, and this change's tables                                                     |
| `tests/support/manual-dispatch.ts`               | Main's `startRun`, called by this change's `startedDispatch` with what it approves                                         |
| `profile.ts`, `gaps.txt`, `ARCHITECTURE.md`      | Both. Five entries of `gaps.txt` go, since one side or the other gave each file its test                                   |
| `tasks.md`, `changes-commit/spec.md`, `notes.md` | Both. Main's rows for tasks 15 and 16, and its notes first                                                                 |

**One fault only the two together have (Introduced), fixed.** A category, template, link or location takes no attachment, so the files of the records that use it name it. Each file named only what its own round made. A round can now make a category, fail to make the Part, and leave the lot to the next round. That round's Part didn't name the category, and the first round had no file to name it in, so it was told of nowhere. The Part's file now names it with the run that made it (`createdEarlierFor`). The new case in `record-files-pass.service.released.integration.test.ts` failed before the fix.

What was tried, each on PostgreSQL unless it says it was read:

| Tried                                                                                  | Result                                                                                                                                                      |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stock refused in round 1, whose changed Part was made, and made in round 2             | The Part's file is round 1's and the stock's is round 2's. Each is sent once                                                                                |
| The same, with round 1's files sent only after round 2                                 | The same files                                                                                                                                              |
| A new Part made in round 1, whose stock is round 2's                                   | Round 2 sends no file to the Part, its manufacturer part or its maker, which it doesn't write to                                                            |
| A round that made nothing                                                              | It ends as done with no files, before and after the next round                                                                                              |
| Every kind of step lost and said not made, then all but the stock made, then the stock | A temporary probe over main's batches of every kind. Rounds sent 0, 4 and 1 files for an existing Part and 0, 5 and 1 for a new one, with every giver known |
| Stock an earlier round may have made (`earlier_stock_found`)                           | No file for that item, from either round. The step is `stopped`, and a stock item without a create has no file to say so in                                 |
| A Part or datasheet kept as found                                                      | Read. Its claim stays, so no later round has the step, and the file says `kept_as_found`, or isn't due                                                      |
| `record_files` of round 1 once its lots are round 2's                                  | Unchanged, since it is worked out from the run's own plan, journal and requests                                                                             |
| The health check, with round 1's file witnesses when round 2 applies                   | Accepted. Main adds reads but no witness and no table of intents, so the counts still match                                                                 |
| Main's look for an earlier round's stock or upload, on a record with a provenance file | Read. The stock look compares the item's own fields, and the upload look compares its own file name                                                         |
| The rounds Records now shows, in the basis                                             | No value's giver is read from them                                                                                                                          |

| Searched                                                 | Matches                                                    | Applies                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| `createdFor`, `created_with`                             | The document and the tests of both                         | The document now lists both kinds                                    |
| `prior` in the plan's bindings                           | Parts, locations, companies, catalogue drafts and uploads  | Locations and three kinds of draft. The rest have files of their own |
| `recordsIn`, `knownRecordBindings`, `startedDispatch`    | Records and the basis; prepare and approve; ten tests      | Each passes what main's change needs                                 |
| The migration's number                                   | Design, tasks, these notes, `ARCHITECTURE.md`, `schema.ts` | Taken out of each                                                    |
| `storedFileName`, our name for the fake's repeated names | The fake and its README                                    | The README names main's `storedFilename`                             |

**One more fault put back.** A request that a dead runner left `sending` must not cover a dispatch that ended since. The pass sequence doesn't catch that at 8 seeds or at 300, and no other test did, so it has a case of its own in `record-files-pass.service.test.ts` now. The other faults are caught at the same seeds as before the merge.

### Coordinator's pass on the merge of released claims (2026-12-27)

Read on `28382ea88`: each resolved conflict against both parents, the `created_with` fix and the shared test rounds.

| Tried                                                                    | Result                                                                                                      |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| A draft this round makes under a parent an earlier round made            | The parent is named, with the earlier run                                                                   |
| An earlier round's company, manufacturer part or supplier part           | Left out of `created_with`. Each takes files of its own                                                     |
| A Part an earlier round made, whose stock this round makes               | The stock's file names only its location. The Part's own file is the earlier round's                        |
| One test changing rows that another starts from                          | Each run starts from copies of the rows and records, and bytes are never changed in place                   |
| The PostgreSQL files not repeated after the fix, with the rest like them | All nine files on released claims and the fake's own file pass, 99 tests. So do 226 unit tests and the lint |

**Reviewer's look at the merge**, on `167c3ce19`: nothing blocking. One nitpick, Introduced and fixed: D7 said `created_with` comes from the journal only, though an earlier round's record comes from the plan. It read each way two rounds can share a lot, a Part or a draft and found no untrue file, no second file for the same facts and no round held up by another's files.

**CI on `167c3ce19`:** every required job passes, functional tests included. Test speed names one file, `record-basis.test.ts`, at 3.01 s against 2.78 s. Its own work takes about 0.3 s. The rest is building the contract check its fixtures use, once for the file, so it stays as it is.

### Merge of stock notes and InvenTree 1.7.8 (2026-12-27)

BI-085's #1495 at `b9478198b`, which saves a lot's notes by a `stock_note` step of its own and moves `/5` to InvenTree 1.7.8.

| Conflict                                              | Resolved                                                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Migration number                                      | This change’s file is `0106_record_files.sql`, after the numbers #1469 and the notes take. It shares no table or constraint with the notes’ one, which lists the kinds of step |
| `src/execution/ARCHITECTURE.md`, fixtures `README.md` | Both. A taken file name keeps this change's text, since the fake now answers it, and a note InvenTree would change joins the refused ones                                      |
| `tasks.md`                                            | This change's prerequisites, without the Markdown that notes no longer hold                                                                                                    |
| `contracts/generated/openapi.json`                    | Merged without a conflict, but not as the generator writes it. Generated again                                                                                                 |

**`stock_note` in the files.** Three tables typed by kind of step didn't compile until it had a place.

| Asked                  | Answer                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Which file tells of it | The stock item's, as for tags and photos                                                                                                                                                                                 |
| What it sent           | `title`, and `text` as the lot had it, from the line's `details.notes`. The step holds only the HTML's digest                                                                                                            |
| Who gave the text      | The operator. Records always says so (`push('notes', …, OPERATOR)`), also when the operator confirmed notes an agent proposed, so no `agrees_with` is listed. A note that only marks the count approximate is theirs too |
| Who gave the title     | The app                                                                                                                                                                                                                  |
| What the create says   | No notes. `STOCK_DETAIL_FIELDS`, which the file's values are read from, lost `notes` in #1495, so the merge alone made this true. A test now holds it                                                                    |

**What the files rely on in InvenTree 1.7.8.** The recordings are #1495's. No server was started for this.

| Relied on                                                     | On 1.7.8                                                                                                                                                                    |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The five models' names                                        | Recorded: an upload to each answers 201 with the same `model_type`                                                                                                          |
| A list filtered by model and ID                               | Recorded for a Part, a manufacturer part and a stock item. For a company, only a count, and for a supplier part, nothing                                                    |
| The list ordered by `-upload_date`                            | **Not recorded.** The API schema offers it                                                                                                                                  |
| Finding a file by name                                        | Nothing asks InvenTree to search. The app compares the end of each listed `attachment` path, which every recorded row has                                                   |
| An empty list where the writer may not view the record        | Recorded for a Part's list. The record's own 403 is recorded for a stock item. **Not recorded** for the other models. An empty list is only read after the record's own 200 |
| `_` and seven characters on a taken name                      | Recorded for a stock item, which had only been read in 1.5.0's source. `file-wire.test.ts` now uses the recorded name                                                       |
| A path of at most 100 characters, and how a longer one is cut | **Not confirmed.** Read in Django 5.2.16, which 1.5.0 pins. This change's names fit without being cut                                                                       |
| `Attachment.comment` of 250 characters                        | The API schema says 250. The refusal of a longer one is **not recorded**                                                                                                    |
| A comment that reads as HTML is refused                       | **Not confirmed** on 1.7.8. The app leaves the characters out, so it sends none                                                                                             |
| A download gives back the bytes sent                          | Recorded through the media proxy for a PNG. **Not recorded** for a JSON file                                                                                                |
| A stored file that is gone answers 404                        | Recorded                                                                                                                                                                    |
| A 400 can follow a kept file                                  | Read in 1.7.8's source by BI-085                                                                                                                                            |
| A deleted record's 404 names its model                        | Recorded for a Part, a stock item and an attachment, and for a company that never was. **Not recorded** for a manufacturer part or a supplier part                          |

Task 8 checks the ones a wrong answer would matter for. A wrong one can leave a file as not known or send it twice. It can't change a round.

What was tried on PostgreSQL, unless it says it was read:

| Tried                                                            | Result                                                                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A note refused                                                   | The item's file says `refused` with the field, beside the create as `written`. The lot can't be prepared again, so no other round tells of it |
| A note whose reply was lost                                      | No file for the round until the operator answers                                                                                              |
| That note found, kept after someone rewrote it, or said not made | `written` with `named_by: operator`, `kept_as_found` with the note's ID, or `not_made` as the operator said                                   |
| Stock refused, so its note goes in the next round                | Round 1 has only its Part's file, and round 2's stock file has the note                                                                       |
| A run that died before its note, resumed later                   | The first file says `not_sent`. A second follows it and says `written`                                                                        |
| The item deleted just before its note                            | No file, since the item is gone                                                                                                               |
| A lost or refused note among the seeded events of two rounds     | Each file agrees with the notes InvenTree holds. The generator gives each seed its own note fault                                             |
| A note over 2,000 characters                                     | Cut in the file, which says so under `cut`                                                                                                    |
| A note deleted before it was checked, while its item stays       | `stopped` as `own_record_missing`, which may have been sent. The item still gets its file                                                     |

No fault that only the two together have was found. One new case failed on its first run, since it expected the note's text before its title. The file lists values in the order they are sent.

| Searched                                             | Matches                                                                                         | Applies                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `stock_tags` outside `execution/effects`             | Targets, sent values, givers, the preview, the preparation tree, transport and Capture's fields | The first three. #1495 did the rest        |
| `notes` in `record-files` and `review/record-basis*` | The givers, their tests, the document's test and its fixed first note                           | Each but the fixed note, which still holds |
| `1.5.0` and source lines cited in the same files     | The comment's length, the suffix, the list's order                                              | Each now names what 1.7.8 says             |

**Impact check.** The new entries are read by `recordFileTargets`, `lotsOfStep`, `sentValues` and `recordBasis`. The first decides which steps are in the outcomes digest, so a note settled later makes its item due another file. No stored state, order or table changes here. Plans `/1` to `/4` hold no note.

### Merge of notices about overrides, and the notes' squash (2026-12-27)

`main` at `c9106c626` (#1469, BI-072) merged with no conflict. `a8468eb7d`, #1495 as squashed, is then joined with `-s ours`. Its tree is what merging `c9106c626` and `b9478198b` gives, and this branch's patch over it is the patch it had over `b9478198b`, so nothing of it is missing.

**Who gives an overridden value.** #1469 changes when a session is told, not who Records credits. It touches neither Records nor what the basis reads. Preparing and approving now send the notices first, in the same transaction, and those write only to a session's inbox. `record-basis.service.integration.test.ts` publishes a lead's facts, has the operator edit them, sends the notices and reads the basis:

| Value                                       | Credited to                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| The agent's, not touched                    | The agent, with its proposal                                                                          |
| Replaced by the operator                    | The operator, with no proposal named as agreeing                                                      |
| Entered by the operator as the agent had it | The operator, with the proposal under `agrees_with`                                                   |
| Quantity left unselected                    | Tried by hand: `not_recorded`. Such a lot can't be prepared (`quantity_required`), so no file says it |

A second spelling of one part number or company is no override to #1469. The basis still credits it to the operator, who wrote what was sent.

**Read levels.** #1469 lists a value under level 4 and adds no level, so 14 stays this change's.

**Migration numbers.** For one commit this branch held two migrations numbered `0103`, which `migration-files.policy.test.ts` refused. `main` at `cc570dc5a` renames the notes' one to `0105_stock_notes.sql`, and merging it settles that. This change's stays `0106_record_files.sql`. The other change that merge brings, BI-087's plan, is documents only.

**Impact check.** Files both sides change: the contracts index, the read levels and their test, `approve-preparation.service.ts`, the table owners, the test profile and the obligations. The checks for types, ownership and obligations pass on them. In `approve-preparation.service.ts` the notices come before the basis and the evidence check, and take job locks, which nothing of this change takes. The runner's pass for files calls none of it.

### Coordinator's pass on the merges (2026-12-27)

On `fce3fb582`, before its review:

- **The change itself.** Five product files differ from the reviewed head besides what `main` brings: the note's target, its sent values, its givers, and two comments that now cite 1.7.8.
- **Kinds.** Every product file that names `stock_tags` and not `stock_note` was listed. All but one page fixture are in `execution/effects`, where tags are the exception to a rule a note follows, such as a reply that confirms the write.
- **An approximate lot with no note of its own.** Preparation writes the approximate sentence into `details.notes`, which is what the file shows. Records credits it to the approximate mark, so it isn't shown as text the operator typed.
- **A plan with a note step and no text.** `sentValues` throws. The step is only planned from that text, so no plan the server makes reaches it.
- **`main`.** It holds all of `cc570dc5a`, and no two new migrations share a number. That is checked again just before merging, as CI doesn't rerun when `main` moves.

Nothing was found to change.

### Main merged into the pages: provenance files (2026-12-27)

Main at `f08296051`, which brings [#1496](https://github.com/MitchReyno/InvenTree-Importer/pull/1496). Only this file conflicted: each side had added sections at its end. Both are kept, this branch's first.

**Read level.** This branch added two things to reads that main's level 14 refuses, both Introduced and found by comparing the generated contract with main's:

- `deleted_need` on a run's step.
- `target_deleted` inside `ruled_out_by`, on a lot's last round and a planned change. The name is older elsewhere, so the level goes by the field that holds it, and `ruled_out_by` is left out whole. The step's own `target_deleted` stays, which is what main says of it.

Both are level 15 now. No other field or value differs from main's contract, and the promises are words in the bundle, not in a read. No write changed, so the client level stays.

**What needs somebody.** `needsSomebody` reads a round's lines, steps and uploads, and the files are none of these. Its parameter type doesn't have `record_files`, so it can't come to read them by accident. The header and attention ask it. A PostgreSQL test takes one round through files queued, stopping, stopped, sending and done, and finds it in neither. The runner now ends a settled round's dispatch as `finished` where it was `interrupted`. The rule treats both alike.

A file refused, stopped or never sent shows nowhere until task 17, whose pages show it in Added. It still won't count as needing anybody, by 17.1.

**Lots of a step.** Main's `lotsOfStep` names the lots in a file and this branch's `linesNeeding` those that can bring a step back. They work it out in different ways, for different sets of kinds. A test now holds them to the same answer for every step with a file.

**A record kept as found** gets no file from its round, so "This round writes nothing more to it" stays true.

**Pass over the merge.** Tried: each new field against a build at level 14; a deleted record as a reason of its own and through another step; a round's files in each state against the header and attention; a kept record's file; each kind's lots by both rules. The read levels were the only fault found.

### What a record kept as found stops (2026-12-27)

Found in the browser, Introduced. For a filled value kept as found, Added said only that its round writes nothing more to it. The next round stops while InvenTree has the value, as Records says.

The same holds for every kind for an existing Part that stops there: a changed value, a company part and a datasheet. An image stops nothing.

Added says it only while a lot of the round can be prepared, by the same facts as the other ways on. It doesn't read InvenTree. The words this section first chose took the record to be there still, which the [fourth review](#fourth-review-of-the-pages-on-7a0865277-2026-12-28) corrected.

**Tests on PostgreSQL.** The next round stops on a kept company part and on another value kept for a changed one, and goes on once each is cleared, or the value confirmed over. The filled value and the datasheet had theirs. The fixture of a round for an existing Part now has its lot claimed when the stock was added, as the server does.

### Coordinator's pass before the pages' fourth review (2026-12-28)

On `f46451a38`. The merges were compared with what git makes of them alone, so only the choices made by hand were read:

- **The faster `deletedNeed`.** One pass over the steps gives the earliest deleted create in the chain, as the search from each create did. It relies on a step coming after the ones it needs, which `followedSteps` keeps. A location is not among the steps of a plan that follows only locations, and still answers.
- **A refused note.** Its stock was made, so its lot isn't open, and Added says to add it in InvenTree. A note whose stock was refused says that preparing again sends it too.
- **A note refused without a field** doesn't say InvenTree may have the same record, as two items can have the same note.
- **Kept as found.** The advice needs a lot that can still be prepared, so a lot that was added, excluded or retired shows none, and neither does an archived batch.
- **Read level 15.** A page at level 14 loses the whole `ruled_out_by` when it holds a deleted record. It then gives the general reason, which is still true.
- **Files in `needsSomebody`.** A file isn't an operation, effect or attachment of the run, so its state is never counted there.

Nothing was found to change.

### Fourth review of the pages, on `7a0865277` (2026-12-28)

Nothing blocking. Four small faults, all Introduced, fixed in one commit.

1. **Kept, and InvenTree still as it was.** A PATCH that never landed reads as `differs`, so it can be kept. InvenTree then has the value the change replaces, and the next round sends the change again. Added said to confirm it again or clear it, which would lose it. A fill over an empty value was the same.
   - **Company parts too.** What is kept only has to be on the same Part. One from another company stops nothing, so the chosen one is sent, and one with the same number leaves nothing to send.
   - **Not a datasheet.** Preparing reads the kept upload, and stops while it isn't there as it was sent (`known_attachment_changed`).
   - **Fix:** Added says "Preparing checks InvenTree again.", with the link to Records, for values and company parts. A datasheet keeps its words.
2. **A supplier part told to "clear this"** when its manufacturer part lost its company. It now says "clear its manufacturer part", in Added and Records. A manufacturer datasheet that waits for one says the same.
3. **The promise table** above, corrected against the pages and the cases. A company part kept moved from `cleared` to `cleared_first`, whose words Records gives it.
4. **A check read as a send.** A run gives its dispatch's state, not what it was asked for, so the page can't tell. A step being sent, and a stock line without an ID, say both. While another step is being checked, a step with no result says so too, though nothing reads it.

**Every use of `beforeAgain` and `afterDeletion`.**

| Used by                            | Shown on                                      | "It" or "this"                                                                                                                                                                     | Whether the page knows the state                                                         |
| ---------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `wayOn`, for the step itself       | The step's own row or line in Added           | The step's own value, choice or record                                                                                                                                             | What its round found. InvenTree may have changed since (below)                           |
| `wayOn`, for a datasheet beside it | The whole document's row                      | The pages' words. "This" is true of both files, and the PDF is named                                                                                                               | The same                                                                                 |
| `wayOn`, through `onceNeeded`      | The row of a step that needs another          | The needed record is named, and the link goes to it. "Choose another" is for what that record lost. "Set this again" is the row's own step, which another Part needs set again too | Yes, from the round                                                                      |
| `lotAdvice`                        | The lot's page, and its stock item in Records | What the sentence before it named: "its Part wasn’t made: InvenTree refused its name. Correct it"                                                                                  | Yes, from the round. Only new records and the stock item can stop a lot                  |
| `notAddedReason`                   | Ready to add, and Added                       | "That item", named just before                                                                                                                                                     | The item may have changed since, and the words ask for it to be looked at                |
| `nextFor`, for the item itself     | The value's or company part's row in Records  | That row's own                                                                                                                                                                     | Values and company parts are read there. A datasheet isn't, so its words are conditional |
| `nextFor`, through `onceNeeded`    | The same                                      | The needed record, named since this fix                                                                                                                                            | Yes, from the round                                                                      |
| `afterKeeping`                     | A kept datasheet's row in Added               | The PDF, named                                                                                                                                                                     | Yes. Nothing kept is there as it was sent                                                |

**Two more, found while listing them and fixed by the coordinator.** Both Introduced:

- A datasheet its round found on the Part said to clear the PDF, though someone may have taken that datasheet out since and neither page reads it. Clearing would then leave the Part without one. It now says to clear the PDF if the datasheet is still there. Records reads values and company parts, so its words for those are right.
- Records said of a kept datasheet to clear the PDF "or choose another". Another PDF still stops where the kept one has a datasheet's comment, so it now says only to clear it, as Added does.

**Searches.** `beforeAgain`, `afterDeletion`, `onceNeeded`, `afterKeeping` and `PROMISES.` over the browser's code. "this now" and "being added" over the repository: the two sentences, their tests and D12.

**Pass before the commit.** Tried: a kept record of each kind against what InvenTree can have by then, on PostgreSQL for the value as it was, an empty value, another value and another company; every kind as the record another step needs, for "clear this"; a supplier part whose manufacturer part is cleared, through to a complete round; a refused value sent again as it is and as another; and a running apply and a running check over the whole page.

### Building the provenance files' pages (2026-12-28)

Task 17, on `7a0865277`. The frontend guide is updated (17.3); the demo is recorded separately.

**Where it is.** `provenance-files.ts` works out the line, what can be asked and the list. `ProvenanceFiles.tsx` shows them in a round, and `PlannedProvenanceFiles.tsx` in Ready to add. The reasons for a wait moved from `RoundOutcome.tsx` to `runner-waits.ts`, so files and rounds share one table.

**Promises.** Seven keys in a new list, `PROVENANCE_PROMISES`, each with a PostgreSQL case in `record-files-pass.service.promised.integration.test.ts`. Two are about the runner's check, which a round's words now use as well. The policy test looks for sentences like them.

**Choices.**

| State                                                            | What the page does, and why                                                                                                                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| No file is due (`total` is 0), or the plan has none              | No line. A round cancelled before it wrote anything is one of these                                                                              |
| The round is queued, running or needs checking, and has files    | "2 … attached so far.", with no total and no promise: more may be due, and whether they go depends on how it ends. No line when none is attached |
| Queued behind another round                                      | "queued for the supervised runner", as a round says. The page can't tell which round is ahead, since it may be another batch's                   |
| Stopping                                                         | No button. The server takes a stop back, but doesn't offer it (`can_attach`)                                                                     |
| A file not sent, while more are                                  | Left out of the list, since the count says it                                                                                                    |
| A deleted record                                                 | Counted as not attached and listed, with nothing to press when it is the only one                                                                |
| An archived batch                                                | As any other. The server takes both commands, and a round's other buttons stay too                                                               |
| Someone whose access InvenTree doesn't confirm, or no deployment | The refusal in the page's own words, as for other commands. No button is hidden, since the read doesn't say who may write                        |

**Stop while files are sent.** Each attached file moves the run's revision, so a Stop pressed just then is refused with 412. The page reads the round and asks once more. Stopping means the same however many are attached, so nothing the operator saw is overridden.

**What the read doesn't say.** Neither is added here:

- The records of the attached files. D7 had the list link to them. The round's own rows link its Parts and stock items, and D7 is changed.
- Why an attempt ended when a file was never sent. With InvenTree down, every file reads "Not sent before the last attempt ended", and the page can't give the cause. The status of a failed reply is kept, in `executor_record_file_result`.

**Own pass.** Each state was rendered as a whole round and read as text. Tried, and what came of it:

- **"each record it writes to"** isn't true beside a new category or location. The line now says "that can have one".
- **Unavailable with Try again** said that the app's setup doesn't let files be sent, beside a button to send them. It is in the past tense when the button is there.
- **"The rest"** with none attached. The line says "them".
- **"Who gave each value: you or an agent."** The app gives some, such as a barcode, and some aren't recorded. Both are said.
- **"lot notes aren't in it"** could be read as stock notes, which are. The first text said so, and was still false: see the first review.
- **A stopped round** sends its files after any later work on it, such as a check. The list says so, except for a cancelled round.
- **In a browser,** at 1440 and 390 pixels, light and dark, with the lists shut and open. The fixture page `changes-existing-part` now has a round with its files attached, refused, stopped, being sent and held by the runner's check.
- **The strip, state, filter and activity** are compared with and without files in four states. `needsSomebody` was already tested against them on PostgreSQL.
- **Every reader of `ManualClient` and of the moved words** was found by search: five fakes gained the two commands, and `Added.tsx` takes `waitingFor` from the new module.

**Impact check.** No server code, contract schema or read level changes: `contracts` gains words for tests only. `pressFiles` moved to the test support, and `setArchived` takes any fixture with `http`.

### Coordinator's pass on the provenance files' pages (2026-12-28)

On the merge of `e452b4bb6` with `9078180c8`, before the first review. Read whole: the two new modules, both components, the commands and the words.

- **Each state and end of the files** was followed through `filesLine`, `filesOffered` and `filesUnattached`: files with none due, every one attached, only a deleted record left, and each `ended` with and without Try again. No state gives a button without files to send, or two lines that disagree.
- **A second Stop.** The page asks again only after a refused revision, of the round as it then is. If the files have ended by then, the server answers 200 with nothing changed, and the page shows the round as it is.
- **A round's own state** isn't read from its files anywhere: not in the summary, the filter, the strip or the header.
- **The merge** conflicted in these notes only, and both sections are kept. The files' words name no step, so the fourth review's changes to a step's words don't reach them.

Nothing was found to change.

### First review of the provenance files' pages (2026-12-28)

On `288b12a3f`. Every finding is fixed in one commit.

| Finding                                                                                                     | Origin                  | What changed                                                                                                     |
| ----------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Important: the text said lot notes and transcriptions are left out, and confirmed stock notes hold both     | Introduced              | The page, D7 and "Before approval" say where they can be                                                         |
| Minor: the text left out the batch's and lots' names, and a value a change replaced                         | Introduced              | Both are said. Each field of a file has a fact, and tests join the field, the fact and the page's words          |
| Minor: a cancelled round read as queued until the runner came to it, behind another round or a failed check | Pre-existing from #1496 | With no request since the latest dispatch, the read says `cancelled`, and **Try again** is there at once         |
| Minor: a request left by a deployment the app no longer uses read as queued or stopping for good            | Pre-existing from #1496 | The read says `unavailable` before it looks at the request, with neither button and no reason to wait            |
| Nitpick: no case for **Try again** after `unavailable`                                                      | Introduced              | Added to `provenance_again`                                                                                      |
| Nitpick: two wrong statements in these notes                                                                | Introduced              | Corrected above: a late **Stop** answers 200, and `executor_record_file_result` has the status of a failed reply |
| Nitpick: "0 of 2 … attached so far" for a round still at work, whose total can grow                         | Introduced              | No line until one is attached, and then no total                                                                 |

**How something left out can still reach a file.** From `document.ts`, `sent-values.ts`, `record-basis.ts` and what proposes each value:

| Said to be left out     | Where it can be                                                                                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lot and batch notes     | The stock item's notes: `notesCandidate` puts both in the proposed text, which **Confirm all** takes                                                                                                  |
| Transcribed markings    | The same text (`renderStockNotes`). A part number, date code, tag or lot name can also be one                                                                                                         |
| Evidence notes          | Not in the proposed notes. An agent reads them, so its description, note or other text can repeat one                                                                                                 |
| Messages and answers    | Never as such: a source of kind `note` or `answer` has only its ID. A value can repeat what was said                                                                                                  |
| The operator's own text | Every typed value that is sent, and the names of the batch, its lots, and each photo and document                                                                                                     |
| Photos and documents    | Never their bytes. Their name, size, type, sha256 and, for one the app fetched, its web address without user, fragment or a query that may hold a credential. A web page's address and title likewise |
| Reasons an agent gave   | Never: the basis takes its confidence and sources only                                                                                                                                                |

**What a file holds, field by field.** `FIELD_FACTS` has the path of each. In short:

| Field                                                                                                                            | Fact            | The page's words                                                                |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------- |
| `format`, `note`, `claims_policy`, `record`                                                                                      | `record`        | "a JSON file that says what the round did to the record"                        |
| `changes`: kind, outcome, ID, refused fields, reason, who said so, when sent                                                     | `steps`         | "each step and how it ended"                                                    |
| `changes.values`, with the names of the records and photos a value names; `cut`                                                  | `values`        | "each value sent, stock notes included"                                         |
| `changes.replaced`                                                                                                               | `replaced`      | "any value that one replaced"                                                   |
| `values`: field, giver, stage, confidence, estimate, agreeing proposals; `values_left_out`                                       | `givers`        | "who gave each value (you, an agent or the app)", "how sure an agent was of it" |
| `values.sources`, `sources_left_out`                                                                                             | `sources`       | "its sources"                                                                   |
| `files`: name, sha256, size, type, where and when the app fetched it                                                             | `files`         | "the names and web addresses of the photos and documents behind it"             |
| `import.batch_name`, `lots.name`                                                                                                 | `batch`, `lots` | "the names of the batch and of the record’s lots"                               |
| `import.round`, `approved_at`, `values_read_at`                                                                                  | `round`         | "the round’s number and times"                                                  |
| `created_with`, `related`, `related_note`                                                                                        | `related`       | "the other records made or changed for those lots"                              |
| The IDs of the batch, run, approval, lots, steps, proposals and notes; the digests of the plan and of an earlier file it follows | `ids`           | "the app’s IDs for these"                                                       |

**Can a new deployment leave a request behind?** Not by provisioning one:

- **Designating a server** refuses a target that has any deployment (`requireDesignatable`), under the target's lock, and running it again only finishes the same one. Only a designated deployment or a test's own takes `/5` plans.
- **`apply:activate-effects`** moves a target from the `/1` or `/2` deployment to `/3`. Neither has provenance files.
- **The local stack** stops with `local_writer_deployment_changed` if the deployment isn't the one it kept.

That leaves an `INTAKE_DEPLOYMENT_ID` set to another deployment by hand. Nothing refuses it at startup, so the read is fixed all the same. If that deployment's old runner is still running, it goes on sending, and the page counts what it attaches under "The app’s setup doesn’t let …".

**Searches.**

- **Readers of `record_files`** (`git grep record_files`, `recordFilesRead`): `runs.service.ts` makes it, and now passes whether the run was cancelled. `record-files.service.ts` takes its state: **Try again** makes the operator's request for a cancelled round the runner hasn't looked at, and is refused for another deployment; **Stop** changes nothing for either, as the page offers none. `read-level.ts` drops the field below its level. `RoundOutcome.tsx` and `provenance-files.ts` show `ended` as before, and needed no change for either. No attention, header, filter or activity code reads it.
- **What else waits for the runner to end an unsent request:** one asked to stop while still queued. It reads "Stopping." until the runner comes to it, so behind a round whose check fails there is no **Try again** for as long. The server would take one. A cancellation that finds a request open does the same. Not changed here, since it isn't among the findings: it is `Pre-existing` from #1496.
- **"notes" and "transcri" in the change's documents** (`git grep`): D7 and "Before approval" were the only other places that said they are left out.

**InvenTree's own routes.** In the 1.7.8 and 1.5.0 tags alike, `src/frontend/src/router.tsx` has `purchasing/manufacturer-part/:id/*`, `purchasing/supplier-part/:id/*` and `company/:id/*`, and `src/frontend/lib/enums/ModelInformation.tsx` gives the same three as `url_detail`. In 1.7.8 they are lines 203–210 and 93, 108 and 184. The links match.

**Own pass before the commit.** Tried:

- a cancelled round with an operator's request open, one ended, one from an earlier dispatch, and a dispatch still queued;
- **Stop**, then **Try again**, on a cancelled round before the runner's look, and the runner's look at the same request;
- another deployment with a request queued, held by the check, sending and stopping, and no deployment at all, which says nothing about the round's own;
- a cancelled round behind one the check holds, on PostgreSQL;
- a new top-level field, a new optional one and a new fact without words: each fails a test or the types.

**Impact check.** `recordFilesRead` has one caller. No contract, read level, table, request or runner code changes: the runner still ends its own request for a cancelled round as `cancelled`, so what is read and what is stored agree once it has. `contracts` gains one list for the types and tests.

### Second look at the provenance files' pages (2026-12-28)

On `3c8d077e8`. Every finding of the first review is closed, and nothing blocks. Three nitpicks, all `Introduced`:

- **Five fields had no fact.** A proposal the operator agrees with can rest on a web page or a note, and no fixture had one. The "every fact" test now has both, and the guide says that the test sees only the fields its fixtures have.
- **How sure an agent was** is in a file, and the page didn't say so. It does now.
- **With nothing attached, a round being worked on again** also hides the list of files tried and **Stop**. Left: nothing is sent meanwhile, and both come back when the round settles.

**Own pass.** Looked for other fields a fixture never has, by reading `document.ts`, `sent-values.ts` and `basis.ts` against `FIELD_FACTS`. There are none. The new words were read against `Given.confidence`, which only an agent's proposal has.

**In the running app,** on `288b12a3f` with the 1.7.8 fake and the real runner. All `Introduced`, and fixed:

- **A file on its way was listed as a failure.** While one is out, the server has it as `not_known`, so the page said "Tried and not attached · 1" during every normal sending. While files are being sent or stopped, the page now leaves `not_known` out: such a file is on its way, or is one from an earlier try that this sending looks for again. A reply lost in this sending ends it, and then the file is listed. Two cases are left. With an InvenTree that serves no media, each file is stored but can't be read back, and all are listed only at the end. A step resumed while a file is out reads as `waiting`, which lists that file until its reply comes.
- **"1 Part and 2 stock items."** stood first under "What a provenance file holds", and read as what one file holds. It is now "They are for …".
- **A deleted record** was still a link. It is only named now.

**The states nobody had seen,** on the same kit: files behind another round, a lost reply, a stop, a cancelled round, a round being worked on again and an archived batch. Each reads as it should. Three questions came of it:

- **"Who set each value"** could mislead: a proposal the operator confirms stays the agent's in the file. It now says who gave each value. "Came from" was tried, and says too much for a value the operator gave that an agent had proposed too.
- **A round worked on again** can go from every file attached to one fewer, as a newer file is due for a record it changed. The count is right, so it is left. The runner sends that file by itself, unless the round was cancelled. If sending has ended, the page lists it as "Not sent." with **Try again**.
- **An archived batch** offers **Try again**, which is meant, and `record-files.md` now says so.

**Impact check.** `filesUnattached`, `recordShown` and `plannedFiles` are used by the two components alone, and no state, button or line depends on the list. `PROVENANCE_FILE_FACTS` and `FIELD_FACTS` are read by the two tests alone.

## PR-H: provisioning, designation and local qualification (2026-12-28)

Nothing here has run against InvenTree. The local stack's wipe is BI-085's task 4, and the run is task 8.3.

### What was built

- `pnpm dev`'s mock starts on `owned-fake-effects/5` in a new namespace. An older one, `/4` included, fails with `invalid_dev_profile`.
- `pnpm apply:designate` provisions `inventree-effects/2`. A target on `/4` is refused with `designation_exists` and stays as it was.
- `part_category.add` is in `WRITE_ROLES`, and `MANIFEST_VERSION` is 2.
- `pnpm dev:qualify`, the qualification program.

No migration, cutover or backfill.

### Read levels: none added, pages are reloaded

Decided as the simpler safe choice. The reasons are in design.md, "Risks and open decisions". A test sends a round with every `/5` kind to every level and expects it whole.

### What a deployment on `/5` turns on

Each was checked on the mock through the app's own API and PostgreSQL (`mock-catalogue.integration.test.ts`), and the pages by component tests. None was looked at in a browser.

- Stock details: status, batch, packaging, tags, a price of zero and import notes.
- Drafts of a category, parameter template, category link and manufacturer, with offers of the ones InvenTree has.
- Images, a Part's datasheet and a manufacturer's datasheet.
- Provenance files, which end as `done`.
- A second round for an existing Part: a changed parameter, an added manufacturer part and supplier part.
- Records, which no longer says any of these can't be added.

A drafted parameter template stays blocked on a designated server (`template_needs_staff`), since its writer isn't staff. The mock makes it.

### Faults found and fixed

All Pre-existing in merged code that nothing could reach until this change, except the last:

1. The mock's reading role couldn't read the fake's `/5` views, so most lists and reads failed.
2. The mock had no supplier, template or company for `/5` to choose, so pickers were empty or refused.
3. A `/4` designation that had never been activated would have been finished by this build, as a mix of both. It is refused.
4. A local namespace designated on `/4` would have started writable with a configuration that didn't match it, and been given the writer token. It is refused first.
5. The runner's configuration named `/4` for every designated server.
6. Several texts said the new records aren't available yet, and one test-only switch hid them.
7. Introduced and fixed here: the program first made its own records with the numbers its rounds draft, so Match would have found them.

### Departures and surprises

- **No program to extend.** The plan says "extended", but BI-042's qualification was run by hand and no script was committed. This one is new.
- **Where it lives.** In `src/dev/qualification/`, not under `tests/`, since unit tests must sit beside their source.
- **No seed record was added.** The seed has one supplier and the second round needs two, so the program makes the other.
- **A long ID** can't be had on a new stack. A longer file name makes the stored path as long.
- **An unsupported version** can’t be set on InvenTree. The check stops the stack's proxy and answers in its place.

### Limits of the program

- The crash can miss. If every file was sent before the kill, it says the check wasn't made, and the run isn't a pass.
- It can't choose which request the crash cuts, so it doesn't prove the case of a file InvenTree saved whose reply was lost.
- Its rounds ran against the mock. The server checks, the version wait and the crash ran only against stand-ins written from InvenTree's 1.7.8 source, so a wrong reading there shows only on the real run.
- Not covered: a new location, a company's logo, a new Part's description, creating a template, and cutting or fetching a datasheet.

### Functional tests changed or added, for CI

None was run here. `tests/execution/designation.functional.test.ts` and `src/dev/setup.functional.test.ts` changed. `src/dev/qualification/apply-child.functional.test.ts` and `qualify-main.functional.test.ts` are new; what each does was run once by hand.

### Impact check and adversarial pass

**Readers.** Searches for `/4`'s capability names, `WRITE_ROLES`, `MANIFEST_VERSION`, the removed switch and the "not available" texts, over all packages, tooling and docs. What still names `/4` is what still supports it.

**Tried against the program:**

- An app that writes elsewhere, is read-only, is on `/4`, isn't running or is served from another machine: refused before any request to InvenTree.
- An address or redirect away from the stack: refused, with no request.
- The stand-in failing to start, or the check failing under it: the proxy is started again. Killing the program there leaves it stopped, so the command to start it is printed first.
- Another apply runner on the machine, or a stale process ID: only a child of this app's runner that is the apply program is killed. Its claim is released once it is reaped (`supervisor.ts`), so the runner goes on.
- An empty list for a reason other than permission: each kind is shown first with the permission.
- A failed section: the rest still run, and what needed it says it wasn't made. A token in an error never reaches the output.

### Coordinator's pass before the first review of PR-H (2026-12-28)

On `3676f5625`. Three faults in the program, all Introduced. The first two stopped it on every real stack, or on one set up for signing in.

1. **It refused every app.** It read `profile.capability` from the runner's file, where setup writes `profile.effectsCapability`. Its test wrote the same wrong name.
   - **Fix:** the program reads the file with the runner's own `readRunnerConfig`, and the test's file is a `ManualRunnerConfig`. The local writer's PostgreSQL test hands the program what `ensureLocalWriter` wrote, and fails with the old read.
2. **Sign-in mode.** With `INTAKE_ACCESS_MODE=inventree-login` its first request failed with `sign_in_required`. It now stops at bootstrap with `qualification_needs_development_key`, and the command sets the mode.
3. **An edit in between.** It read a revision and then sent, and Match's sweep or the media worker could edit first. A 412 `revision_conflict` has it read and send again, five times at most (`atRevision`), and nothing else does. Approvals and run commands are sent once.

**Every file and reply the program reads, against what writes it.**

| Read                                          | Written by                                                        | Found                                                                                                                             |
| --------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `retained/runner.json`                        | `ensureLocalWriter` (`src/dev/local-writer.ts`)                   | The wrong name above. A start made read-only again removes the file, which was called another server. It now says read-only       |
| `app.json`                                    | `saveDevState`, from setup                                        | The same. Read with the app's own `readDevState`, and the test's file is now a `LocalDevState`                                    |
| `running.json`                                | `publishRunning` (`tooling/dev.cjs`)                              | The same: `origin`, and `name` and `pid` of each child. `apply` is the runner itself, with no process between                     |
| `inventree-dev.json`                          | `ensureState` and init's tokens (`tooling/inventree-dev/lib.cjs`) | The same names. The tokens now come from `readLocalWriter`, as setup's do, since the test's weren't tokens a real stack has       |
| `/bootstrap`                                  | `bootstrap` and `signInBootstrap`, `BootstrapDto`                 | Its mode wasn't read: fault 2                                                                                                     |
| `/connection-status`                          | `connectionStatus` (`src/header/connection.ts`)                   | The same. The first read probes, so it isn't `unknown` on a new app. The test named a target the contract doesn't have            |
| Batches, observations, preparations, approval | Capture and Review routes                                         | The same, each through the real app in the round tests. Two reply types written by hand are now the contract's                    |
| `/runs/:id`                                   | `runs.service.ts`, `ManualRunDto`                                 | The same, `dispatch_waiting` and `record_files` included                                                                          |
| `/batches/:id/media` and its receipts         | Media routes, `MediaSnapshotDto`                                  | The same. What it sends was untyped, and is now `MediaEditDto`. No test sends it to the real media routes, which need the decoder |

The in-memory app now holds each request to the contract its route does, and refuses a revision that moved.

**Found while checking.** The documented second command looked for the mock's app unless its terminal had the first one's settings. It now always looks for the local stack's.

**Searches.** `capability` and `effectsCapability` over `src/dev`; `running.json` and `inventree-dev.json` over the repository; `revision_conflict` over the server, for each route that answers it; and every `app.get`, `app.send` and `app.upload` in the program. Each send that names a revision goes through `atRevision`, but approvals and run commands.

**Tried.** A 409 of the same code, a 412 of another, and an answer that isn't JSON: sent once. An edit under a preparation: the lots are reviewed again too, since the review was of the earlier revision. A batch that never holds still: stops after five. Each request has its own idempotency key, so one sent again isn't taken for the refused one.

### First review of PR-H (2026-12-28)

On `55d3883dc`: two Important, five Minor and four small findings. All Introduced but 11, which is Pre-existing: the guide's sentence was there before external servers could be designated. All fixed.

1. **Two batches of a run shared a SKU.** The template batch and the new Part's batch both drafted `S-<code>`. The first is never approved, so Match asked whether the second is the same Part, and the run could not pass. It is fault 7 again, so the rule is now that each number and name a run uses belongs to one batch or record. The PostgreSQL round test runs the template, new Part and existing Part rounds in `qualify`'s order with Match on. It stops at `match_question_open` with the old SKU.
2. **The mock took only `ohm`.** It now takes 21 units, all those in `backend/config/parameters.yaml`, and values in them. Each was put through 1.7.8's own `conversion.py` with the `pint` it pins (0.26.2), since only `ohm` is recorded.
3. **The mock's switch in `.env` won** over the local one the command sets. It is set to false too.
4. **A failed deletion of the account left its group, unsaid.** Each is tried, and a line names what may be left, a creation with no usable answer included.
5. **The last error line wasn't redacted.** It goes through the report, which also hides the two passwords as Basic sends them.
6. **An uncropped photo would have passed.** Each download is compared with the version chosen for that destination.
7. **"Newest first" was checked on one file.** Two are attached. 1.7.8 orders one day's files by ID, latest first (`InvenTreeOrderingFilter`).
8. **Pictures and PDFs repeated between runs.** Their bytes now come from the run's code.
9. **The proxy could stay stopped** if the stand-in failed to close. It now starts either way.
10. **`WRITE_ROLES` isn't tested by a run**, since the local writer may change every ruleset but `admin`. The README says so.
11. **The guide said writes to a real InvenTree aren't supported.** `pnpm dev` only reads an external server, which is what the refusal is about.

**What each batch and record uses.** `x` is the run's code. Match compares the MPN with its manufacturer, the type with its manufacturer, NSN, IPN, and the SKU whatever its supplier (`sameKey`, `local-reads.service.ts`). Letters' case and spaces don't count, but hyphens do. These lots have no type, NSN or IPN.

| In `qualify`'s order       | Names it makes             | MPN    | SKU    | Keys Match has | While later ones run              |
| -------------------------- | -------------------------- | ------ | ------ | -------------- | --------------------------------- |
| Second supplier            | `Qualification supplier x` |        |        | Not a lot      | Stays                             |
| Records the checks make    | `Qualification server x`   | `QS-x` | `SS-x` | Not a lot      | Company parts deleted, Part stays |
| Template batch             | `Qualification template x` | `QT-x` | `ST-x` | MPN and SKU    | **Open**, so it competes          |
| New Part                   | `Qualification x`          | `Q-x`  | `S-x`  | MPN and SKU    | Approved, so its lot is claimed   |
| Existing Part              | None                       | `Q2-x` | `S2-x` | None           | Approved                          |
| Unsupported version, 1 lot | None                       | None   | None   | None           | Approved                          |
| Files cut short, 8 lots    | None                       | None   | None   | None           | Last                              |

- **Pairs.** Only the template batch is left open with keys, and only the new Part's lot has keys after it. That was the one clash, on the SKU alone. A lot whose Part exists gives Match no key (`operatorKeys`), so the batches sharing the Part never compete, whatever numbers they add to it.
- **InvenTree's side.** Match also looks for `Q-x` and `S-x` in InvenTree, and compares Part names too. No seed record, and nothing the checks made, has either number or is named by one, and the checks' own company parts are deleted by then. Their MPN and SKU were the same text, which no check compares, and are now two.
- **Pictures.** Each upload has its own bytes, from the code and a count over the whole run. The test's are the fixtures' own.
- **An earlier run's** open template batch has another code in both numbers.

**What the round test can't show.** The mock's writer is staff, so the test answers the template batch's preparation as a designated server does, once Match has settled. The version wait and the crash aren't in it: the mock's runs start at once and send every file, so neither can pass there. Their batches passed Match when they were tried once, and the table says why they always do. The records the checks make aren't in it: the mock refuses a company that is both maker and supplier.

**What the mock still refuses** with a 501: other units, and a value in known units beyond a number, a unit and an SI prefix, such as `4k7` or `±5 %`. The guide lists them.

**Searches.**

- `stamp` over the program, for every name, number and file it makes: the table. `sameKey`, `strongKey` and `operatorKeys` for what Match compares.
- `units` over the fakes and their tests: the template's create, its checkbox refusal and a parameter's value, which would have failed next for a drafted template with units. All three now read one list.
- `finally` and `DELETE` over the program: the account's removal, the proxy and `checkDeleted`, which already reports a refusal.
- `say(` and `process.stdout`: only the proxy's line, which holds no secret, goes round the report.
- `digest` over the program: provenance files have no approved bytes to compare, so they are compared between the two tokens.

**Tried on each fix.**

- 1: every batch after the template's, in order. Nothing else stopped.
- 2: `5 mm` for a template in `mm` and in `m`, `10k` and `10 kΩ` for `ohm`, `5 A` for `V` and `5k` for `mm`. A value the real server would take but isn't on the list gets a 501, never a wrong answer.
- 3: `.env` with an external server's address still stops the command, naming the setting, as `pnpm dev` does.
- 4: the user's deletion failing, the user's creation unanswered, and the group's creation unanswered. The error that began it still fails the section.
- 5: an error before any credential is read has none to hide. The secrets are added before the first request to InvenTree.
- 6: a crop that isn't made stops the round by name. A step with no chosen version fails rather than passing.
- 7: an upload either side of midnight keeps the same order.
- 9: a proxy that can't start is still an error, after its `docker start` line was printed.

**Coordinator's pass before the second review.** Read every fix against the finding. The round test took 50 to 90 seconds with two rounds that the mock can't pass, so it now runs the three that it can, in 24. Tried on paper: a run whose stand-in never opens, whose account has no answer, whose crop fails and whose secret is in the last error. `main`'s category search came in, and its requests are answered under the mock's role.

### Second review of PR-H (2026-12-28)

On `75123d767`: nothing blocks, and all eleven findings are closed. Two Nitpicks in these notes, both Introduced and fixed: a line under the wrong heading, and the sentence above on what InvenTree holds when Match looks. The reviewer put 1,712 values the mock takes through 1.7.8's own conversion code, and each was accepted.

### What `/5` turns on, in a browser (2026-12-28)

At `55d3883dc`, with `pnpm dev` itself on the mock, a new state folder and nothing set up by hand. Setup alone gave `/5`. Two rounds and a new location were approved, and each was added with its provenance files: a new Part in a new category with every stock detail, then changes to that same Part. The mock answered no request of the app with 501. The scripted agents propose no manufacturer, template or Part image, so those were sent through the app's own API and then chosen in its pickers.

**Fixed here.** A new Part's page said "Changing an existing InvenTree Part is not supported yet", which `/5` makes untrue, and sent the operator to Capture for its image. The guide's sentence on Part 29 had gone in the first review's fixes.

**Filed, all Pre-existing.** #1527 (Medium), #1528 (Low), #1529 (Medium), #1530 (Low), #1531 (Medium) and #1532 (Low). Small texts went to #1484, and three 500s from a full database pool to #1522. #1431, #1432, #1492 and #1507 were seen again.

**By design.** Drafts of a manufacturer or template start from an agent's proposal (D4), so a person can't begin one from nothing.

### Merge of the local InvenTree on 1.7

BI-085's branch was merged at `0f127f34c`, then at its head `d02da84b8`. The only conflict was the guide's paragraph on old mock namespaces, which keeps this change's plan 5 and BI-085's warning about the reset. Main and the provenance files' pages came in at `cd197f7e4`, with a conflict in these notes only.

### Merge of the category pickers (2026-12-28)

Main at `4d7dea09f` (#1512). The only conflict was the guide's sentence on what the mock supports, which this change had cut: the list was out of date, and the fixtures' README has it. Main's read level 16 and migration 0107 follow this branch's 15 and 0106.

- **The pickers now ask InvenTree** for its whole category tree, a search of it, and one category with its path. The mock's fifth version answers each under the mock's own role with nothing to fix.
- **A category a round made** is offered next, found by a search in another case under its parent's path, and taken into a new batch. `src/dev/mock-catalogue.integration.test.ts` checks this with the mock's role and seeds.
- **On 1.7.8** no parent filter still means the whole tree: `CategoryFilter`'s methods (part/api.py) run only for a filter that is sent. Read from the source, not recorded.
- **Tried:** the program's own category read, at the time, sent `top_level=true`, which the mock's new whole-tree list leaves alone. The added path and kind are optional in a batch's reads, and the program reads neither.

### First run of the qualification, on InvenTree 1.7.8 (2026-12-29)

On `4bb02c46e`, on a freshly seeded local stack: 2 checks passed, 2 failed and 7 were not made. Two causes:

- **The program chose a structural category.** Introduced here, and fixed. It took the seed's top-level "Integrated Circuits", where InvenTree refuses a Part, so every direct check of the server was skipped. It now takes the leaf "Comparators". The stand-in accepted a Part anywhere, which hid it: it now refuses as `Part.clean` does, and the old choice fails three tests.
- **A database deadlock interrupted the new Part's round.** Pre-existing, from the trigger in migration 0010, and fixed in its own PR. The run's supported results take the batch's lock after its stream's, the reverse of the documented order, while an agent claim takes them in order.

**Filed, Pre-existing:** #1537 (Low). The category pickers and Research's search keep a Part out of a structural category. Nothing does the same for a stock location, and preparation checks neither, so those are refused only at the write.

**Third review of PR-H (2026-12-29),** on `15dbee793`: nothing blocks. One Minor and two Nitpicks, all Introduced and fixed: this note, #1537 and its TODO had said the app ignores the flag for categories too; the plan and the execution guide still said the qualification hadn't been run; and an older note described the old category read as current.

### The qualification that counts (2026-12-29)

On `4739b6684`, which holds the deadlock fix (#1538): 109 checks made, all passed, on a freshly set up 1.7.8 stack with a new app state. The output is on #1524 and the result in the execution guide. An earlier run on `15dbee793` with that fix uncommitted passed the same checks.

**A recovery seen on the way.** One round the deadlock interrupted was finished through the app's API: `verify_effect` on its tags, then `resume_effect` on its note and on its photo. InvenTree has one Part and one stock item for it, with all five provenance files. The app had restarted with the fix by then, and nobody clicked it through in Records.

### Open items

- An external server reaches `/5` only by wiping the intake database that holds its designation.
- `/4` stays in the code with nothing provisioning it (BI-011).

## Final open items (at archive, 2026-12-29)

Every earlier "Open items" list above is superseded by this one.

**Limits with an owner**

- Automatic IPN numbers: `automatic-ipn-numbers`.
- The import archive, which goes with purchase orders: BI-005 (D8).
- Descriptions for a new category, template or company part: BI-015.
- `/4` stays in the code with nothing provisioning it: BI-011.
- Any server but the local stack: BI-086. The execution guide lists what isn't qualified on InvenTree 1.7.

**Limits with no owner,** each kept as it is unless someone asks for it (design, "Risks and open decisions")

- A provenance file can't name the proposal a value was confirmed from, only those that agree with it (D7).
- Nor can it say that an agent suggested a location, photo, document or new company the operator gave, or whether a proposal agreed with a value Records doesn't compare (D7).
- A datasheet extract is one run of pages, not a list such as `3, 5-6`. A PDF with only an owner password is refused.
- A Part or stock item the Python importer made isn't found by the app's own-key scan.
- A draft of a manufacturer or template starts only from an agent's proposal (D4).
- An external server designated on `/4` reaches `/5` only by wiping the intake database that holds its designation.

**Open known issues, Introduced by this change,** which includes older ones it made worse or newly reachable. Each says which part is older.

- **High:** #1403.
- **Records and Review:** #1428, #1431, #1487, #1528, #1530.
- **Capture:** #1435.
- **Applying and recovering:** #1335, #1343, #1488, #1505.
- **Changes:** #1458, #1459, #1517, #1518.
- **Test fake:** #1329.

**Open known issues, Pre-existing**

- **High:** #1522 and #1419 come first, before a large batch or a Part InvenTree doesn't mark purchaseable. #1402 is High too.
- **What InvenTree may refuse only at the write:** #1377, #1378, #1380, #1537.
- **Applying and recovering:** #1352, #1429, #1513.
- **Records and Review:** #1424, #1426, #1427, #1430, #1432, #1437, #1438, #1492, #1502, #1503, #1504, #1506, #1507.
- **Capture:** #1527, #1529, #1531.
- **Changes and what it says:** #1433, #1449, #1457, #1483, #1484, #1501, #1510.
- **The mock:** #1532.

## Sync and archive (2026-12-29)

- **Order.** This change syncs before BI-085, agreed with the session that archives it. BI-011, BI-028, BI-048 to BI-051, BI-072, BI-086, `revalidate-stale-lots-in-session` and `load-inventory-details-on-demand` touch some of the same capabilities. None but BI-049 changes the same requirement.
- **BI-049** also changes "Validation compares the resolved target". Its text now starts from this change's.
- **"Validation before approval"** was over 500 characters once merged. Its text is reworded with the same rules, and no longer names `/7`, the only pipeline left (#1451).
- **Baselines.** 11.1 and part of 7.1 weren't run before the code. Their boxes cite CI on the bundle before each.
- **Automatic IPN numbers** had no backlog item, though the plan promised one. It is now `automatic-ipn-numbers`.

**Review of the archive,** on `b562eabeb`: nothing blocks. All Introduced and fixed in the next commit:

- **Important: Match's older rules said an approved lot is a hit for good,** even when its stock was never made. Since D12 only a live claim is, as the code and Match's README already had it. "Import reference lookup" and "Original-contribution hits" now say so, with a scenario for a released lot, and so does the preparation spec's purpose.
- **Important: the final open items left out limits with no owner,** and #1517 and #1518.
- **Minor:** the issues weren't split by origin, and four said Pre-existing for faults of this change (#1517, #1518, #1528, #1530); two sentences on tags in the apply spec were older than `/5`; the delivery record claimed more than the qualification covers.
- **Nitpicks:** the reworded requirement was hard to read, and the IPN brief left out the importer's `MISC` prefix.

The review also found that the writer's roles in `inventory-target-protection` leave out adding Part categories, which task 8 needs. BI-085 changes that requirement next, so its archive corrects it.

**Round 2,** on `d89224e32`: all of it resolved, nothing blocks. One Minor finding, Introduced: six issues said Pre-existing though this change made them worse or newly reachable (#1335, #1403, #1458, #1487, #1488, #1505). They now say Introduced, with what is older.
