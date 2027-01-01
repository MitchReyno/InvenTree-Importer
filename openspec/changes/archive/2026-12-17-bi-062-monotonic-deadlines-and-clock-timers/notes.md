# Implementation notes

## Plan review rounds

### 2026-12-15T19:35+11:00 — Plan PR Round 1 (Codex `gpt-6.2-sol`)

- **Findings (1 Critical, 12 Important, 4 Minor, 1 Nitpick):**
  - Critical: `inventory/transport.ts` returns a streaming `Response` on headers; cancelling `timeoutSignal` in `request()`'s `finally` would remove the body-stall timeout. Fixed by tying cancellation to full body completion/error/cancel (including `withoutEcho`) with a loopback body-stall test.
  - Important: BI-055 PR-F deletes `legacy-shrinks.cjs` (resolved with independent `timer-legacy-shrinks.cjs` + lint step); ESLint flat-config composition & seeding missing `legacyTimers` key; 9 socket/server `.setTimeout` calls; `sleep` Node 24 `AbortError`/`ABORT_ERR`/`cause`, `every` minimum-delay/overrun, `clock.after` facade forwarding; Review's `parameterRows` integer boundary; single local deadline through channel checkout/send/cleanup; atomic cross-file raw-output cutoff in PR-E and `session-worker-main.ts` DBOS owner; `fake-vm-guest.ts` barriers in `concurrent-relay-turns`; `stale-slots` sync and `scaleWall: false`; `fast-clock-preload.ts` exact resolved-URL match without literal `time/install.ts`; `manualClock.stepNow` for `startup-check.test.ts`; moving BI-062 `Done` to PR-Z and fixing `PR-H` -> `PR-G` and rollback path.
  - Minor & Nitpick: exact call-site inventory (65/26/9/4/19 across 60 files), `#481` test target (`child.lifecycle.functional.test.ts` or `AgentChild.close()` seam), per-file vs shard CI baselines, primary source links in reuse table, "two" -> "three" in `proposal.md`.
- **Pre-review impact check:** Verified all 60 files split cleanly across PR-B (18 timer files + 1 budget-only file `inventory/match-reads.ts`), PR-C (13), PR-D (16, later 15 + 1 socket-only), PR-E (13, later 12 + 1 socket-only) and ensured PR-G keeps `realTimeTimers` checks self-contained when removing `timer-legacy-shrinks.cjs`.

### 2026-12-15T19:45+11:00 — Plan PR Round 2 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 6 Important, 3 Minor):**
  - Important: preserve `pg-pool`'s native `timeoutId` handle in `db/database.ts` (`restoreIdleExpiry`) under `realTimeTimers`; separate `-- real time timer:` from BI-055's `-- real time:` in both checkers so `disableFailures()` never collides; correct 9 socket `.setTimeout` distribution (2 `credential-routes.ts`, 5 `coordinator.ts`, 1 `keeper-retire.ts`, 1 `decoder-dispatcher.ts`) and move them to `socketTimeouts` so `legacyTimers` holds the 58 ESLint-reported files without zero-report staleness; add synchronous `clock.now() >= localDeadline` check in `notifyBefore()`; migrate `codex-login.test.ts:125` to `manualClock` in PR-E; keep `stale-slots.functional.test.ts:302` on `systemClock` and seed a second eligible held slot as a recheck witness in `:495`.
  - Minor: `manualClock.advance()` drains overdue timers after `stepNow()` at `Math.max(now, due.at)`; scope `matchListPath` integer checks to actual callers and name `coordinator.ts:720` for `within_ms`; start the `inventory/transport.ts` loopback test (including `refuseEcho`) as characterization + premature-cancellation mutation.
- **Pre-review impact check:** Grepped all changed plan files for stale counts and fixed three remaining lines in `tasks.md` (`16`/`13`/socket counts).

### 2026-12-15T19:52+11:00 — Plan PR Round 3 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 4 Important, 4 Minor):**
  - Important: floor `journalledReader.list` post-intent budget in `review/match-gate.service.ts` (writing unavailable receipt with zero transport calls below `1` ms, with clock-advance-during-intent regression); apply synchronous `clock.now() >= localDeadline` check at `provider-status-channel.ts` `exchange()` after `LISTEN` as well as `notifyBefore()`; name both `coordinator.ts:720` (catalogue) and `:808` (provider status) `within_ms` senders with fractional/exhausted regressions; migrate `header/connection-status.test.ts:418` and `header/binding.service.connection-health.integration.test.ts:139` in PR-B.
  - Minor: fix `-- real time timer:` in Task 2 acceptance text; make `restoreIdleExpiry` pool test characterization (failing on an unclearable handle) and fix `db/database.ts` count to 2 other timer calls (`:184`, `:231`); include `session-raw-output.ts` (`sessionRawOutputRecorder`), `RawOutputSink` and `RawOutputRecorder` in Task 6.2; create `notes.md` during artifact review.
- **Pre-review impact check:** Re-checked all cross-references across `proposal.md`, `design.md`, `tasks.md`, `README.md`, `notes.md` and `docs/PLANNED_FUNCTIONALITY.md`, plus `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T19:57+11:00 — Plan PR Round 4 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 4 Important, 2 Minor):**
  - Important: pass original local monotonic deadline through inbound work handlers (`provider-status-channel.ts:449–456`, `credential-command-channel.ts:290–297`) into `notifyBefore` with backward-wall-step regressions; adapt `child-differential.functional.test.ts` (`:455–496`, `:510–515`, `:956–968`) for `delay` -> `sleep` in Task 6.1; migrate `header/connection-status.test.ts:38–66` (30 s probe cache) to `manualClock.advance()` in Task 3.2; replace shared `no-restricted-properties`/`no-restricted-imports` timer rules with a dedicated local ESLint rule `clock/no-direct-timers` so same-line disable comments cannot cross-suppress read vs timer diagnostics and BI-055's `legacy-shrinks.cjs` stays untouched.
  - Minor: include `shared-vm-provider-status.functional.test.ts:359–405` (`setInterval` mock) in Task 6.4; distinguish PR-B's 18 `legacyTimers` delistings from budget-only `inventory/match-reads.ts`.
- **Pre-review impact check:** Verified `clock/no-direct-timers` is reflected consistently in `proposal.md`, `design.md` (D3) and `tasks.md` (Task 2), and re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:04+11:00 — Plan PR Round 5 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 4 Important, 2 Minor):**
  - Important: split `agents/model-catalog/worker.service.ts` `lastPoll` onto `clock.now()` while keeping persisted observation stamps on wall time (extending `model-catalog.functional.test.ts:804` with `stepWall()`); add synchronous `clock.now() >= localDeadline` check to `provider-status-channel.ts:277` (`exchange()` reply handler, generalizing the rule to every async-wait resolution site); specify integer-aligned `world.now` ticks for full-trace equivalence in `child-differential.functional.test.ts` plus a separate fractional monotonic boundary check; assign `useSystemClock()` to all transport/match-read tests lacking one and migrate `shared-vm-startup.test.ts:151` (`LaneOffers.next()`) to `manualClock`.
  - Minor: explicitly document `codex-login.ts`'s pending-login `expires` wall-clock exception in `proposal.md` and `design.md` D2; record full sibling searches and adversarial checks below.
- **Pre-review impact check & sibling searches (2026-12-15):**
  - Searched all `intake-server/**/*.test.ts` for `mock.timers`, `mock(AbortSignal.timeout)`, `mock(Date.now)`, `mock(performance.now)` and `mock(setTimeout|setInterval)`: 15 files matched (`child-differential.functional.test.ts`, `child.functional.test.ts`, `child.lifecycle.functional.test.ts`, `credential-command-channel.test.ts`, `codex-login.test.ts`, `shared-vm-api-key.functional.test.ts`, `shared-vm-credential-command.functional.test.ts`, `shared-vm-provider-status.functional.test.ts`, `shared-vm-startup.test.ts`, `binding.service.connection-health.integration.test.ts`, `connection-status.test.ts`, `decoder-admission.functional.test.ts`, `clock.test.ts`, `clocks.test.ts`, `startup-owner.test.ts`); every affected test is assigned to its owning bundle or covered by the general conversion step 3.
  - Searched all `intake-server/**/*.test.ts` importing `inventory/(transport|match-reads).ts` without `useSystemClock`/`useClock`/`withClock`: 7 files matched (`transport.test.ts`, `transport.single-send.test.ts`, `transport.designated.test.ts`, `inventory-match-reads.test.ts`, `part-attachment-wire.test.ts`, `research/inventory.test.ts`, `inventory-match-fake.integration.test.ts`); all 7 are now explicitly assigned to Task 3.3.
  - Adversarial check: verified every async-wait boundary in `provider-status-channel.ts` and `credential-command-channel.ts` (checkout, `LISTEN`, inbound work -> `notifyBefore`, `exchange` send, `exchange` reply, `UNLISTEN` cleanup) carries the same local monotonic deadline and synchronous expiry guard; verified `child-differential.functional.test.ts` separates integer-aligned parent parity from fractional monotonic behavior.

### 2026-12-15T20:11+11:00 — Plan PR Round 6 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 2 Important, 2 Minor):**
  - Important: floor remaining monotonic budget before `execution/response.ts:9` `inventoryBody` in `review/part-attachments.service.ts:241` `observePartTransfers()` (cancelling body when `< 1` ms remains, with fractional-success and exhausted regressions); in `stale-slots.functional.test.ts:495`, offer two guest connections (so an erroneous probe of the driving slot isn't hidden by single-peer timeout), assert exact commands received, and prove removing the driving-slot skip fails the test.
  - Minor: clarify `credential-command-channel.ts`'s shared reply listener (`:376`, `:433`) keeps its independent lifecycle (including `#840`) while each command's local deadline bounds its readiness wait, send and reply; migrate `header/connection-status.test.ts:187` (InvenTree version cache 29,999 ms boundary) to `manualClock.advance()` in Task 3.2.
- **Pre-review impact check & sibling search:** Grepped all `intake-server/src/**/*.ts` for `Number.isSafeInteger` / `Number.isInteger` on timeout/ms/budget/wait/cutoff/within/deadline/remain/left: confirmed every integer-only timeout boundary in the server (`inventory/transport.ts:314,652`, `execution/response.ts:9`, `shared-vm/model-catalog.ts:121`, `shared-vm/provider-status.ts:190`, `shared-vm/raw-output-trailer.ts:263`, `research/adapter.ts:501`, `research/child-transport.ts:101`, `credential-command-channel.ts:116`) is now accounted for in D2 and `tasks.md`.

### 2026-12-15T20:17+11:00 — Plan PR Round 7 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 2 Important, 2 Minor):**
  - Important: match Node 24.22.2 `setInterval` semantics in `every()` by rearming from actual callback start (`started + period - clock.now()`) so a delayed tick preserves a full 10 s WebSocket heartbeat window (`live/routes.ts:166`), with a `stepNow()` delayed-tick regression; clarify pre-send vs post-send deadline semantics on `pg_notify` (pre-send refuses dispatch; post-send after `pg_notify` is issued governs cleanup only and preserves possible delivery/unknown outcome, with a deferred-`pg_notify` `stepNow()` regression).
  - Minor: keep both offered peers observed in `stale-slots.functional.test.ts:495` until the witness slot's release commits before asserting exact commands and driving-slot retention; update `proposal.md:94` to list `clock-timer-legacy.test.cjs`.
- **Pre-review impact check:** Verified `every()` semantics match all three `setInterval` callers (`live/routes.ts:166,226`, `codex-login.ts:951`, `local-dispatcher-main.ts:66`) and re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:23+11:00 — Plan PR Round 8 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 2 Important, 1 Minor):**
  - Important: in `notifyBefore()`'s `stepNow()` checkout regression, pair `stepNow()` with a compensating backward `stepWall()` so wall time stays `< expires_at` and mutation-check removing the monotonic guard; retain `nondecreasingClock` over `clock.epochMs()` for credential admission/pruning (`credential-command-channel.ts:209`) and update `credential-command-channel.test.ts:166` to use `dispatch_key: null` (mutation-checked against raw `clock.epochMs()`).
  - Minor: round up `every()`'s rearm delay with `Math.ceil` so Node 24.22.2's `setTimeout` truncation cannot shorten a `9999.9 ms` wait to `9999 ms`, with a fractional-duration test case.
- **Pre-review impact check:** Checked all `stepNow()` test descriptions in `design.md` and `tasks.md` to ensure none rely on `stepNow()`'s wall-time delta when testing monotonic-only guards; re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:28+11:00 — Plan PR Round 9 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 1 Important, 2 Minor):**
  - Important: derive `credential-command-channel.ts:290`'s inbound monotonic work deadline from the nondecreasing wall reading (`expires_at - nondecreasingNow - REPLY_MARGIN_MS`) preserving `REPLY_MARGIN_MS` after a wall rollback, with a fresh-command rollback regression asserting zero guest calls plus a valid control outside the margin.
  - Minor: finish `manualClock.advance(ms)` with `now = Math.max(now, until)` so a callback calling `stepNow()` past `until` never rewinds `now` (with a post-`advance()` assertion in Task 1.1); route BI-055 links in `proposal.md` and `design.md` through `docs/PLANNED_FUNCTIONALITY.md` so either archive order keeps links valid.
- **Pre-review impact check:** Verified no direct `../bi-055-inject-the-clock/` links remain in `proposal.md` or `design.md` (only `README.md` which BI-055 Task 12.3 already updates) and re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:32+11:00 — Plan PR Round 10 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 1 Important, 2 Minor):**
  - Important: derive the full monotonic `replyDeadline` once at receipt (using `nondecreasingNow` for credentials), subtract `REPLY_MARGIN_MS` only for `workDeadline`, and pass the full `replyDeadline` to `notifyBefore` (with a valid control where work finishes just before `workDeadline` and checkout completes during the reserved 150 ms margin).
  - Minor: add `agents/tools/handlers.service.ts:3056` (`status()` rate-limit comparison against PostgreSQL outbox timestamps) to D2's wall-time exceptions and Task 5.2; route `README.md:5` through `docs/PLANNED_FUNCTIONALITY.md` and have Task 9.3 rebase and verify outbound links after archiving.
- **Pre-review impact check:** Verified zero `../bi-055-inject-the-clock/` links remain anywhere in BI-062's directory and re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:37+11:00 — Plan PR Round 11 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 2 Important, 1 Minor):**
  - Important: floor `workDeadline - clock.now()` with `Math.floor` (refusing `< 1` ms) in PR-D before calling the VM bridge so `coordinator.ts:607,794`'s `AbortSignal.timeout()` never receives a fractional float between PR-D and PR-E (with fractional-success and sub-1-ms refusal tests); in PR-E Task 6.3, carry `workDeadline` into `exchangeCommand` (`coordinator.ts:577,631`) and check `clock.now() >= workDeadline` synchronously before `frames.send` (with a `stepNow()` peer-acquisition regression asserting zero guest frames).
  - Minor: distinguish `provider-status-channel.ts:308` (`exchange()`'s per-request `LISTEN`) from the long-lived worker listener at `:503` (keeping its independent lifecycle and `#840`).
- **Pre-review impact check:** Checked the channel-to-bridge handoff (`credential-command-channel.ts:290` / `provider-status-channel.ts:449` -> `session-worker-main.ts:337` -> `coordinator.ts:577,607,631,794`) and bridge-to-channel reply decoder (`BRIDGE_REFUSALS` at `credential-command-channel.ts:178`), plus re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:42+11:00 — Plan PR Round 12 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 2 Important, 1 Minor):**
  - Important: pass the original absolute `workDeadline` explicitly through `session-worker-main.ts:337` into `exchangeCommand` in PR-E (keeping floored `budgetMs` for PR-D compatibility and direct callers), with a `stepNow()` test between channel calculation and bridge entry even with an available peer; reserve `false`/`not_sent` for refusal before PostgreSQL `pg_notify` and return wire-valid `service_unavailable` (`BRIDGE_REFUSALS` at `credential-command-channel.ts:178`) when `exchangeCommand` expires before `frames.send` (tested for channel acceptance within the reserved margin, plus a post-send timeout control).
  - Minor: record the channel-to-bridge handoff and bridge-to-channel result-path checks in `notes.md`.
- **Pre-review impact check:** Inspected `session-worker-main.ts:337–341` and `credential-command-channel.ts:178–186` (`BRIDGE_REFUSALS`) to confirm `'service_unavailable'` is wire-valid and that direct callers of `coordinator.ts` (`model-catalog`, `provider-status`) keep deriving local deadlines from their durations; re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:46+11:00 — Plan PR Round 13 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 2 Important, 0 Minor, 0 Nitpick):**
  - Important: govern the entire `exchangeCommand` guest exchange with one absolute `workDeadline` (timer, no-peer & available-peer expiry returning `service_unavailable` with zero frames, pre-send guard, and post-send `frames.read()` reply validation returning `timeout`/unknown outcome if a reply arrives at/after `workDeadline` before the timer fires); apply the same absolute `workDeadline` handoff to the sibling `provider-status` worker wiring (`session-worker-main.ts:426` -> `coordinator.ts:771,835`, keeping direct callers on local deadlines and bounding shared-read waiters by their own deadline without cancelling shared work).
- **Pre-review impact check:** Unified both channel-to-bridge paths under one `LocalDeadline` rule across all stages (checkout, `LISTEN`, handoff, timer, peer acquisition, pre-send, post-send reply, cleanup) and re-ran `openspec validate --strict` and `overlap.mjs`.

### 2026-12-15T20:51+11:00 — Plan PR Round 14 (Codex `gpt-6.2-sol`)

- **Findings (0 Critical, 2 Important, 2 Minor):**
  - Important: apply per-waiter `workDeadline` in `serveProviderStatusRequests`'s coalescer (`provider-status-channel.ts:430,454`) with an unequal-deadline test; mark attempted delivery *before* starting `frames.send()` (`coordinator.ts:629`) so pending-write expiry/disconnect reports `timeout`/`lost` (`credential_outcome_unknown`) rather than `service_unavailable`, with a deferred-write regression.
  - Minor: round deadline timer scheduling up with `Math.ceil` and recheck `expired()` / rearm on early-firing clocks (with an early-firing clock test); align `docs/PLANNED_FUNCTIONALITY.md:711` prerequisites with `tasks.md`'s exact merge order.
- **Convergence note:** Rounds 10–14 all exercised micro-event-ordering cases on the same channel-to-bridge seam (PR-D/PR-E); all four Round 14 findings are folded in and the plan is escalated to Mitch per the non-convergence rule before running further plan-only rounds.

## PR-A implementation notes

### Departures from the plan at `3d2008f27`

- **BI-055 (`bi-055-inject-the-clock`) already merged and archived (#934, #935):** `intake-server/clock-rule.json` no longer carries a `legacy` key and `tooling/clock/legacy-shrinks.cjs` was replaced by `tooling/clock/rule-checks.cjs`. `clock/no-direct-timers` therefore only needs a single flat-config block excluding `src/time/clock.ts`, `*.test.ts`, and `legacyTimers`, which composes cleanly across entry points, `withoutThem`, and `src/time/*.ts`.
- **BI-063 (`bi-063-group-source-folders`) moved and split agent/media files:** Re-scanning `intake-server/src/**/*.ts` at `3d2008f27` yielded **60** `legacyTimers` files (up from 58 at `42f72d969`, reflecting `credential-cleanup.service.ts`, `credential-receipt.service.ts`, and `shared-vm/credentials/credential-intent.ts` plus folder moves under `src/agents/credentials/`, `src/agents/providers/`, `src/agents/shared-vm/credentials/`, and `src/media/figure-renders/`) and **9** `socketTimeouts` calls across the same 4 files (with `credential-routes.ts` now at `src/agents/credentials/credential-routes.ts`).

### PR-A pre-review impact check & adversarial pass

- **Impact check:** Checked all importers and references from `pnpm impact report` (`eslint.config.mjs`, `tooling/tests/clock-eslint.test.mjs`, `tooling/tests/clock-rule-checks.test.cjs`, `tooling/tests/clock-timer-legacy.test.cjs`, `tooling/tests/formatting.test.mjs`, `.github/workflows/lint.yml` + `.github/scripts/test_ci_paths.py`).
- **Adversarial pass:**
  1. Checked `sleep` and `timeoutSignal` against a synchronous `clock.after` firing before `addEventListener`: added `settled` guard so neither leaks an abort listener onto a long-lived parent signal.
  2. Checked `every` with `0`, negative, and `NaN` intervals: clamped with `Number.isFinite(ms) && ms >= 1 ? ms : 1`.
  3. Checked `manualClock` `unref` visibility: `unref` was stored on private `timers` entries with no read accessor; exposed `pendingTimers()` and asserted `unref: false` / `unref: true` in `tests/app/clocks.test.ts`.
  4. Checked `tests/support/clocks.ts` JSDoc against `ownershipFailures`: removed quoted `time/install.ts` literal so `clock-rule-checks.test.cjs` stays clean.
  5. Checked `clock/no-direct-timers` against `ReturnType<typeof setTimeout>` (`TSTypeQuery`), shadowed `setTimeout` parameters, `setImmediate`, and member `.setTimeout()` calls (`socketTimeouts`).

### 2026-12-16 — PR-A Review Round 1 (Codex `gpt-6.2-sol`, reviewed `d5cc23774`)

- **Findings (0 Critical, 5 Important, 1 Minor, 0 Nitpick):**
  1. Important: `sleep` and `timeoutSignal` used `addEventListener('abort', ...)` which could be bypassed by an earlier listener calling `stopImmediatePropagation()`. Switched both to `node:events` `addAbortListener()` with `Symbol.dispose` cleanup on settlement/cancellation and added `stopImmediatePropagation()` regressions.
  2. Important: `clock/no-direct-timers` missed destructuring from `globalThis`/`AbortSignal` and runtime re-exports from `node:timers`/`timers` (including `/promises`). Added `VariableDeclarator`, `AssignmentExpression`, `ExportNamedDeclaration`, and `ExportAllDeclaration` checks with unshadowed-global detection and paired controls.
  3. Important: `timerDisableFailures` allowed file-wide `eslint-disable clock/no-direct-timers` and inline `/* eslint clock/no-direct-timers: off */` overrides. Switched to TypeScript-scanner comment parsing accepting only scoped `eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>` and rejecting file-wide, blanket, multi-rule, and inline rule overrides.
  4. Important: comment-only CI (`intake-static`) skipped `test:tooling` so removing `-- real time timer: <reason>` was not caught by lint CI. Updated `timer-legacy-shrinks.cjs` `main()` to run `timerDisableFailures` and `socketTimeoutFailures` alongside `compare()`.
  5. Important: `manualClock.stepNow()` accepted negative/non-finite deltas and could rewind monotonic time. Added `RangeError` guard for `!Number.isFinite(ms) || ms < 0` and regression assertions.
  6. Minor: Updated Task 2.2 count in `tasks.md` from 58 to 60 files to match `clock-rule.json` and `notes.md`.
- **Pre-review impact check (Round 2):** Checked all callers of `timer-legacy-shrinks.cjs` `main()` (`.github/workflows/lint.yml`, `clock-timer-legacy.test.cjs`), `clock/no-direct-timers` across the entire repo (`pnpm lint:readability`), `clock.ts` (`addAbortListener` + `Disposable` under TypeScript 6 / Node 24), and `clocks.ts` (`stepNow` positive-only invariant).

### 2026-12-16 — PR-A Review Round 2 (Codex `gpt-6.2-sol`, reviewed `a5040f37d`)

- **Findings (0 Critical, 3 Important, 1 Minor, 0 Nitpick):**
  1. Important: `timerDisableFailures` missed quoted rule names (`/* eslint-disable "clock/no-direct-timers" */`) and `ts.createScanner` lost comment positions after interpolated template literals. Switched to `ts.createSourceFile` AST comment ranges (`getLeadingCommentRanges`/`getTrailingCommentRanges` + `endOfFileToken`) and unquoted ESLint rule names, with paired fixtures.
  2. Important: `clock/no-direct-timers` missed uncomputed string keys in destructuring (`const { "setTimeout": timer } = globalThis`, `const { "timeout": timeout } = AbortSignal`) and `globalThis.AbortSignal.timeout(10)`. Updated `staticPatternKey`/`staticPropertyName` and added recursive `isGlobalObject`/`isGlobalAbortSignal` helpers with shadowed controls.
  3. Important: `socketTimeoutFailures` only counted dot-property `.setTimeout()` and missed bracket-form `sock["setTimeout"](100)`. Extended walker to count static string/no-substitution-template element-access calls too.
  4. Minor: Updated Task 2 acceptance and 2.1 in `tasks.md` to reflect the post-BI-055 configuration (no `legacy` list).
- **Pre-review impact check (Round 3):** Verified `clock-eslint.test.mjs`, `clock-timer-legacy.test.cjs`, `clock-rule-checks.test.cjs`, `timer-legacy-shrinks.cjs`, `lint:readability`, `lint:tooling`, `lint:markdown`, and `format:check` on the updated tree.

### 2026-12-16 — PR-A Review Round 3 (Codex `gpt-6.2-sol`, reviewed `875ad17fe`)

- **Findings (0 Critical, 3 Important, 1 Minor, 0 Nitpick):**
  1. Important: `timerDisableFailures` missed comments attached to punctuation (`{`, `(`) via TS AST ranges. Unified `timerDisableFailures` and `socketTimeoutFailures` onto `typescript-eslint`'s `parser.parseForESLint` (`ast.comments` and `scopeManager`) — the exact parser ESLint runs — and added `{`/`(` directive regressions.
  2. Important: `clock/no-direct-timers` missed TS wrappers (`(AbortSignal!).timeout(10)`) and nested destructuring (`const { AbortSignal: { timeout } } = globalThis`). Extracted shared `tooling/clock/ast-helpers.cjs` (`unwrapExpression`, `classifyReceiver`) and recursive `walkObjectPattern`, with shadowed controls.
  3. Important: `socketTimeoutFailures` disagreed with ESLint on `globalThis.globalThis.setTimeout` and shadowed `globalThis['setTimeout']`. Switched `socketTimeoutFailures` to use the exact same `parseForESLint` scope manager and `classifyReceiver` from `ast-helpers.cjs`, with paired regressions.
  4. Minor: Replaced the duplicated scheduler in `intake-server/src/time/clock.test.ts` with `manualClock()` from `#test/support/clocks.ts` wrapped with a thin call recorder.
- **Pre-review impact check (Round 4):** Added `tooling/clock/ast-helpers.cjs` to `tooling/tests/formatting.test.mjs` fixture copies; verified `clock.test.ts`, `clocks.test.ts`, `clock-eslint.test.mjs`, `clock-timer-legacy.test.cjs`, `clock-rule-checks.test.cjs`, `formatting.test.mjs`, `timer-legacy-shrinks.cjs`, `lint:readability`, `lint:tooling`, `lint:tests`, `lint:markdown`, `typecheck:intake`, and `format:check`.

### 2026-12-16 — PR-A Review Round 4 (Codex `gpt-6.2-sol`, reviewed `6c82075fe`)

- **Findings (0 Critical, 4 Important, 2 Minor, 0 Nitpick):**
  1. Important: `ast-helpers.cjs` manual scope walk disagreed with `scopeManager` on module-level bindings, named function expressions, and default parameter initializers. Replaced manual scope walking with `buildReferenceMap(scopeManager)` using the parser's own `ref.resolved` in both ESLint and `socketTimeoutFailures`, with paired fixtures.
  2. Important: `clock/no-direct-timers` missed default-parameter destructuring (`AssignmentPattern`). Added `AssignmentPattern` visitor routing to `checkDestructuring`, with global and shadowed fixtures.
  3. Important: `timerDisableFailures` checked raw comment text for `clock/no-direct-timers`, missing Unicode-escaped inline `/* eslint { "clock/no-direct-\u0074imers": "off" } */`. Updated `timerDisableFailures` to forbid all inline `/* eslint ... */` block configuration comments in `intake-server/src`, with a Unicode-escape fixture.
  4. Important: `sleep` could resolve if an earlier abort listener advanced the clock past the deadline before `sleep`'s abort listener ran. Added a shared `finish()` path and `if (signal?.aborted)` check in the timer callback, with a regression.
  5. Minor: `every` dropped the interval if the callback threw. Moved rearming into `finally` when `!stopped`, with a regression.
  6. Minor: `timeoutSignal` returned `parent` directly when pre-aborted instead of `AbortSignal.any([parent])`. Updated to return `AbortSignal.any([parent])` (still scheduling zero timers), with a regression.
- **Pre-review impact check (Round 5):** Verified zero `/* eslint ... */` inline configs exist in `intake-server/src`; ran clock tests, clock tooling tests, `timer-legacy-shrinks.cjs`, `lint:readability`, `lint:tooling`, `lint:tests`, `lint:markdown`, `typecheck:intake`, and `format:check`.

### 2026-12-16 — PR-A Review Round 5 (Codex `gpt-6.2-sol`, reviewed `cfd856d36`)

- **Findings (0 Critical, 4 Important, 1 Minor, 0 Nitpick):**
  1. Important: `sleep` could hit a `ReferenceError` on `cancelTimer` if a synchronous test clock aborted the signal and invoked the callback before `clock.after()` returned. Declared `let cancelTimer` before `clock.after()` and invoked `cancel()` immediately when `settled` is already true on return (applied symmetrically to `timeoutSignal`), with a synchronous abort-and-fire regression.
  2. Important: `import { default as timers } from 'node:timers'` and `export { default as timers } from 'node:timers'` bypassed `clock/no-direct-timers`. Refused `default` named specifiers in both `ImportDeclaration` and `ExportNamedDeclaration`, with fixtures.
  3. Important: ambient `declare const setInterval` / `declare const globalThis` hid runtime timer calls from `clock/no-direct-timers` and `ast-helpers.cjs`. Added `hasRuntimeBinding(variable)` (ignoring ambient `declare` defs) and used it in both `ast-helpers.cjs` and `Program:exit`, with fixtures.
  4. Important: dynamic `import('node:timers/promises')` rejected explicit `setImmediate` selection (`const { setImmediate } = await import('node:timers/promises')`). Allowed statically identifiable `setImmediate`-only destructuring and member access while continuing to reject timer selections and unrestricted imports, with fixtures.
  5. Minor: Clarified `manualClock()` wording in `intake-server/TESTING.md` (`advance`, `stepNow`, `stepWall`).
- **Pre-review impact check (Round 6):** Verified `clock.test.ts`, `clocks.test.ts`, `clock-eslint.test.mjs`, `clock-timer-legacy.test.cjs`, `clock-rule-checks.test.cjs`, `timer-legacy-shrinks.cjs`, `eslint`, `lint:tooling`, `typecheck`, `lint:markdown`, and `format:check`.

### 2026-12-16 — PR-A Review Round 6 (Codex `gpt-6.2-sol`, reviewed `f7151675b`)

- **Findings (0 Critical, 3 Important, 0 Minor, 0 Nitpick):**
  1. Important: `timeoutSignal` created `AbortSignal.any([parent, controller.signal])` after `clock.after()`, so a synchronous fire-then-parent-abort clock produced the parent's reason instead of `TimeoutError`. Moved `AbortSignal.any` before `clock.after()` and checked `parent?.aborted` in the timer callback, with synchronous regressions for both orders.
  2. Important: dynamic `import('node:timers/promises')` rejected wrapped `setImmediate` (`(await import(...))!`) and `.then(({ setImmediate }) => ...)`. Added `climbTransparentParents` and `.then()` callback parameter checking while keeping timer/rest/unrestricted refusals, with fixtures.
  3. Important: `import { scheduler } from 'node:timers/promises'` (`scheduler.wait()`) bypassed `clock/no-direct-timers`. Added `'scheduler'` to `TIMER_MODULE_EXPORTS` for imports and re-exports, with fixtures.
- **Pre-review impact check (Round 7):** Verified clock tests, clock tooling tests, `timer-legacy-shrinks.cjs`, `eslint`, `lint:tooling`, `typecheck`, `lint:markdown`, and `format:check`.

### 2026-12-16 — PR-A Review Round 7 (Codex `gpt-6.2-sol`, reviewed `db24f4211`)

- **Findings (0 Critical, 3 Important, 1 Minor, 0 Nitpick):**
  1. Important: `every()` overwrote the successor's cancel handle when `clock.after()` fired the first tick inline. Added a per-arm `generation` counter so an older `after()` return cannot overwrite a newer active timer, with an inline-tick regression.
  2. Important: `sleep()` and `timeoutSignal()` left timers pending until a microtask when `after()` aborted the parent without firing, and `timeoutSignal.cancel()` could double-invoke the underlying cancel. Checked `signal?.aborted` / `parent?.aborted` synchronously after `clock.after()` returns and routed all cancellation through an idempotent `cancelOnce()`, with regressions for both helpers.
  3. Important: dynamic `.then()` exception allowed regular `function ({ setImmediate }) { arguments[0].scheduler.wait(1) }` and rejected wrapped arrows `(({ setImmediate }) => ...)!`. Unwrapped the callback with `unwrapExpression` and restricted it to `ArrowFunctionExpression` (no `arguments` binding), with both fixtures.
  4. Minor: Wrapped `intake-server/src/time/clock.test.ts` under one outer `describe('clock', ...)` suite per `intake-server/TESTING.md`.
- **Pre-review impact check (Round 8):** Verified clock tests, clock tooling tests, `timer-legacy-shrinks.cjs`, `eslint`, `lint:tooling`, `lint:tests`, `typecheck`, `lint:markdown`, and `format:check`.

### 2026-12-16 — PR-A Review Round 8 (Codex `gpt-6.2-sol`, reviewed `34835ca3c`)

- **Findings (0 Critical, 2 Important, 1 Minor, 0 Nitpick):**
  1. Important: `every()` could leave a successor timer pending if an inline first tick threw before `every()` returned `stop()`. Wrapped initial `schedule(period)` in `try/catch` calling `stop()` before rethrowing, with a regression.
  2. Important: `ImportExpression` did not unwrap TS wrappers on `node.source` (`import('node:timers/promises' as const)`), and `unwrapExpression` omitted `TSInstantiationExpression` for `.then()` callbacks. Added `unwrapExpression(node.source)` and `TSInstantiationExpression` support in `ast-helpers.cjs` / `clock.mjs`, with both fixtures.
  3. Minor: Updated `design.md` D3 to reflect the shipped 60 `legacyTimers` files (retaining the 58 pre-rebase count as historical context) and that BI-055 PR-F already removed `legacy`.
- **Pre-review impact check (Round 9):** Verified clock tests, clock tooling tests, `timer-legacy-shrinks.cjs`, `eslint`, `lint:tooling`, `typecheck`, `lint:markdown`, and `format:check`.

### 2026-12-16 — PR-A Review Round 9 (Codex `gpt-6.2-sol`, reviewed `228f428ab`)

- **Findings (0 Critical, 1 Important, 0 Minor, 0 Nitpick):**
  1. Important: `ImportExpression`, `staticPropertyName`, and `staticPatternKey` only recognized inline literals, missing statically known `const` string bindings (`const mod = 'node:timers/promises'; await import(mod)` and `const key = 'setInterval'; globalThis[key](...)`). Added `resolveStaticString(refMap, node)` in `tooling/clock/ast-helpers.cjs` and reused it across `clock.mjs` and `timer-legacy-shrinks.cjs`, with paired regressions preserving shadowed bindings and `setImmediate`.
- **Pre-review impact check (Round 10):** Verified clock tooling tests, `timer-legacy-shrinks.cjs`, `lint:tooling`, `lint:markdown`, and `format:check`.

### 2026-12-16 — PR-A Review Round 10 (Codex `gpt-6.2-sol`, reviewed `4340295df`)

- **Findings (0 Critical, 3 Important, 0 Minor, 0 Nitpick):**
  1. Important: `resolveStaticString` kept `variable` in `visited` after returning, misclassifying reused `const` parts (`suffix + 'setTimeout' + suffix`) as cycles. Cleared `visited` in `finally`, with ESLint and socket-audit regressions.
  2. Important: `resolveStaticString` resolved destructured declarators (`const { length: index } = 'setTimeout'`) to the whole initializer, falsely counting `handlers[index]()` as a socket timeout. Required `def.node.id === def.name`, with numeric-index control fixtures in both suites.
  3. Important: `createRequire(import.meta.url)('node:timers')` bypassed `clock/no-direct-timers`. Tracked `createRequire` imports/loaders from `node:module`/`module` and applied the shared `isSetImmediateOnlyAccess` check to loader calls, with `setImmediate` and local-loader controls.
- **Pre-review impact check (Round 11):** Verified clock tooling tests, `timer-legacy-shrinks.cjs`, `lint:tooling`, `lint:markdown`, and `format:check`.

### 2026-12-16 — PR-A Review Round 11 (Codex `gpt-6.2-sol`, reviewed `31b231201`)

- **Findings (0 Critical, 3 Important, 0 Minor, 0 Nitpick):**
  1. Important: destructured `const { createRequire } = Module` and `getBuiltinModule('node:timers/promises')` bypassed `clock/no-direct-timers`. Added provenance tracking for destructured `createRequire` and `process.getBuiltinModule` / `node:process` `getBuiltinModule` with `setImmediate` controls.
  2. Important: cyclic `const load = load; load('node:timers')` caused stack overflow in `isRequireLoader`/`isCreateRequireFn`. Added `visited` cycle guards to all provenance helpers with self-cycle and mutual-cycle fixtures.
  3. Important: `import * as timers from 'node:timers'` used exclusively for `timers.setImmediate(...)` was rejected. Allowed `ImportNamespaceSpecifier` when every runtime value reference selects `setImmediate`, with passing and failing controls.
- **Pre-review impact check:** Verified clock tooling tests, `timer-legacy-shrinks.cjs`, `lint:tooling`, `lint:markdown`, and `format:check`.

## PR-B implementation notes

### Departures and additional fixes found during implementation

- **Additional test files requiring `useSystemClock()` or monotonic deadline migration:** Converting `db/database.ts`, `inventory/transport.ts`, `review/match-gate.service.ts`, and `processing/match/search.service.ts` exposed additional tests that lacked a clock or passed wall-clock `Date.now() + ...` deadlines:
  - Installed `useSystemClock()` in `src/db/database.cancel-statement.test.ts` and `src/db/database.db-prewarm.test.ts`, and imported `time/install.ts` in the three synthetic transport fixtures in `tooling/tests/test-placement.test.mjs`.
  - Updated direct `runValidations`, `validationSearch`, and `journalledReader` calls in `src/review/match-gate.service.identity-work.integration.test.ts` (1 call) and `tests/processing/match-validation.integration.test.ts` (8 calls) from `Date.now()` to `clock.now()`.
- **Fixed `#926`:** Rewriting `src/live/projection-gate.service.test.ts` to use `manualClock()` removed the real elapsed-time upper-bound assertions and both `#926` tracking comments (`Fixes #926`).
- **Exported `parameterRows` in `src/review/match-gate.service.ts`:** Exported for direct unit testing of fractional and sub-1-ms monotonic remaining budgets alongside `journalledReader`.

### PR-B pre-review impact check & adversarial pass

- **Impact check:** Grepped all callers of `exitAfterDrainDeadline`, `runValidations`, `journalledReader`, `remoteCandidates`, `validationSearch`, `observePartTransfers`, and `parameterRows` across `intake-server/` and verified every caller agrees on monotonic `clock.now()` deadlines and cancel-function return types.
- **Adversarial pass:**
  1. Verified `inventory/transport.ts` `cancelOnBodyEnd` handles null-body responses, normal completion, stalled streaming bodies (default and `refuseEcho: true`), `TokenEchoError` propagation, and caller `body.cancel()`; verified premature cancellation in `request()` fails the loopback body-stall test (`TRANSPORT_MUTATION_EXIT=1`).
  2. Verified `journalledReader.list` caps `timeoutMs ?? LIST_MAX_TIMEOUT_MS` at `remainingMs` (preventing `> 5000 ms` `matchListPath` refusal when `timeoutMs` is omitted) and writes an unavailable budget receipt with zero transport calls when the clock advances during intent commit leaving `< 1 ms`.
  3. Verified `observePartTransfers` floors remaining monotonic budget before `inventoryBody` and cancels `response.body` when `< 1 ms` remains.
  4. Verified `db/database.ts` `restoreIdleExpiry` keeps a native `Timeout` handle under `realTimeTimers` (`timers: 1`) that `pg-pool` clears via `clearTimeout` on checkout, and verified reintroducing a direct `setTimeout` in a delisted file (`src/drain-deadline.ts`) fails `clock/no-direct-timers`.

### 2026-12-17 — PR-B Review Round 1 (Codex `gpt-6.2-sol`, reviewed `0b69b91f6`)

- **Findings (0 Critical, 2 Important, 1 Minor, 0 Nitpick):**
  1. Important: `inventory/transport.ts` `cancelOnBodyEnd` only cancelled the timeout inside `pull()`, leaving the timer armed if an upstream stream errored while the consumer was paused between reads. Observed `reader.closed` in `start()` to cancel the timer and propagate upstream errors immediately, with a `manualClock` regression for both default and `refuseEcho` paths.
  2. Important: `records/existing.ts` `readWithin` cancelled its timer after `await Promise.race([read, expired])` without `try/finally`, leaking a referenced timer on rejected reads. Moved `cancelTimer?.()` into `finally` and added `src/records/existing.test.ts` asserting zero pending timers on rejected reads.
  3. Minor: `header/connection-status.test.ts` only used `manual.advance()` and backward `stepWall()`, which would still pass if cache expiry reverted to wall time. Added a forward `stepWall(25_000)` across the 30 s boundary while monotonic elapsed time stays at 10 s, keeping the exact 29,999 ms / 30,000 ms and `-1` backward-step assertions.
- **Pre-review impact check (Round 2):** Checked all `Promise.race` timer sites in PR-B (`header/connection.ts`, `processing/match/search.service.ts`, `review/match-gate.service.ts`, `review/part-attachments.service.ts`, `review/prepare-selection.service.ts`, `records/existing.ts`) — every single one now cancels its timer inside `finally`. Verified `transport.test.ts`, `existing.test.ts`, `connection-status.test.ts`, `typecheck:intake`, `lint:readability`, `lint:tests`, and `format:check`.

### 2026-12-17 — PR-B Review Round 2 (Codex `gpt-6.2-sol`, reviewed `1bdc8ebd2`)

- **Findings (0 Critical, 1 Important, 1 Minor, 0 Nitpick):**
  1. Important: `inventory/transport.ts` `cancelOnBodyEnd` wrapped `withoutEcho`'s `TransformStream` output, so under multi-chunk backpressure an upstream error left the output's `reader.closed` pending and the timer armed. Extracted shared `tokenEchoScanner` and made `cancelOnBodyEnd` read directly from the original `response.body.getReader()` while scanning chunks inline when `refuseEcho` is enabled; extended `transport.test.ts` to enqueue 4 chunks for backpressure on both default and `refuseEcho` paths.
  2. Minor: `src/records/existing.test.ts` cast an incomplete object to `BatchRecordDto`. Replaced with a contract-checked mapped Part from `batchRecords(captureSnapshot(...))`.
- **Pre-review impact check (Round 3):** Verified `withoutEcho` retains its exported signature and behavior, and ran `transport.test.ts`, `existing.test.ts`, `typecheck:intake`, `lint:readability`, and `lint:tests`.

## PR-C implementation notes

### Departures from the plan

- **BI-063 folder move:** `figure-render-consumer.ts` now lives at `intake-server/src/media/figure-renders/figure-render-consumer.ts` (already reflected in `intake-server/clock-rule.json`).
- **Missing test clock install:** `intake-server/src/research/research-source.test.ts` had no clock installed; added `useSystemClock()` because `sourceFetcher` now schedules `timeoutSignal` via `clock.after`.
- **Early-wake timer cleanup in `figure-render-consumer.ts`:** When `woken` resolves before `pollMs` elapses, a local `AbortController` now aborts the `sleep(pollMs)` signal in `finally` so no dangling timer stays registered on `manualClock` or Node's timer queue.

### PR-C pre-review impact check & adversarial pass

- **Impact check:**
  - Verified all 13 converted files leave `legacyTimers` in `intake-server/clock-rule.json` (47 remaining) and `src/media/decoder-dispatcher.ts`'s 1 server `.setTimeout` stays accounted for in `socketTimeouts`.
  - Verified `src/media/blobs/blob-store.service.ts` GC age and `src/media/figure-renders/figure-renders.service.ts` retention cutoffs remain untouched on wall time.
  - Preserved `TODO(#508)` in `src/media/decoder-admission.ts` and integer-only guards (`!Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_RESEARCH_SESSION_MS`) in `src/research/adapter.ts` and `src/research/child-transport.ts`.
  - Searched all test files importing the 13 converted files for missing clock installs (`research-source.test.ts` fixed) and timer mocks (`decoder-admission.functional.test.ts` keeps `useSystemClock()` and passes).
- **Adversarial pass:**
  1. Checked `dispatcher-client.ts` `requestDecodeOnce`, `/reserve`, and `/activate` for leaked `timeoutSignal` timers on success, 503 busy, non-200 refusal, body-size limit, and stalled-response timeout: all three wrap their full response-body completion in `try/finally` calling `cancel()`, verified with `time.nextAt() === undefined` and a stalled-response timeout test in `dispatcher-client.test.ts` (49 ms total).
  2. Checked `dispatcher-client.ts` `requestDecode` against forward and backward wall-clock jumps (`stepWall(+60_000)` and `stepWall(-60_000)`) in `dispatcher-client.test.ts`.
  3. Checked `drain.ts` and `figure-render-consumer.ts` initial `nextSweep`: used `let nextSweep: number | undefined` so the first iteration always runs the sweep even if a test clock starts at `0` or a negative reading, then schedules `clock.now() + interval`.
  4. Checked `research/child-transport.ts` timer cancellation order: `cancelLifetime` is declared before `child.once('close')` and `reap()`, cleared on both `close` and `reap()`, and `reap()` cancels both `cancelEscalation` and `cancelDeadline` in `finally`.
  5. Checked `research/broker.ts` and `research/source-fetch.ts`: `timeoutSignal.cancel()` runs in `finally` covering early validation refusals as well as normal completion and errors.
  6. Ran mutation check by reintroducing `setTimeout` in `src/media/dispatcher-client.ts`: `pnpm lint:readability` failed with `clock/no-direct-timers`, then restored exact bytes from backup (verified SHA-256).

### 2026-12-17 — PR-C Review Round 1 (Codex `gpt-6.2-sol`, reviewed `ee244af1a`)

- **Findings (0 Critical, 1 Important, 1 Minor, 0 Nitpick; zero production-code regressions):**
  1. Important (`dispatcher-client.test.ts:198`): the stalled-body test resolved its barrier immediately after `res.write('partial')` without proving the client had received headers and entered the body loop, so cancelling `timeoutSignal` on header receipt could still pass. Fixed by writing a 1 MiB chunk (exceeding the Unix socket send buffer) and waiting for `drain` before asserting `time.nextAt() === timeoutAt` and advancing `manualClock`; proved via temporary premature-cancellation mutation in `requestDecodeOnce`'s response callback (`AssertionError: undefined !== 40000`), then restored exact bytes (verified SHA-256).
  2. Minor (`dispatcher-client.test.ts:62`): test fixtures used `'decoder'` instead of a pinned `sha256:...` image and skipped `/reserve` -> `/activate` token validation. Switched `singleSlotDispatcher` to the real `createDecoderDispatcher(image, 1, ...)` and aligned the remaining fixtures with `decoder-dispatcher.ts:83-164` using a valid `sha256:` digest and token/state checks (citing `decoder-dispatcher.ts`).
- **Pre-review impact check (Round 2):** Checked `dispatcher-client.test.ts` (4/4 in 40 ms), premature-cancellation mutation, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm lint:markdown`, and `pnpm format:check`.

### 2026-12-17 — PR-C Review Round 2 (Codex `gpt-6.2-sol`, reviewed `e615c72a1`)

- **Findings (0 Critical, 1 Important, 1 Minor, 0 Nitpick; zero production-code regressions):**
  1. Important (`dispatcher-client.test.ts:104`, `:246`): `finally`-based teardown would be skipped on a Vitest timeout if a regression stranded `pending` or `bodyConsumed.promise`, and a wall-clock rollback regression would hang waiting for the second retry instead of failing promptly. Fixed by registering all server/tempdir/offer teardowns with `onTestFinished` immediately on acquisition, adding `waitForRejectionWithoutRetry` to fail immediately on an unexpected retry timer, and racing `waitForRetryAt` and `bodyConsumed.promise` against early `pending` settlement.
  2. Minor (`dispatcher-client.test.ts:190`): stalled-body fixture held `leaseState` globally instead of per `req.socket`. Changed to a `Map<Socket, { token; state }>` cleared on socket `close`, matching `decoder-dispatcher.ts:51,93,121-126`.
- **Pre-review impact check (Round 3):** Checked `dispatcher-client.test.ts`, `pnpm typecheck:intake`, `pnpm lint:tests`, `pnpm lint:markdown`, and pre-commit hooks.

### 2026-12-17 — PR-C Review Round 3 (Codex `gpt-6.2-sol`, reviewed `30b8e066b`)

- **Findings (0 Critical, 1 Important, 1 Minor, 0 Nitpick; zero production-code regressions):**
  1. Important (`dispatcher-client.test.ts:209`, `:215`, `:221`): `waitForSlotTaken()` did not observe its corresponding request promise, so an early rejection could go unhandled while the barrier waited, and after `time.advance(500)` an unexpected retry would stall. Fixed `waitForSlotTaken(pending, time?, unexpectedRetryAt?)` to observe `pending` immediately, fail on early resolution/rejection, and fail if an unexpected retry timer is scheduled.
  2. Minor (`dispatcher-client.test.ts:275`): stalled-body fixture left `lease.state` as `'active'` on `/decode` instead of transitioning to `'running'` like `decoder-dispatcher.ts:151,161`. Updated `lease.state` to `'running'` before writing the partial response.
- **Pre-review impact check (Round 4):** Audited every `await` in `dispatcher-client.test.ts` to verify all request promises are observed alongside their barriers; ran `dispatcher-client.test.ts`, `pnpm typecheck:intake`, `pnpm lint:tests`, and pre-commit hooks.

### 2026-12-17 — PR-C Review Round 4 (Codex `gpt-6.2-sol`, reviewed `5cd462948`)

- **Findings (0 Critical, 1 Important, 0 Minor, 1 Nitpick; zero production-code regressions):**
  1. Important (`dispatcher-client.test.ts:260`): the one-shot `render 2` (`busyWaitMs = 0`) rejection used bare `assert.rejects(...)` while `manualClock` was paused, so a `<` -> `<=` regression scheduling a retry would stall until Vitest's 60 s timeout. Switched to `waitForRejectionWithoutRetry(time, time.clock.now() + 500, busyRender)` asserting `DecoderDispatcherBusyError`.
  2. Nitpick (`dispatcher-client.test.ts:10`): switched sibling imports to relative `./decoder-dispatcher.ts` and `./dispatcher-client.ts` per `CODE_GUIDELINES.md`.
- **Pre-review impact check (Round 5):** Verified zero bare `assert.rejects` remain on paused-clock `requestDecode` calls in `dispatcher-client.test.ts`; ran `dispatcher-client.test.ts`, `pnpm typecheck:intake`, `pnpm lint:tests`, and pre-commit hooks.

### 2026-12-17 — PR-C Review Round 5 (Codex `gpt-6.2-sol`, reviewed `5de85f6f3`)

- **Findings (0 Critical, 1 Important, 1 Minor, 0 Nitpick; zero production-code regressions):**
  1. Important (`dispatcher-client.test.ts:145`): the successful-retry test awaited `pending` directly after advancing to the third attempt, which could hang if a regression scheduled another retry while `manualClock` was paused. Unified every paused-clock settlement across all four tests through a single `settleWithoutRetry(time, pending)` helper (and unified `waitForSlotTaken(pending, time)` to fail on any unexpected non-unref timer) so the paused-clock hang class cannot recur anywhere in the file.
  2. Minor (`dispatcher-client.test.ts:318`): stalled-body fixture used chunked framing instead of `content-length` like `decoder-dispatcher.ts:32`. Updated both `dispatcher()` and the stalled-body fixture to send explicit `content-length` headers (withholding the final byte in the stalled-body test).
- **Pre-review impact check (Round 6):** Verified every single `requestDecode` / `offer.run` await in `dispatcher-client.test.ts` routes through `settleWithoutRetry`, `waitForRetryAt`, or `waitForSlotTaken`; ran `dispatcher-client.test.ts`, `pnpm typecheck:intake`, `pnpm lint:tests`, and pre-commit hooks.

### 2026-12-17 — PR-C Review Round 6 (Codex `gpt-6.2-sol`, reviewed `31987e1fc`)

- **Findings (0 Critical, 0 production-code findings; 2 test-only items on `dispatcher-client.test.ts`):**
  1. Added `withWatchdog` real-time timeout around `reserveDispatcher` and the stalled-body drain barrier so paused-clock I/O stalls fail promptly instead of waiting 60 s.
  2. Verified `/reserve` and `/activate` carry zero-length bodies in the stalled-body mock server.
- **Merged `origin/main` (`ea88474fc`, including PR-B `#981` and `#987`)** and verified `dispatcher-client.test.ts`, `timer-legacy-shrinks.cjs`, `typecheck:intake`, and `lint:tests`.

## PR-D implementation notes

### Departures from the plan

- **17 `legacyTimers` files delisted (15 planned + 2 BI-063 split files):** `src/agents/credentials/credential-cleanup.service.ts` and `src/agents/credentials/credential-receipt.service.ts` (split out during BI-063) were converted alongside the 15 planned files. `src/agents/credentials/credential-routes.ts` remains tracked in `socketTimeouts` (`calls: 2`).
- **Partial fix for `#931` (`Related: #931`, not `Fixes #931`):** Updated `src/agents/credential-command-channel.test.ts`'s wall-rollback replay-fence test to use `dispatch_key: null` and removed its tracking comment; `src/agents/raw-output/raw-output.test.ts:1162` still carries the other half of `#931`.
- **`notifyBefore` signature:** Updated to `(pool, channel, payload, localDeadline, expiresAt?, proceed?)` and updated all 4 callers (`provider-status-channel.ts`, `credential-command-channel.ts` ×2, `credential-cleanup.service.ts`).

### PR-D pre-review impact check & adversarial pass

- **Impact check:** Grepped all `notifyBefore` callers across `intake-server/` (4 sites, all updated to monotonic `localDeadline` with optional wall `expiresAt`), verified `credential-routes.ts` stays in `socketTimeouts`, verified `raw-output/raw-output.ts` keeps `setImmediate` and its 2 `realTime` slicer reads, verified `tools/handlers.service.ts` keeps `status()`'s PostgreSQL outbox rate-limit comparison on `clock.epochMs()`, and verified `session-runner.service.ts` leaves the cross-file `RawOutputSink` cutoff untouched for PR-E.
- **Adversarial pass:**
  1. Verified `rawOutputConnectionAvailable` `stepNow()` late-reply guard by temporarily removing `clock.now() < until`: `storage.service.startup-check.test.ts` failed (`true !== false`) and passed in 5 ms after restore.
  2. Verified `notifyBefore` pre-send monotonic guard under `stepNow()` + compensating backward `stepWall()` by temporarily removing `withinLocal`: `provider-status-channel.test.ts` failed (`true !== false`) and passed after restore.
  3. Verified `nondecreasingClock` rollback replay-fence by temporarily replacing it with raw `clock.epochMs()`: `credential-command-channel.test.ts` failed on both the `dispatch_key: null` replay-fence test (`3 !== 2`) and the post-rollback `REPLY_MARGIN_MS` test (`2 !== 1`), and passed after restore.
  4. Verified `armDeadline` rounds up with `Math.ceil` and rearms on early-firing clocks, `serveProviderStatusRequests` coalescer bounds each waiter by its own `workDeadline` without cancelling shared reads or leaking unhandled rejections, and post-send `pg_notify` expiry governs connection cleanup only (never returning `false`/`not_sent`).
  5. Verified `model-catalog/worker.service.ts` `lastPoll` cadence ignores both forward and backward `stepWall()` jumps in `model-catalog.functional.test.ts`.

### 2026-12-17 — PR-D Review Round 1 (Codex `gpt-6.2-sol`, reviewed `5bd54cb2e`)

- **Findings (0 Critical, 2 Important, 1 Minor, 0 Nitpick):**
  1. Important (`provider-status-channel.ts:419`): `within(sending)` raced `pg_notify` against `ended` (which also resolved on a timely reply), dropping a reply delivered before `ReadyForQuery`. Separated `stopped` (deadline or lost connection) from `answered`, preserved `received` on `within(sending)` failure or error, and added a two-case regression (timely settle and stalled send after timely reply).
  2. Important (`provider-status-channel.ts:438`): `settlesWithin` computed a relative deadline after issuing `UNLISTEN` and did not recheck monotonic time on settlement. Changed `settlesWithin` to take an absolute `cleanupDeadline = Math.min(localDeadline, now + CLEANUP_MS)` computed before issuing `UNLISTEN` and recheck `clock.now() < deadline` before returning `true`, with a `stepNow()` regression asserting the timely reply is preserved and `release(true)`.
  3. Minor (`provider-status-channel.test.ts:348`): recorded requested `after(ms, ...)` delays in the early-fire test and asserted `[101, 1]` for `Math.ceil` rounding on initial arm and rearm.
- **Pre-review impact check (Round 2):** Checked all callers of `settlesWithin` (local to `provider-status-channel.ts`) and `within` (local to `exchange`), verified `credential-command-channel.ts` already keeps `received` independent of `notifyBefore`, and ran `provider-status-channel.test.ts`, `credential-command-channel.test.ts`, `typecheck:intake`, `lint:readability`, `lint:tests`, and `format:check`.

### 2026-12-17 — PR-D Review Round 2 (Codex `gpt-6.2-sol`, reviewed `e1d311691`)

- **Findings (0 Critical, 1 Important, 0 Minor, 0 Nitpick):**
  1. Important (`provider-status-channel.ts:510`): `notifyBefore` marked `healthy &&= sent === true` without rechecking `clock.now() < localDeadline`, so a `pg_notify` settling after `stepNow()` crossed `localDeadline` (before the timer fired) returned the connection to the pool instead of discarding it. Fixed to `healthy &&= sent === true && clock.now() < localDeadline` and extended the deferred-`pg_notify` test in `credential-command-channel.test.ts` to assert `release(true)` on late acknowledgement alongside a timely-acknowledgement `release(undefined)` control.
- **Pre-review impact check (Round 3):** Audited every `Promise.race` against a monotonic deadline in `provider-status-channel.ts` (`settlesWithin`, `exchange` checkout/`LISTEN`/`pg_notify`, `notifyBefore` checkout/`pg_notify`, `serveProviderStatusRequests` `answer`) and `credential-command-channel.ts` (`send` readiness/reply/`receive`) to confirm every post-settle path enforces the same `clock.now() < deadline` invariant; ran `provider-status-channel.test.ts` (19/19) and `credential-command-channel.test.ts` (14/14).

### 2026-12-17 — PR-D Review Round 3 (Codex `gpt-6.2-sol`, reviewed `c522d05b8`)

- **Findings (0 Critical, 1 Important, 1 Minor, 0 Nitpick):**
  1. Important (`provider-status-channel.ts:415`): `exchange()` checked `clock.now() >= localDeadline` before `sign(binding, 'request', request)` instead of immediately before `client.query('SELECT pg_notify(...)')`. Moved `sign(...)` before the monotonic check so no synchronous work sits between the pre-send guard and `client.query()`.
  2. Minor (`credential-command-channel.test.ts:476,517`): fractional-budget and wall-rollback tests stubbed Codex `status` responses with Claude-only `outcome: 'stale'`. Switched both to valid Codex bridge `outcome: 'service_unavailable'`.
- **Convergence note:** Rounds 1–3 each found one micro-deadline-ordering case in `provider-status-channel.ts` (0 findings in the other 16 files); all 3 are fixed and escalated to Mitch per the non-convergence rule.

## PR-F implementation notes

### Departures from the plan

- **PR-F lands before PR-E.** Mitch asked on 2026-12-17 for the functional speedups to start before the other PRs. Task 7 lists Task 6 as a prerequisite, so PR-F ships what works on the PR-D timers alone: the `fake-vm-guest.ts` barriers, `fast-clock-preload.ts`, the `stale-slots` witness and cutoff synchronisation, and `fastClock` on the in-process cases.
- **The combined target (under 1 minute) moves to PR-E.** Three cases still wait on `agents/shared-vm/coordinator.ts` budgets that use native `AbortSignal.timeout` and `delay`, which a fast clock cannot shorten: the busy-connection relay case (45 s connection wait), and the two `stale-slots` reap cases (`STARTED_TEARDOWN_MS` 30 s, `JOURNAL_PROBE_MS` 45 s). Locally the files went from 288.8 s and 280.5 s (CI baseline) to 71 s and 201 s at the final 3× speed (61 s and 175 s at the first 10× draft). PR-E converts those timers; it reruns both files and records the before/after timings in its PR body.
- **Mixed clocks until PR-E.** Until PR-E, a `stale-slots` worker started with the preload scales the PR-D timers (`session-worker-main.ts`, `held-capacity.service.ts`, `driving-turns.ts`) and not the `shared-vm` ones. Every case passes with that mix; PR-E's conversion makes both sides scale together.

### PR-F adversarial pass

- **Driving-slot skip mutation (7.3):** Made `attemptStillDriving` in `held-capacity.service.ts` always return `false`. `a running worker does not ask a turn it is still driving for a removal receipt` failed with both the witness and the driving command probed, and `a dropped removal probe is asked again` failed with `agent_worker_interrupted`. The file was restored from a copy made beforehand (SHA-1 `8b60c0a7` unchanged) and all 8 cases passed.
- **Preload match:** A preload whose URL stopped matching would leave the real clock installed and only slow the tests down. The evidence that it matches is the late-proof case: it asserts that the probe closed at the 30 s bound in the worker's scaled time, which only a matching preload can meet. A double install is impossible by design: the replaced module is the only install, and a second one throws `clock_already_installed`.
- **Barrier teardown:** A test that fails before releasing a barrier does not hang the guest. `waitBarrier` ends when the guest's socket closes at teardown, and the guest then skips its `end` record and `done` frame.
- **Witness slot:** The seeded witness is a running session's slot held by an attempt that no worker drives. A worker restart after a crash leaves this state. The witness command is the driving command with a new `attemptId` and credential `run_id`, so the two probes can be told apart.

### PR-F verification

- **Five consecutive runs, final 3× code (`c851acc16`):** `pnpm db:intake test:files src/agents/concurrent-relay-turns.functional.test.ts src/agents/stale-slots.functional.test.ts` passed five times in a row (65 of 65 cases, no timeout), 198–201 s per run with the two files side by side.
- **Five consecutive runs, first 10× draft (`0492f262d`):** 65 of 65, 178–220 s per run. Later rounds' runs are listed under each round.
- **Single-file timings (local):** at the first 10× draft, `concurrent-relay-turns` took 61 s (CI baseline 288.8 s) and `stale-slots` 175 s (CI baseline 280.5 s). At the final 3× they take 71 s and 201 s (round 5). The CI `test-speed-intake-process` comparison is in the PR body.

### 2026-12-17 — PR-F Review Round 1 (Codex `gpt-6.2-sol`, reviewed `0492f262d`)

- **Important — the late-proof case passed with the cutoff disabled.** It waited for the probe socket to close, which teardown does anyway. Confirmed: with `endProofWaits()` a no-op the case still passed. Fix: the case now runs its worker at 5× and times the probe's close against the worker's clock. The close must land at the 30 s bound and well before the probe's own 45 s budget and teardown (29 s ≤ close < 37.5 s; widened in round 2). The same mutation now fails it: the probe closed after 82 s of worker time.
- **Important — the start-together case read the guest's records, which a slow guest boot can delay.** Fix: the case counts turns entering the coordinator's driver, before its startup gate, and captures the coordinator's own `vm_guest_go` and `vm_turn_admitted` timing records. It waits until both turns have reached the driver. It then asserts one `vm_guest_go` while the first is held at admission, and that the second `vm_guest_go` follows the first `vm_turn_admitted`. A first attempt that waited for two `vm_turn_acquiring` records failed every run: that record is written after the gate. Mutation: a `StartupGate.enter` that never holds fails it on the `vm_guest_go` count.
- **Important — the overlap assertions compared millisecond timestamps strictly.** A healthy run could log the second `start` and the first `end` in the same millisecond. Fix: both overlap cases now prove overlap from the barrier. While the hold is still in place, both turns have logged `start` and neither has logged `end`. The two strict timestamp comparisons are gone.
- **Minor — the witness command copies the driving turn's lineage and manifest.** It does not affect the driving-slot check: the probes are told apart by attempt, and the coordinator sends the stored command unchanged. Filed as [#993](https://github.com/MitchReyno/InvenTree-Importer/issues/993) (Testing, Low, XS), with a to-do marker for #993 at the site.
- **Pre-review impact check:** the fixes change only the two test files. Readers: no other file imports them. Siblings, found by searching both files for `.end!`, `.start!`, `admitted!`, `launched[` and `socket.destroyed`:
  - The remaining `>=` comparisons at the start-together case's end are non-strict. The two starts there are at least 500 ms apart, so ties cannot reorder them.
  - `a running worker keeps a slot when the guest has no removal receipt` waits for `asked.socket.destroyed`. It is unchanged from main and needs no fix: no receipt is ever sent, so the slot is kept whatever closes the socket.
  - `captureLogs` swaps the process log stream for one case only and is restored at the case's end.
  - The driver wrapper only counts and delegates. The other relay cases use it unchanged.
- **Verification after the fixes:** three consecutive runs of both files passed, 39 of 39 cases, 164–172 s per run.

### 2026-12-17 — PR-F Review Round 2 (Codex `gpt-6.2-sol`, reviewed `cdcbffd26`)

The merge of `origin/main` (`eca18c7a2`) was reviewed with the fixes. Codex found no problem in the vitest `assert` conversion.

- **Important — the late-proof timing had only 1.5 s of real headroom at 5×.** The timer starts after the worker leaves its loop, and load adds to the measured time. Fix: the case runs at 2×, with the close required in 29 s ≤ t < 40 s of worker time. That leaves 5 s of real headroom over the bound, and teardown still lands outside the window. Mutation: a no-op `endProofWaits` closes the probe after 52 s of worker time and fails the case.
- **Important — a delayed second relay offer could hide a broken gate.** The `vm_guest_go` checks depend on when the relay opens its next offer. Fix: the case observes the gate itself. The coordinator writes `vm_turn_acquiring` as a turn passes the startup gate (`coordinator.ts`, `runTurn`), so with both turns in the driver and the first held before admission, exactly one `vm_turn_acquiring` must be recorded. At the end, a recorded first `vm_turn_admitted` must precede the second `vm_turn_acquiring` and the second `vm_guest_go`; a missing admission record fails explicitly. The gate's own hold bound (`startupHoldMs`, 120 s) cannot open the gate within the test's window. Mutation: a `StartupGate.enter` that never holds fails it on the `vm_turn_acquiring` count.
- **Minor — the late-proof case wrote a receipt after the socket had closed.** Removed, and the comment now says that the guest never answers before the bound.
- **Verification after the fixes:** three runs of both files passed, 39 of 39 cases, 172–175 s per run.
- **Not converging on one class:** rounds 1 and 2 both found test assertions that inferred an ordering from events that do not mark the boundary under test. The rule both fixes now follow: a case asserts on the event that marks the boundary (the coordinator's gate record; the worker's own scaled time from before its bound starts), never on a later or third-party event. Checked the other PR-F cases against the rule:
  - The overlap cases assert while the barrier holds the guests.
  - The driving-turn case waits for the witness release before counting probes, with both peers observed.
  - The busy-connection and VM-memory cases assert on the second turn's own result (`queued`) and its session row, which are written while the hold keeps the first turn running. They then release the hold and check that the second turn runs.
  - `an idle relay starts no guest` keeps its pre-existing 3 s wait. It is unchanged by PR-F.

### 2026-12-17 — PR-F Review Round 3 (Codex `gpt-6.2-sol`, reviewed `fbeca230b`)

Codex confirmed both round 2 fixes: the start-together case now observes the gate, and the witness case marks the right boundary.

- **Important (filed, non-blocking under the weak-test bar) — the late-proof window accepts a slipped cutoff.** A cutoff moved to 35 s would still pass the 29–40 s window. The cutoff is 30 s today, so this names no present defect. Filed with the next item as [#996](https://github.com/MitchReyno/InvenTree-Importer/issues/996) (Testing, Low, S), with `TODO(#996)` at the site.
- **Important (pre-existing, filed) — the no-receipt case reads the slot before the recheck's release could commit.** The check is unchanged from main, and the recheck does not treat a timed-out probe as confirmation. Filed in [#996](https://github.com/MitchReyno/InvenTree-Importer/issues/996), with `TODO(#996)` at the site.
- **Minor (fixed) — the fake guest could wait for a `close` event it had already seen.** It now makes one close promise for the whole run and awaits that at shutdown.
- **Loop decision:** this is the third round in a row to find assertions that do not mark their boundary. Under Mitch's bar for weak tests, such a finding blocks only when it names a defect the code has now, and neither does. Both are filed in one Testing issue with a checklist. One confirming round follows; then PR-F merges on green CI.

### 2026-12-17 — PR-F Review Round 4 (Codex `gpt-6.2-sol`, reviewed `7ca0f4766`)

Codex confirmed the round 3 fix: the fake guest makes its close promise before either barrier and awaits the same promise at shutdown.

- **Important (fixed) — the driving-turn case answered its shutdown probe at 10×.** The 30 s shutdown bound left the parent 3 real seconds to offer a lane, complete TLS, read the probe and reply, which a loaded CI runner could miss. The case now stops the worker and checks only a clean exit. The system-clock case `a stopping worker waits for its VM turn’s removal proof and releases the slot` covers the answer. Search for siblings: of the cases started with `FAST_CLOCK_SPEED`, only this one ran a probe exchange after `SIGTERM`. The dropped-probe, missed-reap and no-receipt cases send `SIGTERM` and assert only the exit code.
- **Nitpick (fixed) — the `LATE_PROOF_SPEED` comment described the wrong interval.** It now names the 5 s of real headroom above the 15 s that the bound takes at 2×.
- **Verification:** `stale-slots` passed twice, 8 of 8 each run.

### 2026-12-17 — PR-F Review Round 5 (Codex `gpt-6.2-sol`, reviewed `dc2420f0a`)

- **Important (fixed) — two more cases needed a guest exchange within a 10× budget.** The missed-reap and driving-turn rechecks answer a probe within the 45 s proof budget, which is 4.5 real seconds at 10×. This is the same class as round 4. Rule: a scaled deadline that a fixture exchange must beat keeps enough real time for that exchange. One fix for every case, made once per file: `FAST_CLOCK_SPEED` is now 3 in both files. Every 45 s budget then has 15 s of real time:

  - `stale-slots`: the removal proof (`held-capacity.service.ts`, `STARTUP_REAP_CHECK_MS`).
  - `concurrent-relay-turns`: the in-process connection wait, which the first turn's guest start must also beat. In PR-F that wait is still a native timer, so here the speed scales only the slot wait. The limit matters once PR-E converts the connection wait.

  The 15 s recheck interval still drops to 5 s. The driving-turn case keeps its round 4 change: it does not answer its shutdown probe.
- **Timings at 3×:** `concurrent-relay-turns` 71 s (CI baseline 288.8 s), `stale-slots` 201 s (CI baseline 280.5 s). The combined under-a-minute target stays with PR-E.

### 2026-12-17 — PR-F Review Round 6 (Codex `gpt-6.2-sol`, reviewed `c851acc16`)

- **No blocking finding.** Codex traced every fast-clock case: no scaled fixture exchange has under about 10 s of real time.
- **Minor (fixed) — the verification entries did not name the commit each ran on.** Each now names its SHA, and five consecutive runs were made on `c851acc16`: 65 of 65, 198–201 s per run.
- The loop stops here.

## PR-E implementation notes

### Departures from the plan

- **PR-E lands after PR-F.** Mitch asked for the speedups first, so PR-F ([#992](https://github.com/MitchReyno/InvenTree-Importer/pull/992)) merged first, and this branch merged `main` in `6142f2fa1`.
- **Combined timing misses the under-a-minute target.** With the coordinator's budgets on the clock, PR-F's files take 40 s (`concurrent-relay-turns`, 71 s before) and 137 s (`stale-slots`, 201 s before) locally: 177 s together against a 569 s baseline.
  - `stale-slots` is limited by the 3× cap that PR-F's round 5 kept for real-time exchange headroom, and by its system-clock shutdown case.
  - Filed as #1001 (Testing, Low), since speed issues do not block.
- **`AgentChild.close()` loses its load-time `delay` binding.** The reap loop now uses the clock's `sleep`, which schedules with the global `setTimeout`. A test that fakes `setTimeout` while closing a child would now stall the reap. No test does: `child.lifecycle` restores real timers before each `close()`, and the drain cases fake only the drain timer.
- **6.6 (real-VM smoke run):** see the PR body.

### PR-E pre-review impact check & adversarial pass

- **Readers and siblings.**
  - `RawOutputCutoff` is now required by every reader of the capture cutoff: the sink, the recorder, `sessionRawOutputRecorder`, `turnRecorder`, the trailer source and wait, `remainingMs` and `receivedCutoff`. The typecheck refuses a plain number.
  - The worker passes `workDeadline` to both bridge calls.
  - `LaneOffers.holdUntil` is read only by `next()`. It starts `undefined`, because a monotonic reading can be below the old `0` default.
  - In `coordinator.ts`, `lane-offers.ts`, `turns/*.ts`, `tool-client.ts` and `raw-output-trailer.ts`, the only wall-clock reads left are the status view's age (`bridgeStatus(…, clock.epochMs())`) and `checked_at`.
- **Timers, one by one:**
  - Each `clearTimeout` became the cancel returned by `clock.after` or `timeoutSignal`, with the same ref or unref. The unref'd ones are the drain wake, the trailer expiry, the startup hold bound, the token reader, the started-idle close, the release hold, the status cleanup and every `timeoutSignal`.
  - The login poll uses `every`, which handles a stop made inside its own tick: a cancel that abandons the login stops the poll there.
  - `timeoutSignal.cancel()` only clears the timer. Every path that cancels it has either already settled its read or has an already-aborted signal.
- **Coordinator outcomes (6.3):**
  - Credential commands return `service_unavailable` when they expire before the send starts. After delivery has been attempted, they return `timeout` or `lost`.
  - Every early return after a peer is taken puts the peer back and decrements its borrow count exactly once.
  - `beginObservation` only takes an order number, so skipping its callback leaves nothing behind.
  - `armDeadline` fires synchronously when already past. Each caller checks the deadline first or only aborts or resolves in its callback.
  - `sharedRead` bounds each caller by its own `endsAt` without cancelling the shared read. A later caller with a longer budget still receives the first caller's result. That predates this change.
- **Event order.** Ordering cases are covered by `coordinator.deadlines.functional.test.ts` with `stepNow()`: between the channel's calculation and bridge entry, during peer acquisition, during a deferred socket write, and after the send.
- **Mutations, each restored from a backup:**
  - `close()` deadline and force point moved back onto `epochMs`: `reap force-kill point and final deadline ignore forward and backward wall-clock jumps` fails.
  - `within_ms` changed from `Math.floor` to `Math.round` at both senders: the round-down test fails.

### PR-E verification (on `eca18c7a2`, before merging PR-F)

- `node intake-server/scripts/build-guest.cjs`: exit 0.

- Unit (`property`, `raw-output`, `codex-login`, `shared-vm-startup`): 4 files, 140 of 140.

- Database and process files: all pass in 55 s.

  | File                          | Cases |
  | ----------------------------- | ----- |
  | `child-differential`          | 7     |
  | `child.lifecycle`             | 37    |
  | `capture`                     | 35    |
  | `shared-vm-provider-status`   | 30    |
  | `shared-vm-raw-output`        | 31    |
  | `coordinator.deadlines`       | 4     |
  | `reads.service` (integration) | 17    |

- `main`'s `concurrent-relay-turns` (287 s) and `stale-slots` (277 s) pass on this code.

- `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm format:check`, and `pnpm test:tooling` (56 of 56) passed.

### 2026-12-17 — PR-E Review Round 1 (Codex `gpt-6.2-sol`, reviewed `ec6b3e23b`)

- **Important (fixed) — the new deadline test inferred two events from wall-clock sleeps.** `connectServicePeer` slept 25 ms to infer admission. On a loaded runner, the coordinator could start its manual-clock peer poll first, and the test then waited for a frame forever. It now waits, with `test-kit`'s `until` as a wall-clock watchdog, for the coordinator to store the peer's `Frames` in its peer map. The deferred-write case waits for its spy to take the write instead of sleeping 10 ms. The two remaining 25 ms waits come before asserting that no frame arrived, so they cannot hang. The file passed three times, 4 of 4 each.
- **Three findings left in code that predates PR-E.** Each was filed as a known issue (Bug, Low) with `TODO(#n)` at its sites. This PR changed only which clock these sites read, not the order of their checks.
  - **#998** (Effort S): the channel drops a request with under 1 ms of work budget and sends no reply, so the API reports `credential_outcome_unknown`.
  - **#999** (Effort M): the default observation, the version lookup and a refresh read are not bounded by the caller's deadline.
  - **#1000** (Effort S): turn acquisition takes a peer, and the guest's removal proof sends a record, after the deadline has passed.
- **Impact check:** the test change touches only its own file; `until` is `test-kit`'s existing helper. The TODOs are comments only. `pnpm test:known-issues` will check them against the live issues in CI.

### 2026-12-17 — PR-E Review Round 2 (Codex `gpt-6.2-sol`, reviewed `0caabd5f6`)

- **Important (fixed) — `claude-token-reader.functional.test.ts` installed no clock.** The reader now arms its timeout with `clock.after`, so every run of that file failed with `clock_not_installed`. The file now calls `useSystemClock()`.
  - Sibling search: every test file that installs no clock and imports a converted module directly. This file was the only match.
  - Wider check: every unit file that imports a converted module directly (17 files, 308 of 308), and 25 shared-VM, credential and child functional or integration files not run before. All pass, with one skip that was already there.
  - The processing and session integration files that reach these modules are left to CI's full tiers.
- **Minor (fixed) — the deadline test's Codex status request had `dispatch_key: null`.** It now carries a fixed key, as `pollCodexSignIn` sends one with every poll. The file passed, 4 of 4.

### 2026-12-17 — PR-E Review Round 3 (Codex `gpt-6.2-sol`, reviewed `8e66d4438`)

- **Important (fixed) — the drain-close test could hang.** It advanced the fake timer once and then awaited `child.close()`. The descendant can close its inherited pipes before it is reaped, and the reap loop then sleeps another 20 ms tick that nothing advanced. The test now advances a tick at a time, under the existing 3 s watchdog, until `close()` settles. `child.lifecycle` passed three times, 37 of 37 each. The other `advanceTimersByTime` sites switch back to real timers before `close()`, so they do not share the hang.
- **Minor (fixed) — the bridge and the channel each had their own `armDeadline`.** It now lives once in `time/clock.ts`, with `unref` a required argument. Every caller already passed it explicitly: true in the coordinator, false in both channels. `clock.test.ts` covers rounding up, rearming on an early fire, cancelling and an already-passed deadline. The guest bundle builds.
- **Minor (fixed) — the catalogue fixture answered with `raw: []`.** The guest always sends at least one page. The fixture now sends one valid models page and cites `answerRequest`.
- **Verification:** the clock, provider-status channel and credential channel unit files pass (54 of 54). So do `coordinator.deadlines`, `shared-vm-provider-status`, `shared-vm-credential-command`, `model-catalog`, `provider-status.service` and `credential-commands.service`.

### 2026-12-17 — PR-E Review Round 4 (Codex `gpt-6.2-sol`, reviewed `9ef3ef5ee`)

- **No blocking finding.** The round checked how production entry points, test helpers and spawned fixtures install the clock, and found no other gap.
- **Three minors, filed as Low known issues:**
  - **#1002** (Bug, Effort S): a credential command cancelled by shutdown before any guest write answers `timeout`, which reads as an unknown outcome. The order of these checks predates PR-E. `TODO(#1002)` marks the site.
  - **#1003** (Testing, Effort S): two of PR-E's tests would miss the defect they cover. The fractional reap test would pass with a floored deadline, and the exhausted-budget test covers only the status sender, not a late catalogue frame. Neither gap hides a present defect, so under the weak-test rule they do not block.
- **Task 6.6:** I asked Mitch on 2026-12-17 whether to run the real-VM smoke test through bench-agent-m1-local's turn keeper. There was no answer before merge, so it was not run. The PR body records this.

## PR-G implementation notes

### Departures from the plan

- **The timer audits kept a CI step.** `timer-legacy-shrinks.cjs` also ran the `realTimeTimers` and `socketTimeouts` audits in the lint workflow, which runs on comment-only changes that skip the tooling tests. Its `timerDisableFailures` and `socketTimeoutFailures` moved unchanged into `tooling/clock/timer-audits.cjs`, which the lint workflow now runs with no base commit. The test file is renamed `clock-timer-audits.test.cjs`, and its checked-in-tree test also asserts that `clock-rule.json` has no `legacyTimers` key.
- **The `legacyTimers` fixture stays in `clock-eslint.test.mjs`.** It now shows that a leftover `legacyTimers` key exempts nothing: every timer line in `agents/legacy-timer.ts` is refused. Putting the old ignore back into a backup copy of `clock.mjs` made the test fail. The file was restored from the backup.

### Task 8.2 whole-tree audit

Searched non-test files under `intake-server/src`, outside `src/time/clock.ts`, for `setTimeout`, `setInterval`, `AbortSignal.timeout`, `timers/promises`, `globalThis.setTimeout` and `globalThis.setInterval`. There were 14 matches:

- **`realTimeTimers`:** the `pg` pool idle timer in `src/db/database.ts` (`setTimeout` on line 155, and a type reference on line 146).
- **`socketTimeouts` (9 calls):** `keeper-retire.ts` 1, `coordinator.ts` 5, `credential-routes.ts` 2 (and a `typeof` guard on line 43, which is not a call) and `decoder-dispatcher.ts` 1 (`server.setTimeout`).
- **Not timers:** `provider-status-channel.ts:295` is a comment that names `AbortSignal.timeout`, and `raw-output.ts:3` imports `setImmediate` from `node:timers/promises`, which is not a deadline timer.

`node tooling/clock/timer-audits.cjs` and the checked-in-tree test agree.

### Task 8.3 open items

Each open item about merged behaviour has an open known issue: #993, #996, #998, #999, #1000, #1001, #1002 and #1003. #481 was closed by PR-E.

### 2026-12-17 — PR-G Review Round 1 (Codex `gpt-6.2-sol`, reviewed `7c9ec22c8`)

- **Blocking (fixed) — the plan still named the deleted test as current.** `design.md` (D3's PR-G line and the verification strategy) and Task 8's outcome, scope and 8.1 named `clock-timer-legacy.test.cjs`. They now name `clock-timer-audits.test.cjs` and `timer-audits.cjs`. Mentions that describe PR-A and earlier stay, because they describe what those PRs did.
- **Minor (fixed) — "CI runs it on every change" was too broad.** A Markdown-only change skips the TypeScript lint job. `intake-server/CODE_GUIDELINES.md` and the script's header now say that job runs it, comment-only source changes included.
- **Minor (fixed) — Task 8.2's command was not in the PR body.** The body now gives the command and its 14 lines.
- **Impact check:** search `git grep -n "timer-legacy\|clock-timer-legacy\|every change"` over non-archived files. The remaining matches are proposal, design and task text describing PR-A, and this file's history. Each describes an earlier PR, so no further fix applies.

### 2026-12-17 — PR-G Review Round 2 (Codex `gpt-6.2-sol`, reviewed `be3d5c2f0`)

- **Blocking (fixed) — `design.md` D2 still named the deleted test for the socket inventory.** This is the same kind of finding as round 1. The rule they share: a sentence that describes how a check works now names the surviving file, while history of an earlier PR keeps the old name, qualified as before PR-G. Every mention of `timer-legacy`, `clock-timer-legacy` and `legacyTimers` in `design.md` was checked against it. Lines 63 and 120 described the current state and now name `timer-audits.cjs` and `clock-timer-audits.test.cjs`. Lines 66–84 describe PR-A's steps and PR-G's removal, and lines 132–133 are already qualified "before PR-G". `proposal.md` and Tasks 2 and 8's history describe PR-A.
- **Minor (fixed) — the guidelines did not say which checks a comment-only change gets.** `intake-server/CODE_GUIDELINES.md` now says the tests run under `pnpm test:tooling`, and in its own sentence that the TypeScript lint job runs `timer-audits.cjs` directly.

### 2026-12-17 — PR-G Review Round 3 (Codex `gpt-6.2-sol`, reviewed `2045eb08b`)

- **Blocking (fixed) — `proposal.md` and the D2 row still read as current.** Rounds 1–3 each found plan text that described the removed list or script as current, so fixing one line at a time was not converging. To end it, `proposal.md` and D3 in `design.md` now open with a status note: the list and the shrink script carried the transition from PR-A to PR-E, PR-G removed them, and the rule and `timer-audits.cjs` are what remain. The D2 row names `agents/credentials/credential-routes.ts` and qualifies the `legacyTimers` reason as past.
- **Minor (fixed) — "a comment-only source change skips the tooling tests" was too broad.** `comment_changes.py` does not count an edit to an ESLint pragma as comment-only. The guidelines, the workflow comment and the script header now say "a change CI classifies as comment-only".
- **Loop decision:** these findings are about wording only. Under the doc-drift rule, the batch fix ships after CI passes with no further review round. The PR body names this commit as not re-reviewed.

## Final open items (PR-Z)

Every PR bundle merged: the plan (#942), PR-A (#943), PR-B (#981), PR-C (#980), PR-D (#990), PR-F (#992), PR-E (#997) and PR-G (#1004). PR-E fixed and closed #481. `pnpm openspec:overlap --change bi-062-monotonic-deadlines-and-clock-timers` reports no sync conflicts, and strict validation passes (`skip_specs: true`, so there are no deltas to sync).

Each open item about merged behaviour has an open known issue:

- \#993 (Low): the stale-slots witness command copies the driving turn's lineage and manifest.
- \#996 (Low): the stale-slots cutoff and no-receipt cases miss a slipped bound and a late release.
- \#998 (Low): a credential request with no work budget left gets no reply and reads as an unknown outcome.
- \#999 (Low): coordinator database waits can outlive a credential command's or status read's deadline.
- \#1000 (Low): VM turn acquisition and the guest's removal proof use a result found after their deadline.
- \#1001 (Low): stale-slots still takes about two minutes after the fast-clock speedup.
- \#1002 (Low): a credential command cancelled by shutdown before any guest write reads as an unknown outcome.
- \#1003 (Low): the fractional reap and exhausted-budget deadline tests miss a floored deadline and a late catalogue frame.

Not run: the real-VM smoke test of Task 6.6 (no answer before PR-E merged). #1006, a frontend test flake that PR-G's CI hit, predates this change and is outside it.
