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

## Review round 1, on `da0527edf`

One blocking finding, fixed: with a managed VM the app never came back, because the second run was refused the VM lock its own launcher still held. The fakes for the VM side hid it, so the new test claims the real lock.

Six others. Fixed:

- Killing only `dev:clean` started the app while its command still worked.
- A second command that connected at the same moment was left waiting instead of turned away.
- A failure after the handover, or settings that name another VM, could leave a booted VM running.
- A failed exit code could stick after the app came back.
- Two parts of the launcher's wiring had no test. The live app's functional test now checks that it offers no pause, and the new one covers Ctrl-C while paused.

Left: two wiping commands at once, which is in the design's risks.

## Review round 2, on `e05830c6a`

Nothing blocking. No test would have noticed the launcher's lock or the shared connection being left out of their callers. The lock is now `startManagedVm`'s default, and both have a test.

## Review round 3, on `02a87c953`

Nothing blocking. The new VM lock test failed while another test's relay ran under the same VM name, so it now has its own name.

## Delivery

- **2027-01-01T15:14+11:00:** PR-A merged as #1743.
- BI-011 also changes `development-launcher`, in other requirements, so the order of the two syncs doesn't matter.

## Open items

- Pre-existing: [#1734](https://github.com/MitchReyno/InvenTree-Importer/issues/1734). A batch wipe alone leaves an app that has written to InvenTree unable to write. Pausing makes the wipe easier to run, and doesn't change what it leaves.
