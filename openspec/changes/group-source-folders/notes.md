# Implementation notes

## Open items

- The BI-052 session answered on 2026-12-15: it leaves the `agents`, `media` and `processing` folders to task 3, to start after its archive PR merges, and it does not touch `agents/shared-vm`.
- The `inject-the-clock` session answered on 2026-12-15: its open #903 edits the shared-vm entry points, and its later PR-E converts the shared-vm files. Task 2 runs after #903 merges and before PR-E starts; that session was told.
- Open for Mitch, not blocking: whether `clock-rule.json`'s `entryPoints` should match a pattern such as `*-main.ts`. The clock session advises against a pattern for `legacy`, which its PR-F deletes.
- Candidates left out of this change are listed in [the design](design.md#candidates-not-planned-here).

## Plan review

### Adversarial pass before round 1 (2026-12-15)

Tried to break the plan against the tree at `fcdd32ef2`:

- Group sizes against the minimum. `shared-vm`'s `evidence` and `media`'s `figure-renders` have three source files each, under the first draft's minimum of four. The minimum is now three, since both are clear prefix families.
- The import rule. No file in `frontend/src/components/processing` imports with `../`, so `./` or `#/` covers every rewrite.
- Readers of frontend paths outside the folder: `frontend/tests/fixtures/processing.html`, `tooling/test-budgets/allow.json`, `frontend/src/test/processing-workspace.tsx`, `frontend/ARCHITECTURE.md` and `docs/agent-sessions.md`. Task 1.4 covers them; the `fixtures` folder itself does not move.
- Rules owned by other changes. Both owning sessions answered; their constraints (rename-only for the clock list, `table-ownership.json` file entries, ordering around #903, PR-E and BI-052's archive) are in the design and the task prerequisites.
- Files added between plan and move. Each move reclassifies on its own base.

Nothing else found.
