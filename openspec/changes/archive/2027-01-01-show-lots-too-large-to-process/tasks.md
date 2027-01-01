# Implementation and delivery tasks

## Plan context

- Change name: `show-lots-too-large-to-process`.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta spec under `specs/`.

## 1. Show lots over a limit

- PR delivery: PR-A, branch `fix/show-lots-too-large-to-process`.

- [x] 1.1 List a lot whose first wait failed, and give every failed wait its reason.

- [x] 1.2 Keep a job's own state when its media is only over a limit.

- [x] 1.3 Word both cases on the job card.

- [x] 1.4 Update the Processing guide and remove the code's markers for #1639 and #1644.

## 2. Sync specs and archive

- PR delivery: PR-Z, branch `docs/show-lots-too-large-to-process-archive`.

- [x] 2.1 Run `pnpm openspec:overlap --change show-lots-too-large-to-process`, then sync the delta specs into the main specs. In the main spec scenario "A lot started fresh", say "still counting" for "as it was", which a review of #1800 asked for.

- [x] 2.2 Record final open items in `notes.md`, archive the change and repair active links to its new path.
