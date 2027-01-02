# Implementation notes

## Departures, surprises and open items

- 2027-01-02T11:38+11:00, task 1: the server composes the whole settings from what is saved and the edit, then runs its existing complete-state code. The purchase order hook composes them too before the lock, and reads nothing from InvenTree for a save that will be refused.
- 2027-01-02T11:38+11:00, task 1: a draft whose kind a save changes is now refused as `setting_changed` while it is in use, because its base can't match. `reference_draft_kind_changed` still covers a retired one.
- 2027-01-02T11:38+11:00, task 1: the main spec's "without silent rebasing" and "stays at its own save's revision" still hold, since the batch revision check stays. The delta only adds requirements.
- 2027-01-02T12:20+11:00, task 2: `base` and `kept` live in the settings form with the values, not in a ref beside it, so Discard and following reset all three at once.
- 2027-01-02T12:20+11:00, task 2: the stock defaults are sent only when one of them changed. Each save used to send all of them, so a title could be refused for a default somebody else saved.
- 2027-01-02T12:20+11:00, task 2: a logo chosen while Keep was reading counted as allowed by that press. The seeded test's model showed it. Keep now compares the chosen logo too.
- 2027-01-02T13:05+11:00, task 2: an edit put back while its save's answer was lost is an edit of its own, because the save may have landed. The page already did this. The seeded test first took it for an edit nobody made, so its model now follows it until the save is answered.
