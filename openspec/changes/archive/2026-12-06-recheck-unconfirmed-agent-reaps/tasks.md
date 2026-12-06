# Implementation and delivery tasks

## Plan context

Change name: `recheck-unconfirmed-agent-reaps`. Proposal, design and the `processing-agent-sessions` delta in this change. Linked BI items: None.

## Completion and commit ordering

Check off a completed action before committing it, in the same commit as the work. Leave review, publication, CI and merge unchecked until they happen.

## Task map and dependencies

Two tasks: the removal probe retries for its budget, and the running worker rechecks slots it is not driving. The second uses the same release as startup and does not depend on a new package. Both ship in one PR because a late receipt is only cleared when both are present.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | A late removal receipt releases the slot without restarting the worker | Tasks 1 and 2 | The retry and the later check are one recovery path | None. Builds on the existing held-capacity check | Base `interactive-app`, branch `feat/recheck-unconfirmed-agent-reaps`, subject `feat(recheck-unconfirmed-agent-reaps): release a confirmed agent slot without restarting`. Published as <https://github.com/MitchReyno/InvenTree-Importer/pull/308> | Process tests in `stale-slots.test.ts`, typecheck, and the existing startup cases in that file |

## 1. Ask again within the removal budget

- PR delivery: PR-A.

- Outcome: A removal probe that misses the receipt asks the next relay until the 45 second budget ends. The first confirmation releases the slot through the turn's own settlement.

- Scope and approach: `probeTerminal` in `shared-vm/coordinator.ts`. Other probes keep the first answer.

- Prerequisites: None.

- Acceptance: Scenario "A dropped removal probe is asked again".

- TDD approach: The new process test fails while the first dropped probe ends the check. After the change it releases the slot and records `agent_cancelled`.

- Verification: `tests/process/stale-slots.test.ts` on the process tier.

- Risks and decisions: None.

- [x] 1.1 Confirm the probe returns on the first error and that the 45 second budget is already the signal passed for a reap.

- [x] 1.2 Add the dropped-probe process test. Its first run, with the retry already in place, released the slot; the diagnostic assertion was corrected to `agent_cancelled`. A separate pre-fix run was not taken.

- [x] 1.3 GREEN: retry until the budget ends, and see that test release the slot.

- [x] 1.4 Keep the non-reap probe on its first answer.

## 2. Recheck a settled slot while the worker stays up

- PR delivery: PR-A.

- Outcome: A worker that stays up releases a slot it is not driving once the guest confirms removal, and keeps serving when the receipt is still absent.

- Scope and approach: `recheckSettledCapacity` over `recoverHeldCapacity`, called from the session worker loop, skipping attempt ids in the turn tracker. Startup refusal is unchanged.

- Prerequisites: Task 1's probe retry, so one confirmation path serves both the turn and the later check.

- Acceptance: Scenarios "The same worker confirms a reap it already missed", "No receipt yet" and "A turn still in flight is not probed".

- TDD approach: The process test records `agent_reap_pending` with the slot still held, then answers a later probe. Before the recheck the slot stays held. After it, the same process releases the slot and keeps that diagnostic.

- Verification: the same process file, plus the existing startup tests in it.

- Risks and decisions: The 15 second interval is the assumption in the proposal.

- [x] 2.1 Confirm startup still uses `requireFreeCapacity` and that a live recheck must not.

- [x] 2.2 Add the later-confirmation process test. With the recheck in place it recorded `agent_reap_pending` and then released the slot. A separate pre-fix run was not taken.

- [x] 2.3 GREEN: the running worker releases it and logs `held_capacity_released`.

- [x] 2.4 Update the agent architecture note so a held slot is no longer described as waiting only for the next start.

- [x] 2.5 Record the process-tier result and its limits in the PR.

## Delivery evidence and lifecycle follow-up

PR-A is <https://github.com/MitchReyno/InvenTree-Importer/pull/308>. A second local review found nothing further. Not merged. No BI index row. Archive only after merge, when asked.
