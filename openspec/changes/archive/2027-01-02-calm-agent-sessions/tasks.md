# Implementation and delivery tasks

## Plan context

- Change name: `calm-agent-sessions`.
- Related changes: [bi-028-push-agent-activity-live](../../bi-028-push-agent-activity-live/proposal.md).
- Artifacts: [proposal](proposal.md), [design](design.md), [spec delta](specs/processing-workspace/spec.md).
- Reuse decision: extend the existing history read and rows.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                          | Prerequisites         |
| ---- | ---------------- | ------------------------------------------------ | --------------------- |
| 1    | Feature          | Short titles, grouped rows and delivery marks    | None                  |
| 2    | Feature          | Session page layout                              | 1                     |
| 3    | Feature          | Question card, with fixed answers for a quantity | 1                     |
| 4    | Sync and archive | Specs synced and change archived                 | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work     | Task/checklist coverage | Why this boundary is sensible        | Prerequisites and merge order | Base, branch and subject                                                                                                                                        | Verification and merge gates |
| ------ | ----------------------------- | ----------------------- | ------------------------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| PR-A   | What the history says         | 1                       | One read and the rows it feeds       | None                          | Base `main`; branch `feat/calm-agent-sessions-history`; subject `feat(calm-agent-sessions): group and shorten session history, and show when messages are read` | Review clean, CI green       |
| PR-B   | How the page is laid out      | 2                       | Layout only, no data change          | PR-A                          | Base `main`; branch `feat/calm-agent-sessions-page`; subject `feat(calm-agent-sessions): lay out the session page as cards`                                     | Review clean, CI green       |
| PR-C   | Questions are quick to answer | 3                       | Question contract, guidance and card | PR-A                          | Base `main`; branch `feat/calm-agent-sessions-questions`; subject `feat(calm-agent-sessions): offer fixed answers for a quantity`                               | Review clean, CI green       |
| PR-Z   | Sync and archive              | 4                       | Closes the change                    | All others                    | Base `main`; branch `docs/calm-agent-sessions-archive`; subject `docs(calm-agent-sessions): sync specs and archive`                                             | Strict validation, CI green  |

## 1. History titles, groups and delivery marks

- PR delivery: PR-A.

- [x] 1.1 Title proposals from their structured values, with unit and PostgreSQL tests.

- [x] 1.2 Group what an agent did between messages, with a seeded sequence test.

- [x] 1.3 Open the group around an entry that a link moves to.

- [x] 1.4 Show Sent, Delivered · unread and Read on the operator's messages and answers.

## 2. Session page layout

- PR delivery: PR-B.

- [x] 2.1 Add the spec delta for the layout.

- [x] 2.2 Header and conversation as cards, with filters and panels only when they hold something.

- [x] 2.3 Say what a session with no entries is doing, and always show a waiting session's question.

## 3. Question card

- PR delivery: PR-C.

- [x] 3.1 Add the spec delta for fixed quantity answers.

- [x] 3.2 Let a number step carry suggested values, and guide agents to give them.

- [x] 3.3 Show the question once, with its answer beside its picture.

## 4. Sync and archive

- PR delivery: PR-Z.

- [x] 4.1 Sync the delta into the main specs, validate strictly and archive the change.
