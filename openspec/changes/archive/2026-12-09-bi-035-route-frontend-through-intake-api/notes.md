# Implementation notes

Task 1 (PR-A) is implemented; tasks 2 to 4 are not. The other artifacts hold the plan after the latest review. This file records what those reviews changed, what implementation decided or met, and the bar for later rounds.

## Changes to the plan

- **2026-12-08T14:19+11:00, planning:** The first review revised the plan that was then committed: the API-to-worker channel is authenticated encryption, the relay and the provisioning scripts are named, mutating commands and status reads do not share one idempotency rule, and reconciling "VM credential management" waits for the archive step. Those revisions are the parent of this note.
- **2026-12-08T14:19+11:00, planning:** The second review, read-only, changed the plan again. Credential routes set their own socket timeout, because the API's 10 second inactivity timeout would drop a Codex command. The encrypted channel carries `expires_at` and the worker accepts each request id once. The worker listens on the status connection it already holds, and the API gets one new connection for its listener. Deadlines nest, and a Codex call is not aborted. A claim stops two same-key requests both calling the guest, and only an acknowledgement is retained. The archive step edits the other change's proxy scenario in that change's delta. `bi-028-push-agent-activity-live` and the dev-UI proxy test are named. The transport rule allows bundle assets and refuses a foreign target at send time. The root README, `docs/development.md` and #403 are in the tasks. `credential-main.ts` creates the Claude store before status opens it. `design.md`, `tasks.md`, `proposal.md` and the deltas hold the current text.
- **2026-12-08T15:13+11:00, planning:** The third review was read-only and blocking. A Codex start that only cancels an expired attempt is not retained as success. The device code stays in dialog state and out of the query cache. Admission and pruning share a clock that does not move backward, and the accepted-id set survives a listener reconnect. The development page opens no Vite hot-reload socket. An in-flight command holds a session advisory lock rather than a row, because `idempotency_record` cannot be updated. The API's reply listener and that lock connection fit the role's existing limit of 6. History-id refusal stays with `bi-028-push-agent-activity-live`.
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
  - Recorded, not fixed: the receipt write is not bounded by the route deadline (#475, Low); its worst case is a network error the dialog retries with the same key, never false success. This is the third round on deadlines, so the loop stopped here. An idle older guest reads unavailable rather than outdated until its first turn (#476, Low).

  Impact check: `idempotent`'s result is read only by `mutate`; its callers already return `mutate`'s result. `payload_conflict` is the code the receipt read already used.

## PR-B impact check before round 1

- **2026-12-09T13:40+11:00, PR-B:** Search for request APIs in runtime source: `rg -n -g '*.ts' -g '*.tsx' --glob '!*.test.*' --glob '!src/test/**' '\bfetch\(|XMLHttpRequest|sendBeacon|new WebSocket|EventSource' frontend/src`. Matches: `lifecycle/write-gate.ts` (the two `fetch` calls in `sendToIntake`) and `components/operations/LiveUpdates.tsx` (`new WebSocket`). Both are the allowed sites in `request-targets.test.ts`.
- Search for client construction: `rg -n 'intakeClient\(|agentsClient\(|createWriteGate\(' frontend/src` (runtime). `App.tsx` bootstrap and health wrappers and `context/IntakeConnection.tsx` send through `sendToIntake`; `debug/useReadiness.ts` through the gate or `sendToIntake`; `App.tsx`'s `agentsClient` through `scopedFetch` (the gate bound to its epoch); `createWriteGate` defaults to `sendToIntake`. Every site follows the rule.
- Search for leftovers: `rg -n 'personal-runner|managementKey|management key|KEY_PAUSE' frontend/src frontend/tests frontend/scripts`. Only tests that assert the key is absent and a refused `/personal-runner` target remain; a stale comment in `useProviderStatus.ts` was removed.
- Readers of the changed state: the Claude dialog's `revision` is read by Save and Remove only, set by each read and cleared on close; the Codex `deviceCode` is read by `shown` only and replaced in `adopt` when the login id changes. Neither enters the query cache. The module-scoped Codex queue is reset in tests by `resetCodexQueue`.
- What moved: the Codex dialog's first read is now on mount, not after a key pause; a bootstrap refetch that rebuilds the client no longer remounts the dialog (the client is read from a ref). The Vite transform now runs only for client modules outside Vitest.

## PR-C impact check before round 1

- **2026-12-09T17:30+11:00, PR-C:** Search for leftovers: `rg -n "managementServer|credential-http|personal-runner|personalManagementFlag|INTAKE_OPERATOR_ORIGIN|operator-key|vm_operator_key_mismatch|14315|14317|/run/operator|MANAGEMENT_CONTAINERS|keyFile|vm-tunnel"` outside `openspec/`. Remaining matches, each intended: `operator-key.sh` and its direct tests (kept for an older image); `tool-worker-smoke.sh` checking the worker cannot see `/run/operator` (still true); `environment.cjs` and its test loading `INTAKE_PERSONAL_MANAGEMENT` so it can be refused; negative assertions in `dev-ui-no-database.test.cjs`, `dev-vm.test.cjs`, `dev-vm-setup.test.cjs` and `test_operator_key.py`; `docs/PLANNED_FUNCTIONALITY.md`'s backlog description, which task 4 updates.
- Readers of the Claude store: the status reader opens it read-only, so `startCredentialProcess` creates it before `startStatusService`, as `managementServer` did; the command runner shares that handle. Codex creates no store.
- What moved: the start order in `credential-main.ts` is unchanged apart from the listener (proxy, store, status, commands, catalogue), now inside `startCredentialProcess`. The launcher's shutdown and `*_stopped_during_startup` names now cover the two relays only.
- Existing guests: their management containers still mount `operator`, so they no longer match `SERVICE_MOUNTS` and are reprovisioned once on the next `pnpm dev` or `pnpm vm:setup`, keeping the store, egress and sign-in directories. The guest's `operator/key` and the host key file are left in place.
- Sibling text: `bi-028-push-agent-activity-live/design.md` described the direct `/personal-runner` mutations; updated here, since that change landed first. Its notes and tasks are history and stay.

## PR-B review rounds

- **2026-12-09T14:30+11:00, PR-B round 1** (GPT-6.2 Sol, read-only, on `b7ce34b1`): three Important and two Minor findings.
  - Fixed, Important: `credential_unavailable` can follow a change that applied. The guest's runner and `serveCredentialCommands` answer `unavailable` for any exception, including one after `account/logout` or a store write. The dialogs now treat it as "may have applied" for every change (Claude save and remove; Codex start, cancel and disconnect) and as a refusal only for reads. The server-side split is #495 (Medium). New tests cover a Claude save, a Codex start and a Codex disconnect answered `credential_unavailable`; the seeded Codex model now holds a refused change as unresolved. Disabling the fix failed all four, the seeded test included.
  - Fixed, Minor: the browser check loaded `/settings/agents` and `/agents`, but the app routes by hash. It now loads `#settings/agents` and `#agents`, each as a fresh document (a distinct query), and fails a route where the app did not mount. A route chunk can't be required: the check's standalone Vite server has no API, so the app stops at its bootstrap error.
  - Fixed, Minor: `frontend/README.md` still said source-driven reload.
  - Declined, Important: a Claude save with an unknown outcome keeps the token, so a second click sends it again. That is an explicit click against the revision just read, the documented way to replace a token, and the dialog already says the earlier change may have applied. The old dialog kept the token the same way. Nothing resends on its own.
  - Declined, Important: closing after an unconfirmed Cancel sends a second Cancel when the final poll still reports the login pending. The guest runs one command at a time, status reads included (`running` in `serveCredentialCommands`, `busy` in `CodexAccount`), so a poll that overlaps the first Cancel is answered busy and ends cleanup. A poll that reports the login pending means the first Cancel had no effect, and a second one aims at the same end state.
  - The seeded Codex test took 5.2 s once under parallel load (2.7 s alone, before and after this change); it now has a 30 s timeout like the App sequence tests.
  - Impact check: the classifier's new `change` flag has three callers. Claude's `changeCredential` passes it; `readCredential` doesn't. In the Codex hook `callCodex` converts `credential_unavailable` on start, cancel and disconnect to `UnconfirmedChange`, so every reader of the error (`startedLogin`, `request`, `finishTrackedOp`, the close path) sees "unknown"; status reads are unchanged. Search: `rg -n "classifyCredentialFailure|refusedBeforeEffect|refusedBeforeSending" frontend/src`. All matches are in the two hooks and `credential-failure.ts`, and each now follows the rule.
- **2026-12-09T15:10+11:00, PR-B round 2** (GPT-6.2 Sol, read-only, on `6af8459a`): approved, with three Minor findings below the bar.
  - Fixed: the Claude dialog's unconfirmed message said the status was read again, also when a history boundary skipped the read or the read failed. It now says only that the change may or may not have applied; the status line or its own failure line shows the read.
  - Recorded, #496 (Medium): a Codex status poll that may have promoted an approved login, then failed with `credential_unavailable`, counts as a refusal, so the draft lock is not held across a following boundary.
  - Recorded, #497 (Medium): the browser check's standalone Vite server has no API, so the Settings and Agents route code never loads.
  - Impact check: `UNCONFIRMED` is read only by the two unconfirmed branches of `changeCredential`'s failure path in `usePersonalClaudeCredential.ts` (`rg -n UNCONFIRMED frontend/src`); tests match on "may or may not have applied".
- **2026-12-09T15:40+11:00, PR-B round 3** (GPT-6.2 Sol, read-only, on `7ec4f18a`): one Important and one Minor finding, and one out of scope.
  - Recorded, #500 (Medium): after a lost Cancel, another tab's completed login makes Check again close this dialog as confirmed. The VM is signed in, so the card is right; the dialog on `main` confirmed on an unscoped read the same way, so this change does not introduce it.
  - Fixed, Minor: the revision-conflict message also claimed the status was read again; it now says only that nothing was changed, the sibling of round 2's fix. Search: `rg -n "read again" frontend/src/components/agents` (runtime); no other message claims a read.
  - Recorded, #502 (Medium, out of scope): a token typed while a save runs is dropped when that save is confirmed. The dialog on `main` behaves the same way.
  - Stopping here, per the review-loop rule for a PR (about three rounds): round 3 found no defect this change introduces, and the fix since is a message string.
- **2026-12-09T17:10+11:00, PR-B, before merge:** merged `main`, which moved known issues to GitHub issues. KI-018 is #403 (its reached-by line no longer mentions editing a key), and this PR's KI-117 to KI-121 are filed as #495, #496, #497, #500 and #502, with the PG flake seen in CI as #505. Under the new priority scale, where Low means fixtures or deliberate misuse only, all six are Medium. Related links: #495 with #476, #496 with #495, #500 with #403, #505 with #426.

## PR-C review rounds

- **2026-12-09T18:10+11:00, PR-C round 1** (`231e30b6`, GPT-6.2 Sol): five findings, all fixed.
  - The guest test checked only the servers `startCredentialProcess` returned. It now records every `listen` call during startup and asserts they are exactly the Unix sockets, and a fresh Claude process answers a paired status read (`not_saved`) from the store it creates. Mutations confirmed it: an extra TCP listener fails three tests, and skipping store creation fails the status read.
  - The origin test only changed a fake container field, and the fake `docker inspect` returned an environment field production no longer asks for. The fake now checks the format and returns only those fields. The test runs setup and refresh again with another `INTAKE_DEV_PORT` and `INTAKE_DEV_TAILSCALE=1` and expects no action. Nothing in setup reads an origin; the fake already asserts the provider scripts get exactly `[vm, guestDir, image]`.
  - The settings test asserted that `personalManagementFlag` is not exported. It is gone. The dev-UI test now starts the UI with `INTAKE_RUN_AGENTS_IN_VM=true` as well.
  - The deployment README's status section still said the key was needed and that an older guest keeps credential management working, and the provider-script section said "two containers" (Claude has three). Fixed.
  - Agents architecture said intake HTTP never handles the Claude token. It now says the API passes it through, keeping only its SHA-256 in the receipt. `bi-028-push-agent-activity-live/design.md` still named "the runner's direct mutations" in its no-database bullet; it now names credential commands.

- Impact check before round 2: the fake's format assertion reads `containerState` only; other `docker inspect` calls (image labels, boot-time container ids) take other branches of the fake (`image inspect`, and `inspect` with `{{.Id}} {{.Created}}` — searched with `rg -n "'inspect'" tooling/dev/vm-provision.cjs`: lines 180, 230 and 952 are `image inspect`, 502 is the boot-time sweep the fake matches by its own format, and 929 is `containerState`). The `env` now passed by the fake's `setup` and `refresh` flows only to `exec`. The guest test's `listen` mock is restored before the test's own servers are used.

- **2026-12-09T18:45+11:00, PR-C round 2** (`6961eef2`, GPT-6.2 Sol): four findings; three fixed, one declined.
  - Declined: a test that runs `credential-main.ts` itself. It is one call to `startCredentialProcess` with the container's constant `/run` paths and the unchanged Codex egress proxy (`provider-proxy.ts`, loopback 14316), and it can run only inside the container. The listener test covers what this PR changed: which servers the process opens.
  - The dev-UI test skipped all of itself, bootstrap checks included, when an old launcher held 14315 or 14317. It now runs the bootstrap checks and the no-proxy checks as separate subtests and skips only the second.
  - The deployment README now says pre-removal management containers keep serving the listener inside the guest until replaced, and that `pnpm dev` and `pnpm vm:setup` replace them.
  - Task 3.5 was ticked before the process tier had run. It is unticked until CI passes it on the PR's head.

- Impact check before round 3: the dev-UI subtests share the parent's processes, started before either runs and stopped in its `finally`; `t.test` is awaited, so the processes outlive both. No other test calls `checkDevUi`.

- **2026-12-09T19:20+11:00, PR-C round 3** (`726c1ca1`, GPT-6.2 Sol): three findings, all fixed. The ported failure test now drops the trigger and removes again at the same revision, so it fails if a failed write leaves the store's transaction open. The deployment README separates an image that cannot answer from one that answers but still runs the old listener. `frontend/ARCHITECTURE.md` names the intake API as the Codex dialog's entry point. Review stopped after three rounds; none found a runtime defect.

- **2026-12-09T17:45+11:00, PR-C CI** (#511, `1b60812b`): the intake PostgreSQL (4 shards) and process tiers (2 shards and serial) passed, and the dev-UI no-proxy subtest ran and passed in "Test / Intake contracts and HTTP". Task 3.5 is ticked on that result.

## Task 1.1 confirmation

- **2026-12-08T17:06+11:00, PR-A:** Confirmed against the design. `admit` and `liveRequest` in `provider-status-channel.ts` read `Date.now` directly; the command channel uses its own clock that does not move backward. The API held four connections in `main.ts`, and the role's limit of 6 is set in `tests/support/manual.ts` and `src/dev/readonly-setup.ts`, so the reply listener and the lock connection fit. `carryStatus` in `relay.mjs` carries any socket, so the command socket needed one more call. `CodexAccount.perform('start')` answers `disconnected` when it only ends an expired attempt, and `connected` when the account is already signed in. `idempotent` takes a transaction-scoped advisory lock on the scope, so the in-flight session lock uses a different identity (`credential-command-in-flight`) and cannot wait on itself.

## Unexpected challenges

- **2026-12-08T17:06+11:00, PR-A:** Fastify's `app.inject` gives a request a stand-in socket with no `setTimeout`, so the per-route timeout skips a socket without one. The slow-reply test uses a real listener, and fails with a socket hang-up when the route timeout is removed.

- **2026-12-08T17:06+11:00, PR-A:** `node:test` runs `t.after` hooks in the order they were registered, so a fixture disposed first waited forever for connections a later hook would have returned. The PG test runs its cleanups in reverse order before disposing the fixture.

- **2026-12-08T17:06+11:00, PR-A:** The relay's new command pump made the process tier's fake `limactl` route that pump to the status socket. Each fake now routes or refuses `command.sock` on its own.

- **2026-12-09T12:56+11:00, PR-B:** Removing Vite's development client also removed `define` values in development: Vite installs them through `/@vite/env`, which only the client imports, so the page stopped at `__APP_BUILD__ is not defined` with nothing rendered. The request-target check had passed, because a page that never runs sends nothing. The plugin now loads `/@vite/env` in the client's place, and the check also fails a development page its CSS modules did not style.

- **2026-12-09T12:56+11:00, PR-B:** A served CSS module styles the page through `updateStyle` from `/@vite/client`, so dropping that import alone would leave the page unstyled. The plugin replaces it with a local style injector keyed the same way.

- **2026-12-09T12:56+11:00, PR-B:** The contract client's request middleware is asynchronous, so a command's `POST` reaches the transport a tick after the click. Dialog tests that close the dialog or adopt a history "during a save" wait for the request to be sent first.

- **2026-12-09T16:40+11:00, PR-B:** In CI the browser check passed but then failed removing its Chrome profile (`ENOTEMPTY`): Chrome's helper processes can still write after the main process exits. It now retries the removal, as `check-screenshots.cjs` and `check-masthead-mask.cjs` already do.

- **2026-12-09T17:30+11:00, PR-C:** Nothing runs `credential-main.ts` outside its container, so a test could not show the process opens no listener. Its body moved to `startCredentialProcess` (`credential-process.ts`), which takes its paths and returns every server it opened; the guest test asserts they are exactly the Unix sockets. That test's RED was the missing module, not a served path.

- **2026-12-09T17:30+11:00, PR-C:** The dev-UI no-proxy test skips when it cannot bind 14315 and 14317, and a running `pnpm dev` on this machine held them, so it skipped locally. It runs in CI.

- **2026-12-09T17:30+11:00, PR-C:** The fast suite at load average 34 failed 10 frontend tests on 5 s timeouts; PR-C changes no frontend code, and the 9 files passed on their own (312 tests).

## Decisions made during implementation

The review decisions are in `design.md`. These settle what it left open:

- **2026-12-08T17:06+11:00, PR-A:** Claude's budget is 15 s and Codex's 90 s, so a dead worker does not hold a Claude read for 90 s. The budgets and both 5 s margins live in the contracts, which the generator, the routes and the worker's deadline check share.

- **2026-12-08T17:06+11:00, PR-A:** Codex status is its own route, `POST /api/v1/agents/credentials/codex/status`, rather than an action on the command route, because it keeps no receipt.

- **2026-12-08T17:06+11:00, PR-A:** An older guest image is told apart by the turn greeting: a current one sends `credentialCommands`. Without it the API reports `credential_guest_outdated`.

- **2026-12-08T17:06+11:00, PR-A:** A dispatch key is consumed even when the guest answers `busy` or refuses, the stricter choice: a retry uses a new key.

- **2026-12-08T17:06+11:00, PR-A:** The guest keeps its own copy of the token pattern, since its image may not carry the contracts. A fast test checks it equals the contract's.

- **2026-12-08T17:06+11:00, PR-A:** Task 1.4: the status listener's extra-channel handlers now receive the payload (`undefined` after a relisten), and `notifyBefore` is shared by the status and command replies. The status socket gained no action.

- **2026-12-08T17:06+11:00, PR-A:** A Codex start that finds the account signed in is refused (`codex_already_signed_in`) and keeps no receipt, as the expired-attempt cleanup does (`codex_sign_in_expired`).

- **2026-12-09T12:56+11:00, PR-B:** Task 2.1: the task 1 routes and `agentsClient` methods are as the design says. The contract's operation timeouts are already the browser abort the design asks for (25 s for Claude, 100 s for Codex: the API's wait, its 5 s socket margin and the 5 s client margin), so the dialogs drop their own timers. The old dialog tests stubbed global `fetch` and typed a key; the rewrites drive a real `agentsClient` over a mocked transport (`src/test/credential-api.ts`), so the contract validates every reply.

- **2026-12-09T12:56+11:00, PR-B:** Which refusals changed nothing is one list in `credential-failure.ts`, shared by both dialogs. An unknown code counts as "may have applied", so a new server refusal is never taken for a clean no-op.

- **2026-12-09T12:56+11:00, PR-B:** With no key to type, a failed read is retried with a Check again button in each dialog. The Codex dialog reads the status when it opens, as the key pause used to.

- **2026-12-09T12:56+11:00, PR-B:** The Codex dialog calls through the newest client held in a ref and opens once per mount. A bootstrap refetch rebuilds the agents client; keying the dialog's lifetime on the client would have retired it and cancelled a pending sign-in.

- **2026-12-09T12:56+11:00, PR-B:** `sendToIntake` in `write-gate.ts` is the page's only `fetch`. It refuses, before sending, a target outside the page origin's `/api/v1` (another origin, another path, credentials in the URL) and never follows a redirect. It is the gate's default transport, and bootstrap and health send through it directly, because they must still run during a history boundary. The gate also checks the target itself, so an injected transport cannot bypass the refusal.

- **2026-12-09T12:56+11:00, PR-B:** The development server has no hot reload at all (`server.hmr: false`), so the `sourceHmrGuard` plugin that suppressed unchanged-source updates is gone. A frontend edit needs a page reload.

- **2026-12-09T12:56+11:00, PR-B:** The browser check (`scripts/check-request-targets.cjs`) watches Chrome's network events rather than wrapping the request APIs in the page, so a request a bundler injects counts as well as one in `src`. It runs in CI after the build. With the plugin removed and the polyfill on, it reported Vite's client, its socket and the polyfill's asset fetches. The Chrome helpers it shares with the screenshot check moved to `scripts/chrome.cjs`.

- **2026-12-09T17:30+11:00, PR-C:** The `vm-tunnel` child is gone, not emptied: forwarding 14315 and 14317 was its only job. `vm:setup` no longer reads the tailnet identity, since the origin was used only by the management services.

- **2026-12-09T17:30+11:00, PR-C:** The process test of a failed guest removal (`tests/process/credential-failure.test.ts`) drove the listener. Its behaviour moved to `shared-vm-credential-command.test.ts` over the command socket: a store failure answers `unavailable`, keeps the revision and token, and no output names the error. The two listener-only tests in `shared-vm-credential.test.ts` and `shared-vm-provider-status.test.ts` were deleted.

## Open items

- \#519 (Low): a worker restart clears the accepted-request set, so a captured command can be replayed until its deadline. Accepted in the design; filed at archive so the merged limit is tracked.
- \#403 stays: closing a Codex dialog can still cancel another tab's sign-in. Not fixed here.
- \#475 (Low): a credential command's receipt write is not bounded by its route deadline.
- \#495 (Medium): the guest answers `unavailable`, so the API reports `credential_unavailable`, even after a change applied. The dialogs treat it as unconfirmed for a change.
- \#496 (Medium): a failed Codex status poll that may have promoted a login counts as a refusal.
- \#497 (Medium): the browser check never loads the Settings or Agents route code.
- \#500 (Medium): Check again can close a Codex dialog as confirmed on another tab's completed login.
- \#502 (Medium): a token typed during a Claude save is dropped when the save is confirmed.
- \#476 (Low): an idle older guest image reads `credential_unavailable` rather than `credential_guest_outdated` until its first turn.
- \#505 (Medium): an intermittent "settled" failure in `provider-status.test.ts`, seen once in CI on this PR.
- A replay after both a wall-clock step backward and a worker restart is the same limit, covered by #519.
- No live Claude or ChatGPT sign-in is part of this change.
- Review bar for the remaining rounds: a blocking finding is one that would let a credential command report success it did not get, store or log a token, run a captured command a second time, or leave a programmatic frontend request off the page origin's `/api/v1`. Docs, sibling text and wording are should-fix. Scope stays the proposal's included and not-included lists: no verified login, no #403 fix, no live sign-in.

## Archive

- **2026-12-09, PR-Z:** Every box outside task 4 was already checked. The "VM credential management" scenario now says the UI proxies no `/personal-runner` path, both in `bi-022-agent-stage-inputs-outputs`' development-launcher delta (recorded in its `notes.md`) and in the landed `openspec/specs/development-launcher/spec.md`, which this change's delta does not cover. `pnpm openspec:overlap --change bi-035-route-frontend-through-intake-api` found no sync conflicts; it warned that `load-inventory-details-on-demand`, `bi-022-agent-stage-inputs-outputs`, `bi-034-catch-version-skew-early` and `bi-032-name-agent-failure-causes` change the same capabilities, in other requirements. Every open item above has an open issue: #403, #475, #476, #495, #496, #497, #500, #502, #505 and #519.
