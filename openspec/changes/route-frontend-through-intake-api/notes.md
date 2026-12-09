# Implementation notes

Task 1 (PR-A) is implemented; tasks 2 to 4 are not. The other artifacts hold the plan after the latest review. This file records what those reviews changed, what implementation decided or met, and the bar for later rounds.

## Changes to the plan

- **2026-12-08T14:19+11:00, planning:** The first review revised the plan that was then committed: the API-to-worker channel is authenticated encryption, the relay and the provisioning scripts are named, mutating commands and status reads do not share one idempotency rule, and reconciling "VM credential management" waits for the archive step. Those revisions are the parent of this note.
- **2026-12-08T14:19+11:00, planning:** The second review, read-only, changed the plan again. Credential routes set their own socket timeout, because the API's 10 second inactivity timeout would drop a Codex command. The encrypted channel carries `expires_at` and the worker accepts each request id once. The worker listens on the status connection it already holds, and the API gets one new connection for its listener. Deadlines nest, and a Codex call is not aborted. A claim stops two same-key requests both calling the guest, and only an acknowledgement is retained. The archive step edits the other change's proxy scenario in that change's delta. `push-agent-activity-live` and the dev-UI proxy test are named. The transport rule allows bundle assets and refuses a foreign target at send time. The root README, `docs/development.md` and KI-018 are in the tasks. `credential-main.ts` creates the Claude store before status opens it. `design.md`, `tasks.md`, `proposal.md` and the deltas hold the current text.
- **2026-12-08T15:13+11:00, planning:** The third review was read-only and blocking. A Codex start that only cancels an expired attempt is not retained as success. The device code stays in dialog state and out of the query cache. Admission and pruning share a clock that does not move backward, and the accepted-id set survives a listener reconnect. The development page opens no Vite hot-reload socket. An in-flight command holds a session advisory lock rather than a row, because `idempotency_record` cannot be updated. The API's reply listener and that lock connection fit the role's existing limit of 6. History-id refusal stays with `push-agent-activity-live`.
- **2026-12-08T15:20+11:00, planning:** The fourth review was read-only and blocking. Vite 8.3.5 still injects `/@vite/client` when HMR is off, including from CSS, so a plugin removes that client before it can run and the browser check counts attempted sockets. The query seed omits the device code as well as the poll result. The idempotency row is read only after a non-reentrant in-process gate and the session lock, and both are held until the insert commits.
- **2026-12-08T15:30+11:00, planning:** The fifth review was read-only and blocking, and it was the second round in a row on the same two classes, so the plan now states the shared rule rather than another special case. A mutating idempotency key reaches the guest at most once while the worker process stays up. The worker records that key before the guest call and keeps it until the process exits; a lost acknowledgement releases the lock with no row and still does not dispatch again. A script the bundler injects counts as a programmatic request. The production build sets `build.modulePreload.polyfill` false, and the check loads the served development modules and the production bundle, not only `frontend/src`. Every `intakeClient` receives the write-gate transport.

## Impact check before the next review

Search: `rg -n -g '*.ts' -g '*.tsx' --glob '!*.test.*' '\bfetch\(|new XMLHttpRequest|sendBeacon|new WebSocket|new EventSource' frontend/src`. Matches: `App.tsx:100` (`fetch`), `lifecycle/write-gate.ts:54` (`fetch`), `components/operations/LiveUpdates.tsx:216` (`WebSocket`). No `XMLHttpRequest`, `sendBeacon` or `EventSource`. The same search for `intakeClient(` also matches `App.tsx:99` (a wrapper around global `fetch`), `context/IntakeConnection.tsx:29` and `debug/useReadiness.ts:10` (both use the default global `fetch` from `contracts/src/client.ts:196`). The fix applies to all three construction sites. `refetch()` matches are TanStack Query, not `fetch`, and are out of this rule.

The dev client and the modulepreload polyfill are not in `frontend/src`. The same check therefore loads the served modules and the production bundle, including with modulepreload unavailable. Native module and stylesheet loads stay.

The dispatched-key guard is read by a later command with that key. The idempotency row is still the only success receipt, read under both locks. The accepted-id set still covers one ciphertext, not the key. Claude's revision `GET` and the dialog's Codex `status` do not take the guard. The guard is set in the worker before `CodexAccount.perform` or the Claude store call, and a worker restart clears it, which is the accepted replay window. A repeated click uses a new key.

- **2026-12-08T15:37+11:00, planning:** The sixth review was read-only and blocking. It was another case of the same replay class: the impact check above had left Codex `status` off the guard, and `CodexAccount.action('status', loginId)` can cancel or promote a login (`codex-login.ts`). The rule is now every effectful guest call, not only commands that write a row. Each logical status poll has its own dispatch key, recorded before the guest call and not stored. A replay of that poll does not call the guest. The next poll uses a new key. Search `rg -n "action === " intake-server/src/agents/shared-vm/codex-login.ts` finds `cancel`, `status` and `disconnect`; `start` is the remaining branch. All four are effectful and take a dispatch key. The display status read and Claude's revision `GET` change nothing and stay unkeyed. Idempotency rows are not cleared: `idempotency_immutable` rejects update and delete.

- **2026-12-08T15:43+11:00, planning:** The seventh review was read-only and approved. Its notes were wording. The API returns a stored receipt; the worker only refuses a second dispatch. The overlap test holds the first handler after it has entered the in-process set, which is an order the implementation can reach. A repeated status poll keeps the dispatch key and does not store the poll response. The separate command socket does not keep `readModels` running: that read refuses while a credential action is `busy` or `pending`. `action` stops a catalogue read already under way only when `changesSignIn` is set (`codex-login.ts`). A status call with no pending login does not.

- **2026-12-08T15:51+11:00, planning:** The eighth review was read-only and approved `a1bc7c2d`. One sentence it had just approved overstated the catalogue stop, so that sentence now matches `changesSignIn` in `codex-login.ts`. Left below the bar, for implementation: older poll wording remains in the earlier notes; "Replayed command" does not yet say the payload must match; "Editing the key while signing in" is grouped under the wrong requirement in the task acceptance line; automatic image refresh is managed-VM behaviour, which the launcher delta already says.
- **2026-12-08T15:52+11:00, planning:** The ninth review was read-only and approved `8d402fc8`. No blocking finding. One below-bar nuance left as written: a plain status call still sets `busy`, so a catalogue read that has not yet passed the second `busy` check in `startModelsRead` can return `unavailable` without `stopCatalogRead()` being called (`codex-login.ts`).
- **2026-12-08T15:54+11:00, planning:** Wording only, before merge. "Replayed command" now says the payload matches and names the remembered outcome. "Editing the key while signing in" is listed under "Agent settings section". Image refresh is qualified as managed-VM behaviour. A repeated status poll stores no poll response. The catalogue sentence now includes the second busy check.

## PR-A review rounds

- **2026-12-08T17:40+11:00, PR-A round 1** (GPT-6.2 Sol, read-only, on `7a58ff8c`): eight findings, all Important. Fixed:
  1. A reply that arrives at or after the API's deadline, by the monotonic clock, is no answer, even when it settles before the expiry timer fires.
  2. A caller waiting through a failed `LISTEN` wakes when the listener recovers; readiness is replaced only once a ready listener is lost.
  3. A handler whose lock session is lost before the guest call refuses instead of sending.
  4. A failed unlock, a connection error and shutdown drop a lock session through one helper, which releases its connection once.
  5. The receipt read discards a connection that failed mid-read, as `transaction` does.
  6. The guest marks an action that only ended an expired attempt (a symbol on `CodexAccount.action`'s result, so the management listener's JSON is unchanged), and answers `expired`; a disconnect or start answered `expired` is refused with no receipt, while a cancel of its named attempt counts.
  7. A coordinator connection lost after the command was sent answers `lost`, reported as `credential_outcome_unknown`.

  Deferred: a replay after both a clock step backward and a worker restart, recorded in `design.md` under "Risks and open decisions", since closing it needs replay state that outlives the worker.

  Impact check: `rg -n '\.action\(' intake-server/src` finds `credential-http.ts:65` (JSON drops the symbol; a test asserts the body), `credential-command.ts` (maps it to `expired`) and the cleanup timer in `codex-login.ts` (ignores the result). The outcome readers, by `rg -n "outcome === '|case '" intake-server/src/agents/credential-commands.ts intake-server/src/agents/credential-command-channel.ts`: `refusedAnswer` (`lost` as `timeout`), `replyAnswer` (`lost` added to the bridge refusals), each Codex action in `codexAcknowledgement`, and `pollCodexSignIn` (`expired` as signed out). `held` is read only by `mutate`; `isReady` only by the listen loop. Each fix has a regression, and the two channel ones were checked to fail with their fix removed.

- **2026-12-08T18:20+11:00, PR-A round 2** (GPT-6.2 Sol, read-only, on `5613b32c`): four findings, all Important. Fixed:
  1. A missing or short channel secret gives no key: sealing throws, opening finds nothing, and the API refuses every credential command (`credential_not_configured`) before anything is sent.
  2. Lock loss is the second round on the same class, so the rule is now written in `design.md`: one guest call per key rests on the worker's dispatch guard and `idempotent`'s first receipt, not on the lock, which only decides who reports in progress. The handler checks its lock immediately before `pg_notify`, through a new `proceed` check in `notifyBefore`, and publishes nothing once it is lost. A request never published answers `not_sent`, reported as `credential_unavailable`, since the guest was not asked; this includes a listener that never became ready.
  3. The same pre-publish check applies the API's monotonic deadline, so a wall clock stepped back cannot publish a request after the API gave up on it.
  4. Each request has one deadline from when its route is entered (`commandDeadline`). The lock, the receipt read and the guest call share it, and a change keeps the last 3 s for its receipt write, inside the socket's 5 s margin.

  Impact check: `rg -n 'notifyBefore\(' intake-server/src` finds the status reply in `provider-status-channel.ts` (ignores the new result; `proceed` defaults to true), the worker's command reply and the API's request, the only one passing `proceed`. `rg -n 'worker.send\(' intake-server/src` finds `mutate`, `readClaudeCredential` and `pollCodexSignIn`, each now given the remaining budget. `not_sent` has one reader, `refusedAnswer`'s default. `commandKey` is used only by `sealMessage` and `openMessage`.

- **2026-12-08T18:55+11:00, PR-A round 3** (GPT-6.2 Sol, read-only, on `611d4c77`): two Important and two Minor findings.
  - Fixed: a change now returns the receipt `idempotent` stores, the first for its key, and reports a conflict found at the write as `payload_conflict`, as the read does.
  - Not a defect: the exported credential client sends no `x-intake-history`, like every other write in `agentsClient`; the browser's write-gate transport adds it, and task 2 gives that transport to every client.
  - Recorded, not fixed: the receipt write is not bounded by the route deadline (KI-099, Low); its worst case is a network error the dialog retries with the same key, never false success. This is the third round on deadlines, so the loop stopped here. An idle older guest reads unavailable rather than outdated until its first turn (KI-100, Low).

  Impact check: `idempotent`'s result is read only by `mutate`; its callers already return `mutate`'s result. `payload_conflict` is the code the receipt read already used.

## Task 1.1 confirmation

- **2026-12-08T17:06+11:00, PR-A:** Confirmed against the design. `admit` and `liveRequest` in `provider-status-channel.ts` read `Date.now` directly; the command channel uses its own clock that does not move backward. The API held four connections in `main.ts`, and the role's limit of 6 is set in `tests/support/manual.ts` and `src/dev/readonly-setup.ts`, so the reply listener and the lock connection fit. `carryStatus` in `relay.mjs` carries any socket, so the command socket needed one more call. `CodexAccount.perform('start')` answers `disconnected` when it only ends an expired attempt, and `connected` when the account is already signed in. `idempotent` takes a transaction-scoped advisory lock on the scope, so the in-flight session lock uses a different identity (`credential-command-in-flight`) and cannot wait on itself.

## Unexpected challenges

- **2026-12-08T17:06+11:00, PR-A:** Fastify's `app.inject` gives a request a stand-in socket with no `setTimeout`, so the per-route timeout skips a socket without one. The slow-reply test uses a real listener, and fails with a socket hang-up when the route timeout is removed.
- **2026-12-08T17:06+11:00, PR-A:** `node:test` runs `t.after` hooks in the order they were registered, so a fixture disposed first waited forever for connections a later hook would have returned. The PG test runs its cleanups in reverse order before disposing the fixture.
- **2026-12-08T17:06+11:00, PR-A:** The relay's new command pump made the process tier's fake `limactl` route that pump to the status socket. Each fake now routes or refuses `command.sock` on its own.

## Decisions made during implementation

The review decisions are in `design.md`. These settle what it left open:

- **2026-12-08T17:06+11:00, PR-A:** Claude's budget is 15 s and Codex's 90 s, so a dead worker does not hold a Claude read for 90 s. The budgets and both 5 s margins live in the contracts, which the generator, the routes and the worker's deadline check share.
- **2026-12-08T17:06+11:00, PR-A:** Codex status is its own route, `POST /api/v1/agents/credentials/codex/status`, rather than an action on the command route, because it keeps no receipt.
- **2026-12-08T17:06+11:00, PR-A:** An older guest image is told apart by the turn greeting: a current one sends `credentialCommands`. Without it the API reports `credential_guest_outdated`.
- **2026-12-08T17:06+11:00, PR-A:** A dispatch key is consumed even when the guest answers `busy` or refuses, the stricter choice: a retry uses a new key.
- **2026-12-08T17:06+11:00, PR-A:** The guest keeps its own copy of the token pattern, since its image may not carry the contracts. A fast test checks it equals the contract's.
- **2026-12-08T17:06+11:00, PR-A:** Task 1.4: the status listener's extra-channel handlers now receive the payload (`undefined` after a relisten), and `notifyBefore` is shared by the status and command replies. The status socket gained no action.
- **2026-12-08T17:06+11:00, PR-A:** A Codex start that finds the account signed in is refused (`codex_already_signed_in`) and keeps no receipt, as the expired-attempt cleanup does (`codex_sign_in_expired`).

## Open items

- A worker restart clears the accepted-request set, so a captured command can be replayed until its deadline. Accepted in the design.
- KI-018 stays: closing a Codex dialog can still cancel another tab's sign-in. Not fixed here.
- KI-099 (Low): a credential command's receipt write is not bounded by its route deadline.
- KI-100 (Low): an idle older guest image reads `credential_unavailable` rather than `credential_guest_outdated` until its first turn.
- A replay after both a wall-clock step backward and a worker restart is a deferred limit in `design.md`.
- No live Claude or ChatGPT sign-in is part of this change.
- Review bar for the remaining rounds: a blocking finding is one that would let a credential command report success it did not get, store or log a token, run a captured command a second time, or leave a programmatic frontend request off the page origin's `/api/v1`. Docs, sibling text and wording are should-fix. Scope stays the proposal's included and not-included lists: no verified login, no KI-018 fix, no live sign-in.
