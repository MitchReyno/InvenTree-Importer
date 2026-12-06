# Technical debt register

This register lists the technical debt and improvement opportunities that the agents working on the interactive app reported in December 2026, ranked by current impact. Each item says where the debt is, why it matters, a relative size and its current status. Larger items are planned as OpenSpec changes and linked from here once captured; the [planned functionality index](PLANNED_FUNCTIONALITY.md) stays the owner of BI items.

The findings came from seven concurrent agent sessions, each describing only code it had already worked on. They were checked against `interactive-app` at `e922f90c` before being recorded here, and corrected where the code had moved on.

Sizes use the index's scale: S is a small change within one area, M several related changes and L substantial cross-area work.

## Quick wins

These are small, self-contained fixes that remove a recurring cost. They are being done first.

| Item                                    | Problem                                                                                                                                                                                                                                         | Fix                                                                                                                                                                                                                                           | Status   |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Formatting drift on trunk               | `pnpm format:check` fails on `contracts/src/match-target.ts`, `frontend/src/components/review/ManualWorkspace.tsx` and `tooling/deployment/guest/browser-seccomp.json`. CI never runs the check, so every PR has to explain the failure away.   | Format the two source files. Exclude the seccomp profile, which is vendored from Playwright and hashed into the runner image digest. Run `pnpm format:check` in the Lint workflow.                                                            | Planned  |
| Migration numbers collide               | Parallel changes pick the same number: `0020` exists twice on trunk, and `0039` and `0048` were renumbered by hand at merge. Files apply in name order, and a file whose name the runner's pattern does not match is skipped without any error. | A fast test refusing a new duplicate number or a name the runner would skip. The existing `0020` pair stays, because renaming an applied migration would apply it again.                                                                      | Planned  |
| A hung test stalls the whole fast suite | `pnpm -C intake-server test` has no per-test timeout. One run sat idle for over ten minutes, and the report listed every in-flight file rather than the test that hung.                                                                         | Give the intake-server test scripts a per-test timeout so a hang fails with the test's name.                                                                                                                                                  | Planned  |
| Grants can miss a new table             | `intake-server/src/processing/grants.ts` lists each role's tables by hand. A new table works only if someone remembers to add it, and a miss surfaces at runtime as an interrupted dispatch.                                                    | A test comparing the tables the migrations create with the tables each role is granted, with explicit exclusions.                                                                                                                             | Planned  |
| Copied test request headers             | 18 intake-server test files write the `x-intake-csrf` header by hand, and three contracts tests compare the full request header set. Every new cross-cutting header breaks several files at once.                                               | A shared authorized-headers helper in `intake-server/tests/support`, and contracts tests that assert only the headers they are about. Deferred until BI-028's client API level header lands, because that work is editing the same tests now. | Deferred |

## Ranked items

### 1. Test tiers are unreliable, and CI does not run the slow ones

- **Where:** `intake-server/tests/pg`, `intake-server/tests/process` and the shared media decoder that every checkout's tests use; `.github/workflows/test.yml` (`Intake PostgreSQL and process`).
- **Problem:** Decoder-bound PG and process tests (`media-backfill`, `media-executor`, `processing-suggestions`, `stage-briefs`, `manual`) fail or hang under load and pass when run alone, because one dispatcher serves every worktree. Some tests fail on trunk, including `header-work`'s rotated target context test, `capture-process`, `media-startup-authority`, `executor`, `dev-stack` and `dev-environment`. Many fast tests depend on real timers. CI skips the PG and process tiers to stay within the free Actions minutes ([TESTING.md](../intake-server/TESTING.md)), so a type error and migration clashes reached trunk with green CI.
- **Why it matters:** Every PR needs a person to judge which failures are real, which hides regressions and costs time on each change.
- **Direction:**
  - Tests that only need decoded media, such as `supported-effects`, `record-effects`, `inbox`, `batch-settings-journey`, `manual`, `research-processing` and `provider-status`, should stop decoding through the real decoder. They currently call `decodeQueuedMedia` with the decoder image. A test decoder should feed a canned, contract-checked decoder output through the same code that records a real result, so the stored state cannot drift from what the decoder produces.
  - Tests about media keep the real decoder: `media-*`, `figure-renders`, `image-tools`, `media-decoder` and one end-to-end journey. Give them a dispatcher socket per test run (`INTAKE_MEDIA_DISPATCH_SOCKET` is already honoured) so they no longer share one with every checkout.
  - Fix or quarantine the standing trunk failures, and add a controlled-clock helper for timing tests.
  - Whether CI runs the slow tiers nightly, on a label or on a self-hosted runner is a cost decision.
- **Size:** L.
- **Status:** Proposed.

### 2. Agent turn lifecycle code is held together by layered fixes

- **Where:** `intake-server/src/agents/child.ts`; `agents/session/session-runner.ts`; `agents/session/synthetic-lead.ts`; `agents/shared-vm/{coordinator,lane-offers,startup-gate,turn-capacity}.ts`; `agents/session/slots.ts`; `tooling/deployment/bridge/relay.mjs`.
- **Problem:** `AgentChild` tracks its lifecycle in about seven interdependent flags, so the order of exit, close, output and timers is implicit; one out-of-memory fix took ten review rounds of ordering races. `session-runner.ts` records a turn's failure from four separate settlement paths. `synthetic-lead.ts` interleaves read, record, form and publish phases in one turn function with a hand-written checkpoint state machine. Slot, relay and capacity behaviour came from four quick fixes and is tested only against a fake guest; capacity estimates are unmeasured.
- **Why it matters:** Every new edge case is a race, review rounds multiply, and real-VM failures are found by running real batches.
- **Direction:** Explicit state machines with one transition function for `AgentChild` and the synthetic lead; one settlement path in the runner; an opt-in qualification test against a real VM.
- **Size:** L.
- **Status:** Proposed.

### 3. Failures lose their cause or are miscategorised

- **Where:** `agents/shared-vm/{worker-outcome,guest-turn,coordinator,journal,native-outcome}.ts`; `agents/session/session-adapters.ts`; `agents/failure-model.ts`; `intake-server/src/dev/media-main.ts`.
- **Problem:** Outcome fields are copied and re-checked by hand at three VM hops, so a missed field is dropped silently. A turn recovered from the guest journal reports only a generic `agent_turn_failed`. The Claude adapter's `deliveryFailure` flag can replace an earlier, more specific error. `failure-model.ts` groups unrelated causes under one category, and `media-main.ts` reports every crash with the same message.
- **Why it matters:** Operators see the wrong reason, or none, and failures have to be reproduced by hand.
- **Direction:** One shared codec for the outcome frame; journal the cause with the outcome; decide error precedence in one place; tagged causes in the failure model. Raw turn output is planned separately in `capture-agent-raw-output` (BI-029).
- **Size:** M.
- **Status:** Proposed.

### 4. Migrations and grants drift

- **Where:** `intake-server/migrations/`; `intake-server/src/processing/grants.ts`; `src/operations/deployment-provision.ts`, `src/dev/setup.ts` and `retained-grants.ts`; `tooling/deployment/README.md`.
- **Problem:** Beyond the quick-win checks above, grants are refreshed by hand per role after each migration, following a README step, and provisioning is split across several entry points. Docs and comments that quote migration numbers go stale when a migration is renumbered.
- **Why it matters:** A missed refresh only shows at runtime, in a deployment.
- **Direction:** One provisioning entry point that knows every role; stop citing migration numbers in docs and comments.
- **Size:** M.
- **Status:** Proposed; the duplicate-number and grant-coverage checks are quick wins.

### 5. Contracts between components are not versioned

- **Where:** shared-VM guest manifest validation; `intake-server/src/api/server.ts`, `contracts/src/client-policy.ts` and `frontend/src/lifecycle/write-gate.ts`; `agents/tools/handlers.ts`.
- **Problem:** Guest and runner images do not negotiate a version, so a new sealed manifest field makes an older guest refuse the whole turn until its image is refreshed. The client API level that BI-028 is adding has nothing enforcing that it moves when write contracts change. `/6` agent write tools do not check that what they write against is still current, which `/7` does. Agent write tools carry no operation IDs, so a retry cannot tell whether an apparently failed write landed.
- **Why it matters:** Version skew fails late and at runtime, and retries can duplicate writes.
- **Direction:** Version negotiation for the guest manifest; a test tying the client API level to client operation schemas; currency checks for `/6`; operation IDs on agent writes.
- **Size:** L.
- **Status:** Proposed.

## Other findings

Each of these was reported by one session.

- **Stage instructions invite scripts.** The sealed stage instruction packs still tell agents to use scripts in the guest workspace, which led to photos being decoded at full size and the worker being killed for memory. The fix is a new profile, with its migration and digests. Size M.
- **Model catalogue freshness.** The model list has no sign-in generation, so the browser cannot tell a fresh list from a stale one and may show one up to a minute old. Size M.
- **Effects cutover writer identity.** The writer-exclusion claim is bound to a path name, the first bind of a retained deployment needs operator confirmation, and a wrong binding needs a database repair. A supervisor-recorded launch identity and a supported rebind would remove most of this. Size L.
- **Large single closures.** The socket handler in `intake-server/src/live/routes.ts` and the effect in `frontend/src/components/operations/LiveUpdates.tsx` each hold parsing, state and lifetime in one closure. Extracting pure frame-selection and frame-validation functions would make them testable without sockets. Size M each.
- **Synthetic lead test fixture.** `intake-server/tests/synthetic-lead.test.ts` scripts exact read counts that change with every behaviour change. A small stateful fake server would replace the positional scripts. Size S–M.
- **Repeated block type list.** The allowed text and thinking block types are listed in both `agents/claude.ts` and `agents/session/session-adapters.ts`. Size S.
- **Worktree dependencies.** Symlinking `node_modules` into a worktree makes `@invimport/contracts` resolve to the main checkout's copy; run `pnpm install --frozen-lockfile --offline` in the worktree instead. Size S.
