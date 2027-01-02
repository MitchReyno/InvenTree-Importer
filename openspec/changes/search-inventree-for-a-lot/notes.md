# Notes

- 2027-01-03T00:47:17+11:00 Started before #1953 and finished after it. Its fix for a mapping that stops fitting replaced the part of `PartCreationFields` this change had edited.
- 2027-01-03T00:52:57+11:00 The issue says these pickers are in Capture. The lot and Part form has since moved to Review, and only the group's location is in Capture.
- 2027-01-03T00:52:57+11:00 Impact check and attempts to break it, before the first review. `RecordPicker`'s other users were found by search, and get the same lists as before. `useReferenceMatches` adds rows only for Parts. Every switch over `CatalogueModel` has the new model, which the type-check requires.
  - Tried: a failed read, a search with InvenTree off, a typing mistake, two locations of one name, an inactive Part, an ID that is also part of a name, and a second pick during a read, which can't start because the read turns the form off in the same click.
  - A group's location is saved as its read ends. The group said it had nothing unsaved between the two, so leaving then asked nothing. It now counts from the pick to the save's answer.
- 2027-01-03T00:52:57+11:00 Checked by keyboard in a headless browser on an isolated server with the mock InvenTree: all five pickers, a failed read, and no connection for the search. The saved location and Part were read back from the server. The supplier's save was accepted, and only the component test checks what it sends.
- 2027-01-03T00:52:57+11:00 A location that holds only other locations can be found here, and InvenTree refuses stock in it after approval. That is #1537, `Pre-existing`: its ID could be read before.
- 2027-01-03T01:17:37+11:00 Round 1, by Claude Opus 5.6 on 85a60e065: one blocking finding and six others. All are fixed here. Each is `Introduced`, except the group's missing second plan and the mock's narrow Part search.
  - Blocking: once the batch held a location or Part, its path, IPN and inactive mark were gone from the list. A location's observation now keeps its path, which needs migration 0136. A batch's default location does too. A Part's are shown from InvenTree's record of it.
  - A near spelling InvenTree hadn't found was listed above what it had. What InvenTree found now comes first.
  - Locations and companies found by a short code, a tag or a website were dropped. They are listed, except for a typed number.
  - A group's location was refused when an agent wrote to the batch during its read. It is sent again on the newer batch unless that location changed.
  - The mock matched a phrase, not words. It now matches words, and says which fields it leaves out.
  - The group's test stood in for the field that decides the order. A second test uses the real one.
  - The task table held cells of another table.
- 2027-01-03T01:17:37+11:00 Impact check and attempts to break the fixes, before round 2. Every insert of an observation was found by search: all three pass a path. Every reader of `path` was too: category labels, the agents' vocabulary, which has no locations, and the repository. Effects read only the label and mapping, so a moved location makes no plan stale.
  - Tried: two held locations of one name with InvenTree off, a location moved since its read, a top-level one, a two-letter code, a near spelling beside a real match, a held near spelling, and a group whose location changed during the read.
