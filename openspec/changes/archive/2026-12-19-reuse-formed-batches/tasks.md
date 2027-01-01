# Implementation and delivery tasks

## Plan context

- Change name: `reuse-formed-batches`.
- Linked items: None. Test runtime, with no index item.
- Artifacts: `proposal.md`, `design.md`. `skip_specs: true`.
- Reuse decision: `CREATE DATABASE ... TEMPLATE`, as `isolatedDatabase` does, with a new role set per copy.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                        | Prerequisites                            |
| ---- | ---------------- | -------------------------------------------------------------- | ---------------------------------------- |
| 1    | Test support     | Later `formedBatch` calls clone a sealed lead                  | None                                     |
| 2    | Test timing      | The protected-host and no-receipt cases stop sitting out 45s   | None                                     |
| 3    | Test layout      | `lot-groups` and `stage-briefs` each become two or three files | PR-A, so the split files share the clone |
| 4    | Test layout      | Shards are assigned by duration                                | Task 3                                   |
| 5    | Sync and archive | Change archived                                                | PR-A, PR-B, PR-C and PR-D merged         |

## PR delivery map

| Bundle | Outcome and included work                                                           | Task/checklist coverage | Why this boundary is sensible                                                            | Prerequisites and merge order            | Base, branch and subject                                                                                                           | Verification and merge gates                                                                                                    |
| ------ | ----------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Seal and clone a `formedBatch`                                                      | Task 1                  | The clone is the large cut. The waits do not depend on it.                               | None                                     | Base `main`; branch `test/reuse-formed-batches`; subject `test(reuse-formed-batches): clone a sealed batch for later cases`        | The new file, the continuation, lot-groups and stage-briefs files, typecheck and lint. Full tiers in CI. Review, then CI.       |
| PR-B   | Shorten the two 45s waits that outlive a refusal                                    | Task 2                  | One policy test and one worker env. Production defaults stay.                            | None. Can follow PR-A or land beside it. | Base `main`; branch `test/reuse-formed-batches-waits`; subject `test(reuse-formed-batches): stop two tests sitting out a 45s wait` | The protected-host case and the no-receipt stale-slot case. The late-proof and DBOS-shutdown cases stay slow. Full tiers in CI. |
| PR-C   | Split `lot-groups` and `stage-briefs` into two or three files                       | Task 3                  | The clone removes the repeated lead. The split is what lets the second worker take half. | PR-A                                     | Base `main`; branch `test/reuse-formed-batches-split`; subject `test(reuse-formed-batches): split the two wide processing files`   | The same cases, the placement check, and the shard-list check. Full tiers in CI.                                                |
| PR-D   | Assign shards by duration                                                           | Task 4                  | A count split still leaves one long file setting the shard.                              | PR-C                                     | Base `main`; branch `test/reuse-formed-batches-shards`; subject `test(reuse-formed-batches): assign shards by duration`            | The collection check still sees every file, once each. Full tiers in CI.                                                        |
| PR-Z   | Archive the change. Fully archived only after merge and post-merge checkout cleanup | Task 5                  | No delta specs to sync                                                                   | PR-A, PR-B, PR-C and PR-D merged         | Base `main`; branch `docs/reuse-formed-batches-archive`; subject `docs(reuse-formed-batches): archive the change`                  | Overlap check, strict validation, no unchecked box outside this task, review, CI; post-merge checkout cleanup after merge       |

## 1. Clone a sealed formed batch

- PR delivery: PR-A.

- Outcome: A later `formedBatch` with the same options clones the sealed lead instead of running it again. An edit on one copy stays there.

- Scope and approach: `tests/support/database.ts`, `tests/support/processing.ts`, `tests/support/formed-batch-template.ts`, `tests/support/lot-pipeline.ts`, the new integration test, its placement entry, and `intake-server/TESTING.md`.

- Prerequisites: None.

- Acceptance: The new test passes. A continuation, lot-groups and stage-briefs case still pass. Calls with images, a store, a fixture or a lead hook still form their own database.

- TDD approach: The new test fails while every call forms a new batch, because the two batch ids differ. It passes once the second call is a clone.

- Verification: `pnpm db:intake test:files` on the new file, `src/agents/session-continuation-groups.integration.test.ts`, and one case each of `tests/processing/lot-groups.functional.test.ts` and `tests/processing/stage-briefs.integration.test.ts`. `pnpm typecheck:intake` and `pnpm lint:readability`. The full tiers are left to CI.

- Risks and decisions: Copies share a media store id and do not write blobs. Several copies do not share a role.

- [x] 1.1 Seal a cacheable `formedBatch` and clone it for a later call.

- [x] 1.2 Cover an edit that stays on the first copy, and record the database in `intake-server/TESTING.md`.

## 2. Stop two cases sitting out 45 seconds

- PR delivery: PR-B.

- Outcome: The malformed protected-host case and the no-receipt stale-slot case finish when the refusal is known. Production waits stay 45s.

- Scope and approach: End the removal-proof wait in the malformed protected-host case in `shared-vm-policy.functional.test.ts`. Read `reapCheckMs` from an env in `session-worker-main.ts`, set only by the no-receipt case in `stale-slots.functional.test.ts`.

- Prerequisites: None.

- Acceptance: Both cases still prove the guest writes nothing, and that a missing receipt keeps the slot. The late-proof case still asserts the 30s bound. The stopping-worker case still waits 12s. `FAST_CLOCK_SPEED` stays 3.

- TDD approach: The cases already fail the clock if the wait is the production default. Shortening the injected budget makes them return. No new product behavior.

- Verification: `pnpm db:intake test:files` on `src/agents/shared-vm/shared-vm-policy.functional.test.ts` and `src/agents/stale-slots.functional.test.ts`.

- Risks and decisions: An env that production can set would change a safety budget. Unset means 45s.

- [x] 2.1 End the malformed protected-host case's removal-proof wait once the guest has refused.

- [x] 2.2 Pass a short reap budget only for the no-receipt stale-slot worker.

## 3. Split the two wide files

- PR delivery: PR-C.

- Outcome: `lot-groups` and `stage-briefs` each occupy more than one worker. The cases are unchanged.

- Scope and approach: Split each file into two or three. A functional shard runs two files at a time, and one file currently holds its worker for the whole run.

- Prerequisites: PR-A. The clone is what removes the repeated lead. A split alone does not.

- Acceptance: The same cases run, each once. The placement and shard-list checks still pass.

- TDD approach: Not applicable. The cases already exist.

- Verification: `pnpm db:intake test:files` on the new files, then `node tooling/test-placement/node-collection.cjs`.

- Risks and decisions: Splitting `session-continuation-groups` does not help. Its time is the repeated lead, which the clone removes.

- [x] 3.1 Split `lot-groups.functional.test.ts` into two or three files.

- [x] 3.2 Split `stage-briefs.integration.test.ts` into two or three files.

## 4. Assign shards by duration

- PR delivery: PR-D.

- Outcome: A shard's files take a similar time. A count split no longer leaves one long file setting the shard.

- Scope and approach: Replace Vitest's count split for the intake integration and functional shards with an assignment by recorded duration. Every file still runs once.

- Prerequisites: Task 3. Until the wide files are split, balancing cannot get under a single file of about five minutes.

- Acceptance: The collection check sees every file, once, and no shard is left out.

- TDD approach: The collection check fails a file run twice or not at all.

- Verification: `node tooling/test-placement/node-collection.cjs`. The full tiers stay in CI.

- Risks and decisions: Durations move. The assignment uses the last recorded times, and a new file starts with no history.

- [x] 4.1 Assign the intake integration and functional shards by duration.

## 5. Archive the change

- PR delivery: PR-Z.

- Outcome: The change is archived after PR-A, PR-B, PR-C and PR-D have merged. There are no delta specs to sync.

- Scope and approach: Follow `openspec/schemas/bench-intake/guides/archive.md`, including post-merge checkout cleanup after the archive PR merges.

- Prerequisites: PR-A, PR-B, PR-C and PR-D merged.

- Acceptance: No delta specs. Validation is strict. No box outside this task is unchecked.

- TDD approach: Not applicable. This archives a change that already landed.

- Verification: `pnpm openspec:overlap --change reuse-formed-batches` and `openspec validate reuse-formed-batches --strict`.

- Risks and decisions: None.

- [x] 5.1 Archive `reuse-formed-batches` after PR-A, PR-B, PR-C and PR-D merge, with no spec sync.
