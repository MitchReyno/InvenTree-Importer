# Technical debt register

**Purpose** — Keep earlier debt entries readable until each one moves to a GitHub issue. Add no new entries here.

**Include** — Entries not yet moved, with their risks, affected components, trade-offs and links to the changes that address them. Remove an entry once its issue exists and links to it are updated.

**Exclude** — Keep delivery status in [OpenSpec](openspec.md) and file all new technical debt, large or small, as a [Tech Debt issue](KNOWN_ISSUES.md#connecting-technical-debt).

Relative estimates use this scale: S is a small change within one area, M several related changes and L substantial cross-area work.

## Constraints when addressing debt

- Preserve the vendored Playwright profile `tooling/deployment/guest/browser-seccomp.json` byte for byte. Formatting it changes its digest.
- The intake fast suite’s 60-second default per test bounds slow tests. A blocked event loop still needs a process deadline.

### Migration name checks

Keep both applied `0020` migrations immutable. The runner records filenames and would try to apply a renamed migration again.
The fast test rejects new number collisions and filenames the runner would silently skip. Two open branches can each pass with the same number.
Run against the updated base after the first merge. Rerunning an old workflow still checks the earlier merge commit.

## Shared test request headers

Intake tests and support modules repeat the `x-intake-csrf` header. Contracts tests that compare whole header sets also couple unrelated cases to every cross-cutting addition.
Use a shared authorised-headers helper in `intake-server/tests/support` and assert only relevant headers in contracts tests.

## Ranked items

### 1. Test tiers need manual triage

- **Where:** [Intake test infrastructure](../intake-server/test-infrastructure.md) and the integration and functional jobs in `.github/workflows/intake-tests.yml`.

- **Risk:** Contention can mask regressions. Distinguish shared decoder load from Research settlement races, idle transaction timeouts and timing assumptions in parallel tests.

- **Direction:** Keep setup-only decodes on per-file host dispatchers and media integration coverage on Docker. Check whether a worker uses the shared socket, a private dispatcher or a stand-in before comparing failures.
  Separate persistent failures from intermittent ones and use a controlled clock for timing tests.

- **Size:** L.

- **Remaining checks** ([`bi-030-run-test-decodes-on-host`](../openspec/changes/archive/2026-12-07-bi-030-run-test-decodes-on-host/)): full-tier speed was not compared under comparable load; on failure the launcher, supervisor and contention checks do not confirm that the decoder's process groups have gone; and no test catches the supervisor sending the go byte before reporting the decoder's group (#414 to #416; [notes](../openspec/changes/archive/2026-12-07-bi-030-run-test-decodes-on-host/notes.md)).

### 2. Agent turn lifecycle state is implicit

- **Where:** `intake-server/src/agents/child/child.ts`; `intake-server/src/agents/session/session-runner.service.ts`; `intake-server/src/agents/session/synthetic-lead/synthetic-lead.ts`; `intake-server/src/agents/shared-vm/` (`coordinator.ts`, `lane-offers.ts`, `startup-gate.ts`, `turns/turn-capacity.ts`); `intake-server/src/agents/session/slots.service.ts`; `tooling/deployment/bridge/relay.mjs`.
- **In the code:** `AgentChild` tracks its lifecycle in interdependent flags (`failure`, `ended`, `exitSeen`, `killSent`, `exitedForMemory`, `memoryDrainDeadline`) plus timers, so the order of exit, close, output and timer events is implicit.
  `session-runner.service.ts` retains failures at four call sites for different situations: a retired-profile refusal before start, a pending reap and two settlement points, each of which must be kept in step when settlement gains new data.
  `synthetic-lead.ts` interleaves its read, record, form and publish phases in one turn function with a hand-written checkpoint.
  Slot claims are tested against PostgreSQL directly (`intake-server/src/agents/session-slots.integration.test.ts`) and turn capacity through an injected driver (`intake-server/src/agents/session/turn/turn-capacity.integration.test.ts`); the bridge and relay tests use a fake guest.
  The opt-in smoke script `tooling/deployment/tests/dispatch/smoke.sh` runs shared-VM dispatch and a synthetic session against a real guest, and concurrent cancellation in its separate `controlled` lifecycle mode.
- **Observed:** Exit and memory reports can arrive in either order. Relay, admission and capacity failures were found by running real batches rather than by the smoke suite, and the memory figures used for VM capacity have not been measured.
- **Why it matters:** Each new edge case is a potential race, and the real-VM failures seen in batches were not caught by any automated test.
- **Direction:** Explicit state machines with one transition function for `AgentChild` and the synthetic lead; one place in the runner that decides what a settled turn retains; extend the real-VM smoke suite to the scenarios that failed in batches.
- **Size:** L.
- **Plan** ([`bi-031-explicit-agent-turn-state`](../openspec/changes/bi-031-explicit-agent-turn-state/)). The `deliveryFailure` precedence and the cause lost in journal recovery stay with item 3.

### 3. Failure causes are lost or reported generically

- **Where:** `intake-server/src/agents/shared-vm/` (`worker-outcome.ts`, `turns/guest-turn.ts`, `coordinator.ts`, `journal.ts`, `turns/native-outcome.ts`); `intake-server/src/agents/session/session-adapters.ts`; `intake-server/src/agents/failures/failure-model.ts`; `intake-server/src/dev/media-main.ts`.
- **In the code:** Failure fields are copied and re-checked at three VM hops (`worker-outcome.ts`, `turns/guest-turn.ts` and `coordinator.ts`), so a field one hop misses is dropped without an error.
  The journal keeps a recovered turn's outcome but not its detailed cause. The Claude adapter's `deliveryFailure` flag can replace an earlier, more specific error with `agent_delivery_failed`.
  `intake-server/src/agents/failures/failure-model.ts` maps some unrelated causes to the same category. `media-main.ts` writes the structured exception to the terminal, followed by the same plain summary for every decoder crash, so the operator has to read the raw diagnostic to act.
- **Observed:** A relay capacity miss and an admission timeout were reported under unrelated categories until two codes were fixed; a development decoder crash under load was hard to diagnose.
- **Why it matters:** Operators see the wrong reason, or none, and failures have to be reproduced by hand.
- **Direction:** One shared codec for the outcome frame; journal the cause with the outcome; decide error precedence in one place; review the category mapping; make the decoder's summary name the cause it already logs. Keeping each turn's raw output is a separate candidate change.
- **Size:** M.
- **Plan** ([`bi-032-name-agent-failure-causes`](../openspec/changes/bi-032-name-agent-failure-causes/)).

### 4. Grant provisioning is spread out

- **Where:** `intake-server/src/processing/grants.ts`; `intake-server/src/operations/deployment-provision.service.ts`; `intake-server/src/dev/setup.ts`; `tooling/deployment/README.md`.
- **In the code:** Development setup (`intake-server/src/dev/setup.ts`), deployment provisioning (`intake-server/src/operations/deployment-provision.service.ts`) and test fixtures each apply grants from code, by calling the per-area grant functions in their own order.
  Each role's access is deliberately different, so a new table is granted only to the roles whose list someone updates. Upgrading a retained deployment after a migration that adds tables relies on documented steps to refresh each role's grants.
- **Why it matters:** A missed refresh shows up only at runtime in that deployment, as a refused query or an interrupted dispatch.
- **Direction:** One provisioning function that knows every role and is safe to rerun after each upgrade, used by development setup, deployment provisioning and test fixtures.
  Then a PG test can check it against an explicit role-to-privilege matrix, including intentional denials, so a table a role needs cannot be missed.
  Without the single function, such a test would need its own copy of the provisioning sequence.
- **Size:** M.
- **Plan** ([`bi-033-provision-grants-once`](../openspec/changes/bi-033-provision-grants-once/)).

### 5. Version skew between components fails late

- **Where:** shared-VM guest manifest validation; `intake-server/src/api/server.ts`; `contracts/src/client-policy.ts`; `frontend/src/lifecycle/write-gate.ts`; `intake-server/src/agents/tools/handlers.service.ts`.
- **In the code:**
  - Guest manifests: The coordinator checks the guest's protocol and capabilities at admission, but the handshake does not advertise which manifest fields the guest accepts; the guest validates each sealed manifest against the schema built into its image (`intake-server/src/agents/shared-vm/turns/guest-turn.ts`), so a manifest from a newer server fails only at the turn.
    A schema identifier alone would not catch this: `stage_instructions` was added under the existing `bench-intake-input/6` identifier (`contracts/src/processing.ts`), and the [deployment guide](../tooling/deployment/README.md) says older guests refuse manifests carrying it.
  - Browser writes: The server reports an `api_version` and the frontend reacts to live-protocol incompatibility, but nothing ties a change in the client's write operations to either.
  - Proposal currentness: Proposals from both `/6` and `/7` sessions are refused when a source was deleted; only `/7` sessions' proposals, which at this point run only under a test-only switch (`processing/stage-policy.service.ts`) while deployed sessions use `/6`, are also refused for replaced notes, changed observation revisions and stale dependencies.
  - Retries: Agent write tools carry no operation ID.
- **Observed:** Each new manifest field made older guests refuse whole turns until their runner image was refreshed.
- **Why it matters:** Skew is found at runtime rather than at deploy time, and a retry after an uncertain write cannot tell whether the first attempt landed.
- **Direction:**
  - Guest manifests: Advertise in the guest handshake which manifest fields the guest accepts, either as a schema revision bumped for every field an older guest refuses or as explicit field capabilities, and test admission against an older guest that reports the same `/6` identifier.
  - Browser writes: A version for client write operations, with a test that fails when their schemas change without it.
  - Proposal currentness: the `/7` sessions' extra source checks for proposals from `/6` sessions, by accepting the proposal and storing it stale before any publication effect.
  - Retries: Report what is known about a write's outcome, so a lost commit acknowledgement is uncertain rather than "changed nothing", for every session; a synthetic lead with the guard treats an uncertain write as final and does not resend it while its checkpoint is reused, while older images and lost checkpoints still can.
    Operation IDs, and reconciling uncertain writes in the lead, are a follow-up (see [other findings](#other-findings)).
- **Size:** L.
- **Plan** ([`bi-034-catch-version-skew-early`](../openspec/changes/bi-034-catch-version-skew-early/)) for the guest manifests, browser writes (requests and success responses), write outcomes and `/6` proposal currentness; operation IDs are a follow-up.

## Other findings

- **Repeated photo fallback.** The ▧-and-text placeholder for a photo that failed to load is styled separately in `media/MediaEvidenceCard.tsx`, `processing/figures/CropFallback.tsx` and `review/RegionStage.tsx`. One `components/ui` fallback for `PhotoStage` would keep them alike. Size S.
- **Operation IDs for agent writes.** Agent write tools take no caller-supplied operation ID, so a retry after an uncertain outcome can repeat a write. Reporting uncertainty alone cannot prevent a duplicate.
  `propose_lot` needs an ID too, because a new-lot call whose observations are all operator-edited creates a lot and suggestions without moving them, so a replay creates a second lot.
  A lot group's lineage lives in `agent_session_lineage`, not `processing_job`, so the ledger must key and cascade on that table.
  `ask` with previews commits before rendering, so a stored result cannot replay its images and the ID contract must cover only the publishing step, with ledger growth bounded separately from the question cap.
  The ledger migration makes a server rollback a database restore, so unresolved operations must be reconciled before retrying.
  The synthetic lead must checkpoint each exact request, not only its ID, because a replacement attempt rebuilds requests against a newer Capture revision.
  A client checkpoint cannot deduplicate writes across routes. The lead's checkpoint lives in the guest on VM routes and on the host for the host driver, so a route switch or a check before rollback cannot see both.
  Start fresh can replay a failed attempt's writes from a new checkpoint; identical requests in one attempt cannot be told apart by any receipt.
  A read of past write commands as receipts must stay bounded under the 4 MiB frame limit; and rolling back the host build or the runner image past the fix runs a lead that ignores whatever it recorded.
  Until then a lead with BI-034's guard treats an uncertain write as final while its checkpoint is reused, so a write that landed can leave an extra observation, an unused lot or an unfollowed proposal in Review; older images and lost checkpoints can still resend.
  Until the runner image is refreshed with BI-034's guest, a guest-side staging failure (`evidence/stage-evidence.ts`, and the bare 502 from `mcp-proxy.ts`) still hides a preview's committed render requests from the agent.
  Size M.
- **General scripting guidance in stage instructions.** The shared instructions of the `/4` stage profile (migration `0044`) allow guest scripts for workspace tasks and direct image measurement to the Intake image tools; the deployed `/3` profile has its own wording (migration `0033`).
  The evidence tool warns against loading a delivered image into a script only in file delivery; inline delivery still stages a local file and returns its path, without the warning (`intake-server/src/agents/shared-vm/evidence/stage-evidence.ts`).
  Bringing the sealed wording in line, for both delivery modes, needs a new profile with its migration and digests. Size M.
- **Fenced model catalogue readers notice sign-in changes slowly.** The catalogue tracks a sign-in generation and reports a stale sign-in to the browser, but when no catalogue read is in flight, an out-of-band sign-in change is noticed only by the background worker, which attempts a generation check about once a minute and marks the list stale once a check succeeds and sees the change; while the guest is unreachable, the list is not marked.
  Size S–M.
- **Large single closures.** The socket handler in `intake-server/src/live/routes.ts` and the effect in `frontend/src/components/operations/LiveUpdates.tsx` each hold parsing, state and lifetime in one closure.
  Pure frame-selection and frame-validation functions would make them testable without sockets. Size M each.
- **Most-changed large files.** The shared-VM session bridge closure, the session tool handlers, the session turn and worker start, and three frontend pages (`ProcessingWorkspace.tsx`, `Batch.tsx`, `App.tsx`) each hold several responsibilities that most changes edit.
  Behaviour-preserving splits are planned in [`bi-078`](../openspec/changes/bi-078-split-session-bridge-by-service/), [`bi-079`](../openspec/changes/bi-079-split-session-tool-handlers/) and [`bi-081`](../openspec/changes/bi-081-split-processing-workspace-batch-and-app/), sized M, L and M; `bi-078` splits the guest services only, and the bridge's turn lanes and turn running stay in `coordinator.ts` until BI-034 PR-C2 and BI-077's bridge retirement land. The session turn's end belongs to [`bi-031`](../openspec/changes/bi-031-explicit-agent-turn-state/), whose optional task 9 moves the turn's claim and the worker's first configuration block; the rest of the worker start stays one function.
- **Synthetic lead test fixture.** The `intake-server/src/agents/session/synthetic-lead/synthetic-lead.*.test.ts` files script exact read counts that change with every behaviour change. A small stateful fake server would replace the positional scripts. Size S–M.
- **Worktree dependencies.** `frontend` and `intake-server` link `@invimport/contracts` from their own `node_modules`, so reusing a consuming package's `node_modules` from another checkout can bind it to that checkout's contracts; run `pnpm install --frozen-lockfile --offline` in the worktree instead.
  Size S.
- **Automated revocation of extra database privileges.** BI-033 (`bi-033-provision-grants-once`) provisions additively, and its read-only `check` reports privileges, grant options, memberships and settings the matrix does not allow; the operator removes them by hand.
  An automated revoke would need approval bound to the exact reviewed diff and database, a validated restore record, and care with the cluster-wide writer marker.
  Size M.
- **Effects cutover writer identity.** The effects cutover binds each target's writer claim to a canonical gate path, which the switch checks resolves to itself and holds an activation (`intake-server/src/execution/cutover-policy.service.ts`).
  It does not check that the same volume is mounted there, so the runner, the upgrade step and the switch must mount the same gate volume at that path.
  A retained deployment's first bind needs the operator to confirm that the earlier writer exited, and an earlier binary restarted against another gate cannot be stopped.
  Migration `0065` refuses (`retained_listener_shared_by_targets`) when retained deployments of different targets normalise to the same listener key, for example `[::1]:PORT` and `127.0.0.1:PORT`, even if separate listeners are bound; resolving that needs a trusted repair outside the application ([notes](../openspec/changes/archive/2026-12-13-bi-022-agent-stage-inputs-outputs/notes.md)).
  Size M.
