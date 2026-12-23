# Credential lifecycle

**Purpose** — Keep provider material separate from settings and status.

**Include** — Rules for guest status, sign-in commands, checked holds, activation, cleanup and readiness.

**Exclude** — Read [runtime authority](ARCHITECTURE.md) for supervisor recovery and [Processing](../processing/ARCHITECTURE.md) for input and job ownership.

## Read-only provider status

`GET /api/v1/agents/provider-status` (`providers/provider-status.service.ts`) reports each VM provider's sign-in status: Claude's token saved, with its save time where recorded, or not; Codex signed in or signed out; or unknown with a reason (`ProviderStatus` in the contracts).
Each known state carries `checked_at`, when the guest established it, and Codex's says whether a newer check is running (`refreshing`).
Unknown is never signed out. The answer carries no token, account, key or credential revision, so nothing can be saved with it.
A status read asks for no check: Check again is `POST /api/v1/agents/providers/{provider}/check`. `?credentials=true` adds, on a VM profile, the credentials in use for each sign-in method and `settings_revision`, the agent-settings revision they are at least as new as: `credentialStatus` (`credentials/credential-status.service.ts`) reads the revision and then the credentials in one transaction, and a save changes both in one transaction, so a save that commits between the two reads can only make the credentials newer than the stamp.
The Agents page uses a status only when its stamp is at least the settings revision it shows.

- **Guest:** each credential process (`credential-main.ts`, which calls `startCredentialProcess` in `credentials/credential-process.ts`) serves a status-only endpoint (`providers/provider-status.service.ts`, `credentials/credential-status.ts`) on a Unix socket in its container's private `/tmp`.
  It offers one read and no action (`bench-provider-status/3`). A request may name a version; otherwise it is about the kind's default.
  Every known answer names the version it is about, or none when nothing is saved or signed in, and the kind's default with the versions store's epoch and generation.
  Claude's read lists its token versions: saved, with the version's creation time, when the version exists, otherwise not saved.
  Codex's read (`CodexAccount.readStatus`) answers at once: signed out when there is no version to read, whether or not a login is pending; `busy` during a sign-in change; and otherwise the last completed check, with its age, since one `account/read` takes longer than a request may wait.
  A check runs `account/read` without a refresh, apart from any request: one at a time, started by a read when there is no result, the last check ended over 60 s ago, or by a `recheck` command, which is Check again (at most once per 5 s), and stopped, its account process killed and reaped, after 10 s; ages and intervals use the monotonic clock.
  While no check has succeeded and one is running, it answers `checking`. A failed check keeps the previous result and its age; with none, it answers `timeout` (its process confirmed gone) or `unavailable` and is retried after 5 s.
  The account logs `codex_account_check_retrying` with the error when checks start failing (a check stopped by a sign-in change is not a failure), and `codex_account_check_recovered` after the next good one.
  A check whose process isn't confirmed reaped starts no further check. A sign-in change stops a running check, rather than waiting for it, and forgets the last result, so the next read checks again at once.
  A read that ends before its directory lookup does starts no check. The guest gives each read at most 1.5 s, or less when the coordinator's request says so, and keeps 0.5 s of it for an abandoned read to stop: it answers `timeout` only once that cleanup (such as reaping the Codex account process) is confirmed, closes the connection unanswered when it isn't, and starts no read when the budget leaves no room for cleanup.
  It also stops its work when the connection closes; a Codex check is not that work and keeps running. The guest dates a Codex answer by its age (`age_ms`), so the coordinator dates it on its own clock.
  A read that fails other than by its abort answers `unavailable`, and the endpoint logs `provider_status_read_retrying` with the error once per run of failures, and `provider_status_read_recovered` at the next good read.
- **Transport:** each subscription relay keeps one status connection from that socket to the coordinator through `docker exec`, carrying opaque bytes.
  The credential process is the TLS client with the guest pairing identity, so only the paired coordinator can ask. The coordinator tells status connections from turn connections by their greeting (`bench-provider-status/3`). Its status service (`shared-vm/bridge/status-service.ts`) admits up to two of them per provider besides the turn connections, reads both providers in parallel within 1.8 s each, or the caller's shorter budget, sends every read the same request, has a Codex read asked to be alone share no read in flight, waits within its deadline for a status connection another read has borrowed (an absent one gets 0.5 s), and destroys a connection whose read runs out.
  The relay retries a status connection that fails or doesn't start within 15 s, stopping any pump it gave up on (with SIGKILL when SIGTERM isn't enough), with growing waits and without affecting its turns.
  Support is decided by each service's own connection, never by a turn guest's greeting flags: a status connection that greets with an earlier `bench-provider-status/` version is refused and marks its provider's status service outdated, until a version 3 connection for that provider is admitted.
  One rule for every service decides which greetings are earlier versions (`shared-vm/guest-services.ts`); a later version is not taken as an outdated guest.
  With no status connection, a provider reads `guest_outdated` while it is marked outdated, even with nothing else connected, then `vm_unreachable` when nothing paired is connected, and otherwise `service_unavailable`.
- **API to worker:** the API and the session worker share only the database and the Processing channel secret, so `providers/provider-status-channel.ts` sends the request and its reply as PostgreSQL notifications, each with an HMAC over its scope and request ID.
  Every database role can see notifications, so the reply carries only display states (`displayStatuses`). The worker remembers each accepted request ID until it expires, so a replay is answered at most once, and accepts at most 64 live requests.
  It passes what is left of a request's budget to the coordinator's read, and drops a reply, closing its connection, when the request expires first; shutdown waits for replies in flight.
  It listens on a connection from its own pool, which its role's connection limit leaves no room to add to; the API's 2 s covers taking a connection, the queries, the reply and cleanup, after which it reports `worker_unavailable` and closes a connection it isn't sure of.
  It reuses a read for 5 s by the monotonic clock, but never one whose Codex check hasn't finished or that couldn't read a provider (no reply, or an unknown state other than a profile with no VM), so a client waiting for that check or trying again reads the worker each time; The first read after a settings save or the check route (`invalidate`) neither reuses one nor joins one in flight, at the API, the worker (`alone` in the request) or, for Codex, the coordinator, since that read may predate the change.
  A worker with no VM bridge answers `not_configured`.
- **Last-session line:** `failures/sign-in-failures.service.ts` finds each provider's latest queued sessions in the scope, in either sign-in mode, and shows the line only when every one of them used the subscription and its current turn's retained provider error is Claude's `authentication_failed`, Codex's `unauthorized` or HTTP 401.
  A missing token, missing credentials or an unreachable guest don't count.
- **Summary read:** `GET /api/v1/agents/sign-in-failures` returns the same lines from stored sessions alone, asking neither the VM nor a provider, so live updates can refresh it on every hint; the provider-status response keeps its `last_sign_in_failure` unchanged.

## Credential commands

The intake API checks a credential into a hold and drives a ChatGPT sign-in, behind the same Origin and CSRF gate as every other command and with no management key (`credentials/credential-routes.ts`, `credentials/credential-holds.service.ts`; `credentials/credential-commands.service.ts` holds the locks, deadline and receipt they share).
`POST /api/v1/agents/credentials/holds` checks a token or key and holds it, `GET` on that path lists the holds, and `POST /api/v1/agents/credentials/holds/release` releases one.
`POST /api/v1/agents/credentials/holds/codex` starts or cancels a sign-in. `POST /api/v1/agents/credentials/holds/codex/status` polls one, and is a `POST` because a poll can complete or end it.
`POST /api/v1/agents/providers/{provider}/check` checks the version in use again. None of these routes puts a credential in use or removes one in use: only a [page save](#page-saves-and-readiness) does.
The Settings › Agents dialogs use these routes. The guest serves nothing to a browser: each credential process listens only on its Unix sockets to the coordinator (and Codex's on a loopback egress proxy inside its container), so `/personal-runner/claude` and `/personal-runner/codex` no longer exist.

- **Guest:** each credential process serves a command endpoint (`shared-vm/credentials/credential-command.ts`, `bench-credential-command/4`) on its own Unix socket in its container's private `/tmp`, as the TLS client with the guest pairing identity, so only the paired coordinator can send a command.
  It runs one command at a time and answers `busy` to another, queueing nothing. Claude's runner checks a token into a held version, checks a version again, lists the versions and deletes one.
  Codex's runs `CodexAccount.action` for a held sign-in's start, poll and cancel, and the same recheck, list and delete. Neither changes the kind's default, and a command an earlier build sent (Claude's `read`, `save` or `remove`; Codex's `status`, `start`, `cancel` or `disconnect`) is refused as malformed.
  Answers carry no token, and the guest checks the token's shape itself, since its image may not carry the contracts.
- **Transport:** each subscription relay carries a third connection for this socket, beside the status and catalogue ones, so a command of many seconds holds no status read.
  Key-command replies must match the requested credential kind and operation. For a command naming a credential version, a reply naming another version is also discarded as lost, since the guest may already have acted.
  The coordinator's command service (`shared-vm/bridge/command-service.ts`) admits up to two command connections per provider, lends one to one command at a time (`busy` while it is lent), and waits 0.5 s for an absent one.
  A command connection that greets with an earlier `bench-credential-command/` version is refused and marks its provider's command service outdated until a version 4 one is admitted.
  With no command connection, it answers `guest_outdated` while that mark stands, then `vm_unreachable` when nothing paired is connected and otherwise `service_unavailable`; an image with no command service at all still reads `service_unavailable` (#476).
  A command whose deadline passes before its send starts answers `service_unavailable`, and its connection goes back unused.
  Once the send has started, a passed deadline answers `timeout` and destroys the connection. The guest's work is not cancelled, so a check that commits stays, and a following list shows its version.
  A reply that arrives at or after the deadline is not taken. A connection lost once the send has started answers `lost`, since the guest may have acted; one lost before that answers `service_unavailable`.
- **API to worker** (`credentials/credential-command-channel.ts`): requests and replies are PostgreSQL notifications sealed with AES-256-GCM under a key derived from the Processing channel secret.
  The cleartext header (scope, request ID, dispatch key, `expires_at`) is the authenticated data, so no database role sees a token.
  The worker listens on the status listener's connection. It accepts each request ID once until it expires, by a clock that does not move backward, and keeps that set across a listener reconnect.
  It refuses a deadline further ahead than a command's budget allows. It records each dispatch key before the guest call and refuses that key again (`already_dispatched`) while the process runs.
  The API listens for replies on a connection of its own.
- **A check's model list** (`credentials/check-list.service.ts`, `check-list.repository.ts`, migration `0080`): a Claude check answers the models pages it read when they fit the answer and don't repeat the credential.
  The worker stores the normalised list in `agent_credential_check_list` before its reply, which says only whether it did, so the sealed notification stays under `pg_notify`'s limit.
  The hold reply carries the list. A save that adopts the hold writes it as the version's catalogue row with source `api` and the check time, unless a later list is there, and then requests the read it always does.
  Clean-up removes a list whose hold is deleted, or one no hold names 10 minutes after it was written. Codex and shape-only checks have none.
- **Once per key:** a mutating command takes an in-process set, then a session advisory lock on its own connection, before reading its receipt.
  It holds both until the receipt is inserted or the command ends without one, so two requests with one key never both reach the guest, in one API process or two.
  A stored receipt is returned without asking the guest. The guest is asked outside any transaction, and only its acknowledgement of that action is kept (`idempotency_record`, action `agent_credential`): a check's with the SHA-256 of the token or key and never the material, Codex's start with no device code.
  A refusal, a timeout or a lost answer keeps no receipt. A missing or lost answer for a change is `credential_outcome_unknown`, and the same key again is `credential_command_dispatched`, never success.
  A Codex start that only ended an expired attempt (the guest answers `expired`) is refused and keeps none; a cancel of its named attempt counts even when that attempt had expired.
  A poll keeps nothing, but carries its own key, since it can complete or end a login. Listing the holds takes no key.
- **Deadlines:** Claude's budget is 15 s and Codex's 90 s (`CREDENTIAL_COMMAND_BUDGET_MS`), counted on the monotonic clock from when the route is entered.
  The lock, the receipt read and the guest call share it, and a change keeps the last 3 s for its receipt write. A request is published only while its deadline and, for a change, its lock still hold, checked just before `pg_notify`; one that is not published answers `credential_unavailable`, since the guest was not asked.
  A reply arriving at or after the deadline is not taken. Each route keeps its connection open past the server's 10 s inactivity limit for the budget plus 5 s, and restores the limit when the response closes.
  The generated client waits 5 s more. The channel key needs a secret of at least 32 bytes: without one the API refuses every credential command and the worker opens none.

## Page saves and readiness

Migration `0077` separates checking a credential from using it. The API forwards a check to the worker. Only the paired guest stores the material.
The successful reply and its hold commit together. A hold lasts one hour. The four-hold limit applies separately to each provider and authentication method.
Cancelling a draft releases its hold. A poll can recover an existing live hold, but cannot extend it or reopen a released one.

Every settings save is a whole-page save, marked `page_save: 1`, and is validated as one page. A save's `credentials` name the holds to put in use and the credentials to remove, and nothing else changes which credential is in use.
The page transaction locks the settings scope first, then the VM credential choices. Pruning, replay, watermark and revision checks precede validation.
Adoption, retirement, provider settings and the receipt commit together. Only a confirmed save clears the API status cache.
The worker can recover a pending catalogue read after a lost notification.

The coordinator resolves the provider and authentication from the sealed input. At dispatch, an absent in-use row selects the guest default.
A null selection stops the turn before it requests a lane. A concrete selection requests that version only. The slot transaction records the mounted version under the attempt and turn count.
The turn's original command remains the source for probes.

The worker records observations of the guest default independently for each method. Within a store epoch it compares generation.
Across resets it compares request order, allocated before sending, with a new range on worker restart. The signed status channel carries the version a result concerns.
Host workers send only two key-presence booleans. No key value crosses that channel.

A provider status read with `credentials=true` includes the subscription version and the selected API key's status and check time.
The key's status is one worker command; while the worker answers busy, because another command for that provider is running, the API asks again every 250 ms within the 2 s status deadline, stopping once the worker would have no time to answer (`credentials/key-status-ask.ts`), so a read that overlaps another does not lose a refusal.
Readiness reads key status the same way. The API discards results for a displaced key. Older clients omit this query and keep their existing response.
An explicit Claude subscription check records its version and result in `agent_token_check`. Request order prevents a late reply replacing a newer result.

`GET /api/v1/agents/readiness` combines saved settings with known credential states and sign-in failures for the same route and version.
It reads the settings and current selections after guest I/O in one snapshot. A refusal from a displaced credential cannot follow the user to a new one.
A failed status read alone proves nothing. The historical session warning still follows the subscription-only rule above.

Cleanup runs on worker startup, command reconnection and a ten-minute timer. Settings and readiness reads, releases and saves request a pass.
Requests within a minute coalesce. Listing and deletion happen outside the database lock. The worker claims eligible records under the same lock as adoption.
It retries a lost delete acknowledgement, preserves live holds and waits ten minutes after retirement. The keeper can refuse deletion while a turn still owns the mount.
