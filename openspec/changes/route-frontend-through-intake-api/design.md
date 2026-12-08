# Design assessment

## Context and grounding

Credential changes are the one programmatic path from the browser to the guest. `usePersonalClaudeCredential` and `useChatGPTSignIn` post to `/personal-runner/*` with a Bearer management key. Vite proxies those paths (`tooling/dev/ui.cjs`) to ports the launcher forwards into the guest (`tooling/dev/vm.cjs`). `managementServer` (`credential-http.ts`) checks Origin and the key, and `credential-main.ts` listens on `0.0.0.0`.

Status already goes the other way. The API and the session worker are separate processes that share PostgreSQL and `INTAKE_PROCESSING_CHANNEL_SECRET`. For status, `intake-server/src/agents/provider-status-channel.ts` uses PostgreSQL `LISTEN`/`NOTIFY` with an HMAC over a plaintext JSON body and checks out a per-request pool connection for up to 2 seconds. The session worker asks each credential process on a paired, status-only socket (`provider-status.ts`), carried from the guest management container to the coordinator by `tooling/deployment/bridge/relay.mjs`. The guest answer includes Claude's revision; `ProviderStatus` in the contracts drops it before the browser sees it. The dialog's key-protected `status` read exists to learn that revision.

Commands already have a gate. `retainedResponse` and `idempotent` in `intake-server/src/db/authority.ts` handle idempotent commands: `retainedResponse` reads a retained outcome without a lock so callers can skip pre-transaction work, and `idempotent` locks a command scope, compares canonical semantic bytes, and retains those bytes plus the response. Its comment forbids network work inside that transaction. In `intake-server/src/agents/shared-vm/codex-login.ts`, `CodexAccount.action('status', loginId)` is not purely read-only when a login is pending: it can complete and promote an approved login or cancel an expired one. The access spec requires Origin, CSRF and an idempotency key for commands. There is no verified login.

This change adds a command path beside the status path and then deletes the browser path. It does not add a dependency.

## Goals and constraints

- The dialogs stop asking for a management key. `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` and `EventSource` are called only by the intake transport and the live-socket module, and only for the page origin's `/api/v1`. Bundle assets stay ordinary loads.
- The status socket stays read-only. Credential changes use a separate paired endpoint.
- The Claude token is not written to the app database, logs, events or the browser's storage. The idempotency row stores a digest for conflict checks, not the token.
- A lost acknowledgement is not reported as success, and a retry does not invent a second write at a stale revision.
- An older guest image refuses the change and changes nothing. `pnpm dev` still refreshes a stale runner image.
- KI-018 stays: a cancel names a login id, so another tab's pending login can be cancelled.

## Decisions and alternatives

### A sibling command endpoint, not the status socket

The paired worker gains a command socket on the same credential process, reached through the coordinator and `tooling/deployment/bridge/relay.mjs`: only the authenticated paired worker can connect, and `relay.mjs` carries the command socket from `bench-claude-management` and `bench-codex-management` on its own connection so a long credential command never blocks a status or catalogue read. Claude actions are a fresh read (revision, no token), save and remove. Codex actions are status (including a pending device code), start, cancel and disconnect. The public `GET /api/v1/agents/provider-status` stays display-only.

The status socket is the wrong place. Its spec forbids a mutating action, its deadline is about 1.5 seconds on the guest, and a Codex action can run four provider RPCs of about 20 seconds. The command path has its own deadline, nested as the next section says. The command socket handles one command at a time. A second command while one is running is refused as busy, and nothing is queued. `CodexAccount.action` already throws when its `busy` flag is set; the worker does not wait for that call to finish.

Rejected: putting save and sign-in on the status socket. It would break the read-only rule and the short deadline. Rejected: the intake server storing `/run/operator/key` and proxying the HTTP listener. The listener would stay on `0.0.0.0`, and the key would move onto the server. Rejected: remembering the key in the browser. A script on the page could use it.

### Encrypted API-to-worker transport with a shared listener

Because the API and the session worker are separate processes, credential commands must not copy `provider-status-channel.ts`'s plaintext JSON + HMAC notification path or its per-request `LISTEN` connection: doing so would expose the Claude token in plaintext on `pg_notify` to any database role and pin a database pool connection for up to ~90 seconds per Codex command.

Chosen: authenticated encryption (AEAD, AES-256-GCM) over the existing PostgreSQL notification channel. Derive a dedicated command-channel key from `INTAKE_PROCESSING_CHANNEL_SECRET` (separate domain separation from `bench-provider-status/1`), use a fresh random nonce per message, and bind request-specific associated data (message kind — request vs reply — `actor_id`, `target_id`, `target_context_id`, request `id`, and `expires_at`). `expires_at` is inside the authenticated data. The worker refuses a request whose `expires_at` is already past or further ahead than the command deadline below, the same bound `liveRequest` applies to status. It accepts each request id at most once until that expiry, as `admit` does for status, and a second delivery of the same ciphertext does not call the guest. The accepted-id set is in memory. A worker restart clears it, so a captured message can be replayed until its deadline; that window is an accepted limit. Sending `pg_notify` uses a short pool query that releases immediately. A long Codex command never holds a per-request pool connection, and the token is not recoverable from the database, logs, or any notification payload.

The worker listens for command requests on the connection `serveProviderStatusRequests` already holds (`session-worker-main.ts`). That role has no connection to spare for another listener; the catalogue already shares this one. Replies are short `pg_notify` queries on the worker pool, as status replies are. The listener must not hold a statement open: `LISTEN` returns, and the pool's 5 second `statement_timeout` does not cover the wait, which is how the status listener already works.

The API process does not have a spare connection either. `main.ts` accounts for the web role's four: an HTTP pool of 2, a live-projection pool of 1 and a health-fence pool of 1. `intake-server/src/dev/setup.ts` creates that role at `CONNECTION LIMIT 4`. Status checks out an HTTP connection per request for about 2 seconds. The command-reply listener is not one of those four and is not a checkout held for the guest call. This change raises the web role's limit by one, in `dev/setup.ts` and in any other creator of the role the API logs in as (task 1.1 confirms the list; unrelated test roles stay at 4), and adds a one-connection pool in `main.ts` whose only job is the shared reconnecting `LISTEN`. Command notifications go out on a short HTTP-pool query, released before the guest is called. The projection and health-fence pools stay as they are. A deployment role already allowed five or more connections needs no limit change.

Rejected alternative: a direct loopback TCP or Unix-socket channel between the API and the session worker authenticated with `INTAKE_PROCESSING_CHANNEL_SECRET`. The two processes currently share only PostgreSQL and that secret; a direct socket would require wiring a new address or shared volume across `tooling/dev.cjs` and the host compose deployment files, adding deployment surface for no extra security gain over AEAD with the same secret.

### Deadlines, and the ten-second API socket

The deadlines nest, shortest first, so the browser still receives a refusal.

- The guest budget is today's dialog bound: `GUEST_RPC_LIMIT_MS * MOST_GUEST_RPCS + 10_000` (90 seconds) in `useChatGPTSignIn.ts`.
- The worker accepts `expires_at` only when it is in the future and at most that budget plus `REPLY_MARGIN_MS` (150 milliseconds in `provider-status-channel.ts`) ahead of now. It passes `expires_at - now - REPLY_MARGIN_MS` to the guest, as status passes `budgetMs`, and does not start the guest when that remainder is zero or less.
- The API waits until `expires_at`.
- The browser aborts 5 seconds after the API's socket timeout below.

`intake-server/src/api/server.ts` sets `connectionTimeout: 10000`, which is `server.setTimeout` and destroys a socket after 10 seconds with no traffic, and `requestTimeout: 10000`, which limits receiving the request. A Codex command writes nothing on the socket while the guest works, so the inactivity timeout would drop it. Credential command routes set that request's socket timeout to the API wait plus 5 seconds. The server-wide 10 second values stay for every other route. A test uses a guest reply slower than 10 seconds and asserts the client still receives it. Returning 202 and finishing only through status was rejected: Save and the idempotency row need the guest's acknowledgement on this response.

`CodexAccount.action` takes no abort signal, and a sign-in can commit partway through. When the budget runs out the worker drops the reply and does not report success. A login or token the guest already committed stays. The next credential read or Codex status shows that state. The guest call is not cancelled.

### The browser uses the existing command gate

Not every credential call is an idempotent command that writes `idempotency_records`.

- **Mutating commands (retain an idempotency row only after the guest acknowledges):** Claude `save` and `remove`, and Codex `start`, `cancel` and `disconnect`. Each requires exact `Origin`, CSRF and an idempotency key. `retainedResponse` does not lock, so two requests with the same key can both see no row and both call the guest. Before the guest call, a short transaction locks the command scope. A completed row wins: its outcome is returned and the guest is not called. No row yet inserts a claim that holds the semantic bytes and is not a success. A second request that finds a claim does not call the guest and does not report success; it is told the command is in progress. A claim older than the command deadline can be taken over. The guest call stays outside any database transaction. After the guest acknowledges a completed change, a short transaction retains that outcome and replaces the claim. Semantic bytes are the action, the revision or login id, and a digest of the token when a token was submitted — never the token itself. The retained response is the outcome and new revision, or the Codex dialog state (`pending`, `connected`, `disconnected`, `denied`) and login id. It carries no access token, refresh token or device user code. The dialog reads the device code from the following Codex status. A timeout, a busy or unavailable guest, an older image and a stale revision are not retained. The claim is cleared, and a retry may call the guest. A lost acknowledgement is not success. If the guest had stored the token, the next credential read shows the new revision, and that is what the dialog saves with.
- **Calls that do not write an idempotency row:** Claude's revision read and Codex `status`. The revision read is a `GET`. It returns whether a token is saved plus its current revision, and no token. The dialog enables Save and Remove only after this fresh read, which replaces today's key-protected status read. It is not scheduled by live reconciliation: it reaches the guest, and `push-agent-activity-live` already keeps provider-status reads that reach the VM off those schedulers. Codex `status` polls live sign-in progress and must stay a `POST` with exact `Origin` and CSRF (not a `GET` and not cached in `idempotency_records`) because `CodexAccount.action('status', loginId)` can complete and promote an approved login or cancel an expired pending login. The dialog owns that poll. The new command routes are ordinary intake commands, so they take the write gate, the history id and the client level. They are not a bypass the way `/personal-runner` is.

The shape check for a Claude token stays in the browser and is repeated on the guest, as `credential-http.ts` does now (`sk-ant-oat01-…`, API keys named and not sent).

### The HTTP listener, proxy and tunnel go away after the UI has moved

The first delivery adds the command path while `managementServer` still listens, so a browser that still posts to `/personal-runner` keeps working. The second switches the dialogs and adds the source check and the transport refusal. The third removes the listener, the Vite proxy (`personalManagementFlag` in `tooling/dev/settings.cjs` and `tooling/dev.cjs`, proxy rules in `tooling/dev/ui.cjs`) and the SSH forwards (`tooling/dev/vm.cjs`), updates guest provisioning (`tooling/deployment/bridge/personal-claude.sh`, `personal-codex.sh`, `SERVICE_MOUNTS` and origin/key checks in `tooling/dev/vm-provision.cjs`, and `tooling/dev/vm-setup.cjs`) to drop the published management ports, `INTAKE_OPERATOR_ORIGIN`, the `/run/operator` bind mount and the `operator-key.sh` requirement, and updates `tooling/deployment/tests/test_operator_key.py`.

`credential-main.ts` opens `managementServer` before `startStatusService` because the server creates the Claude store the status read opens. After the listener is gone, that process still creates the store before status opens it read-only. The retired name `INTAKE_PERSONAL_MANAGEMENT` stays refused. Its hint no longer names `INTAKE_RUN_AGENTS_IN_VM`, because that switch no longer turns a credential proxy on; the message says the name is unused.

Existing key files are left in place and are not deleted. `tooling/deployment/bridge/operator-key.sh` stays on disk in case an older guest image rolled back onto a fresh machine still needs its key file format, but new setup and refresh do not call it and do not create or require a key. A missing or mismatched key does not fail `pnpm dev` or `pnpm vm:setup`. An older guest image rolled back onto a machine that still has the file can still start its listener; a setup made after this change has no key, so that rollback needs one created again. The browser policy and pairing are unchanged. Guest services are not reprovisioned merely because the browser origin changed, because that origin was an input to the management listener only.

`pnpm codex:login` is untouched. It does not call the guest listener.

## State, authority and failure behavior

Anyone who can send a Settings command can change subscription credentials. That is the app's existing authority: exact origin and the per-start CSRF token, in single-operator development mode.

```text
dialog -- intake API (Origin, CSRF) --> API -- AEAD pg_notify (shared listener) --> session worker -- paired command socket (via relay.mjs) --> credential process
dialog -- GET /api/v1/agents/provider-status --> API -- HMAC pg_notify --> session worker -- status socket (via relay.mjs) --> credential process
```

The second path stays read-only. The first carries the token or the sign-in action encrypted between API and worker and returns no token.

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Idempotency claim | A mutating command in progress. Semantic bytes only, not a success | The short locked transaction before the guest call | Replaced when the guest's acknowledgement is retained, or cleared on a refusal or after the deadline | A second request with the same key | Two requests do not both call the guest. A claim is not a successful outcome. |
| Idempotency semantic bytes | Action, revision or login id, and a token digest when a token was submitted (mutating commands only: Claude `save`/`remove`, Codex `start`/`cancel`/`disconnect`) | The claim, then `idempotent` after the guest acknowledges | Existing idempotency retention | The locked check before the guest call, and `idempotent` on replay | The token itself is not stored. A different digest under the same key conflicts. A completed row wins. Claude's revision read and Codex `status` do not write rows. |
| Idempotency response | Outcome and new revision, or the Codex dialog state and login id (mutating commands only) | The acknowledgement, replacing the claim | Existing idempotency retention | The dialog, on replay | No Claude token, access token, refresh token or device user code. Refusals are not retained. |
| Accepted command request id | A ciphertext the worker has already accepted, until `expires_at` | The worker, on admit | Expiry, or a worker restart | The command listener | The same message calls the guest once while the process stays up. A restart clears the set. |
| Guest Claude store | The subscription token and its revision | Guest save and remove, as today | Guest remove, or a later save | Guest launches and the credential read | Unchanged store. A stale revision does not write. |
| Guest Codex account | The ChatGPT login, including a pending device code | Guest start, status (completion/expiry), cancel and disconnect, as today | Cancel, disconnect, expiry | The command status and the display status | Display status still omits the device code |

A guest that is stopped, unpaired or on an image without the command endpoint refuses the change. Nothing is queued for later. Two saves at one revision: one is acknowledged, the other is stale. Closing the Codex dialog still does one final poll and cancels a login that is still pending. KI-018 remains that limit.

Logs, traces, notification payloads and live events do not include a plaintext token, the management key or a provider refresh token. The command body is not written to access logs, and the API-to-worker notification payload is AEAD-encrypted with the channel secret.

## Verification strategy

- Intake unit and process tests: the command socket accepts only the paired worker; no plaintext token crosses the API-to-worker channel; the same ciphertext calls the guest once, and a request past its deadline or beyond it is refused; a long command does not hold a per-request database pool connection; the worker listens on the status connection and the API listens on its new one-connection pool; save, stale revision, remove; Codex start, status (`POST` with Origin and CSRF, no idempotency row), final poll and cancel; a retained Codex start has no device user code; Claude's revision read is a `GET`, writes no idempotency row and is not a live-reconciliation request; a guest reply slower than 10 seconds still reaches the client; a timeout drops the late reply, keeps a write the guest already committed and is not success; an older image refuses; a second command while one is running is busy and queues nothing; mutating commands take the claim before the guest call and retain a digest with no token only after acknowledgement; a refusal is not retained; two requests with the same key do not both call the guest; a replay of a completed command does not call the guest.
- The existing credential HTTP tests cover the listener until the removal PR, then assert the listener is gone.
- Frontend tests: the dialogs have no key field; Save stays disabled until the credential read; a stale revision keeps the dialog open; closing the Codex dialog cancels a pending login; late answers are ignored. The device code shown after a remembered start comes from status. A source check fails a `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` or `EventSource` outside `write-gate.ts` and `LiveUpdates.tsx`. The transport refuses a target that is not the page origin under `/api/v1` before sending, including one carried on a `Request`. A lazy route chunk is allowed.
- Launcher and deployment tests: no proxy (`personalManagementFlag` removed) and no forwards of 14315 and 14317; provisioning drops published management ports, `INTAKE_OPERATOR_ORIGIN`, `/run/operator`, and the `operator-key.sh` call; setup and refresh proceed with a missing or mismatched operator key and do not change the files; an origin change does not by itself reprovision guest services.
- `pnpm test`, `pnpm contracts:check`, `pnpm lint:readability`, `pnpm test:intake:process` for the guest tier, `pnpm build` for frontend changes, `pnpm test:dev` for the launcher, `pnpm test:deployment` for the provisioning scripts, and typecheck and lint on the touched projects.
- Not claimed: a live Claude or ChatGPT sign-in. Tests use the existing fake guest. A live sign-in needs Mitch's go-ahead and is not part of this change.

## Migration, rollout and recovery

No database migration. The idempotency table is the one already used by commands.

Ship in three merges, in order. The command path lands while the listener still serves old pages. The frontend then stops calling it. The listener, proxy and tunnel go last, together with a runner image that no longer binds those ports. `pnpm dev` rebuilds a stale image before the relays start, so a development checkout does not stay on the old listener after the third merge. A packaged install updates the intake server, the frontend and the runner image together, as the deployment README already requires for provider status.

Rollback of the third merge's image onto a machine that still has the operator key file can start the old listener. Rollback of a setup that never had a key cannot, until a key is created. This change does not delete key files, so the first case keeps working.

## Risks and open decisions

None unresolved as product choices.

`agent-stage-inputs-outputs` already has a pending modification of "Processing switches select the profile", including the scenario "VM credential management", which still says the UI serves the credential proxy. This change does not copy that requirement while that delta is pending, so the two deltas do not collide. PR-C stays code and docs and does not edit `openspec/specs/`. Task 4 edits that scenario before overlap and archive. If `agent-stage-inputs-outputs` is still active, the edit is in that change's own delta and is recorded in its `notes.md`, so a later sync cannot copy the proxy sentence back. If that change has already synced, the edit is on the landed text. Same-capability warnings from `load-inventory-details-on-demand`, `catch-version-skew-early` and `name-agent-failure-causes` are different requirements; whichever syncs second keeps its own text.

`push-agent-activity-live` still describes the direct `/personal-runner` routes as covered only by the client write-gate latch, and `tooling/tests/dev-ui-no-database.test.cjs` still asserts that the dev UI proxies `/personal-runner` to a stand-in runner. The new credential routes are ordinary intake commands. Whichever of that change and this change's PR-C lands second updates the other's text and that test.

A worker restart clears the accepted-request set, so a captured command can be replayed until its deadline. KI-018 stays a known limit of cancel-by-login-id. The token crosses the intake API in the request body for one command; that is the paste the operator already makes, and it is not retained. A replay record holds a digest, which is a verifier and not the token.
