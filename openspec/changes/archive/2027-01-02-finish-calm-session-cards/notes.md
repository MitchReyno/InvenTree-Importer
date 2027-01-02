# Implementation notes

Every task is delivered, in #1996. This archive closes the change.

## Changes to the plan

None.

## Reviews

- **2027-01-03T10:10+11:00, PR-A, round 1 (GPT-6.2 Sol on e7233738c):** One blocking, two not, all fixed. A tile pictured the version the session used, while its link opened Capture's default one; every photo link in a session's history now names its version. A picture arriving took the keyboard focus from its link. A failed read of the files was silent. Impact: `linkTarget` also serves history rows and details, which want the same version. The enlarged question picture had the same fault and now names its version too; Capture falls back to its default when a version is gone.

- **2027-01-03T10:50+11:00, PR-A, round 2 (GPT-6.2 Sol on 56bbce55e):** No blocking findings. Three not. Fixed: a stalled refresh of the files left the panel looking current, so the notice now follows the read's own phase, as the page's other reads do. Kept as designed: a picture that fails to load shows its name until the page is opened again, and the fixture, which has no image server, shows that name.

## Open items

- Marking the assumed option waits for agents to say which one they assume.

- Pre-existing: #1999, a link to a later page of a document opens it at its first page.
