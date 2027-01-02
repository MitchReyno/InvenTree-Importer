# Implementation and delivery tasks

## Plan context

- Change name: `remove-dbos`.
- Related changes: `bi-033-provision-grants-once` (active, scheduler parts held).
- Artifacts: [README.md](README.md) (the decision), [proposal.md](proposal.md), [design.md](design.md) and the delta specs under `specs/`.
- Reuse decision: no package; the app's own lock, pass and lifecycle helpers.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work.

## Task map and dependencies

| Task | Type             | Outcome                                              | Prerequisites         |
| ---- | ---------------- | ---------------------------------------------------- | --------------------- |
| 1    | Refactor and fix | Sessions start from the app's rows                   | The plan merged       |
| 2    | Refactor and fix | Apply runs from the app's rows, one runner at a time | Task 1 merged         |
| 3    | Removal          | Nothing of DBOS is left in code, data or setup       | Task 2 merged         |
| 4    | Sync and archive | Specs synced and change archived                     | Every other PR merged |

## PR delivery map

All branches target `main`. The plan itself merges first, as its own docs PR.

| Bundle | Outcome and included work                    | Task/checklist coverage | Why this boundary is sensible                                                                 | Prerequisites and merge order | Subject                                                               | Verification and merge gates                                         |
| ------ | -------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| PR-A   | The session worker without DBOS              | Task 1                  | Sessions need least from DBOS, so the pattern is proved where a mistake can't reach InvenTree | The plan merged               | `refactor(remove-dbos): start sessions from their own rows`           | Independent review, CI green; fixes #753                             |
| PR-B   | The apply runner without DBOS, with its lock | Task 2                  | The riskiest part, reviewed alone                                                             | PR-A merged                   | `refactor(remove-dbos): run apply dispatches from their own rows`     | Independent review, CI green; fixes #1352 and #1916                  |
| PR-C   | The leftovers and BI-033's plan              | Task 3                  | Only removal, once nothing starts DBOS                                                        | PR-B merged                   | `refactor(remove-dbos): drop the outbox, scheduler login and package` | Independent review, CI green; fixes #1228                            |
| PR-Z   | Sync delta specs and archive                 | Task 4                  | Closes the change                                                                             | Every other bundle merged     | `docs(remove-dbos): sync specs and archive`                           | Overlap check, strict validation, no unchecked box, review, CI green |

## 1. Sessions start from their own rows

- PR delivery: PR-A.

- Outcome: the session worker starts, resumes and recovers every turn with no DBOS process, connection or workflow.

- Scope and approach: design D1 to D3. `session-execution.service.ts`, `session-worker-main.ts`, `turn-claim.service.ts`, the slot and session reads, `processing/delivery.service.ts` and `tests/support/session-scheduler.ts`.

- Prerequisites: the plan merged.

- Acceptance: the `processing-coordination` and `processing-agent-sessions` deltas, and every rule in the tests it replaces.

- TDD approach: #753's two cases and the sequence test are written first. The #753 and blocked-head cases fail on `main`.

- Verification: design's verification strategy for sessions, and the worker's functional files.

- Risks and decisions: design's long claims.

- [ ] 1.1 RED: #753's cases, a worker with more than 50 older sessions it can't run, and another profile's session ahead.

- [ ] 1.2 Claim in the pass and drive beside it, with the scan's rules, the minute's wait, and the slot claim no longer asking who is ahead.

- [ ] 1.3 Show `worker_version_conflict` for a first turn of another handler version.

- [ ] 1.4 The sequence test, with events between two claims of a pass, and mutations that prove it.

- [ ] 1.5 Remove the worker's DBOS launch, scheduler pools and dispatcher, and rework raw output's connection budget.

- [ ] 1.6 Port the scheduler tests and the slot tests that assert who is ahead, listing where each rule went, and prove a killed worker's queued and running sessions with real processes.

- [ ] 1.7 Update the worker, agents, processing and diagnostics guides.

## 2. Apply runs from its own rows

- PR delivery: PR-B.

- Outcome: one runner for a deployment takes dispatches in order, and none is left queued or running for ever.

- Scope and approach: design D4 to D7. `runner-main.ts`, `runner.service.ts`, `dispatch-wait.ts`, `runner-lifecycle.ts`, `dispatches.repository.ts`, `execution/supervisor.ts`, `execution/worker-main.ts` and the page's `RoundOutcome.tsx`.

- Prerequisites: PR-A merged.

- Acceptance: the `apply-execution` delta, and every rule in the tests it replaces.

- TDD approach: #1352's and #1916's cases first, failing on `main`.

- Verification: design's verification strategy for apply and processes.

- Risks and decisions: design's child that never stops.

- [ ] 2.1 RED: a permanent refusal before and after the claim, cancelling a refused and an interrupted run from the page, a refusal after an older cancellation, and a second runner during apply.

- [ ] 2.2 The runner's lock and its fence, what losing it does, and each child's check of its dispatch or file request.

- [ ] 2.3 The loop, the start-up inspection under the writer's lock, the held host claim, and settling a dispatch that can't run.

- [ ] 2.4 The migration for dispatches DBOS had taken, and its test.

- [ ] 2.5 The sequence test, with a kill at each point of an attempt, and mutations that prove it.

- [ ] 2.6 The process tests: kill and restart during apply, a second runner, a lost lock noticed and not, a child held before its writer lock, and a stop during a wait and during apply.

- [ ] 2.7 Remove the runner's DBOS launch and `TODO(#1352)` and `TODO(#1916)`, and update the execution and live app guides.

## 3. Nothing of DBOS is left

- PR delivery: PR-C.

- Outcome: no code, table the app reads, login, setting, test rule or guide exists for DBOS.

- Scope and approach: design D8.

- Prerequisites: PR-B merged.

- Acceptance: the `operations-backup-restore` and `provider-runtime` deltas; a search for DBOS finds only archived changes, applied migrations and the note on dropping its schema.

- TDD approach: removal; the migration and the archive format get tests first.

- Verification: an upgraded database and a retained `pnpm dev` state both start. Backup round trip.

- Risks and decisions: a retained runner config must still be read.

- [ ] 3.1 The migration, and every reader of the outbox and the two columns moved to the command's ID.

- [ ] 3.2 The archive format, without the scheduler.

- [ ] 3.3 Remove the scheduler login, URLs and connection limits from setup, operations, deployment and `pnpm dev`, with every retained config and state file still read (design D8).

- [ ] 3.4 Remove the package, its test support, and its rules in test placement, obligations and the development wipe.

- [ ] 3.5 Take the scheduler parts and `outbox` grants out of `bi-033-provision-grants-once`'s plan and delta spec, and lift its hold.

- [ ] 3.6 Update the guides, with how to drop the old schema.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are in the main specs, every box is checked, and the change is in `openspec/changes/archive/`.

- Prerequisites: every other task is complete and every other PR has merged.

- Verification: `pnpm openspec:overlap --change remove-dbos`, strict validation, no unchecked box in the PR head's `tasks.md`. After the merge, follow `openspec/schemas/bench-intake/guides/archive.md` for cleanup.

- [ ] 4.1 Reconcile `tasks.md`, run the overlap check, sync the specs, record final open items in `notes.md`, archive the change and repair links.
