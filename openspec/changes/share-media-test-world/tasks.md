# Implementation and delivery tasks

## Plan context

- Change name: `share-media-test-world`.
- Linked items: None. Test-only refactor with no index item.
- Artifacts: `proposal.md`, `design.md`. `skip_specs: true`.
- Reuse decision: a support fixture, on the pattern of `mediaScopeFixture`.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                        | Prerequisites |
| ---- | ---------------- | ------------------------------ | ------------- |
| 1    | Test refactor    | Media tests share `mediaWorld` | None          |
| 2    | Sync and archive | Change archived                | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work                                                           | Task/checklist coverage | Why this boundary is sensible       | Prerequisites and merge order | Base, branch and subject                                                                                                    | Verification and merge gates                                                                                              |
| ------ | ----------------------------------------------------------------------------------- | ----------------------- | ----------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The helper and the seven files that use it                                          | Task 1                  | One behavior-preserving test change | None                          | Base `main`; branch `refactor/share-media-test-world`; subject `refactor(share-media-test-world): share a media test world` | Typecheck, lint, the affected files, review, CI. Full PostgreSQL and process tiers run in CI                              |
| PR-Z   | Archive the change. Fully archived only after merge and post-merge checkout cleanup | Task 2                  | No delta specs to sync              | PR-A merged                   | Base `main`; branch `docs/share-media-test-world-archive`; subject `docs(share-media-test-world): archive the change`       | Overlap check, strict validation, no unchecked box outside this task, review, CI; post-merge checkout cleanup after merge |

## 1. Share the media test world

- PR delivery: PR-A.

- Outcome: The repeated media database, blob store and role setup lives in `mediaWorld`.

- Scope and approach: `intake-server/tests/support/media-world.ts`, the seven test files named in the proposal, and one sentence in `intake-server/TESTING.md`.

- Prerequisites: None.

- Acceptance: Those tests no longer import the setup modules they only used to build that world. Grants, connection limits and assertions stay as they were. `close()` drops roles the helper created.

- TDD approach: Existing functional and integration tests characterize the behavior. A new unit test cannot import the helper. Verification is those files, plus typecheck and lint.

- Verification: `pnpm typecheck:intake`, `pnpm lint:readability`, and `pnpm db:intake test:files` for the seven files. The full tiers are left to CI.

- Risks and decisions: None beyond the design.

- [x] 1.1 Add `mediaWorld`, `openMediaRole` and `dropMediaRoles`.

- [x] 1.2 Move the seven test files onto the helper, keeping each test's grants, limits and assertions.

- [x] 1.3 Note the helper in `intake-server/TESTING.md`.

- [x] 1.4 Typecheck, lint, and run the affected files.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change is moved to `openspec/changes/archive/`. There are no delta specs. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Task 1 is complete and PR-A has merged.

- Verification: `pnpm openspec:overlap --change share-media-test-world`, strict validation, no unchecked box outside this task, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 2.2 Run `pnpm openspec:overlap --change share-media-test-world`. This change has no delta specs to sync.

- [ ] 2.3 Record final open items in `notes.md` and archive the change.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
