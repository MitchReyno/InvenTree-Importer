# Implementation and delivery tasks

## Plan context

- Change name: `join-running-lot-group-sessions` (appears in every delivering branch and commit/PR subject).
- Linked items: see [proposal.md](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [`processing-agent-sessions` delta](specs/processing-agent-sessions/spec.md).
- Reuse decision: extend the existing claim sweep, per-lot sealed inputs, control lane and resume path. No new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                  | Outcome                                                                                                                        | Prerequisites         |
| ---- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| 1    | Migration and media   | A joined lot's media can be pinned and is retained, and a set of sealed versions can be checked against one input's limits     | None                  |
| 2    | Contract and delivery | A session can be told a lot joined, with the instruction, and the synthetic driver works such a lot                            | None                  |
| 3    | Behaviour             | The claim joins a ready lot to an existing session, history shows it, and an unseen lot moves on when the conversation is gone | 1 and 2               |
| 4    | UI and evidence       | Joined lots show in the app, and a real VM session takes one                                                                   | 3                     |
| 5    | Sync and archive      | Specs synced and change archived                                                                                               | Every other PR merged |

Tasks 1 and 2 are independent and can be built in either order.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                | Task/checklist coverage | Why this boundary is sensible                                                       | Prerequisites and merge order | Base, branch and subject                                                                                                                                   | Verification and merge gates                                                                                                                           |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | `media_member_pin` table, its writer, blob retention through it, and the shared limits check over a version set. No caller yet                           | Task 1                  | A migration and one media rule, reviewable alone and inert until the join uses it   | None                          | Base `main`; branch `feat/join-running-lot-group-sessions-member-pins`; subject `feat(join-running-lot-group-sessions): pin a joined lot's media`          | `pnpm test:intake`, the named PostgreSQL files, `pnpm typecheck:intake`, `pnpm lint`, review round with no blocking finding, CI green                  |
| PR-B   | `lot_joined` change kind, control-lane delivery, the instruction in the opening and the resume prompt, and the synthetic driver's re-read. No writer yet | Task 2                  | One contract kind and its delivery, testable by inserting the item                  | None                          | Base `main`; branch `feat/join-running-lot-group-sessions-notice`; subject `feat(join-running-lot-group-sessions): tell a session when a lot joins`        | `pnpm contracts:check`, `pnpm test:intake`, the named PostgreSQL files, `pnpm typecheck`, `pnpm lint`, review round with no blocking finding, CI green |
| PR-C   | The join in the claim, the terms helper, the history read, the conversation-gone requeue, the sequence and barrier tests, docs and architecture notes    | Task 3                  | The behaviour change itself, with the reads and tests that make it visible and safe | PR-A and PR-B merged          | Base `main`; branch `feat/join-running-lot-group-sessions-claim`; subject `feat(join-running-lot-group-sessions): join a ready lot to an existing session` | As PR-B, plus the sequence test's seed search, review round with no blocking finding, CI green including the full intake tiers                         |
| PR-D   | Frontend check of joined lots and the join entry, fixtures, a demo recording if the UI changes, and real-VM evidence                                     | Task 4                  | UI and live evidence, separate from the server rule                                 | PR-C merged                   | Base `main`; branch `feat/join-running-lot-group-sessions-ui`; subject `feat(join-running-lot-group-sessions): show joined lots`                           | `pnpm test`, frontend typecheck, lint and `pnpm build`; VM run with Mitch's go-ahead; review; CI green                                                 |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                                | Task 5                  | Closes the change once all delivered work has merged                                | Every other bundle merged     | Base `main`; branch `docs/join-running-lot-group-sessions-archive`; subject `docs(join-running-lot-group-sessions): sync specs and archive`                | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                            |

Test files passed to `pnpm db:intake test:files --` are named relative to `intake-server`, for example `tests/processing/lot-groups.functional.test.ts`.

## 1. Pin a joined lot's media

- PR delivery: PR-A.

- Outcome: a lot's media versions can be pinned to a membership after the session's command was pinned, blob retention keeps them, and one function checks a set of sealed versions against one input's limits.

- Scope and approach: a new migration for `media_member_pin` (attempt, job, batch, version, blob digest; insert-only; keyed by attempt, job and version), its Drizzle schema in `intake-server/src/media/schema.ts`, a writer in `media/pins.repository.ts` and `media/locked-inputs.service.ts`, grants in `media/grants.ts`, the retention read in `media/blobs/blobs.repository.ts`, and the limits check taken out of the sealing path in `media/inputs.service.ts` so both callers share it. Design decision 6.

- Prerequisites: None.

- Acceptance: design.md state table row for `media_member_pin`; a pinned member version keeps its blob; the command's pin and binding are unchanged by a member pin; the sealing path's limits behave as before through the shared check.

- TDD approach: RED is a PostgreSQL test in which a blob referenced only by a member pin is collected, failing because no such pin exists. The limits check is a behaviour-preserving extraction, covered by the existing sealing tests plus unit tests of the function.

- Verification: `pnpm test:intake`, `pnpm db:intake test:files -- <the media pin, blob retention and input sealing test files>`, `pnpm typecheck:intake`, `pnpm lint`, `pnpm test:obligations`.

- Risks and decisions: whether the `media_command_pin` reads in `processing/attempts/attempt-state.repository.ts` concern only Examine's command (design.md, Risks).

- [ ] 1.1 Read the shared and intake-server code guidelines and testing guides. Confirm every reader of `media_command_pin`, and which limits the sealing path applies to one input, and record both in `notes.md`.

- [ ] 1.2 RED: add the failing retention test for a blob held only by a member pin.

- [ ] 1.3 GREEN: add the migration, schema, grants, writer and retention read.

- [ ] 1.4 Extract the limits check into one function over a version set, with unit tests, and run the existing sealing tests.

- [ ] 1.5 Verify the acceptance points and run the owning checks listed above.

## 2. Tell a session when a lot joins

- PR delivery: PR-B.

- Outcome: a `lot_joined` item on a group's lineage is delivered on the control path with its instruction, wakes an idle session under the existing control-item rule, and is worked by the synthetic driver.

- Scope and approach: the change kind in `contracts/src/sessions.ts`; one helper for the list of control kinds, used by the delivery filter in `intake-server/src/agents/session/group-lanes.repository.ts` and the wake SQL in `agents/session/session-reads.repository.ts`; a helper beside `notifyGroup` in `processing/lot-groups.service.ts`; the instruction sentence in `GROUP_GUIDANCE` and in the resume prompt in `agents/session/session-runner.service.ts`; the member re-read in `agents/session/synthetic-turn.ts`. Design decisions 7 and 8. No wake rule is added.

- Prerequisites: None.

- Acceptance: every scenario of "A session is told when a lot joins", exercised by inserting the item directly.

- TDD approach: RED is a PostgreSQL test in which a finished group with an inserted `lot_joined` item for an active, runnable member is not delivered that item on its next turn, failing because the control filter does not know the kind.

- Verification: `pnpm contracts:check`, `pnpm test:intake`, `pnpm db:intake test:files -- tests/processing/lot-groups.functional.test.ts <and the delivery and synthetic-driver test files touched>`, `pnpm typecheck`, `pnpm lint`.

- Risks and decisions: the existing wake rule must stay as it is for `lot_left` and `match_hold`; the tests below pin it.

- [ ] 2.1 Read the contracts, shared and intake-server guidelines and testing guides. Confirm how `lot_left` is validated, delivered, acknowledged and woken for, and any frontend code that lists revision change kinds.

- [ ] 2.2 RED: add the failing tests.
  - [ ] 2.2.1 Delivery order: `lot_joined` ahead of the lot's own items, and ahead of a later `lot_left`.
  - [ ] 2.2.2 Waking: an idle session whose only runnable member is the joined lot; another member runnable while the joined lot is held; another member runnable after the joined lot was released; a paused batch.
  - [ ] 2.2.3 The resume prompt carries the instruction when a `lot_joined` item is pending, and not otherwise.
  - [ ] 2.2.4 The synthetic driver works a member added after its turn was claimed, or leaves it owed a turn.

- [ ] 2.3 GREEN: add the contract kind, the shared control-kind helper, delivery, the instruction text and the synthetic driver's re-read.

- [ ] 2.4 Check every reader of the control lane and the control cursor against the new kind, and any frontend switch over change kinds.

- [ ] 2.5 Verify the acceptance scenarios and run the owning checks listed above.

## 3. Join a ready lot to an existing session

- PR delivery: PR-C.

- Outcome: the claim places a ready lot in an existing session that can take it, and forms a new group only for lots no session can take. Session history shows the join, and a joined lot the session never saw is requeued when the conversation cannot be reopened.

- Scope and approach: `intake-server/src/processing/lot-claim.service.ts` (join before create with one recipient per transaction, the terms helper, the room rule, the media fit from sealed versions, the fresh check before the write), `processing/sessions/session-attempts.service.ts` (the join write: input and pages, membership, member pins, job claim, notice), repositories for the joinable-session read, `agents/tools/history.repository.ts` and `agents/tools/history-entries.service.ts` (the join entry and the brief's date), the `resume_unavailable` settlement in `agents/session/session-runner.service.ts`, and the docs: `docs/agent-sessions.md`, `intake-server/src/processing/ARCHITECTURE.md`, `intake-server/src/agents/ARCHITECTURE.md`. Design decisions 1 to 6, 9 and 10 and the "Order and locks" section.

- Prerequisites: Tasks 1 and 2 merged.

- Acceptance: every scenario of "A ready lot joins an existing session", "When a session can take a lot", "A joined lot is a full member", "Session history shows a join" and "An unseen joined lot moves on when the conversation is gone", and the modified requirements "Research and Images sessions serve lot groups", "Lots per session settings" and "Lots leave a group individually".

- TDD approach: RED is a PostgreSQL test in which a second lot, ready after the first lot's session is running, gets its own session. The seeded sequence test is written before the join code and fails on invariant 7 of design.md's verification strategy for a pinned sequence in which a session can take a ready lot.

- Verification: `pnpm test:intake`, `pnpm db:intake test:files -- tests/processing/lot-groups.functional.test.ts <the new sequence and barrier tests and the other files touched>`, the sequence test's seed search, `pnpm typecheck`, `pnpm lint`, `pnpm test:obligations`. The full PostgreSQL and process tiers run in CI.

- Risks and decisions: the lock order in design.md, checked against every path that locks an attempt or a job; a join racing a turn's settlement.

- [ ] 3.1 Read the shared and intake-server guidelines and testing guides. Confirm the claim's lock order against the turn claim, settlement, release, failure and held-slot recovery paths, the settings lock, the state a member's job takes, and how a `ready` attempt is resumed. Update design.md first if any differs from what it says.

- [ ] 3.2 RED: add the scenario regressions for the delta's scenarios.
  - [ ] 3.2.1 Joins: running, not started, finished, two sessions with room.
  - [ ] 3.2.2 Refusals: full, another mode, other step text, settings saved between lots (public pages off; model or effort changed), media over the limits, interrupted, a session the lot has left.
  - [ ] 3.2.3 Sealed media: an earlier lot's removed photo still counts; replacement media still being prepared does not refuse the join.
  - [ ] 3.2.4 Races: the session fails before the join commits; the lot's identity changes after it.
  - [ ] 3.2.5 History: the real history endpoint returns the join in the session's view and the joined lot's view, with the brief dated at the join.
  - [ ] 3.2.6 Conversation gone: an undelivered joined lot is requeued; lots already told about are not.

- [ ] 3.3 RED: add the seeded sequence test with its seven invariants, with events injected between tool calls, citing the `intake-server/src` code each simulated behaviour follows, and pinning evidence and version IDs where order depends on them.

- [ ] 3.4 Add the PostgreSQL barrier tests: a join against held-slot recovery of the recipient and of another group, and a cap save between the join's settings read and its commit.

- [ ] 3.5 GREEN: implement the terms helper, the room rule, the media fit, the joinable-session read, the fresh check, the join write, the history read and the conversation-gone requeue.

- [ ] 3.6 Run the sequence test's seed search and add a hand-written regression for each failure it finds.

- [ ] 3.7 Update `docs/agent-sessions.md` and both architecture notes to the new rule, and check each statement against the code.

- [ ] 3.8 Verify the acceptance scenarios and run the owning checks listed above.

## 4. Show joined lots and prove a join on a real VM

- PR delivery: PR-D.

- Outcome: session rows and the session page show a lot that joined after the session was created and the join entry in its history, and a real VM session is seen taking a later lot.

- Scope and approach: `frontend/src/processing/source.ts`, `frontend/src/components/agents/AgentSessionCell.tsx`, `frontend/src/components/processing/session/SessionDrawerHeader.tsx`, the history entry rendering and their fixtures. The server already lists members from fresh membership reads, so this may be tests and fixtures only.

- Prerequisites: Task 3 merged.

- Acceptance: given a first response and then a refreshed one in which a lot has joined, the row's lot count and list grow without a reload, and the join entry renders as readable text.

- TDD approach: RED is a frontend test that feeds those two responses, built from the existing session DTOs, and asserts the row, the page and the entry.

- Verification: `pnpm test`, `pnpm --filter @invimport/frontend typecheck`, `pnpm lint:frontend`, `pnpm build`. One small batch on `bench-agent-m1-local`, after Mitch's go-ahead for that run, with the session list before and after the join attached to the PR.

- Risks and decisions: the VM run uses provider credit and Mitch's VM; it is not started without his go-ahead.

- [ ] 4.1 Read the frontend guidelines and testing guide. Confirm what the UI shows for a session whose member list changes, and how a history entry of a new kind renders.

- [ ] 4.2 RED: add the two-response fixture and the failing frontend test, and validate the fixture against the contract.

- [ ] 4.3 GREEN: make any change the test needs.

- [ ] 4.4 If the UI changed visibly, record a demo and attach it to the PR.

- [ ] 4.5 With Mitch's go-ahead, run one small batch on the VM and attach the evidence to the PR.

- [ ] 4.6 Run the owning checks listed above.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change join-running-lot-group-sessions`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 5.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 5.2 Run `pnpm openspec:overlap --change join-running-lot-group-sessions`, then sync the delta specs into the main specs.

- [ ] 5.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
