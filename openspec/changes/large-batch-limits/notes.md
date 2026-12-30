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

- **2026-12-30T18:20+11:00, review round 1 (`b5f2226e0`), all Introduced:** three met the bar.
  - The settings panel's queue took the revision of a replayed instruction for the draft behind it, and Delete N files took the revision on screen for an older selection. Both share the rule DL-3 now states. The search for the first pass had stopped at the callers and missed the queue's `revisionOf`. This pass searched every `revisionOf` and every revision a draft holds (`git grep -i "revision" frontend/src/components/media frontend/src/components/capture`): the note editor and the crop dialog already keep their own.
  - Media still being prepared hid the limit. All media problems are now gathered.
  - Also fixed: a test with one lot more than a batch takes, a test whose move couldn't succeed, a Part's limit that named no lot, and two claims in the guides that said too much.

## Open items

- [#1672](https://github.com/MitchReyno/InvenTree-Importer/issues/1672) (Low, Pre-existing): one lot over the media limit stops Start, and the work its answers queue, for every lot sent with it. Both callers reserved the lots' media together before this change.
