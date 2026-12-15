# Change proposal

## Problem and intended outcome

[BI-055](../../../docs/PLANNED_FUNCTIONALITY.md) (`inject-the-clock`) puts intake-server time reads behind the process-wide `clock` in `intake-server/src/time/clock.ts`, but deliberately leaves three problems untouched:

1. **Wall-clock deadlines.** Roughly 55 in-process deadlines and wait budgets are still measured on wall time (`clock.epochMs()` or legacy `Date.now()`), so an NTP step or manual clock adjustment can stretch or cut a wait. [#481](https://github.com/MitchReyno/InvenTree-Importer/issues/481) (`AgentChild.close()` times its reap on the wall clock) is one concrete instance.
2. **Real platform timers.** Sixty non-test files under `intake-server/src` still call `setTimeout`, `setInterval`, `AbortSignal.timeout`, `node:timers/promises` `setTimeout`, or socket/server `.setTimeout` directly rather than scheduling through `clock`. Only two non-test lines in the repository (`processing/match/ui-events-channel.ts:91` and `processing/match/sweep-schedule.ts:79`) currently use `clock.after(...)`. Installing a `manualClock()` or `fastClock()` in a test therefore controls what code *reads*, not when its timers *fire*.
3. **Slow timer-bound tests on the CI critical path.** Because production timers do not follow `clock`, tests that exercise timeout, retry, reap and backoff paths sleep for real wall time. In CI run `49483896380` (2026-12-15), the slowest Functional shards were `Intake Tests / Functional (3/4)` (10m02s elapsed) and `Intake Tests / Functional (4/4)` (9m54s elapsed). Two timer-heavy functional files in those shards took **288.8 s** (`concurrent-relay-turns.functional.test.ts`, 5 tests) and **280.5 s** (`stale-slots.functional.test.ts`, 8 tests) — totals that include setup and I/O alongside long real-time sleeps (50 s / 65 s / 40 s guest holds and 12 s / 20 s / 30.5 s+ reap/recheck waits). Three unit files also sit on `tooling/test-budgets/allow.json` (`#643`) because they wait out 1–2.3 s real timers or a 2 s busy-wait loop.

The outcome sought:

- Every in-process deadline and wait budget in `intake-server/src` uses the monotonic reading (`clock.now()`), preserving wall time (`clock.wallNow()` / `clock.epochMs()`) only where a timestamp is stored, transmitted across processes, or compared across restarts (including `codex-login.ts`'s pending-login `expires`, where the same wall timestamp is persisted in the completion record and read across restarts). This fixes [#481](https://github.com/MitchReyno/InvenTree-Importer/issues/481).
- Every clock-scheduled timer in `intake-server/src` goes through `clock` (with `unref`, interval, sleep and timeout-signal helpers built on `clock.after()`), while Node-owned socket/server inactivity timers (`socket.setTimeout` / `server.setTimeout`) are each given an explicit conversion or scoped real-time disposition.
- An ESLint timer rule with an independently owned shrinking `legacyTimers` list in `intake-server/clock-rule.json` refuses new direct `setTimeout`, `setInterval`, `AbortSignal.timeout` and `node:timers/promises` `setTimeout` calls in `intake-server/src`, mirroring BI-055's read rule without colliding with BI-055 PR-F, and ends with the list empty and removed.
- The five identified timer-bound slow tests (`projection-gate.service.test.ts`, `dispatcher-client.test.ts`, `raw-output-storage.service.startup-check.test.ts`, `concurrent-relay-turns.functional.test.ts`, and `stale-slots.functional.test.ts`) are converted to controlled clocks and explicit synchronization barriers (with a test-only `registerHooks` `--import` preload for `stale-slots`'s spawned worker), removing the three unit files from `tooling/test-budgets/allow.json` and targeting under 1 minute combined for the two functional files in comparable CI runs.

## Change identity and linked items

- Canonical change name: `monotonic-deadlines-and-clock-timers` (used in the directory, all delivering branches and every commit/PR subject, for example `refactor/monotonic-deadlines-and-clock-timers-rule` and `refactor(monotonic-deadlines-and-clock-timers): add clock timer helpers and lint rule (PR-A)`).
- Linked BI items: [BI-062](../../../docs/PLANNED_FUNCTIONALITY.md) in `docs/PLANNED_FUNCTIONALITY.md`.
- Known issues:
  - Planned fix for [#481](https://github.com/MitchReyno/InvenTree-Importer/issues/481) (`AgentChild.close()` times its reap on the wall clock).
  - Related: [#643](https://github.com/MitchReyno/InvenTree-Importer/issues/643) (slow unit files on `tooling/test-budgets/allow.json`; three of its entries are resolved by this change, while CPU-bound entries remain tracked under `#643`).
  - Related: [#508](https://github.com/MitchReyno/InvenTree-Importer/issues/508) (decoder reservation bound; stays open unless directly resolved by its budget conversion).

## Current behavior and evidence

Measured on `main` at `42f72d969` (2026-12-15, after BI-055 PR-G2 merged) across non-test `.ts` files under `intake-server/src` (excluding `src/time/clock.ts`):

- **Direct timer call sites (60 files total: 58 in `legacyTimers` + 2 socket-only files):**
  - **Global `setTimeout(...)` calls:** 65 call sites (distinct from imports and type references such as `ReturnType<typeof setTimeout>`), including **11 timer `.unref()` sites** (`agents/child.ts`, `agents/raw-output-storage.service.ts`, `agents/shared-vm/coordinator.ts`, `agents/shared-vm/credentials/claude-token-reader.ts`, `agents/shared-vm/provider-status.ts`, `agents/shared-vm/raw-output-trailer.ts`, `agents/shared-vm/startup-gate.ts`, `db/database.ts`, `drain-deadline.ts`, `events/entrypoint.ts`, `header/binding.service.ts`). `agents/provider-status-channel.ts:244` explicitly requires a **referenced** timer so a caller with nothing else pending still waits.
  - **`node:timers/promises` `setTimeout as delay` calls:** 26 call sites across 19 files (including `{ ref: false }` in `agents/shared-vm/coordinator.ts:1422`). `agents/raw-output.ts:2` imports `setImmediate as nextTask`, which is an event-loop turn yield, not a timer.
  - **`AbortSignal.timeout(...)` calls:** 19 call sites across 11 files (`agents/held-capacity.service.ts`, `agents/model-catalog/worker.service.ts`, `agents/shared-vm/coordinator.ts`, `agents/shared-vm/credentials/api-key.ts`, `agents/shared-vm/credentials/credential-process.ts`, `agents/shared-vm/model-catalog.ts`, `agents/shared-vm/provider-status.ts`, `inventory/transport.ts`, `media/dispatcher-client.ts`, `research/broker.ts`, `research/source-fetch.ts`; `agents/provider-status-channel.ts:244` only mentions it in a comment).
  - **`setInterval(...)` calls:** 4 call sites across 3 files (`agents/shared-vm/credentials/codex-login.ts`, `live/routes.ts`, `media/local-dispatcher-main.ts`).
  - **Socket/server member `.setTimeout(...)` calls (audited separately in `socketTimeouts`):** 9 call sites across 4 files — **2** in `agents/credential-routes.ts` (plus a `typeof socket.setTimeout` feature check), **5** in `agents/shared-vm/coordinator.ts` (including 3 service-peer greeting-timeout disables), **1** in `agents/shared-vm/keeper-retire.ts`, and **1** in `media/decoder-dispatcher.ts` — covering idle-reset, zero-disable and restore operations. Two of those files (`credential-routes.ts` and `keeper-retire.ts`) have no other timer calls and therefore stay out of `legacyTimers`.
- **Wall-clock readings that include deadlines:** 87 `clock.epochMs()` / `Date.now()` reads across 23 files (36 already on `clock.epochMs()`, 51 still on `Date.now()` awaiting BI-055 PR-D and PR-E). Roughly 55 are in-process deadlines; the rest must stay on wall time (cross-process channel `expires_at`, Codex login `expires` persisted across restarts, wake-sweep minute bucket in a DBOS workflow id, credential-process start marker, `header/connection.ts` future-dated observation invalidation, `media/blob-store.service.ts` GC age and `media/figure-renders.service.ts` retention cutoffs).
- **Slow timer-bound tests (CI run `49483896380`, `test-speed-*` artifacts):**
  - `intake-server/src/agents/concurrent-relay-turns.functional.test.ts`: **288.8 s** file total across 5 tests (132.7 s, 82.4 s, 53.8 s, 15.6 s, 4.4 s; runs in its Functional shard alongside other files). Runs `startSessionBridge` and `runSessionTurn` **in-process** while passing `FAKE_GUEST_HOLD_MS` (50 s / 65 s / 40 s) to `fake-vm-guest.ts` to outlast the 45 s connection wait and 30 s slot wait.
  - `intake-server/src/agents/stale-slots.functional.test.ts`: **280.5 s** file total across 8 tests (110.0 s, 65.5 s, 41.6 s, 26.1 s, 17.9 s…; runs in a separate Functional shard). Spawns `src/agents/session/session-worker-main.ts` and waits out 10 s / 20 s / 30 s / 45 s+ reap, recheck and shutdown timers.
  - `intake-server/src/agents/raw-output-storage.service.startup-check.test.ts`: **4.42 s** (on `allow.json`). Sleeps 2.3 s for the 2 s startup-check deadline and runs a 2.02 s busy-wait `while (performance.now() < deadline + 20)` loop.
  - `intake-server/src/live/projection-gate.service.test.ts`: **3.03 s** (on `allow.json`). Three tests each wait out the 1 s `CANCEL_SETTLE_MS` timer.
  - `intake-server/src/media/dispatcher-client.test.ts`: **2.69 s** (on `allow.json`). Waits out 500 ms 503 retry timers and a 300 ms hold.
- **Prior art for test-only worker preloads:** `intake-server/tests/support/workers/drain-disabled-build.ts` uses `node:module`'s `registerHooks` via `--import` to alter one module inside a spawned `session-worker-main.ts` without adding any production env-var backdoor.

## Scope and non-goals

In scope, for `intake-server`:

1. **Clock timer surface and helpers.** Extend `Clock.after(ms, fire, options?: { unref?: boolean })` in `src/time/clock.ts`, add `sleep`, `every` and `timeoutSignal` helpers built on `clock.after`, and update `systemClock`, `manualClock` (adding `stepNow` for event-loop-stall tests), `fastClock` (with optional `scaleWall: false` for cross-process workers) and `capturedClock`, plus `useFastClock` in `tests/support/clocks.ts`.
2. **Independent timer ESLint rule (`clock/no-direct-timers`), `legacyTimers` list, and `socketTimeouts` inventory.** Add a dedicated local ESLint rule `clock/no-direct-timers` in `tooling/eslint/clock.mjs` (completely disjoint from BI-055's `no-restricted-properties`/`no-restricted-imports`/`no-restricted-syntax` rule IDs, so neither flat-config blocks nor same-line disable comments can collide), add `legacyTimers` (58 files), `realTimeTimers` (`-- real time timer: <reason>`) and `socketTimeouts` (9 audited member `.setTimeout` calls across 4 files) to `intake-server/clock-rule.json`, and add an independently owned `tooling/clock/timer-legacy-shrinks.cjs` (with its own lint-workflow step and tooling tests) so BI-055 PR-F's removal of `legacy-shrinks.cjs` cannot break BI-062 in either merge order. Remove `legacyTimers` once every file is converted.
3. **Budget-by-budget monotonic deadline and timer conversion.** Move in-process deadlines from wall time to `clock.now()` (honoring all nine invariants in `README.md` and `design.md` D2), move clock-scheduled timers onto `clock` across all 60 files, and give each of the 9 socket/server `.setTimeout` calls an explicit conversion or scoped real-time disposition.
4. **Slow timer-bound test speedups.** Convert `projection-gate.service.test.ts`, `dispatcher-client.test.ts`, `raw-output-storage.service.startup-check.test.ts`, `concurrent-relay-turns.functional.test.ts` and `stale-slots.functional.test.ts` to controlled clocks and explicit synchronization barriers (using a test-only `registerHooks` `--import` preload for `stale-slots`'s spawned worker), and remove the three unit files from `tooling/test-budgets/allow.json`.
5. **Guidelines and testing documentation.** Update `intake-server/CODE_GUIDELINES.md`, `intake-server/TESTING.md` and `intake-server/ARCHITECTURE.md` to document the timer rule, helpers, `unref` semantics, socket-inactivity exceptions and the cross-process `fastClock` test preload.

Non-goals:

- Changing any timeout duration, retry cadence, backoff curve, persisted schema, HTTP/WS/VM contract or external behavior.
- Converting `setImmediate` (event-loop turn yield, not a clock timer) or database `now()` / `clock_timestamp()` SQL expressions.
- Converting non-timer-bound slow tests (PG fixture setup in `session-continuation-groups`, CPU-bound `synthetic-lead` / `contracts` / `frontend` tests).
- Changing `frontend`, `contracts`, `media-decoder`, `tooling`, `backend`, or `intake-server/scripts` runtime code.
- Introducing any production environment variable or runtime backdoor in `src/time/install.ts` for test clock acceleration.

Compatibility: no persisted shape, contract or migration changes; no database rows are affected. Authorization: this plan grants no provider, inventory, deployment or external-messaging authority.

## Reuse and dependency assessment

The repository already owns `src/time/clock.ts`, `tests/support/clocks.ts`, `tooling/eslint/clock.mjs`, `tooling/clock/legacy-shrinks.cjs` and the `registerHooks` preload pattern in `tests/support/workers/drain-disabled-build.ts`.

| Option and relevant version | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| **Extend `src/time/clock.ts` (`after` `{ unref }` + `sleep`, `every`, `timeoutSignal`) and `tests/support/clocks.ts`** | Zero new dependencies; reuses the process-wide `clock` already proven in BI-055; `manualClock` and `fastClock` automatically drive every helper built on `clock.after`. | Small custom helper code (~80 lines); `timeoutSignal` callers must keep the timer live for the full response/exchange lifecycle and cancel on completion/error. | `intake-server/src/time/clock.ts`, `intake-server/tests/support/clocks.ts` at `42f72d969` (2026-12-15) | Guest bundle build (`scripts/build-guest.cjs`) with `sleep`/`every`/`timeoutSignal` proved in PR-E. |
| **`node:test` `mock.timers` (Node 24.22.2, MIT)** | Built-in; patches global `setTimeout`, `setInterval`, `setImmediate` and `Date` with zero dependencies. | Does not list `performance.now()` among its mocked APIs (monotonic deadlines would drift from timers); cannot run `fastClock(N)` for real-I/O functional tests; does not reach spawned child processes. | `.node-version`, [Node v24.22.2 `node:test` docs](https://nodejs.org/docs/v24.22.2/api/test.html#class-mocktimers) and [Node v24.22.2 timers docs](https://github.com/nodejs/node/blob/v24.22.2/doc/api/timers.md), checked 2026-12-15 | – |
| **`@sinonjs/fake-timers` 15.5.0 (BSD-3-Clause, Node >= 22)** | Mature fake timers with `tick`, `tickAsync` and `setSystemTime`. | New dev dependency and adapter for monotonic `performance.now()`; still does not support `fastClock(N)` scaling of real-I/O functional tests or enforce clock discipline in production code. | [sinonjs/fake-timers README](https://github.com/sinonjs/fake-timers), [npm registry metadata](https://registry.npmjs.org/@sinonjs/fake-timers/latest), checked 2026-12-15 | Not installed or tested. |
| **Local ESLint rule `clock/no-direct-timers` in `tooling/eslint/clock.mjs` + `clock-rule.json` (`legacyTimers`) + independent `timer-legacy-shrinks.cjs`** | Dedicated rule ID gives editor feedback and CI gating with zero flat-config option-replacement risk and zero same-line suppression overlap with BI-055's read/install rules; independent shrink script lets BI-055 PR-F delete `legacy-shrinks.cjs` safely in either merge order. | Small local ESLint plugin rule (~40 lines) and temporarily two shrinking lists (`legacy` and `legacyTimers`) in `clock-rule.json` until BI-055 PR-F merges. | `tooling/eslint/clock.mjs`, `tooling/clock/legacy-shrinks.cjs`, `.github/workflows/lint.yml` at `42f72d969` (2026-12-15) | Same-line cross-category suppression fixtures verified in PR-A tests. |
| **`node:module` `registerHooks` test preload (`fast-clock-preload.ts`) vs production env-var clock knob** | Reuses `tests/support/workers/drain-disabled-build.ts`; keeps `src/time/install.ts` and `ownershipFailures` 100% strict with zero production test backdoors. | Requires exact resolved-URL matching from path segments (so no literal `time/install.ts` string trips `ownershipFailures`) and works only when spawned with `--import`. | `intake-server/tests/support/workers/drain-disabled-build.ts` at `42f72d969`, [Node v24.22.2 synchronous module hooks](https://nodejs.org/docs/v24.22.2/api/module.html#synchronous-customization-hooks), checked 2026-12-15 | Full spawned `session-worker-main.ts` under `--import tsx` verified in PR-F. |

Recommendation: extend `src/time/clock.ts` with `after(..., { unref })` plus `sleep`/`every`/`timeoutSignal`, enforce timers through `tooling/eslint/clock.mjs` + an independent `tooling/clock/timer-legacy-shrinks.cjs`, and use a test-only `registerHooks` preload for cross-process `fastClock` in `stale-slots.functional.test.ts`. Reject `mock.timers`, `@sinonjs/fake-timers`, and any production env-var clock knob in `src/time/install.ts`.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. This change sets `skip_specs: true` in `.openspec.yaml`: every deadline keeps its documented duration and external behavior, moving from wall time to monotonic time fixes clock-step bugs (`#481`) without altering product specifications, and routing timers through `clock` is an internal testability and enforcement change documented in `intake-server/CODE_GUIDELINES.md` and `intake-server/TESTING.md`.

## Impact and dependencies

- **Production code (`intake-server/src`):** `src/time/clock.ts`, plus 60 files with direct timers and ~23 files with wall-clock reads (many overlapping).
- **Test support and tests (`intake-server`):** `tests/support/clocks.ts`, `tests/support/fake-vm-guest.ts` (barrier support for `concurrent-relay-turns`), new `tests/support/workers/fast-clock-preload.ts`, unit tests for `time/clock.ts` and converted budgets, `#481` regression in `child.lifecycle.functional.test.ts` (or a dedicated `AgentChild.close()` unit seam), loopback body-stall regression for `inventory/transport.ts`, and speedups in `projection-gate.service.test.ts`, `dispatcher-client.test.ts`, `raw-output-storage.service.startup-check.test.ts`, `concurrent-relay-turns.functional.test.ts` and `stale-slots.functional.test.ts`.
- **Tooling and budgets:** `tooling/eslint/clock.mjs`, `intake-server/clock-rule.json`, new `tooling/clock/timer-legacy-shrinks.cjs`, `.github/workflows/lint.yml`, `tooling/tests/clock-eslint.test.mjs`, new `tooling/tests/clock-timer-legacy.test.cjs`, and `tooling/test-budgets/allow.json`.
- **Documentation:** `intake-server/CODE_GUIDELINES.md`, `intake-server/ARCHITECTURE.md`, `intake-server/TESTING.md`, and `docs/PLANNED_FUNCTIONALITY.md`.
- **Sequencing with BI-055 (`inject-the-clock`):**
  - Already-converted areas (`time`, `live`, `header`, `records`, `capture`, `review`, `processing/match`, `media`, `db`, `events`, `execution`, `inventory`, `operations`, `research`, `dev`, `drain-deadline.ts`) can start immediately after BI-055 PR-G2 (`42f72d969`, merged).
  - PR-D (`agents` sessions/tools/channels/raw-output) is gated on BI-055 PR-D; PR-E (`AgentChild` + `shared-vm` + the atomic cross-file raw-output cutoff) is gated on BI-055 PR-D, BI-055 PR-E and BI-062 PR-D.
  - Because `legacyTimers` has its own shrink script (`timer-legacy-shrinks.cjs`) and workflow step, BI-055 PR-F's removal of `legacy-shrinks.cjs` cannot break BI-062 in either merge order.

## Open decisions and assumptions

- **Resolved with Mitch (2026-12-15):**
  1. Include the five slow timer-bound test speedups in BI-062, using a test-only `--import` `fastClock` preload for `stale-slots.functional.test.ts`.
  2. Add an ESLint timer rule + shrinking `legacyTimers` list mirroring BI-055.
  3. Start on already-converted areas now and gate only the `agents` and `shared-vm` bundles on BI-055 PR-D and PR-E.
  4. Use `skip_specs: true`.
- **Minor assumptions recorded for design:**
  - `setImmediate` (including `timers/promises` `setImmediate`) stays outside the timer rule because it yields an event-loop turn rather than waiting on a clock duration.
  - DBOS-internal timers (such as DBOS's 10 s shutdown wait and workflow recovery polling) and PostgreSQL `statement_timeout` / `lock_timeout` remain outside `clock`; only JavaScript timers in `intake-server/src` are governed.
  - In `stale-slots.functional.test.ts`, the worker's `fastClock` scales monotonic `now()` and `after()` while keeping `wallNow()` and `epochMs()` on real wall time (`scaleWall: false`) so wall timestamps stay aligned with PostgreSQL and the parent test process.
