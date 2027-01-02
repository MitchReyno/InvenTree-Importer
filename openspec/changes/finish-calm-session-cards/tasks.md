# Implementation and delivery tasks

## Plan context

- Change name: `finish-calm-session-cards`.
- Related changes: [calm-agent-sessions](../archive/2027-01-02-calm-agent-sessions/proposal.md).
- Artifacts: [proposal](proposal.md), [design](design.md), [spec delta](specs/processing-workspace/spec.md).
- Reuse decision: the batch's media read and thumbnail route.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                        | Prerequisites |
| ---- | ---------------- | ---------------------------------------------- | ------------- |
| 1    | Feature          | Photos as pictures, and shorter question cards | None          |
| 2    | Sync and archive | Specs synced and change archived               | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work                      | Task/checklist coverage | Why this boundary is sensible             | Prerequisites and merge order | Base, branch and subject                                                                                                                              | Verification and merge gates |
| ------ | ---------------------------------------------- | ----------------------- | ----------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| PR-A   | Photos as pictures, and shorter question cards | 1                       | One page's leftovers, all in the frontend | None                          | Base `main`; branch `feat/finish-calm-session-cards`; subject `feat(finish-calm-session-cards): picture a session's photos and shorten its questions` | Review clean, CI green       |
| PR-Z   | Sync and archive                               | 2                       | Closes the change                         | PR-A                          | Base `main`; branch `docs/finish-calm-session-cards-archive`; subject `docs(finish-calm-session-cards): sync specs and archive`                       | Strict validation, CI green  |

## 1. Session photos and question cards

- PR delivery: PR-A.

- [x] 1.1 Show viewed and cited photos as pictures, with their names where there is none.

- [x] 1.2 Lower a question's picture on a phone.

- [x] 1.3 Shorten the assumption, and drop the line about sending from session questions.

## 2. Final sync and archive

- PR delivery: PR-Z.

- [ ] 2.1 Sync the delta into the main specs, validate strictly and archive the change.
