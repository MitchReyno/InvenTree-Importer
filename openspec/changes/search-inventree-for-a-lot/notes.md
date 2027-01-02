# Notes

- 2027-01-03T00:47:17+11:00 Started before #1953 and finished after it. Its fix for a mapping that stops fitting replaced the part of `PartCreationFields` this change had edited.
- 2027-01-03T00:52:57+11:00 The issue says these pickers are in Capture. The lot and Part form has since moved to Review, and only the group's location is in Capture.
- 2027-01-03T00:52:57+11:00 Impact check and attempts to break it, before the first review. `RecordPicker`'s other users were found by search, and get the same lists as before. `useReferenceMatches` adds rows only for Parts. Every switch over `CatalogueModel` has the new model, which the type-check requires.
  - Tried: a failed read, a search with InvenTree off, a typing mistake, two locations of one name, an inactive Part, an ID that is also part of a name, and a second pick during a read, which can't start because the read turns the form off in the same click.
  - A group's location is saved as its read ends. The group said it had nothing unsaved between the two, so leaving then asked nothing. It now counts from the pick to the save's answer.
- 2027-01-03T00:52:57+11:00 Checked by keyboard in a headless browser on an isolated server with the mock InvenTree: all five pickers, a failed read, and no connection for the search. The saved location and Part were read back from the server. The supplier's save was accepted, and only the component test checks what it sends.
- 2027-01-03T00:52:57+11:00 A location that holds only other locations can be found here, and InvenTree refuses stock in it after approval. That is #1537, `Pre-existing`: its ID could be read before.
