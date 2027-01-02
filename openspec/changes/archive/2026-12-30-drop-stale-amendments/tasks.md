# Implementation and delivery tasks

## Plan context

- Change name: `drop-stale-amendments`.
- Related changes: [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/) needs task 1 before its PR-C.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: Match's sweep, existing inbox changes and the brief's removal filter.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                               | Prerequisites |
| ---- | ---------------- | ------------------------------------- | ------------- |
| 1    | Behaviour        | Stale amendments are dropped and told | None          |
| 2    | Sync and archive | Specs synced and change archived      | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work                 | Task/checklist coverage | Why this boundary is sensible                                  | Prerequisites and merge order | Base, branch and subject                                                                                                   | Verification and merge gates                       |
| ------ | ----------------------------------------- | ----------------------- | -------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | Drop, notices, brief entry and brief view | Task 1                  | Dropping without telling the sessions isn't the decided change | None                          | Base `main`; branch `fix/drop-stale-amendments`; subject `fix(drop-stale-amendments): release lots a stale amendment held` | Checks in task 1, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change   | Task 2                  | Closes the change once the work has merged                     | PR-A merged                   | Base `main`; branch `docs/drop-stale-amendments-archive`; subject `docs(drop-stale-amendments): sync specs and archive`    | Overlap check, strict validation, review, CI green |

## 1. Drop stale amendments and tell the sessions

- PR delivery: PR-A.

- Outcome: a stale amendment leaves the identity, the lot is matched again, and Research and the Examine lead know what was dropped and why.

- Scope and approach: `intake-server/src/processing/match/`, `agents/tools/inbox.*`, `processing/brief/`, `contracts/src/brief.ts` and the frontend's brief view, as DA-1 to DA-4 say.

- Prerequisites: None.

- Acceptance: the scenarios of both delta specs.

- TDD approach: the existing case "a stale amendment still holds the lot, and Check again doesn't release it" pinned the old rule and is replaced by cases for the new one.

- Verification: `intake-server/src/processing/match/stale-amendments.service.test.ts`, `identity-work.service.stale-outputs.integration.test.ts` with its `intake/stale-amendments` sequence, `processing/brief/brief-removal.service.test.ts` and `BriefDropped.test.tsx`.

- Risks and decisions: see the design's risks.

- [x] 1.1 Replace the pinned hold with cases for the drop, its notices, waking and both briefs.

- [x] 1.2 Drop stale amendments in the sweep, Check again and a standing correction.

- [x] 1.3 Tell Research and the lead once each, without waking the lead.

- [x] 1.4 List dropped amendments in the brief, withholding what rests on deleted evidence, and show them in Processing.

- [x] 1.5 Add the seeded sequence test.

- [x] 1.6 Update the Match and session guides.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change drop-stale-amendments`, strict validation and no unchecked box.

- [x] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 2.2 Run `pnpm openspec:overlap --change drop-stale-amendments`, then sync the delta specs into the main specs.

- [x] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
