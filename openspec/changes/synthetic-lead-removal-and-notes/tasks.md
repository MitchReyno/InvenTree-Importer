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

## Delivery evidence and lifecycle follow-up

- [ ] Run the PG and process tiers on the candidate commit. Not run: Mitch chose to merge on CI and the intake suite while review was still finding cases (2026-12-07); the change touches only the synthetic lead and its tests.
- [ ] Run independent review rounds until one finds nothing new; fix each round's findings. Rounds 18 to 22 each found new mid-turn cases; all lead findings are fixed, the sequence-world gaps are KI-013 to KI-016, and Mitch chose to merge after round 22 and review the merged change (2026-12-07).
- [x] Open the PR against `interactive-app`, with no reviewers.
- [ ] CI green.
- [ ] Merged.
