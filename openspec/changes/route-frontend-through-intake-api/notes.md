# Implementation notes

Planning only. Nothing is implemented yet. The plan after the second review is in the other artifacts; this file records what those reviews changed and the bar for later rounds.

## Changes to the plan

- **2026-12-08T14:19+11:00, planning:** The first review revised the plan that was then committed: the API-to-worker channel is authenticated encryption, the relay and the provisioning scripts are named, mutating commands and status reads do not share one idempotency rule, and reconciling "VM credential management" waits for the archive step. Those revisions are the parent of this note.
- **2026-12-08T14:19+11:00, planning:** The second review, read-only, changed the plan again. Credential routes set their own socket timeout, because the API's 10 second inactivity timeout would drop a Codex command. The encrypted channel carries `expires_at` and the worker accepts each request id once. The worker listens on the status connection it already holds, and the API gets one new connection for its listener. Deadlines nest, and a Codex call is not aborted. A claim stops two same-key requests both calling the guest, and only an acknowledgement is retained. The archive step edits the other change's proxy scenario in that change's delta. `push-agent-activity-live` and the dev-UI proxy test are named. The transport rule allows bundle assets and refuses a foreign target at send time. The root README, `docs/development.md` and KI-018 are in the tasks. `credential-main.ts` creates the Claude store before status opens it. `design.md`, `tasks.md`, `proposal.md` and the deltas hold the current text.
- **2026-12-08T15:13+11:00, planning:** The third review was read-only and blocking. A Codex start that only cancels an expired attempt is not retained as success. The device code stays in dialog state and out of the query cache. Admission and pruning share a clock that does not move backward, and the accepted-id set survives a listener reconnect. The development page opens no Vite hot-reload socket. An in-flight command holds a session advisory lock rather than a row, because `idempotency_record` cannot be updated. The API's reply listener and that lock connection fit the role's existing limit of 6. History-id refusal stays with `push-agent-activity-live`.
- **2026-12-08T15:20+11:00, planning:** The fourth review was read-only and blocking. Vite 8.3.5 still injects `/@vite/client` when HMR is off, including from CSS, so a plugin removes that client before it can run and the browser check counts attempted sockets. The query seed omits the device code as well as the poll result. The idempotency row is read only after a non-reentrant in-process gate and the session lock, and both are held until the insert commits.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet. The review decisions are in `design.md`.

## Open items

- A worker restart clears the accepted-request set, so a captured command can be replayed until its deadline. Accepted in the design.
- KI-018 stays: closing a Codex dialog can still cancel another tab's sign-in. Not fixed here.
- No live Claude or ChatGPT sign-in is part of this change.
- Review bar for the remaining rounds: a blocking finding is one that would let a credential command report success it did not get, store or log a token, run a captured command a second time, or leave a programmatic frontend request off the page origin's `/api/v1`. Docs, sibling text and wording are should-fix. Scope stays the proposal's included and not-included lists: no verified login, no KI-018 fix, no live sign-in.
