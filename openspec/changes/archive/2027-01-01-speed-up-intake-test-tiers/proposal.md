# Change proposal

## Problem and intended outcome

The intake-server Integration and Functional CI jobs are the longest part of a pull request's checks. On `main` at `db12f668` ([run 50445672359](https://github.com/MitchReyno/InvenTree-Importer/actions/runs/50445672359)) each tier sums to about 40 minutes of file time: integration 2426 s over 1129 cases, functional 2364 s over 1195 cases. The slow tail dominates: cases of 5 s or more are 57% of integration time and 59% of functional time.

Much of that time does not buy the guarantee the tier exists for:

- Cases sit in the functional tier only because a helper starts an incidental process (`openssl`, a decoder, the apply child).
- Cases wait on real time where the test clock or a smaller limit would prove the same rule.
- Seeded tests run their full corpus on every pull request although the nightly Deep workflow runs ten times as much.
- Setup is repeated where one template or a bulk insert would do.

The outcome is shorter Integration and Functional jobs with the same claims proved. Each case moves to the lowest kind that can observe its claim, as [TESTING.md](../../../../TESTING.md#where-does-my-test-go) requires, and each seam production crosses keeps at least one test at its real boundary. Product behavior does not change.

## Change identity and linked items

- Canonical change name: `speed-up-intake-test-tiers`.
- Linked BI items: None. This is test-only work requested directly, with no index item. The test-tier taxonomy item it builds on is already Done.

## Current behavior and evidence

All figures are CI case times from the run above unless marked as local.

- **Tier concurrency.** Integration shards run four files at once and functional shards two (`intake-server/scripts/run-duration-shard.cjs:16`). The same file time costs about half as much wall time in integration.
- **Incidental processes force the functional tier.** The placement guard fails a functional file that starts no process, and a unit or integration file that starts one (`tooling/test-placement/intake-guard.mjs:205-250`).
  - `pairedCertificates()` runs `openssl` through `execFileSync` (`intake-server/tests/support/vm-pairing.ts:10`). 26 functional files reach it through `laneWorld`, `guestRoot`, `bridgeFixture` and `guestTurn`; apart from `openssl`, the VM support helpers start nothing, except that `guestTurn` can also start a native agent child (cases that use it are checked under task 3's process accounting).
  - `executeManualDispatch` starts the physical apply child through `superviseApply` → `startApply` (`intake-server/src/review/runner/runner.service.ts:183`). The integration support files apply in process with `executeRun` (`intake-server/tests/support/fourth-effects.ts`, `stage-effects.ts`).
  - The lot-groups helper starts the decoder child in one case per file so that "a functional file that starts none" does not fail the guard (`intake-server/tests/support/lot-groups.ts:283-284`).
- **Real waits.** Examples:
  - `credential-routes.integration` waits `delay(11_500)` past the hard-coded 10 s Fastify timeouts (`intake-server/src/api/server.ts:113-114`).
  - `supervisor-fence.service.integration` sleeps 6.5 s and 7 s to outlast the pool's fixed 5 s `statement_timeout` (`intake-server/src/db/database.ts:57`).
  - A `guestTurn` case waits out `AbortSignal.timeout(30_000)` (`intake-server/tests/support/guest-turn.ts:126`).
- **Seed counts.**
  - The continuation harnesses run 30 and 4 cases in CI (`test-kit/src/profile.ts`, `CI_COUNTS`); `.github/workflows/deep.yml:119-128` runs both at ten times that each night.
  - `apply.service.fourth-effects-sequence` (12 seeds), `vm-agent-drain-sequence` (8 seeds), `capture-stock-details` and `capture-catalogue-drafts` (300 steps) take their counts from environment defaults and are not in Deep.
- **Measured locally on `db12f668`, `operator-retirement.integration` (3 cases):**
  - Forming its batch template took 6.8–7.1 s; opening a clone 0.1 s; dropping the case's database 5–40 ms.
  - The session tool server's `close()` took 0.6–2.6 s per case.
  - Each `GET /batches/:id/processing` took 0.7–1.2 s, every time, for a one-lot batch; other routes took 3–220 ms.
  - The suspected `DROP DATABASE` five-second wait does not occur.
- **Unverified.** The second sweep's per-file candidates (listed in `tasks.md`) come from reading the code, not from running each case. Each delivering task confirms its own candidates before moving them.

## Scope and non-goals

In scope, all under `intake-server/` tests, its test support, `test-kit` profile counts and `.github/workflows/deep.yml`:

- Split and rename cases whose claim does not need their file's tier, so they run at the lowest kind that observes it.
- Build the stand-ins that make those moves possible:
  - a committed VM pairing certificate fixture;
  - an in-process apply for `executeManualDispatch`;
  - an in-process decoder for the stand-in dispatcher;
  - an in-process `SessionImageOperations` fake.
- Replace real waits with the test clock, awaited events or a smaller configurable limit. Where a limit is hard-coded in production code (`createServer`'s timeouts, the relay's `STATUS_START_MS`, `TurnTiming` defaults), make it configurable with today's value as the default.
- Move the four env-counted sequence tests and send-gate's event pairs onto the run profile and into Deep, then lower CI counts. A failed nightly Deep run is recorded on a `deep-nightly` tracking issue, because nothing records a nightly failure today.
- Shrink arranges: share batch templates, seed fillers in bulk, hard-code fixed generated inputs.
- Find the cause of the slow Processing read and tool-server close in tests, and fix it where the cause is in test support. A cause in production code is recorded as a known issue, or fixed in this change only when the fix is small and behavior-preserving.
- Add the owed unit tests for the pure functions the moves expose (`validationFindings`, `briefPages`, `openingBrief`, `projectBrief`, `stop-report.ts`).

Non-goals:

- No change to what any case asserts, except removing a duplicate that another test already proves, named in its PR.
- No removal of the last test at a real seam. Every apply child, decoder child, worker main, relay and SQL path that has a test at its boundary keeps one.
- No product behavior change, no migration, and no change to the placement rules or the guard.
- Not the frontend, contracts, media-decoder or end-to-end suites.
- No change to Deep's schedule or runner size.

Constraints:

- Placement and obligations checks (`pnpm test:obligations`, the placement guard) must keep passing.
- A move must not add a `tests/placement.json` allowance; intake rejects them.
- Local runs follow AGENTS.md: individual files only; the full PG and functional tiers run in CI.

## Reuse and dependency assessment

The work reuses the repository's own test machinery: the tiers and placement guard, `test-kit` run profiles, the test clock (`intake-server/src/time/clock.ts`, `tests/support/clocks.ts`), `executeRun` and the media-decoder package. The one place an external package could apply is generating X.509 certificates without `openssl`.

| Option and relevant version                                                                      | Goal fit and strengths                                          | Limitations, risks and total adoption cost                                                                                                                                                                                | Primary evidence and date checked                                                                                    | Unknowns / proof of fit                                                                                                         |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Committed test-only CA plus coordinator and guest key/cert under `intake-server/tests/fixtures/` | No process at all; no key generation per use; no new dependency | Private keys in the repository, test-only and never trusted outside tests; must outlive the certificate validity window; a test that needs an identity from another pairing uses the second committed pairing (design D2) | `tests/support/vm-pairing.ts` builds exactly these three certs, 2026-12-19. Approved by the maintainer on 2026-12-19 | Two impostor cases call `pairedCertificates` twice; they take the second pairing. Any other such caller is found while building |
| Pure-JS certificate generator (e.g. `@peculiar/x509` with WebCrypto)                             | No process; fresh CA per use                                    | New dependency and its upkeep; RSA key generation still costs time per use                                                                                                                                                | Not adopted; not checked further once the fixture was approved                                                       | Fit with the TLS options the bridge uses                                                                                        |
| Node built-ins only                                                                              | No dependency                                                   | `node:crypto` generates keys and parses certificates (`X509Certificate`) but cannot issue one                                                                                                                             | Node 24 `crypto` docs                                                                                                | —                                                                                                                               |
| Keep `openssl` and accept the functional tier                                                    | No work                                                         | Keeps \~190 s in the slower tier and a process per case                                                                                                                                                                   | —                                                                                                                    | —                                                                                                                               |

Recommended: the committed fixture. It removes the process and the key generation, adds no dependency, and was approved.

Everything else is custom test support built on existing code, because it wires this server's services; no package can own it.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: the change moves and speeds up tests without changing product behavior. Configurable limits keep today's values as defaults.

## Impact and dependencies

- Affected: `intake-server` test files and `tests/support/`, `intake-server/tests/fixtures/`, `test-kit/src/profile.ts`, `.github/workflows/deep.yml`, `intake-server/tests/shard-durations.json` (re-recorded), and `tooling/test-obligations/gaps.txt` and `register.json` where obligations move.
- Small production touches, behavior-preserving:
  - optional timeouts on `createServer`;
  - an optional in-process apply dependency on `executeManualDispatch`;
  - a test-only override of the relay's status-start wait;
  - a new media-decoder export for in-process decoding.
- Evidence: each PR compares the Intake Tests speed reports before and after, and states the moved cases and the seam test each one leaves in place.
- No database rows, stored shapes or external effects change.

## Open decisions and assumptions

- Resolved by the maintainer on 2026-12-19:
  - Commit the test certificate fixture.
  - Lower CI seed counts where Deep runs the test at ten times the count. A test not yet in Deep is added there before its CI count drops.
- Assumption: the per-case costs measured locally (Processing read, tool-server close) match CI's. Task 1 measures them before any fix is chosen.
- Assumption: recording nightly Deep failures on a tracking issue (design D7) is in scope, since the approved seed-count cut relies on Deep. The maintainer can drop it before task 8 starts.
