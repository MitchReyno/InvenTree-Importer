# Implementation and delivery tasks

## Plan context

- **Plan:** [proposal](proposal.md) and [design](design.md). No main spec changes (`skip_specs: true`), no reuse candidate and no BI entry.
- **Change name:** `synthetic-lead-removal-and-notes`, on branch `fix/synthetic-lead-removal-and-notes`.

## Completion and commit ordering

Check each box when its work is verified, and commit it with that work. Review, publication, CI and merge stay unchecked until they happen.

## PR delivery map

| Bundle | Outcome and included work                                            | Task/checklist coverage | Why this boundary is sensible  | Prerequisites and merge order | Base, branch and subject                                                                              | Verification and merge gates                                   |
| ------ | -------------------------------------------------------------------- | ----------------------- | ------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| PR-A   | Undo can bring back a lot, and identities rest only on citable notes | Tasks 1–2               | One module, one review context | None                          | `interactive-app`, `fix/synthetic-lead-removal-and-notes`, `fix(synthetic-lead-removal-and-notes): …` | Fast, PG and process tiers; clean independent review; green CI |
| PR-Z | Sync the delta specs into the main specs and archive the change | Task 3 | It closes the change once its delivered work has merged | PR-A merged | `interactive-app`, `docs/synthetic-lead-removal-and-notes-archive`, `docs(synthetic-lead-removal-and-notes): sync specs and archive` | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green |

## 1. Keep readings hidden by a removal

- **PR delivery:** PR-A.
- **Outcome:** a lot whose readings a removal hides stays pending, and is published once Undo restores them.
- **Acceptance:**
  - Removing a lot's only photo after `propose_lot` and before publication publishes no identity, and the lot stays pending.
  - After Undo, the lot gets exactly one identity, and nothing is recorded again.
  - A lot with some readings hidden publishes from the rest, and stays pending for the hidden ones.
- **TDD approach:** the regressions fail against the current lead, which settles the lot.
- **Verification:** `node --import tsx --test tests/synthetic-lead.test.ts`, `pnpm -C intake-server test`, typecheck and lint.

- [x] 1.1 RED: add the regressions and see them fail.
- [x] 1.2 GREEN: settle only readings that are not hidden.
- [x] 1.3 Verify, then mutation-check each regression.

## 2. Cite no reading from an unsealed note

- **PR delivery:** PR-A.
- **Outcome:** an identity never rests on a reading from a note it cannot cite.
- **Acceptance:**
  - A reading from a delivered photo's note is not cited, and the identity cites the other readings.
  - A reading from a delivered photo's label is still cited.
  - A checkpoint from the previous release is cited as before.
- **TDD approach:** the regressions fail against the current lead, which cites the reading.
- **Verification:** as for task 1.

- [x] 2.1 RED: add the regressions and see them fail.
- [x] 2.2 GREEN: record each reading's source and leave unsealed-note readings uncited.
- [x] 2.3 Verify, then mutation-check each regression.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.
- Outcome: Every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. The change declares `skip_specs`, so there are no delta specs to sync.
- Prerequisites: Task 1 and 2 complete and PR-A merged.
- Verification: `pnpm openspec:overlap --change synthetic-lead-removal-and-notes`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.
- [ ] 3.2 Run `pnpm openspec:overlap --change synthetic-lead-removal-and-notes` and confirm no delta spec is pending (`skip_specs`: nothing to sync).
- [ ] 3.3 Record the final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

## Delivery evidence and lifecycle follow-up

- [ ] Run the PG and process tiers on the candidate commit. Not run: Mitch chose to merge on CI and the intake suite while review was still finding cases (2026-12-07); the change touches only the synthetic lead and its tests.
- [ ] Run independent review rounds until one finds nothing new; fix each round's findings. Rounds 18 to 22 each found new mid-turn cases; all lead findings are fixed, the sequence-world gaps are KI-013 to KI-016, and Mitch chose to merge after round 22 and review the merged change (2026-12-07).
- [x] Open the PR against `interactive-app`, with no reviewers.
- [ ] CI green.
- [ ] Merged.
