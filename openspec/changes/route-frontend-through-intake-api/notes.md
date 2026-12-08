# Implementation notes

Planning only. Nothing is implemented yet. The other artifacts hold the plan after the latest review. This file records what those reviews changed and the bar for later rounds.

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

- **2026-12-08T15:43+11:00, planning:** The seventh review was read-only and approved. Its notes were wording. The API returns a stored receipt; the worker only refuses a second dispatch. The overlap test holds the first handler after it has entered the in-process set, which is an order the implementation can reach. A repeated status poll keeps the dispatch key and does not store the poll response. The separate command socket does not keep `readModels` running: that read refuses while a credential action is `busy` or `pending`, and a credential action stops a catalogue read already under way (`codex-login.ts`).

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet. The review decisions are in `design.md`.

## Open items

- A worker restart clears the accepted-request set, so a captured command can be replayed until its deadline. Accepted in the design.
- KI-018 stays: closing a Codex dialog can still cancel another tab's sign-in. Not fixed here.
- No live Claude or ChatGPT sign-in is part of this change.
- Review bar for the remaining rounds: a blocking finding is one that would let a credential command report success it did not get, store or log a token, run a captured command a second time, or leave a programmatic frontend request off the page origin's `/api/v1`. Docs, sibling text and wording are should-fix. Scope stays the proposal's included and not-included lists: no verified login, no KI-018 fix, no live sign-in.
