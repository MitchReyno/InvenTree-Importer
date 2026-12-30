# Implementation notes

PR-A delivers all three limits. PR-Z archives the change.

## Changes to the plan

None.

## Unexpected challenges

None.

## Decisions made during implementation

- **2026-12-30T17:20+11:00, task 1:** #1487 needs no paging. The review's lists are bounded by its contract, so only its byte check and the answers that retained it had to go.

- **2026-12-30T17:20+11:00, task 1:** an over-limit lot shows its other problems too, rather than only the limit as media still being prepared does. That wait ends by itself; this one lasts until the operator acts.

- **2026-12-30T17:35+11:00, before review round 1, impact and adversarial pass:**
  - **Readers** of the retained answers (search: `git grep "editMedia("`, `git grep "\.dismiss("`, `git grep "\.instruct("`): only the two route files and tests in the server, and the evidence workspace, Images' confirm, the review map, the dismissal and the instruction forms in the browser. All take a later snapshot; only the selection's rebase relied on the answer's revision.
  - **Siblings** (search: `git grep "idempotent("`): every other command retains a small receipt, except a Capture edit and a prepared preview, whose own limits (240 KiB) are below what a retained answer holds and refuse the change by name.
  - **Codes:** nothing outside a contained read now throws `media_input_capacity` to a read across batches, and `operator_review_capacity` is gone.
  - **Tried:** a replay after another edit, a replay with another payload, a Part and its lot both over the limit, a lot reviewed with no media that then goes over it (`over_limit` keeps that review from counting), and a failed read inside a command (it rolls back).

- **2026-12-30T17:41+11:00, review round 1 (`b5f2226e0`), all Introduced:** three met the bar.
  - The settings panel's queue took the revision of a replayed instruction for the draft behind it, and Delete N files took the revision on screen for an older selection. Both share the rule DL-3 now states. The search for the first pass had stopped at the callers and missed the queue's `revisionOf`. This pass searched every `revisionOf` and every revision a draft holds (`git grep -i "revision" frontend/src/components/media frontend/src/components/capture`): the note editor and the crop dialog already keep their own.
  - Media still being prepared hid the limit. All media problems are now gathered.
  - Also fixed: a test with one lot more than a batch takes, a test whose move couldn't succeed, a Part's limit that named no lot, and two claims in the guides that said too much.

- **2026-12-30T18:12+11:00, review round 2 (`f317bec39`), all Introduced:** two met the bar, and both were classes round 1 had found, so patching case by case stopped. The coordinating agent agreed a rule for each.
  - A file still being prepared hid the limit of its own subject. Rule: one assessment reports every reason. Applying it found another case, a lot and its Part over the limit only together.
  - Delete stayed enabled for selected files that had been deleted elsewhere. Rule: the selection holds only files in the batch, and one function writes it. Round 3 took this back out.
  - Also fixed: a test that moved a file to a group the batch lacked, and two claims in the plan.

- **2026-12-30T18:12+11:00, before review round 3, impact and adversarial pass:**
  - **Readers** of the assessment (search: `git grep "scopeMediaInputs("`, `git grep "MediaInputUnavailableError"`): Start fresh and a lot's claim now meet the limit before the wait. A claim over the limit fails instead of waiting for a decode that can't help, except that one with a selected Part attachment still waits. The batch scope skips files still being prepared, so the lead is unchanged.
  - **Tried:** 66 files with one unready, and a lot over the limit only together with its Part.

- **2026-12-30T18:24+11:00, review round 3 (`49fee0601`), Introduced:** the selection class came back, so the loop stopped again. A reload gave its revision to whatever was selected when its read finished.
  - The coordinating agent agreed to split. This change keeps the round 1 rule, which a replay's later answer needs, and drops the selection rewrite. A follow-up change ties each selection to the read or command it started from.
  - Also met the bar, another class: a dismissed warning outlived a change to the media of a Part over its limit, because every such Part had the same marker. The marker now carries the digest.
  - Also fixed: an older test that moved a file to a group the batch lacked, and the claim about a lot's claim above.

- **2026-12-30T18:24+11:00, before review round 4, impact and adversarial pass:**
  - **Readers** of the marker (search: `git grep "mediaDigest" intake-server/src`): the Part's and lot's review facts only. A digest behind the prefix never equals a usable one, and it is worked out from every linked file, so linking or unlinking a file, or changing a note, changes the facts. A file that only finishes being prepared changes them once the media is usable, and not while it is still over the limit.
  - **Selection:** the browser code is again as it was in round 2, where the open case is #1678.

- **2026-12-30T18:34+11:00, review round 4 (`0be530d3e`):** nothing met the bar. Three smaller findings, all Introduced, are fixed: the note above claimed more than the marker does, and two regressions used answers the server can't give. The settings one now also reads the later batch: only a lane's own save or an explicit rebase moves the queue's revision (search: `git grep "this.revision =" frontend/src/capture/save-queue.ts`), so the waiting draft still conflicts.

- **2026-12-30T18:47+11:00, review round 5 (`46f40b050`), all Introduced:** one met the bar.
  - A tab opened before the deploy still takes a retried save's answer for what that save made. The client level is now 16, so the server refuses its writes until it reloads. The digest is the same, since only the meaning changed (search: `git grep "CLIENT_LEVEL ="`).
  - Also fixed: two test fixtures that left out the event cursor and a file's original.

- **2026-12-30T18:58+11:00, review round 6 (`a2d5c73bd`):** nothing met the bar. Five smaller findings, all Introduced, are fixed: two fixtures (a digest's form and the creation event), the 99-lot case, which didn't look at what was retained, two test comments about the removed limit, and the proposal's "no contract change". The media fixtures are now checked against the contract.

- **2026-12-30T19:03+11:00, review round 7 (`227ac62e4`, the merged head):** nothing met the bar. Three findings about shared test fixtures are [#1683](https://github.com/MitchReyno/InvenTree-Importer/issues/1683).

- **2026-12-30T19:40+11:00, archive review round 1 (`704ce3bf0`), Introduced:** two synced requirements said more than the code does. A selection moves on only with an edit sent at its own revision, and a retried edit shows a later one only if that one changed something else. Both are corrected here and in the main spec.

- **2026-12-30T19:45+11:00, before archive review round 2, impact and adversarial pass:** read the two corrected requirements against `rebaseSelection` in `useEvidenceWorkspace.ts` and the snapshot read in `media/context.service.ts`, and compared each main spec with its delta. Looked for other synced requirements that promise something unconditionally, and found none.

## Open items

- [#1672](https://github.com/MitchReyno/InvenTree-Importer/issues/1672) (Low, Pre-existing): one lot over the media limit stops Start, and the work its answers queue, for every lot sent with it. Both callers reserved the lots' media together before this change.
- [#1675](https://github.com/MitchReyno/InvenTree-Importer/issues/1675) (Medium, Pre-existing, from #206): Undo of a file move overwrites a later move made elsewhere. This change touches neither the toast nor the revision Undo uses.
- [#1678](https://github.com/MitchReyno/InvenTree-Importer/issues/1678) (Medium, Introduced): Delete does nothing for selected files that were deleted elsewhere. Left because nothing is lost, a reload clears it, and the fix belongs with the selection's lifetime in the follow-up change.
- [#1679](https://github.com/MitchReyno/InvenTree-Importer/issues/1679) (Medium, Pre-existing, from #78): files selected while a move's read finishes are cleared.
- [#1683](https://github.com/MitchReyno/InvenTree-Importer/issues/1683) (Low, Introduced): the new regressions reuse older fixtures that hold states the server can't produce. Left because what they assert doesn't depend on it.

\#1675, #1678 and #1679 go to the change `evidence-selection-lifetime`. #1672 and #1683 have no owner yet.
