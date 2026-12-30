# Implementation notes

## Changes to the plan

- **Task 1:** `drop-stale-amendments` said that no session starts for a drop alone when the lot's Research session is over. A drop's notice is one like any other here, so the delta changes that scenario too.

## Decisions made during implementation

- **Task 1:** the fix covers notices that leave the output in force as well as those that stale it, such as a count correction. Only a new identity already started a finished lot again.

## Unexpected challenges

- **Task 1:** the first sequence test passed with the pass removed, because its random orders seldom finished work before failing it. Its rounds are now one turn each, with a notice possible at every point, and it checks after each pass that no notice is without a session.

## Review findings

**Bar:** a finding blocks if a session or operator can reach it in normal use and it leaves a lot stuck, leaves a notice with no session and no sign to the operator, starts sessions without end, or loses correct work for good. One repeated session in a race doesn't block.

**Before round 1:**

- **What was tried:** a notice before, during and after the failed turn and between the recovery's transactions; a count correction, a value notice before it settles, a message sent as context; a paused batch, a lot Match holds, a retired lot (by reading only); two and three failures with Start fresh or a new identity between them; a drop of an amendment at an unchanged revision. Removing the pass, or its limit, makes tests fail.
- **Found and fixed:** Start fresh refused a lot whose membership ended `finished`, so the limit would have had no way out. Two of `drop-stale-amendments`' tests asserted the old limit and now expect the restart.
- **Readers of `replaceableSession`** (search: `git grep replaceableSession`): the Start fresh command and Processing's offer of it, which now agree on a finished lot of a failed session.
- **Readers of a membership's `finished`** (search: `git grep "'finished'"` in `processing`): the group's notice that a lot left, which isn't sent to a failed session; the previous group check; and the new pass.
