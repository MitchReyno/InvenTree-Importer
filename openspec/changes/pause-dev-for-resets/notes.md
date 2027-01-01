# Implementation notes

## Changes to the plan

None.

## Impact check before the first review, 2027-01-01T14:34+11:00

- **Readers of `running.json`:** the lock's reclaim and the qualification driver read `children` and `origin`, and ignore the new `pause`.
- **Gaps a stop can land in:** during the shutdown for a pause, while paused, between two runs, and during the next startup. A handler is bound in each, and the VM an earlier run booted is stopped by whoever ends the session.
- **A restarting app** still has its old `running.json`. Its socket is gone, so it counts as still starting.
- **A shutdown that fails** closes the command's connection, so the command stops before it changes anything.
- **The InvenTree lock:** the reset resumes the app only after releasing it, because a starting app runs `dev:inventree up`, which takes it.
- **The plan is still printed first.** `dev:wipe-batches` pauses only once it has the plan, and reads the tables again afterwards.

## Open items

- Pre-existing: [#1734](https://github.com/MitchReyno/InvenTree-Importer/issues/1734). A batch wipe alone leaves an app that has written to InvenTree unable to write. Pausing makes the wipe easier to run, and doesn't change what it leaves.
