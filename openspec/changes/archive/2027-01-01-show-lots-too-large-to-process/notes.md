# Implementation notes

## Review

**Scope:** what the operator sees of a lot over the media or input limit, before and after its first session, in each job state.

**Bar:** a lot over a limit that is hidden, shown in a wrong state or given wrong advice in normal use, or a lot within the limits that reads differently from before.

**Before round 1:**

- **Who ends a wait as failed** (search: `git grep -n "'failed')" -- intake-server/src/processing`, and every caller of `endUnclaimedLot`): only the claim, after `claimable` or `claimGroup` found the lot over a limit. So `failed` with no attempt always means its size.
- **Readers of the job's state:** listed in DA-2. An open question on such a lot holds approval again, as it did before the lot grew.
- **What was tried:** each job state over the media limit, live and archived; media both over the limit and not ready, which reads as over the limit; a first wait cancelled, and one that failed; a retired lot; notes cut down and the lot queued again. Listing only lots a session had had fails the new PostgreSQL case.

**Round 1 (Codex), on `3dbe2fdb7`:** two blocking findings and one lesser, all Introduced and fixed.

- Needs you and the stage row called a failed wait an attempt (DA-3). Search for siblings: `git grep -nE "attempts? failed|Failed attempts" -- frontend/src intake-server/src`. The other matches are about sessions' real attempts.
- Start fresh's refusals for size gave no advice. Both now do.
- The guide and spec said unready media always makes a job superseded. They now give the exception for a lot also over a limit.

**Round 2 (Codex), on `34d934f9a`:** two blocking findings and one lesser, all Introduced and fixed.

- The header counted an archived batch's failed waits, which Processing shows as superseded. The rule is now in `endedJobs`, which both read.
- The requirement promised the reason where nothing measures the lot. A waiting lot over the media limit now has it. The requirement leaves out text measured only when a session is due.
- A test used a job the server can't send. It uses the contract builder.

`main` at `51eb1df6c` was merged in after this round.

**Round 3 (Codex), on `5a37b9e7e`:** two blocking findings and one lesser, all Introduced and fixed.

- An archived batch listed a failed first wait as superseded, so the card said its inputs changed since it ran. It is now left out there, as it was before this change.
- The requirement missed cases where the reason isn't given: an attachment named first, a cancelled wait, an archived batch. It now states them.
- The design said that a regroup clears a failed wait. It doesn't.

**Round 4 (Codex), on `e0766fff2`:** two blocking findings and one lesser, all fixed.

- Introduced: the contract builder refused a waiting lot over the media limit, which the server now sends.
- Pre-existing, in text this change modifies: an ended wait was said to keep its own state in an archived batch too. It reads as superseded there.
- Introduced: two comments on archived batches left out that a waiting job still reads as waiting.

**Round 5 (Codex), on `4a92427e2`:** one blocking finding, Introduced, and two lesser.

- A failed wait's advice was wrong once the lot had been cut down or Match skipped the step. It is now conditional on both.
- Introduced: a comment said that only Start queues such a lot again. Removed.
- Pre-existing, low: a waiting lot's button says "Cancel this attempt", though it has none. Fixed here, since this change puts a reason beside it.

**Round 6 (Codex), on `4fb6b36b5`:** one blocking finding and one lesser, both Introduced and fixed.

- Queueing a lot again starts both its stages over, so the card's advice could cost the other stage's work. It now says so.
- A test's job named a lot outside its batch.
- A second reading of the same commit: shortening notes can't help a lot over the limit of 64 media versions. Each text now says to remove photos or documents, and that shortening long notes may be enough.

**Round 7 (Codex), on `e7a55431f`:** one blocking finding and two lesser, all fixed.

- The header and inbox counted the open question of a lot that reads as superseded while another lot of its group is current. Pre-existing for a group with one lot's photo still being decoded. Introduced where the other lot is over the limit, since that lot is now current.
- Two card fixtures named a lot outside their batch, one of them Introduced, and one gave a lot two Research jobs (Pre-existing).

**Round 8 (Codex), on `d69be10ef`:** one blocking finding and one lesser, both fixed.

- The header took whether a lot's input is current from its session, so a superseded lot read as current while its group went on. The same class and origin as round 7's finding.
- The shared rule: whether a lot's work is current is the lot's own, and never looked up by the attempt it shares. Searched the intake server and the frontend for lookups by attempt. The header's two were the only ones left that take a lot's fact from it. The rest read the session's own state, failures, settings and members.
- Introduced: a test deleted a lot's membership of a session, which the database refuses.

**Round 9 (Codex), on `46144c248`:** one blocking finding and one lesser, both Introduced. No further case of round 8's class.

- The requirement promised the reason for any lot too large for a session, but the read checks only the media limits. Kept the behaviour, since such a lot still fails with the reason when a session is due, and narrowed the requirement. The design lists the gap.
- Two tests ended a wait without clearing when it began, which the database refuses.

**Round 10 (Codex), on `6a52fd3ae`:** one blocking finding, on the design's text, and one lesser. No runtime finding.

- Introduced: the design said that the whole-input limit takes about 240 KiB of notes. An input holds each photo's note twice, so about 120 KiB can reach it.
- Two tests took a lot from its session and left it a member, one Introduced and one Pre-existing. One helper now does this for every such test.

**Round 11 (Codex), on `92a9f0cc9`:** nothing blocking. One test fixture leaves a released lot's question open, Pre-existing, filed as #1819. Delivered in #1804.

## Final open items

- A lot over the whole-input limit alone gives no reason until a session is due. This is a limit of the design, listed in its risks.
- \#1819, a test fixture, Pre-existing.
