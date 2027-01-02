# Notes

- 2027-01-02T16:58:27+11:00 The mapping read by Match answers with parent categories’ mappings, and with every mapping for a category InvenTree doesn’t have. Both are dropped on the server, so the page lists only what a save would accept.
- 2027-01-02T17:07:08+11:00 Impact check before the first review. `CataloguePicker`'s users (`RecordPicker`, `CategoryPicker`) see no change, and their tests pass unedited. Every picker that reports a read was found with a search for `onReading=`. The three forms with a mapping now count their pickers' reads, since two can run at once. The other forms have one picker each. `linkChoices` and `mappingsFor` are still the only source of what the batch holds.
- 2027-01-02T17:07:08+11:00 Attempts to break it: a mapping read that ends after its template changed, before the new template's read ends, after the picker goes, and together with another; a category InvenTree doesn't have; a mapping moved to another template since it was listed; no connection. In the template form, two reads that landed in one render would have lost the first, because each choice was added to the draft as it was drawn. Both are now added to the draft as it is.
- 2027-01-02T17:07:08+11:00 Checked by keyboard in a headless browser against the mock. Enter with the menu just opened picks "Not chosen", which is what is highlighted. The mapping is one arrow key further.
- 2027-01-02T17:13:45+11:00 Timed every component file added or changed at the PR run count. The slowest, `PartCreationFields.test.tsx`, takes about a fifth of its budget.
- 2027-01-02T17:19:02+11:00 Review round 1 (Claude Opus 5.6, `6a6558bd9`): nothing blocking, four points introduced here and all fixed.
  - A mapping the batch read for another pair hid InvenTree's current one of the same ID. The filter that did it is gone, since InvenTree is asked only when the batch has none for the pair.
  - After a failed refresh, the picker said only the batch's were listed while it still listed InvenTree's.
  - A test fixture and the design said more than InvenTree's recording shows, and design D4 was true only of Records.
  - Pre-existing, filed as #1954: Capture's form keeps a mapping chosen for an earlier category or template.
- 2027-01-02T17:19:02+11:00 Impact check before round 2. The filter had no other reader. The status has one place, and each of its five cases has a test but the two that say a read is under way.
- 2027-01-02T17:29:38+11:00 Review round 2 (Claude Opus 5.6, `d7e0097ed`): nothing blocking, four points, all fixed.
  - Introduced: a template's replacement showed "No mapping" beside a mapping InvenTree had, and didn't say so.
  - Introduced: the template form could ask InvenTree about every category at once.
  - Introduced: the server's README and one promised test were missing.
  - Pre-existing, and easier to reach here: a mapping read again for another pair was still offered for its old one. The batch's latest read of it now decides, in `mappingsFor`, as it does for companies and templates.
- 2027-01-02T17:29:38+11:00 Impact check before round 3. `mappingsFor` has three readers, found by search: this picker, the template form and `linkChoices`. All want only mappings that still hold. A choice made from an earlier read of the same pair stays listed. A read that waits behind others is bounded by their own five-second limit.
