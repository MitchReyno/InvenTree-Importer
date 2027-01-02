# Implementation and delivery tasks

## Plan context

- Change name: `calm-processing-overview`.
- Related changes: [calm-agent-sessions](../archive/2027-01-02-calm-agent-sessions/proposal.md).
- Artifacts: [proposal](proposal.md), [design](design.md), [spec delta](specs/processing-workspace/spec.md).
- Reuse decision: existing reads, cards and menu.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                                       | Prerequisites         |
| ---- | ---------------- | ------------------------------------------------------------- | --------------------- |
| 1    | Feature          | The Overview leads with progress and what needs the operator  | None                  |
| 2    | Feature          | Activity names what was done, and batch actions sit in a menu | None                  |
| 3    | Sync and archive | Specs synced and change archived                              | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work     | Task/checklist coverage | Why this boundary is sensible    | Prerequisites and merge order | Base, branch and subject                                                                                                                               | Verification and merge gates |
| ------ | ----------------------------- | ----------------------- | -------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| PR-A   | Overview layout               | 1                       | One page's layout, no new data   | None                          | Base `main`; branch `feat/calm-processing-overview`; subject `feat(calm-processing-overview): lead with progress and what needs you`                   | Review clean, CI green       |
| PR-B   | Activity words and batch menu | 2                       | Small, and apart from the layout | PR-A                          | Base `main`; branch `feat/calm-processing-overview-words`; subject `feat(calm-processing-overview): name what agents did, and fold batch actions away` | Review clean, CI green       |
| PR-Z   | Sync and archive              | 3                       | Closes the change                | All others                    | Base `main`; branch `docs/calm-processing-overview-archive`; subject `docs(calm-processing-overview): sync specs and archive`                          | Strict validation, CI green  |

## 1. Overview layout

- PR delivery: PR-A.

- [x] 1.1 Progress across the top, with Pause all and each step under its segment.

- [x] 1.2 Needs you first, with Processing's items and a count for each other tab.

- [x] 1.3 Sessions and a one-line instruction field beside it, with session links in line.

- [x] 1.4 Marks show their word.

## 2. Activity words and batch menu

- PR delivery: PR-B.

- [ ] 2.1 Recent activity names the identity or facts an agent proposed.

- [ ] 2.2 Archive batch moves into a "⋯" menu beside the title.

## 3. Final sync and archive

- PR delivery: PR-Z.

- [ ] 3.1 Sync the delta into the main specs, validate strictly and archive the change.
