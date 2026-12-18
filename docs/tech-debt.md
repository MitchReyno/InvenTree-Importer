# Technical debt register

This register lists technical debt and improvement opportunities in the interactive app, ranked by current impact, with each item's location, effect, relative size and status. Larger items are planned as OpenSpec changes and linked from here once captured; the [planned functionality index](PLANNED_FUNCTIONALITY.md) stays the owner of BI items.

The items were collected in December 2026 from agents working on `interactive-app`, each describing code it had already worked on. Each entry separates what the code shows from what was observed during test runs and reviews. Code claims were first checked at `e922f90c`; the version skew, scripting guidance, model catalogue and effects cutover entries were rechecked at `39d329ad`, after the cutover merged; the observations are reports, not evidence kept in this repository.

Sizes use the index's scale: S is a small change within one area, M several related changes and L substantial cross-area work.

## Quick wins

These are small, self-contained fixes that remove a recurring cost, prioritized ahead of the ranked items.

| Quick win                                                   | Status      |
| ----------------------------------------------------------- | ----------- |
| [Formatting drift on trunk](#formatting-drift-on-trunk)     | Done (#325) |
| [Migration name checks](#migration-name-checks)             | Done (#323) |
| [Default test timeout](#default-test-timeout)               | Done (#324) |
| [Shared test request headers](#shared-test-request-headers) | Planned     |

### Formatting drift on trunk

`pnpm format:check` failed on `contracts/src/match-target.ts`, `frontend/src/components/review/ManualWorkspace.tsx` and `tooling/deployment/guest/browser-seccomp.json`, and no CI job ran the check.

PR #325 formatted the two source files and added a Formatting CI job that runs `pnpm format:check`. It excludes the seccomp profile, which is vendored from Playwright and whose SHA-256 development VM setup compares with the guest's installed copy (`tooling/dev/vm-provision.cjs`).

### Migration name checks

`intake-server/migrations/` holds two `0020` files, and feature branches had renumbered migrations by hand after trunk took their number (for example `a2c99ac6`). The runner applies files in name order and skips, without an error, any file its name pattern does not match.

PR #323 added a fast test refusing a new shared number or an entry the runner would skip. The existing `0020` pair stays: the runner records migrations by name, so a renamed one would be retried on every database that already applied it, and its `CREATE TABLE` would fail. CI checks a PR against its base as it was when the run started, so two open PRs can still each pass with the same number. The later one fails only in a fresh run against the updated base, for example after rebasing; rerunning its old workflow reuses the old merge commit and still passes.

### Default test timeout

`intake-server`'s `test` script configured no default per-test timeout, so a test stalled on asynchronous work held the run until something outside stopped it.

PR #324 gives each fast test a 60-second default (`--test-timeout=60000`), so an asynchronous stall fails with the test's name. A test that blocks its event loop is not caught by a per-test timeout and still needs a process-level deadline.

### Shared test request headers

15 intake-server test files and three support or qualification modules write the `x-intake-csrf` header by hand. Three contracts test files (`client.test.ts`, `client-media.test.ts` and `client-processing.test.ts`) compare the full request header set. A new cross-cutting header has to be added to each.

The fix is a shared authorized-headers helper in `intake-server/tests/support`, and contracts tests that assert only the headers they are about. BI-028 (`push-agent-activity-live`) has open work on the same client requests, so this follows it.

## Ranked items

### 1. Test tiers need manual triage

- **Where:** `intake-server/tests/*/pg/`, `intake-server/tests/*/process/`, `intake-server/tests/*/serial/`, `intake-server/tests/support/media-decode.ts`; `.github/workflows/intake-tests.yml` (the `integration` and `functional` matrix jobs).
- **In the code:** Several PG and process tests that are not about media decode real images to set up their data: `supported-effects`, `record-effects`, `inbox`, `batch-settings-journey`, `manual` and `research-processing` call `decodeQueuedMedia` or select media with the decoder image. Before BI-030, unless a test set `INTAKE_MEDIA_DISPATCH_SOCKET`, these decodes went through the host's shared Docker dispatcher, which tests about media still use. When that dispatcher is busy, `decodeQueuedMedia` keeps starting new attempts for 60 seconds, and the last attempt may run past that window. Since BI-030 (#342) these setup decodes run on a per-file host test decoder instead (see Direction).
- **Observed:** Decoder-bound tests failed or hung under load and passed when run alone. Some tests failed on trunk across several sessions, including `header-work`'s rotated target context test, `capture-process`, `media-startup-authority`, `executor`, `dev-stack` and `dev-environment`. `stage-briefs` failures were traced to a Research settlement race and PostgreSQL idle-transaction timeouts rather than to the decoder. Timing-dependent fast tests flaked under parallel load.
- **Why it matters:** Each PR's validation needs a judgement about which failures are real, which hides regressions and costs time on every change.
- **Direction:**
  - Tests that only need decoded media get a dispatcher of their own per test file that runs the real decoder program on the host, so they need no decoder container, image or shared dispatcher (BI-030, [`run-test-decodes-on-host`](../openspec/changes/archive/2026-12-07-run-test-decodes-on-host/), done in #342). It moved `inbox`, `supported-effects`, `media-executor`, `record-effects`, `batch-settings-journey`, `processing-suggestions`, `processing-media`, `research-processing`, `manual`, `agents` and `processing` onto `installHostDecoder` (`tests/support/host-decoder.ts`); none of them reads `INTAKE_MEDIA_DECODER_IMAGE` or skips without it, and [TESTING.md](../intake-server/TESTING.md#which-decoder-a-test-uses) says which decoder a new test uses. Canned decoder output was considered and rejected there, because it can drift from the decoder.
  - Tests about media keep the Docker decoder. Worker commands reach it through the host-wide dispatcher unless a test sets a socket, which some point at private dispatchers with their own capacity and some at always-admitting stand-ins; a direct decoder call launches a container itself only when it holds no reservation and no socket is set. `intake-server/tests/functional/pg/agents/image-tools` and the preview cases in `intake-server/tests/functional/pg/processing/lot-groups` already run the decoder on the host. No single budget covers all of these; an engine-wide decode budget would be separate work.
  - Separate the standing trunk failures from the intermittent ones, then fix or quarantine them; add a controlled-clock helper for timing tests.
- **Size:** L.
- **Status:** The decoder part is done as BI-030 ([`run-test-decodes-on-host`](../openspec/changes/archive/2026-12-07-run-test-decodes-on-host/), #342); the rest proposed. Gaps remaining from BI-030: full-tier speed was not compared under comparable load; on failure the launcher, supervisor and contention checks do not confirm that the decoder's process groups have gone; and no test catches the supervisor sending the go byte before reporting the decoder's group (#414 to #416; [notes](../openspec/changes/archive/2026-12-07-run-test-decodes-on-host/notes.md)).

### 2. Agent turn lifecycle state is implicit

- **Where:** `intake-server/src/agents/child/child.ts`; `intake-server/src/agents/session/session-runner.service.ts`; `intake-server/src/agents/session/synthetic-lead/synthetic-lead.ts`; `intake-server/src/agents/shared-vm/` (`coordinator.ts`, `lane-offers.ts`, `startup-gate.ts`, `turns/turn-capacity.ts`); `intake-server/src/agents/session/slots.service.ts`; `tooling/deployment/bridge/relay.mjs`.
- **In the code:** `AgentChild` tracks its lifecycle in interdependent flags (`failure`, `ended`, `exitSeen`, `killSent`, `exitedForMemory`, `memoryDrainDeadline`) plus timers, so the order of exit, close, output and timer events is implicit. `session-runner.service.ts` retains failures at four call sites for different situations: a retired-profile refusal before start, a pending reap and two settlement points, each of which must be kept in step when settlement gains new data. `synthetic-lead.ts` interleaves its read, record, form and publish phases in one turn function with a hand-written checkpoint. Slot claims are tested against PostgreSQL directly (`intake-server/tests/functional/pg/agents/session-slots`) and turn capacity through an injected driver (`intake-server/tests/integration/pg/agents/turn-capacity`); the bridge and relay tests use a fake guest. The opt-in smoke script `tooling/deployment/tests/dispatch/smoke.sh` runs shared-VM dispatch and a synthetic session against a real guest, and concurrent cancellation in its separate `controlled` lifecycle mode.
- **Observed:** Recent fixes in these files took many review rounds, mostly over event ordering; one out-of-memory fix took ten. Relay, admission and capacity failures were found by running real batches rather than by the smoke suite, and the memory figures used for VM capacity have not been measured.
- **Why it matters:** Each new edge case is a potential race, and the real-VM failures seen in batches were not caught by any automated test.
- **Direction:** Explicit state machines with one transition function for `AgentChild` and the synthetic lead; one place in the runner that decides what a settled turn retains; extend the real-VM smoke suite to the scenarios that failed in batches.
- **Size:** L.
- **Status:** Planned as BI-031 ([`explicit-agent-turn-state`](../openspec/changes/explicit-agent-turn-state/)). The `deliveryFailure` precedence and the cause lost in journal recovery stay with item 3.

### 3. Failure causes are lost or reported generically

- **Where:** `intake-server/src/agents/shared-vm/` (`worker-outcome.ts`, `turns/guest-turn.ts`, `coordinator.ts`, `journal.ts`, `turns/native-outcome.ts`); `intake-server/src/agents/session/session-adapters.ts`; `intake-server/src/agents/failures/failure-model.ts`; `intake-server/src/dev/media-main.ts`.
- **In the code:** Failure fields are copied and re-checked at three VM hops (`worker-outcome.ts`, `turns/guest-turn.ts` and `coordinator.ts`), so a field one hop misses is dropped without an error. The journal keeps a recovered turn's outcome but not its detailed cause. The Claude adapter's `deliveryFailure` flag can replace an earlier, more specific error with `agent_delivery_failed`. `intake-server/src/agents/failures/failure-model.ts` maps some unrelated causes to the same category. `media-main.ts` writes the structured exception to the terminal, followed by the same plain summary for every decoder crash, so the operator has to read the raw diagnostic to act.
- **Observed:** A relay capacity miss and an admission timeout were reported under unrelated categories until two codes were fixed; a development decoder crash under load was hard to diagnose.
- **Why it matters:** Operators see the wrong reason, or none, and failures have to be reproduced by hand.
- **Direction:** One shared codec for the outcome frame; journal the cause with the outcome; decide error precedence in one place; review the category mapping; make the decoder's summary name the cause it already logs. Keeping each turn's raw output is a separate candidate change.
- **Size:** M.
- **Status:** Planned as BI-032 ([`name-agent-failure-causes`](../openspec/changes/name-agent-failure-causes/)).

### 4. Grant provisioning is spread out

- **Where:** `intake-server/src/processing/grants.ts`; `intake-server/src/operations/deployment-provision.service.ts`; `intake-server/src/dev/setup.ts`; `tooling/deployment/README.md`.
- **In the code:** Development setup (`intake-server/src/dev/setup.ts`), deployment provisioning (`intake-server/src/operations/deployment-provision.service.ts`) and test fixtures each apply grants from code, by calling the per-area grant functions in their own order. Each role's access is deliberately different, so a new table is granted only to the roles whose list someone updates. Upgrading a retained deployment after a migration that adds tables relies on documented steps to refresh each role's grants.
- **Why it matters:** A missed refresh shows up only at runtime in that deployment, as a refused query or an interrupted dispatch.
- **Direction:** One provisioning function that knows every role and is safe to rerun after each upgrade, used by development setup, deployment provisioning and test fixtures. Then a PG test can check it against an explicit role-to-privilege matrix, including intentional denials, so a table a role needs cannot be missed. Without the single function, such a test would need its own copy of the provisioning sequence.
- **Size:** M.
- **Status:** Planned as BI-033 ([`provision-grants-once`](../openspec/changes/provision-grants-once/)).

### 5. Version skew between components fails late

- **Where:** shared-VM guest manifest validation; `intake-server/src/api/server.ts`; `contracts/src/client-policy.ts`; `frontend/src/lifecycle/write-gate.ts`; `intake-server/src/agents/tools/handlers.service.ts`.
- **In the code:**
  - Guest manifests: The coordinator checks the guest's protocol and capabilities at admission, but the handshake does not advertise which manifest fields the guest accepts; the guest validates each sealed manifest against the schema built into its image (`intake-server/src/agents/shared-vm/turns/guest-turn.ts`), so a manifest from a newer server fails only at the turn. A schema identifier alone would not catch this: `stage_instructions` was added under the existing `bench-intake-input/6` identifier (`contracts/src/processing.ts`), and the [deployment guide](../tooling/deployment/README.md) says older guests refuse manifests carrying it.
  - Browser writes: The server reports an `api_version` and the frontend reacts to live-protocol incompatibility, but nothing ties a change in the client's write operations to either.
  - Proposal currentness: Proposals from both `/6` and `/7` sessions are refused when a source was deleted; only `/7` sessions' proposals, which at this point run only under a test-only switch (`processing/stage-policy.service.ts`) while deployed sessions use `/6`, are also refused for replaced notes, changed observation revisions and stale dependencies.
  - Retries: Agent write tools carry no operation ID.
- **Observed:** Each new manifest field made older guests refuse whole turns until their runner image was refreshed.
- **Why it matters:** Skew is found at runtime rather than at deploy time, and a retry after an uncertain write cannot tell whether the first attempt landed.
- **Direction:**
  - Guest manifests: Advertise in the guest handshake which manifest fields the guest accepts, either as a schema revision bumped for every field an older guest refuses or as explicit field capabilities, and test admission against an older guest that reports the same `/6` identifier.
  - Browser writes: A version for client write operations, with a test that fails when their schemas change without it.
  - Proposal currentness: the `/7` sessions' extra source checks for proposals from `/6` sessions, by accepting the proposal and storing it stale before any publication effect (decided by the user, since BI-022's activation is not scheduled).
  - Retries: Report what is known about a write's outcome, so a lost commit acknowledgement is uncertain rather than "changed nothing", for every session; a synthetic lead with the guard treats an uncertain write as final and does not resend it while its checkpoint is reused, while older images and lost checkpoints still can. Operation IDs, and reconciling uncertain writes in the lead, are a follow-up (see [other findings](#other-findings)).
- **Size:** L.
- **Status:** Planned as BI-034 ([`catch-version-skew-early`](../openspec/changes/catch-version-skew-early/)) for the guest manifests, browser writes (requests and success responses), write outcomes and `/6` proposal currentness; operation IDs are a follow-up.

## Other findings

- **Repeated photo fallback.** The ▧-and-text placeholder for a photo that failed to load is styled separately in `media/MediaEvidenceCard.tsx`, `processing/figures/CropFallback.tsx` and `review/RegionStage.tsx`. One `components/ui` fallback for `PhotoStage` would keep them alike. Size S.
- **Operation IDs for agent writes.** Agent write tools take no caller-supplied operation ID, so a retry after an uncertain outcome can repeat a write; BI-034 only makes the answer honest. Round 1 of BI-034's plan review found what a follow-up must handle: `propose_lot` needs an ID too, because a new-lot call whose observations are all operator-edited creates a lot and suggestions without moving them, so a replay creates a second lot; a lot group's lineage lives in `agent_session_lineage`, not `processing_job`, so the ledger must key and cascade on that table; `ask` with previews commits before rendering, so a stored result cannot replay its images and the ID contract must cover only the publishing step, with ledger growth bounded separately from the question cap; the ledger migration makes a server rollback a database restore, so unresolved operations must be reconciled before retrying; and the synthetic lead must checkpoint each exact request, not only its ID, because a replacement attempt rebuilds requests against a newer Capture revision. Rounds 3 to 8 tried reconciling uncertain writes in the synthetic lead without IDs and found a new hole each round, which only server-side dedupe closes: the lead's checkpoint lives in the guest on VM routes and on the host for the host driver, so a route switch or a check before rollback cannot see both; Start fresh can replay a failed attempt's writes from a new checkpoint; identical requests in one attempt cannot be told apart by any receipt; a read of past write commands as receipts must stay bounded under the 4 MiB frame limit; and rolling back the host build or the runner image past the fix runs a lead that ignores whatever it recorded. Until then a lead with BI-034's guard treats an uncertain write as final while its checkpoint is reused, so a write that landed can leave an extra observation, an unused lot or an unfollowed proposal in Review; older images and lost checkpoints can still resend. Until the runner image is refreshed with BI-034's guest, a guest-side staging failure (`evidence/stage-evidence.ts`, and the bare 502 from `mcp-proxy.ts`) still hides a preview's committed render requests from the agent. Size M.
- **General scripting guidance in stage instructions.** The shared instructions of the `/4` stage profile (migration `0044`) allow guest scripts for workspace tasks and direct image measurement to the Intake image tools; the deployed `/3` profile has its own wording (migration `0033`). The evidence tool warns against loading a delivered image into a script only in file delivery; inline delivery still stages a local file and returns its path, without the warning (`intake-server/src/agents/shared-vm/evidence/stage-evidence.ts`). Bringing the sealed wording in line, for both delivery modes, needs a new profile with its migration and digests. Size M.
- **Fenced model catalogue readers notice sign-in changes slowly.** The catalogue tracks a sign-in generation and reports a stale sign-in to the browser, but when no catalogue read is in flight, an out-of-band sign-in change is noticed only by the background worker, which attempts a generation check about once a minute and marks the list stale once a check succeeds and sees the change; while the guest is unreachable, the list is not marked. Size S–M.
- **Large single closures.** The socket handler in `intake-server/src/live/routes.ts` and the effect in `frontend/src/components/operations/LiveUpdates.tsx` each hold parsing, state and lifetime in one closure. Pure frame-selection and frame-validation functions would make them testable without sockets. Size M each.
- **Synthetic lead test fixture.** The `intake-server/tests/integration/local/agents/synthetic-lead-*.test.ts` files script exact read counts that change with every behaviour change. A small stateful fake server would replace the positional scripts. Size S–M.
- **Repeated block type list.** The allowed text and thinking block types are listed in both `intake-server/src/agents/providers/claude.ts` and `intake-server/src/agents/session/session-adapters.ts`. Size S.
- **Worktree dependencies.** `frontend` and `intake-server` link `@invimport/contracts` from their own `node_modules`, so reusing a consuming package's `node_modules` from another checkout can bind it to that checkout's contracts; run `pnpm install --frozen-lockfile --offline` in the worktree instead. Size S.
- **Automated revocation of extra database privileges.** BI-033 (`provision-grants-once`) provisions additively, and its read-only `check` reports privileges, grant options, memberships and settings the matrix does not allow; the operator removes them by hand. An automated revoke would need approval bound to the exact reviewed diff and database, a validated restore record, and care with the cluster-wide writer marker. Size M.
- **Effects cutover writer identity.** The merged cutover (#328) binds each target's writer claim to a canonical gate path, which the switch checks resolves to itself and holds an activation (`intake-server/src/execution/cutover-policy.service.ts`). It does not check that the same volume is mounted there, so the runner, the upgrade step and the switch must mount the same gate volume at that path. A retained deployment's first bind needs the operator to confirm that the earlier writer exited, and an earlier binary restarted against another gate cannot be stopped. Migration `0065` refuses (`retained_listener_shared_by_targets`) when retained deployments of different targets normalise to the same listener key, for example `[::1]:PORT` and `127.0.0.1:PORT`, even if separate listeners are bound; resolving that needs a trusted repair outside the application ([notes](../openspec/changes/archive/2026-12-13-agent-stage-inputs-outputs/notes.md), review rounds 4 and 6 of the integrated branch). Size M.
