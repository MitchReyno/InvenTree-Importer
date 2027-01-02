# Implementation notes

## Departures, surprises and open items

- 2027-01-02T11:38+11:00, task 1: the server composes the whole settings from what is saved and the edit, then runs its existing complete-state code. The purchase order hook composes them too before the lock, and reads nothing from InvenTree for a save that will be refused.
- 2027-01-02T11:38+11:00, task 1: a draft whose kind a save changes is now refused as `setting_changed` while it is in use, because its base can't match. `reference_draft_kind_changed` still covers a retired one.
- 2027-01-02T11:38+11:00, task 1: the main spec's "without silent rebasing" and "stays at its own save's revision" still hold, since the batch revision check stays. The delta only adds requirements.
