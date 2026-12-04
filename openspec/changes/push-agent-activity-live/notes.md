# Implementation notes

In progress. PR-A (tasks 1–2) is implemented on `feat/push-agent-activity-live-intervals`. PR-B and PR-C remain.

## Changes to the plan

- Two writers the inventory found had no hint or the wrong one, and were fixed in task 1: `recordSentEffort` changed `agent_session.sent_effort` with no event (it now runs in a transaction and appends `session_changed`), and `read_inbox` published `session_changed` even when its acknowledgement applied a `match` mode, which is Processing state (it now publishes `processing_changed` then).
- `interruptSession` is split: `interruptSessionState` changes the session and returns the kind to publish, so a held slot's release can publish once, after its slot update. `interruptSession` still publishes for every other caller.
- The no-database signal (task 2.4b) is sent on every response, not only bootstrap, through one `onSend` hook. The frontend reads it from bootstrap.
- Task 2.6's one-minute request counts were measured in a harness, not with a real agent: the real `App` under fake timers, a hand-driven live socket that is healthy, and fixtures for a running Research session. The same harness ran unchanged on the base and on PR-A; the counts are in PR-A's description. With hints, both trees make the same requests: every hint refreshes every reconciled read, and those refreshes keep resetting the timed polls, so cutting them is task 3's topics. On a quiet live channel only the header-work read changes, from 30 s to 45 s. A real agent's hint rate wasn't measured.

## Unexpected challenges

- The projection pass's 5 s deadline equals the pool's 5 s `statement_timeout`. The deadline starts first (at queueing), so it normally wins and the socket closes with reason `projection_deadline`; if the statement timeout wins, the close is still 1012, with `projection_unavailable`. The process test asserts the code, not the reason.
- The four-connection process test first counted every non-idle statement of the web role that named `capture_batch`. Under load it caught an unrelated Match query from the same child process waiting on the test's lock. The projection pool now sets `application_name = 'intake-live-projection'` and the test counts only that session.
- The query audit found reads that contact InvenTree on every run (`catalogue-candidates`, `records-existing`, `records-existing-lookup`, `batch-defaults`). They write nothing, so they stay reconciled as before. Only reads that can change state are excluded: provider status (a read can start a Codex account check), the Codex sign-in poll (a status call can complete or end the login) and contact recovery's forced connection check.

- Some PG and process tests fail on the base commit too, and were left alone: `header-work`'s "rotated target context fences cached connection observations" fails every run; process `stage-briefs`' "fake Research session" test reads the Research session about 500 ms before it settles and fails about two runs in three. At the PG tier's concurrency of 4, connections killed by the 10 s idle-in-transaction timeout fail about 30 tests on the base and on this branch alike.
- A settled turn now publishes `processing_changed`, so `answered-questions`' steered-turn test counts that kind.

## Decisions made during implementation

- Multi-stream publication sorts by stream ID in code-unit order (`inStreamOrder` in `db/authority.ts`), which matches PostgreSQL's order for canonical lower-case UUID text and doesn't depend on locale.
- Projection passes queue in `live/projection-gate.ts`, whose capacity is the projection pool's size (one connection in `main.ts`; the test fixtures pass their API pool).
- `captureProcess` returns its restricted role name, so the four-connection test can watch that role's backends in `pg_stat_activity`.
- The write gate is one page-level latch created by `App` (`lifecycle/write-gate.ts`). Its `fetch` is every contract client's transport and the runner hooks' transport, and refuses mutating requests at dispatch, so a queued save or a timed poll is refused when it is sent, not when it was queued. Its reasons are `update_required` (a 1002 close or an invalid frame) and `no_database`.
- Effectful reads opt out of live reconciliation with `meta: { liveReconcile: false }`, declared on TanStack Query's `Register` interface. `fetchQuery` replaces a query's options, so the provider UI's fresh read sets the same `meta`.
- Contact recovery's forced check is its own query (`header-connection-recovery`, keyed by the recovery time), which writes its result into `header-connection`; the reconciled `header-connection` read only GETs.
- Live reconciliation refreshes each query key on its own (`reconciling` is a per-hash map), and dispatch-time coverage checks go through `FreshReadRegistry.checkCoverage`, which `LiveUpdates` registers with `watchCoverage`.
- The sign-in failure summary is `GET /api/v1/agents/sign-in-failures`, typed `ProviderSignInFailures`. `useProviderStatus` takes it as an optional `signInFailures` read and shows the status read's copy only until it answers.
- Names the design left open for the forward-compatible HTTP fields (task 2.5): the history page's bottom-of-page cursor is `bottom_cursor`; the per-decision settings revision on `start_fresh` is `settings_revision`, null when settings were not consulted; `chat_eligible` is a boolean; `stream_cursor` has the live cursor's shape (`stream_id`, `sequence`); `history_id` on bootstrap is an `Id`. PR-B and PR-C must emit these names.

- The projection gate's cleanup has one 1 s budget from the abort, across `BEGIN`, the work, `COMMIT` and the rollback. A connection whose running statement was cancelled is discarded even when the cancel settles promptly, because a protocol cancel can still reach that session's next statement. The route closes the socket with 1012 at the deadline instead of after cleanup.
- Contact recovery's check and Check connection now publish through one guarded path (`publishCheck`), fenced by token commands, the recovery generation and send order: every forced check is numbered as it is sent, and one answering after a later-sent check has published is dropped. It cancels any connection read in flight first. Send order replaced an `observed_at` comparison, which exempted the operator's check and so let it overwrite a later recovery result.
- A retired socket (expired, or replaced by navigation or token rotation) still latches the write gate on a 1002 close. The `no_database` reason doesn't show the live channel as needing an update.
- Check again's fresh reads run under their own keys below `provider-status`, so cancelling the status read's keys still cancels them. Against TanStack Query 5.105 the old shared key didn't reuse the forced fetcher in a test (the observer resets the query's options), but task 2.4 asks for the separate key, and its regression test stays.
- The sign-in-failures line follows its own read once that answers: shown when the provider-status read fails, hidden while its own latest refresh failed.

## Open items

- The runner's sign-in is tested against a gate it is handed (`ChatGPTSignIn.test.tsx`), including a poll already out when the gate latches, and the App tests drive a real 1002 close into the gate App creates. App creates exactly one gate and hands that same object to its clients and to `WriteGateContext`, so the two compose; no single test drives a 1002 close into an open sign-in dialog.
- Task 1.4's unknown-kind reset belongs with topics: under `/1` every hint reconciles every read, and the projection reads only sequence numbers, so an unknown retained row is a plain hint. Task 1.4's wording now says so, and task 3 sends unknown kinds as resets.
- Task 2.4b is tested in two halves: `tooling/tests/dev-ui-no-database.test.cjs` boots the no-database web API behind the dev UI with the runner proxy on and checks `X-Intake-History: none` reaches the browser origin and that `/personal-runner` calls reach a stand-in runner (it skips when a development VM holds the credential port); the frontend tests check that the header latches the gate and that the latched gate refuses `/personal-runner` mutations. No test drives a real browser through both.
- The pre-PR-A decoder checks use the current schemas, which are the pre-PR-A ones for these responses: `ProviderStatus` is unchanged since the base, and the only `Bootstrap` change is the optional `history_id`, which PR-A never sends (the startup test asserts it is absent).
- The event-kind audit is static and can't prove what a transaction wrote; each writer's kind is covered at runtime in `tests/pg/agent-hints.test.ts` and the answered-questions and session tests.
