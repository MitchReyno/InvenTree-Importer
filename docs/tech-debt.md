# Technical debt register

This register lists technical debt and improvement opportunities in the interactive app, ranked by current impact, with each item's location, effect, relative size and status. Larger items are planned as OpenSpec changes and linked from here once captured; the [planned functionality index](PLANNED_FUNCTIONALITY.md) stays the owner of BI items.

The items were collected in December 2026 from agents working on `interactive-app`, each describing code it had already worked on. Each entry separates what the code at `e922f90c` shows from what was observed during test runs and reviews; the observations are reports, not evidence kept in this repository.

Sizes use the index's scale: S is a small change within one area, M several related changes and L substantial cross-area work.

## Quick wins

These are small, self-contained fixes that remove a recurring cost, prioritized ahead of the ranked items.

| Item                        | Problem                                                                                                                                                                                                                                                                                                      | Fix                                                                                                                                                                                                                                          | Status  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Formatting drift on trunk   | `pnpm format:check` fails on `contracts/src/match-target.ts`, `frontend/src/components/review/ManualWorkspace.tsx` and `tooling/deployment/guest/browser-seccomp.json`, and no CI job runs the check.                                                                                                        | Format the two source files. Exclude the seccomp profile, which is vendored from Playwright and whose SHA-256 development VM setup compares with the guest's installed copy (`tooling/dev/vm-provision.cjs`). Run `pnpm format:check` in CI. | Planned |
| Migration numbers collide   | `intake-server/migrations/` holds two `0020` files, and feature branches have renumbered migrations by hand after trunk took their number (for example `a2c99ac6`). The runner applies files in name order and skips, without an error, any file its name pattern does not match.                            | A fast test refusing a new shared number or a name the runner would skip. The existing `0020` pair stays, because the runner records migrations by name and would apply a renamed one again.                                                 | Planned |
| No suite-wide test timeout  | `intake-server`'s `test` script sets no default per-test timeout; only some tests set their own. A hung test holds the run until something outside kills it, and the report then lists every file still running.                                                                                             | A default per-test timeout in the intake-server test scripts, so a hang fails with the test's name.                                                                                                                                          | Planned |
| Grants can miss a new table | `intake-server/src/processing/grants.ts` lists each role's tables by hand, so a new table is reachable only if someone adds it to each role's list.                                                                                                                                                          | A test comparing the tables the migrations create with the tables each role is granted, with explicit exclusions.                                                                                                                            | Planned |
| Copied test request headers | 15 intake-server test files and three support or qualification modules write the `x-intake-csrf` header by hand. Three contracts test files (`client.test.ts`, `client-media.test.ts`, `client-processing.test.ts`) compare the full request header set. A new cross-cutting header has to be added to each. | A shared authorized-headers helper in `intake-server/tests/support`, and contracts tests that assert only the headers they are about. Coordinate with BI-028 (`push-agent-activity-live`), whose open work touches the same client requests. | Planned |

## Ranked items

### 1. Test tiers need manual triage, and CI does not run the slow ones

- **Where:** `intake-server/tests/pg`, `intake-server/tests/process`, `intake-server/tests/support/media-decode.ts`; `.github/workflows/test.yml` (`Intake PostgreSQL and process`).
- **In the code:** Several PG and process tests that are not about media decode real images to set up their data: `supported-effects`, `record-effects`, `inbox`, `batch-settings-journey`, `manual` and `research-processing` call `decodeQueuedMedia` or select media with the decoder image. Unless a test sets `INTAKE_MEDIA_DISPATCH_SOCKET`, these decodes go through the host's shared dispatcher, and `decodeQueuedMedia` waits up to 60 seconds for it when it is busy. CI skips the PG and process tiers to stay within the free Actions minutes ([testing tiers](../intake-server/TESTING.md)).
- **Observed:** Decoder-bound tests failed or hung under load and passed when run alone. Some tests failed on trunk across several sessions, including `header-work`'s rotated target context test, `capture-process`, `media-startup-authority`, `executor`, `dev-stack` and `dev-environment`. `stage-briefs` failures were traced to a Research settlement race and PostgreSQL idle-transaction timeouts rather than to the decoder. Timing-dependent fast tests flaked under parallel load.
- **Why it matters:** Each PR's validation needs a judgement about which failures are real, which hides regressions and costs time on every change.
- **Direction:**
  - Tests that only need decoded media should use a test decoder that feeds a canned, contract-checked decoder output through the same code that records a real result, so the stored state cannot drift from what the decoder produces.
  - Tests about media keep the real decoder: `media-*`, `figure-renders`, `image-tools`, `media-decoder` and one end-to-end journey. Those still on the shared dispatcher get a socket of their own per run; `figure-renders` and `image-tools` already set one.
  - Separate the standing trunk failures from the intermittent ones, then fix or quarantine them; add a controlled-clock helper for timing tests.
  - Whether CI runs the slow tiers nightly, on a label or on a self-hosted runner is a cost decision.
- **Size:** L.
- **Status:** Proposed.

### 2. Agent turn lifecycle state is implicit

- **Where:** `intake-server/src/agents/child.ts`; `intake-server/src/agents/session/session-runner.ts`; `intake-server/src/agents/session/synthetic-lead.ts`; `intake-server/src/agents/shared-vm/` (`coordinator.ts`, `lane-offers.ts`, `startup-gate.ts`, `turn-capacity.ts`); `intake-server/src/agents/session/slots.ts`; `tooling/deployment/bridge/relay.mjs`.
- **In the code:** `AgentChild` tracks its lifecycle in interdependent flags (`failure`, `ended`, `exitSeen`, `killSent`, `exitedForMemory`, `memoryDrainDeadline`) plus timers, so the order of exit, close, output and timer events is implicit. `session-runner.ts` retains failures at four call sites for different situations: a retired-profile refusal before start, a pending reap and two settlement points, each of which must be kept in step when settlement gains new data. `synthetic-lead.ts` interleaves its read, record, form and publish phases in one turn function with a hand-written checkpoint. The checked-in slot, relay and capacity tests use a fake guest.
- **Observed:** Recent fixes in these files took many review rounds, mostly over event ordering; one out-of-memory fix took ten. Relay, admission and capacity failures were found by running real batches, and the memory figures used for VM capacity have not been measured.
- **Why it matters:** Each new edge case is a potential race, and real-VM behaviour is not covered by any automated test.
- **Direction:** Explicit state machines with one transition function for `AgentChild` and the synthetic lead; one place in the runner that decides what a settled turn retains; an opt-in qualification test against a real VM.
- **Size:** L.
- **Status:** Proposed.

### 3. Failure causes are lost or reported generically

- **Where:** `intake-server/src/agents/shared-vm/` (`worker-outcome.ts`, `guest-turn.ts`, `coordinator.ts`, `journal.ts`, `native-outcome.ts`); `intake-server/src/agents/session/session-adapters.ts`; `intake-server/src/agents/failure-model.ts`; `intake-server/src/dev/media-main.ts`.
- **In the code:** Failure fields are copied and re-checked at three VM hops (`worker-outcome.ts`, `guest-turn.ts` and `coordinator.ts`), so a field one hop misses is dropped without an error. The journal keeps a recovered turn's outcome but not its detailed cause. The Claude adapter's `deliveryFailure` flag can replace an earlier, more specific error with `agent_delivery_failed`. `failure-model.ts` maps some unrelated causes to the same category. `media-main.ts` logs the exception but shows the operator the same message for every decoder crash.
- **Observed:** A relay capacity miss and an admission timeout were reported under unrelated categories until two codes were fixed; a development decoder crash under load could not be diagnosed from what the operator saw.
- **Why it matters:** Operators see the wrong reason, or none, and failures have to be reproduced by hand.
- **Direction:** One shared codec for the outcome frame; journal the cause with the outcome; decide error precedence in one place; review the category mapping. Keeping each turn's raw output is a separate candidate change.
- **Size:** M.
- **Status:** Proposed.

### 4. Grant provisioning is spread out

- **Where:** `intake-server/src/processing/grants.ts`; `intake-server/src/operations/deployment-provision.ts`; `intake-server/src/dev/setup.ts`; `tooling/deployment/README.md`.
- **In the code:** Development setup and deployment provisioning apply grants from code, but through separate entry points. Upgrading a retained deployment after a migration that adds tables relies on documented steps to refresh each role's grants.
- **Why it matters:** A missed refresh shows up only at runtime in that deployment, as a refused query or an interrupted dispatch.
- **Direction:** One provisioning entry point that knows every role and is safe to rerun after each upgrade. The grant coverage quick win catches omissions in the lists themselves.
- **Size:** M.
- **Status:** Proposed.

### 5. Version skew between components fails late

- **Where:** shared-VM guest manifest validation; `intake-server/src/api/server.ts`; `contracts/src/client-policy.ts`; `frontend/src/lifecycle/write-gate.ts`; `intake-server/src/agents/tools/handlers.ts`.
- **In the code:** Guest and runner images do not negotiate a version: a guest validates each sealed manifest against the contract schema built into its image (`intake-server/src/agents/shared-vm/guest-turn.ts`), so a manifest from a newer server can fail that validation. Nothing ties a change in the client's write operations to a change in the client compatibility level. `/7` proposal tools check that the sources a proposal cites, such as notes and photos, are still current; `/6` tools check that the session and attempt are current but not the cited sources. Agent write tools carry no operation ID.
- **Observed:** Each new manifest field made older guests refuse whole turns until their runner image was refreshed.
- **Why it matters:** Skew is found at runtime rather than at deploy time, and a retry after an uncertain write cannot tell whether the first attempt landed.
- **Direction:** Version negotiation for the guest manifest; a test that fails when client write schemas change without a level change; source currency checks for `/6`; operation IDs where retries are possible.
- **Size:** L.
- **Status:** Proposed.

## Other findings

- **General scripting guidance in stage instructions.** The sealed instruction packs allow scripts for general workspace tasks and direct image measurement to Intake tools, while the per-turn delivery prompt warns against loading photos into scripts. Bringing the sealed wording in line needs a new profile with its migration and digests. Size M.
- **Fenced model catalogue readers notice sign-in changes slowly.** The catalogue tracks a sign-in generation and reports a stale sign-in to the browser, but a fenced reader checks for a newer generation once a minute. Size S–M.
- **Large single closures.** The socket handler in `intake-server/src/live/routes.ts` and the effect in `frontend/src/components/operations/LiveUpdates.tsx` each hold parsing, state and lifetime in one closure. Pure frame-selection and frame-validation functions would make them testable without sockets. Size M each.
- **Synthetic lead test fixture.** `intake-server/tests/synthetic-lead.test.ts` scripts exact read counts that change with every behaviour change. A small stateful fake server would replace the positional scripts. Size S–M.
- **Repeated block type list.** The allowed text and thinking block types are listed in both `intake-server/src/agents/claude.ts` and `intake-server/src/agents/session/session-adapters.ts`. Size S.
- **Worktree dependencies.** Symlinking `node_modules` into a worktree makes `@invimport/contracts` resolve to the main checkout's copy; run `pnpm install --frozen-lockfile --offline` in the worktree instead. Size S.
- **Effects cutover writer identity (not yet on trunk).** Reviewers of the open `agent-stage-inputs-outputs` effects cutover branches reported that its writer-exclusion claim is bound to a path, that a retained deployment's first bind needs operator confirmation, and that a wrong binding needs a database repair. Reassess when that work merges.
