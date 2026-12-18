# Design assessment

## Context and grounding

The change deletes code; it builds nothing. The design work is the order of deletion, the handful of shared files that must be split rather than deleted, and what happens to stored rows.

One-shot and session processing share more than the handover listed:

- `POST /processing` (`processing/jobs/jobs.service.ts:60-160`) is one function with a `sessions` flag.
- `processing/delivery.service.ts` exports `dispatchProcessingCommands`, which the session worker uses, and `executeProcessingCommand`, which is one-shot.
- The workflow ID `processing:<attempt id>` and the command outbox serve both (`attempts/attempts.service.ts:158`, `sessions/session-attempts.service.ts:289`).
- `research/errors.ts` holds `ResearchReapPendingError`, which about twelve session files import.
- Kept contract versions are built on removed ones (see `proposal.md`).
- `requireDrainComplete` guards effects activation, which stays.

Complexity: large in files touched, low in new behaviour. The risks are a wrong inventory and conflicts with active changes.

## Goals and constraints

Goals are in [proposal.md](proposal.md). Constraints:

- Every PR leaves `pnpm test` and the build green.
- After the launcher PR merges, `pnpm dev` cannot start a one-shot run.
- No applied migration changes, and no PR removes rows.
- A client and server shipped in one PR agree on the contract they share.

## Decisions and alternatives

### Move the tests first

The shared fixture `processingFixture()` defaults to a one-shot profile, so about 20 test files that are not about one-shot processing run on it. Task 1 changes the default to `synthetic-session/1`, moves those files and the e2e server, and adds the session start test that replaces the `processing-start` flow's evidence. No source file changes.

Rejected: changing the default in the same PR that deletes the code. A test that fails then could be a fixture difference or a real dependency on deleted code, and the PR would be too large to tell.

Trade-off: a test that asserted one-shot behaviour through the default fixture, without naming a profile, is rewritten for sessions or deleted in task 1. Each such case is listed in that PR's body.

### Launcher before server code

Task 2 removes the switch from the launcher, so `pnpm dev` can only select a session profile. Task 3 then deletes the one-shot code and, in the same PR, makes the server refuse a one-shot profile ID.

The refusal cannot land earlier: the one-shot process tests start real workers with `INTAKE_PROCESSING_PROFILE` set to a one-shot ID (`tests/support/workers/processing-worker.ts:43`), and they exist until task 3 deletes them.

Trade-off: between the two PRs a server started by hand with a one-shot profile ID still runs one-shot.

### Split shared files; do not rename what stays

- `delivery.service.ts` keeps `dispatchProcessingCommands` and loses `executeProcessingCommand`.
- `ResearchReapPendingError` moves from `research/errors.ts` to the agents module that raises it for sessions, keeping its error code `research_reap_unconfirmed`. Renaming the code is a contract change for no gain.
- The `stage` column and `ProcessingStage` keep `research`, `images` and `inventory`. The API's stage list drops `reading` and `identifying`.
- The `processing:<attempt id>` workflow ID and the command outbox stay.

### Rebase kept contract versions before deleting the old ones

Task 4 first writes inputs `/6` and `/7`, proposal `/5`, command `/5` and the stage input out in full, with a test that the generated schemas are byte-identical to before. Only then does it delete `/1` to `/5` inputs, `/1` to `/4` commands, envelopes and proposals. The equality test is deleted with them.

Rejected: deleting and rebasing in one step, which would hide a changed field in a large diff.

### The lane table stays; the lane holder goes

`lockLane` (`processing/scope.service.ts:19`) serialises starts per actor and is used by sessions. It stays. Holding an attempt in the lane (`updateLaneAttempt`) is one-shot only and goes, with the startup check for an occupied lane.

### Untangle the drain from effects activation

`requireDrainComplete` is called from `effects-activation.service.ts:138` and `dev/effects-migration.ts:39`. Task 9 removes both calls with the drain. Effects activation keeps every other precondition. The activation's own tests must pass unchanged apart from fixtures that set up a completed drain.

### Retired scenarios keep their heading

The OpenSpec validator refuses a MODIFIED requirement that drops a scenario the main spec has. So a scenario about removed behaviour keeps its heading and now states what happens after the removal (a refusal, or the ordinary path). Where the requirement's own name was stale, it is removed and added under a new name: "Web tools run under a new VM profile version" becomes "VM web tool sessions run under the stage profile".

Rejected: removing and re-adding every such requirement under a new name. Five other active changes modify `processing-agent-sessions`, and renames would break their deltas.

## State, authority and failure behavior

No state is added. This table lists persisted state that stops being written or read.

| Field                                                                                   | Meaning                                                    | Set by                                                | Cleared by                                          | Read by                                                  | After this change                                                                                                                 |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `processing_lane.attempt_id` (the lane holder)                                          | The one attempt an actor's one-shot runner is working on   | `updateLaneAttempt` from `runner.service.ts`          | The runner on a terminal envelope; startup recovery | Runner claim, worker startup check                       | Never set. The row stays as the per-actor start lock. Task 3.                                                                     |
| `processing_dependency` rows                                                            | The exact predecessor attempt a one-shot attempt waits for | `createAttempt` with one-shot dependencies            | Never                                               | `dependencies.service.ts`                                | Never written or read. Table stays (decision 3 in the proposal). Task 3.                                                          |
| `research_receipt` rows                                                                 | One broker call's record                                   | The research broker                                   | Never                                               | Processing read (`ProcessingSources`)                    | Never written or read. Table stays. Task 3.                                                                                       |
| `agent_vm_drain_fence` and the drain's parked and turn rows (migration `0075`)          | An actor is draining `/3` work before serving `/4`         | `vm-drain.service.ts` at a `drain` start              | The drain completing                                | Fence checks in session services, `requireDrainComplete` | Never written or read. Tables stay. Task 9.                                                                                       |
| Model catalogue `invalidation_seq` and `request_model_catalog_refresh`'s `p_invalidate` | A scope list marked for rediscovery                        | Nothing since BI-040; tests through `catalog-mark.ts` | The worker's discovery                              | The fence in `model-catalog.service.ts`                  | Column and parameter dropped by a new migration. Task 7.                                                                          |
| Guest credential store: recorded `sign_out` or `remove_replaced` change                 | A credential change to finish after a restart              | Nothing since BI-040                                  | The store, on finishing it                          | The store at startup                                     | Finishing code removed. A guest that still holds one refuses to open the store; task 7 confirms the failure is typed and visible. |
| Synthetic lead checkpoint at an older version                                           | The lead's saved progress                                  | The lead at each step                                 | A fresh session                                     | `synthetic-lead-state.ts`                                | Only the current version is read. An older checkpoint fails validation. Task 6.                                                   |

Authority is unchanged. Proposals stay suggestions, and the session tool boundary is the only write path for an agent.

Failure behaviour for old rows: a sealed document whose schema version was deleted fails validation when it is opened, as a document with an unknown version does today. Nothing reinterprets it. Task 3 confirms that the failure is typed and logged, not a crash.

## Verification strategy

- Unit and contract: `contracts` schema tests after task 4, including `check:generated`. The launcher tests in `tooling/tests/` for the removed switches and the two new retired names.
- Integration: the rewritten start-command test for sessions (task 1); the session suites that moved off the one-shot fixture.
- Process: `session-worker.functional`, `stale-slots.functional` and `dev-stack.functional.serial` after tasks 2, 3 and 9.
- Policy: `pnpm test:obligations`, `pnpm lint:tests` (test placement), `pnpm lint:unused` and `pnpm impact report` per PR.
- Full PostgreSQL and process tiers run in CI only.
- A search check per PR, for the removed profile IDs, switches, queue name and schema versions. Its scope grows with the tasks, and these places are always allowed to keep a name: applied migrations under `intake-server/migrations/`, the retired-name guard and tests that assert a refusal, `openspec/changes/` and its archive, and `openspec/specs/` until task 10 syncs them.
  - After task 2: `tooling/dev/` and `.env.example` name no sessions switch outside the guard.
  - After task 3: `intake-server/src`, `intake-server/tests` and `tooling/` name no one-shot profile ID or the `bench-research` queue. `contracts/` and `frontend/` still may.
  - After task 4: `contracts/` and `frontend/src` name none either.
  - After task 5: no doc outside the allowed places names one.
  - After task 9: the same for `shared-vm-agent/2`, `shared-vm-agent/3` and `INTAKE_VM_AGENT_DRAIN`.

Core flows touched:

- `processing-start`: its two tests are one-shot and are deleted. Task 1 adds the evidence before that, as a start-command integration test with two parts. On a `/6` session route (`synthetic-session/1` with the bridge route, as `configuredInputVersion` in `stage-policy.service.ts:66-73` selects) it covers two attempts queued at once, a retired lot, `inventory_waiting`, the missing channel secret and idempotent replay. On the default `/7` route it covers Match gating, `match_waiting`, jobs left unclaimed and a receipt without attempt IDs. Task 1 names `intake-server/tests/agents/session-worker.functional.test.ts` for the process side, which already starts sessions through the command. Task 3 updates the register entry and renames the flow, dropping "and its lane".
- `processing-research`: retired in task 3 with a `retiredFlows` entry, `replacedBy: "agent-turn"`. `research-broker` joins `specsWithoutFlow` until PR-Z deletes the spec directory, then that entry goes too.
- `agent-question-answer`: loses `processing-worker.functional.test.ts`. `sessions.service.functional.test.ts` and `session-worker.functional.test.ts` already cover both sides.
- `capture-proposed-values`: both of its tests (`processing-suggestions.functional.test.ts`, `batch-settings-journey.functional.test.ts`) start Reading and publish runner envelopes, so a fixture change cannot move them. Task 1 rewrites the quantity half on the session route: Examine publishes an estimate through the session tools (`agents/tools/handlers.service.ts:2920`), it reaches Review as an estimated quantity, and it stays a suggestion until the operator accepts or replaces it, with a human count never overwritten. Both stay process tests. The tag half has no session producer (see "Auto tags have no session producer" below), so the flow's name drops "or tags" in task 3.
- `agent-cancel-recover`: `stale-slots.functional.test.ts` loses its occupied-lane cases in task 3; the slot cases are the evidence.
- `agent-turn`: `concurrent-relay-turns.functional.test.ts` runs on `shared-vm-agent/3` (:109, :122, :160). Task 9 ports it to `shared-vm-agent/4` with `/7` inputs, keeping what it asserts.
- `agent-web-tools`: `shared-vm-tools.functional.test.ts` runs on `shared-vm-agent/3` (:185, :208, :238). Task 9 ports it the same way; `stage-profile-vm.functional.test.ts` already runs on `/4`.
- `dev-launcher`: `dev-stack.functional.serial.test.ts` sets sessions off at :60. Task 2 rewrites that case for the table without the switch, and task 9 removes its drain cases.
- `processing-examine`: the lot-forming delta removes the drain exception. Task 9 removes any drain case from the flow's three tests and leaves the rest.
- `agents-overview`: the delta rewrites one scenario about a state the server can no longer report. Its two server tests are unchanged, and the removed `sessions_supported` field is covered by the contract and frontend tests in task 4.
- `operations-maintenance`: spec wording only; its tests are unchanged.

## Migration, rollout and recovery

Rows that stop loading, by the task that makes them unreadable:

- Task 3: every batch with a one-shot job or attempt (profiles `synthetic-research/1`, `/2`, `restricted-research-stub/1`, `native-agent/1`; stages `reading` and `identifying`), with its commands, envelopes, proposals, questions, answers and research receipts.
- Task 4: any remaining sealed input `/1` to `/5`, command `/1` to `/4`, proposal `/1` to `/4`.
- Task 6: batches with an unversioned session question or a `/1` answer, a `/7` input sealed without `match`, a session input sealed without `web`, an older synthetic-lead checkpoint, or a history cursor in the nil-UUID form.
- Task 9: every session on `shared-vm-agent/2` or `/3`, and the drain's own rows.

These are removed before the app runs on the new build, with `pnpm dev:wipe-batches --write --yes` as [development](../../../docs/development.md#clearing-batches) describes. Settings, saved agents, batch defaults and the migration history stay. Each delivery PR's body names its rows. No task runs the command.

Stock already written to an inventory server stays there; removing the local record does not undo it.

Rollout is a normal merge. The first `pnpm dev` after task 2 refuses an env file that still sets `INTAKE_USE_AGENT_SESSIONS`, and after task 9 one that sets `INTAKE_VM_AGENT_DRAIN`, naming the variable. Rollback is a revert of the PR; no migration needs undoing except task 7's, which only drops an unused column and parameter.

## Risks and open decisions

- **Inventory gaps.** The lists come from searches. Mitigation: each task's first step confirms its list, and `pnpm lint:unused` and the search check catch leftovers.
- **Conflicts with active changes.** `save-agent-settings-together` and `capture-agent-raw-output` modify two of the same `provider-runtime` requirements ("Provider default sealed at queue time", "Provider bounded supervision and reap"); `write-to-real-inventree` modifies "Operations liveness and readiness". On 2026-12-18 `pnpm openspec:overlap --change remove-retired-processing-paths` fails on two of them: "Provider default sealed at queue time" (with `save-agent-settings-together`) and "Operations liveness and readiness" (with `write-to-real-inventree`). The check gates sync, not delivery. Whichever change archives second copies the merged requirement and reapplies its edit; if both of those have archived before PR-Z, task 10.2 does that here. `provision-grants-once` edits `tests/support/manual-process.ts` and `support/processing.ts` and names research grants; task 1 and task 3 rebase on it or it on them, whichever merges second.
- **Hidden one-shot assumptions in moved tests.** The default session fixture runs the `/7` pipeline, where Match gates Research and Images and lots wait for a group. A moved test picks the `/6` route or `/7` on purpose. Mitigation: task 1 moves tests with no source change, so a failure is a test matter.
- **Auto tags have no session producer.** The one-shot runner is the only code that publishes tag suggestions and the only check of the Auto tags setting (`processing/messages.service.ts:95`); no session tool reads the setting. Sessions are what runs today, so this gap exists in merged code now, and the Processing candidates panel that offered the tags shows nothing for session proposals. After this change the "Suggest tags" setting and the Auto checkbox still save but nothing acts on them, and `capture-inference-preferences` "Shared manual and automatic Part tags" has no implementation for its "processing proposes additional tags" scenario. Task 1 confirms this by search and files it as a known issue; this change builds no producer and leaves that requirement as it is.
- **`/6` with VM web tools goes away.** `shared-vm-agent/3` is the only profile that runs the `/6` pipeline with web tools. After task 9, web tools on the VM mean `shared-vm-agent/4` and the `/7` pipeline. `shared-vm-agent/1` keeps `/6` without web tools.
- **Channel secret on a `/7` start.** A `/7` start queues lots unclaimed and seals no attempt, so the secret is checked only when a group's attempt is sealed (`session-attempts.service.ts:176-179`), not at Start as the current spec says. The delta states what the code does. Task 3 checks what a claim does when the secret is missing and files a known issue if it is not a clean, visible refusal.
- **`agent_default_required` and `agent_settings_required`.** The one-shot code refuses a missing default with the first (422); sessions refuse with the second (409). The delta specs state the session code. Task 3 confirms no client shows text keyed on the removed code.
- **Deferred limit: stale wording in `review-records` and `review-workspace`.** "Steering routed to the proposing step" and "Review map" still say a control is hidden "when agent sessions don't exist". That state becomes unreachable. They are not edited here because what each control does for a step with no session yet was not established. Owner: BI-011.
- **Deferred limit: unwritten tables and CHECK values** (`processing_dependency`, `research_receipt`, the drain tables, old `processing_profile` and `stage` values). Owner: BI-011.
- **Spec text outside requirements.** The Purpose sections of `processing-coordination` and `provider-runtime` name single-result profiles, and deltas cannot change a Purpose. PR-Z edits them by hand and deletes `openspec/specs/research-broker/`.
- Open decisions for the owner are listed in [proposal.md](proposal.md#open-decisions-and-assumptions).
