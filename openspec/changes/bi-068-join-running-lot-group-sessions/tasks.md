# Implementation and delivery tasks

## Plan context

- Change name: `bi-068-join-running-lot-group-sessions` (appears in every delivering branch and commit/PR subject).
- Related changes: [`revalidate-stale-lots-in-session`](../archive/2027-01-02-revalidate-stale-lots-in-session/), which comes first; [`join-lots-mid-turn`](../join-lots-mid-turn/), which follows.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [delta spec](specs/processing-agent-sessions/spec.md).
- Reuse decision: no package. The claim, the opening's lot sections, the wake sweep and the failed-group sweep are extended.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                        | Prerequisites                                           |
| ---- | ---------------- | -------------------------------------------------------------- | ------------------------------------------------------- |
| 1    | Behavior         | A session introduces a lot added to it, or releases it         | `revalidate-stale-lots-in-session` PR-C and PR-D merged |
| 2    | Behavior         | The claim adds late lots, under the finished-session setting   | 1                                                       |
| 3    | Behavior, UI     | The setting's control, the history entry and the wait's reason | 2                                                       |
| 4    | Live check       | Joins on a real VM session, with their token cost              | 3, and Mitch's go-ahead                                 |
| 5    | Sync and archive | Specs synced and change archived                               | Every other PR merged                                   |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                      | Prerequisites and merge order                 | Base, branch and subject                                                                                                                                                               | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The join table and everything a session does with a joined lot                                                            | 1                       | Complete on its own and unreachable until PR-B, so it can be reviewed without risk | `revalidate-stale-lots-in-session` PR-C, PR-D | Base `main`; branch `feat/bi-068-join-running-lot-group-sessions-introduce`; subject `feat(bi-068-join-running-lot-group-sessions): introduce a joined lot in the session's next turn` | Task 1's checks, review, CI green                                                                                           |
| PR-B   | The claim's choice, the setting's server side and the sequence test                                                       | 2                       | The one place the behaviour turns on, with the test of its orderings               | PR-A                                          | Base `main`; branch `feat/bi-068-join-running-lot-group-sessions-claim`; subject `feat(bi-068-join-running-lot-group-sessions): add late lots to existing sessions`                    | Task 2's checks, the sequence test at the deep profile, review, CI green                                                    |
| PR-C   | What the operator sees                                                                                                    | 3                       | The only UI work, with one demo                                                    | PR-B                                          | Base `main`; branch `feat/bi-068-join-running-lot-group-sessions-ui`; subject `feat(bi-068-join-running-lot-group-sessions): show and set how late lots join`                          | Task 3's checks, demo recording, review, CI green                                                                           |
| PR-D   | The live check's record and any wording it calls for                                                                      | 4                       | Needs a real VM and provider use                                                   | PR-C                                          | Base `main`; branch `docs/bi-068-join-running-lot-group-sessions-vm-check`; subject `docs(bi-068-join-running-lot-group-sessions): record the live check`                              | The record, review, CI green                                                                                                |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 5                       | Closes the change once all delivered work has merged                               | Every other bundle merged                     | Base `main`; branch `docs/bi-068-join-running-lot-group-sessions-archive`; subject `docs(bi-068-join-running-lot-group-sessions): sync specs and archive`                              | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. A session introduces a lot added to it

- PR delivery: PR-A.

- Outcome: a lot with a join row wakes its session, is introduced by the next turn, and given a new session if that turn fails, with its first session put back as it was (design D2, D6).

- Scope and approach: the migration for `processing_lot_join` with its guard and grants; the helper for "waiting to be introduced" and its SQL twin; `resumeOwed`, `resumeWithdrawn` and `groupNeedsWake` (`agents/session/lot-delivery.service.ts`), `selectPendingGroups`, `claimTurn`, `openingChanged` and settlement; `memberClaim`; the resumed prompt with `groupBrief`; D6's helper in settlement and `interruptSessionState`, and the release in `settleFailedGroups`' sweep; `sessionSlotsToSpare`; `canCancelProcessingAttempt`; the synthetic driver, which must work on lots a resumed turn introduces.

- Prerequisites: `revalidate-stale-lots-in-session` PR-C and PR-D.

- Acceptance: "A joined lot is introduced by the session's next turn", "A failed introduction leaves the session as it was", "Nothing about a lot counts for its session until it is introduced" and "Lots that join before the first conversation are part of the opening".

- TDD approach: RED: PostgreSQL cases that seed a joined lot in a queued, waiting and finished session and expect a wake, a prompt with only that lot's section, and a mark after settlement. Then a put-back turn and a startup timeout (still owed), a held lot (no wake), a lot gone before the claim (idled) and before the send (put back), Cancel before the wake, a joined lot that asks a question in a turn that ends normally (waiting for the answer), a lot that left after a put-back turn and a later turn that crashes (settles as today), and a session with no join rows, unchanged. D6's rule is one table test: every ending in `classifyTurnEnd` and a lost worker, each with and without other work, with done, held, waiting and unfinished lots beside the joined one, compared with the state before the join once the release and the next wake sweep have run. It includes a joined lot that asked a question, was held or left before its turn, and expects no further turn.

- Verification: the new cases and the existing lot-group, turn-claim and settlement files in CI; `pnpm test`; `pnpm test:obligations`.

- Risks and decisions: the claim's role runs the release and the worker's role the restore, so the tests use those roles.

- [ ] 1.1 Recheck design D2, D3 and D6 against `memberClaim`, the release paths and "Lots leave a group only for these causes" as `revalidate-stale-lots-in-session` merged them, and correct the design first. List every reader of memberships (`grep -rn "memberWork(\|attemptMembers(\|processing_attempt_lot\|processing_lot_work" intake-server/src`) and of the turn count (`grep -rn "turnCount\|turn_count" intake-server/src`) and say for each whether a lot not yet introduced changes it.

- [ ] 1.2 RED: add the cases above and see them fail for the expected reason.

- [ ] 1.3 GREEN: the migration, the helper and every reader and writer.

- [ ] 1.4 Update `intake-server/src/processing/ARCHITECTURE.md` and `intake-server/src/agents/ARCHITECTURE.md`.

- [ ] 1.5 Verify acceptance, the named checks and the impact analysis.

## 2. The claim adds late lots

- PR delivery: PR-B.

- Outcome: `claimGroup` joins lots to a session, sets them aside for a running one, or forms a group (design D1, D3, D4, D5).

- Scope and approach: the pure choice over candidate sessions; the terms both sides are compared by, built from the settings, the step text the lot was queued with and its mode, without preparing an input; the join's writes beside `createLotGroupAttempt`; the settings column, contract field and default; the frontend draft carrying the field unchanged.

- Prerequisites: 1.

- Acceptance: "A late lot joins an existing session between turns"; "Which sessions can take a late lot"; "Some queued lots always get a new session"; "A late lot waits for a session's turn to end", except its shown reason; "Finished sessions take late lots by setting", except its control; the three modified requirements.

- TDD approach: RED: a decision table for the choice (each state, room, each compared field, the setting's three values either side of an hour, a lot that was there before, failed before, failed to be introduced or was started fresh; a session whose last turn was a failed introduction; step text saved before and after queueing; a mix of lots that may and may not join); PostgreSQL cases for the writes, for a real Start fresh of an active lot (its times are equal), for a set-aside lot not blocking lots with other terms, and for joining a queued session with no slot free. Then the seeded sequence test (design, "Verification strategy").

- Verification: those files in CI, the sequence test at `TEST_PROFILE=deep`, and `lot-groups.functional.test.ts` extended with a late lot on a finished session and added to `processing-stages` in `tooling/test-obligations/register.json`; `pnpm test`; frontend typecheck.

- Risks and decisions: existing claim tests that expect a second session may now see a join. Each changed expectation is checked against the spec, not only updated.

- [ ] 2.1 Confirm the fields a turn takes from its session's input, and that the comparison covers each.

- [ ] 2.2 RED: the decision table and the PostgreSQL cases.

- [ ] 2.3 GREEN: the choice, the join, the setting's server side.

- [ ] 2.4 The seeded sequence test, with events injected in every gap the design lists.

- [ ] 2.5 The functional test and its register entry.

- [ ] 2.6 Correct the comments that say a sealed group takes no more lots, and the package architecture files.

- [ ] 2.7 Verify acceptance, the named checks and the impact analysis.

## 3. What the operator sees

- PR delivery: PR-C.

- Outcome: the control, the history entry and the reason a lot waits (design D7).

- Scope and approach: `SessionsForm.tsx`, `settings-fields.ts` and `page-draft.ts`; the history entry in `contracts/src/sessions.ts` and `agents/tools/history-entries.service.ts`; a wait reason on an unclaimed job, from the claim's own choice function, read only when the batch has a running session of that stage with room.

- Prerequisites: 2.

- Acceptance: the setting's requirement, "Session history shows late lots", and the shown reason in "A lot arrives during a turn".

- TDD approach: RED: component tests for the control, its save and its undo; a history read through two lots of one session; the job read for a lot set aside, a lot waiting for the quiet period and a lot Match holds.

- Verification: frontend typecheck, lint, tests and build; `e2e/journeys/settings.spec.ts` extended; the history and job-read files in CI; a demo recording on the PR.

- Risks and decisions: the reason and the claim use one function, so they can't disagree.

- [ ] 3.1 RED: the cases above.

- [ ] 3.2 GREEN: the control, the entry and the reason.

- [ ] 3.3 The demo recording.

- [ ] 3.4 Verify acceptance, the named checks and the impact analysis.

## 4. Live VM check

- PR delivery: PR-D.

- Outcome: a real resumed session works on a joined lot, and the cost is known.

- Scope and approach: one small batch on the paired VM. A lot joins a finished Research session and a finished Images session; a lot arrives during a turn; the same kind of lot runs with the setting on Never. Record the outputs, whether earlier lots' outputs changed, how long the waiting lot waited, and input, cached and output tokens for the join and for the new session.

- Prerequisites: 3, and Mitch's go-ahead for the VM run.

- Acceptance: "Introduced on a resumed conversation" and "A lot arrives during a turn", on Claude; on Codex if it is signed in.

- TDD approach: none; this is evidence from a live provider.

- Verification: the record in `notes.md`, with what was not run.

- Risks and decisions: if joining a finished session clearly costs more than a new one, ask Mitch whether "Always" stays the default.

- [ ] 4.1 Get the go-ahead and confirm no other session is using the VM.

- [ ] 4.2 Run the check and record it.

- [ ] 4.3 Fix any wording it calls for, or record why none is needed.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-068-join-running-lot-group-sessions`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 5.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 5.2 Run `pnpm openspec:overlap --change bi-068-join-running-lot-group-sessions`, then sync the delta specs into the main specs. "Lots leave a group only for these causes", which `revalidate-stale-lots-in-session` adds, must then also name a joined lot whose introduction failed.

- [ ] 5.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
