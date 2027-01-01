# shared-vm-execution delta

## ADDED Requirements

### Requirement: Credential changes go through the paired worker

The intake server SHALL be the only component that asks a guest to change a Claude token or a ChatGPT sign-in. The request SHALL use a command endpoint open only to the authenticated paired worker, not the status endpoint, and it SHALL NOT accept a management key. A stale revision SHALL NOT write. The answer SHALL carry no token. A guest without that endpoint SHALL refuse the change. One dispatch key SHALL reach the guest at most once while the worker process stays up.

#### Scenario: Save at the current revision

- **GIVEN** a paired guest with a Claude token at a known revision
- **WHEN** an authorized command saves a new token with that revision
- **THEN** the guest stores the new token, later launches use it, and the answer names the new revision and contains no token

#### Scenario: Stale revision

- **GIVEN** a Claude token replaced since the command's revision was read
- **WHEN** the save reaches the guest
- **THEN** the guest refuses it, the stored token is unchanged, and the answer is not success

#### Scenario: Answer lost after the guest saved

- **GIVEN** a save the guest stored, whose acknowledgement never reached the server
- **WHEN** the command's deadline passes
- **THEN** the server drops the late reply, does not report success and does not remember the command as saved, the guest keeps the token it already stored, and a following credential read shows that new revision

#### Scenario: Start cleans up an expired attempt

- **GIVEN** a Codex login that has expired and has not yet been cleaned up
- **WHEN** an authorized start reaches the guest
- **THEN** the expired attempt is cleaned up, no new sign-in starts, the answer is not success, and nothing is remembered as a started login

#### Scenario: Same key after the guest was called

- **GIVEN** a mutating command whose guest call has started, and no completed receipt
- **WHEN** the same idempotency key is presented again, including as a new message after the lock was released
- **THEN** the guest is not called again and the answer is not success

#### Scenario: Same status poll again

- **GIVEN** a Codex status poll that can complete or cancel a login
- **WHEN** that same poll is presented again
- **THEN** the guest is not called again, the poll response is not stored, the dispatch key is kept, and the next scheduled poll uses a new key

#### Scenario: Replayed command

- **GIVEN** a credential command the server has already completed
- **WHEN** the same idempotency key is presented again with the same payload
- **THEN** the server returns the remembered outcome, a Claude revision or the Codex state and login id, does not call the guest again, and the remembered record contains no token

#### Scenario: Older guest image

- **GIVEN** a paired guest image without the command endpoint
- **WHEN** the server asks it to save a token
- **THEN** the change is refused, the stored token is unchanged, and the dialog can say the agent VM needs an update

#### Scenario: Not the paired worker

- **GIVEN** a caller that is not the authenticated paired worker
- **WHEN** it sends a credential command
- **THEN** the guest refuses it and changes nothing

#### Scenario: The same command message again

- **GIVEN** a credential command message the worker has already accepted
- **WHEN** that same message is delivered again before it expires
- **THEN** the guest is not called again

#### Scenario: A command already running

- **GIVEN** a Codex command in progress on the command endpoint
- **WHEN** a second command arrives
- **THEN** it is refused as busy, nothing is queued, and the first command is unchanged

### Requirement: No browser-facing credential listener

The guest SHALL NOT serve `/personal-runner/claude` or `/personal-runner/codex`. A request to either path on the guest SHALL NOT be able to save, remove or sign in a credential.

#### Scenario: The old management paths

- **GIVEN** a guest image from this change
- **WHEN** a client requests `/personal-runner/claude` or `/personal-runner/codex` on the guest
- **THEN** no credential changes, and no management listener accepts the request

## MODIFIED Requirements

### Requirement: Personal Claude subscription token

Only an authorized Settings command SHALL be able to set, replace and remove a masked write-only CLAUDE_CODE_OAUTH_TOKEN in Agent Settings. Reads SHALL expose configuration status only. The credential SHALL be stored privately in the VM and supplied exclusively to Claude subscription execution. Secret material SHALL be excluded from persistent application state, telemetry, error echoes, image layers and client storage.

#### Scenario: Replace or remove a credential

- **WHEN** a revision-checked credential operation is acknowledged by the paired runner
- **THEN** future eligible launches use the new state, the field clears, and stale edits fail without changing the secret

#### Scenario: Guest unavailable

- **WHEN** the operator submits a token while the paired runner is unreachable
- **THEN** settings report a retryable failure without persisting the payload for later delivery or claiming success

#### Scenario: Save and reopen

- **WHEN** an authorized operator explicitly saves a token through the intake API
- **THEN** the input clears after acknowledgement, reopening shows "Token saved", and the value is absent from read responses, browser persistence, events, logs, traces, app databases, backups and images

#### Scenario: Replace or remove safely

- **WHEN** the operator replaces or removes the current credential
- **THEN** future Claude subscription launches use the new state, independent Codex and API-key routes receive no token, and removal prevents new token-backed sessions until reconfigured

#### Scenario: Management refusal

- **WHEN** the VM is offline, the command is not an authorized Settings command, or the write has a stale revision
- **THEN** the operation cannot report a successful write, never queues plaintext for later delivery, and reveals no token

#### Scenario: Expired token

- **WHEN** Claude rejects the supplied credential
- **THEN** the session reports login required with a bounded diagnostic and incurs no automatic retry or switch to API billing

### Requirement: ChatGPT sign-in for the runner

Agent Settings SHALL support a runner-owned Codex device-code sign-in through the intake API. The operator SHALL see the verification URL and temporary user code, polling or receiving status until completion, expiry, cancellation or the sign-in dialog closing. Closing the dialog SHALL first make one final poll through the intake API, which completes a login already approved, then cancel a login still pending, so none is left for the read-only status to report as signing in indefinitely. Browser and application storage SHALL receive no provider access or refresh token.

#### Scenario: Approve from a different device

- **WHEN** the operator starts sign-in for the Pi worker and approves the displayed code on a phone
- **THEN** the matching guest confirms its ChatGPT account and stores the login privately for subsequent Codex sessions without requiring a phone-to-VM loopback callback

#### Scenario: Denied, expired or stale attempt

- **WHEN** a sign-in is denied, expires, is cancelled or reports completion for a superseded login ID
- **THEN** it cannot mark the selected worker connected or trigger inference or a billing fallback

#### Scenario: Closing the dialog mid-sign-in

- **GIVEN** a Codex device sign-in in progress in its dialog
- **WHEN** the operator closes the dialog
- **THEN** one final poll runs through the intake API, an approved login is completed, a login still pending is cancelled, and the card then reads the result

### Requirement: Status reads never change the guest

Each provider's display status read SHALL reach that provider's credential process through a status-only endpoint that accepts only the authenticated paired worker, needs no management key and offers no mutating action. The dialog's Codex status command is not this read. A timed-out read SHALL be abandoned on both sides. A provider whose service is missing, older, busy or times out SHALL read as unknown, independently of the other, never as signed out.

#### Scenario: Older guest

- **GIVEN** a paired guest image without the status capability
- **WHEN** the server reads provider status
- **THEN** it reports the status as unknown with the reason, and changes nothing on the guest

#### Scenario: Reading leaves sign-in untouched

- **GIVEN** a Codex device sign-in that has expired but not been cancelled
- **WHEN** the server reads provider status
- **THEN** it reports the sign-in state without cancelling, completing or otherwise changing the login

#### Scenario: Before any turn

- **GIVEN** a paired VM that has run no turns, with a Codex sign-in pending
- **WHEN** the server reads provider status
- **THEN** it reports Codex as signing in, and Claude's token as stored or not

#### Scenario: Older image after an upgrade

- **GIVEN** a guest store that recorded a save time, rolled back to an older guest image which then replaces the token
- **WHEN** the store is opened again by the newer image
- **THEN** it opens, the replaced token works, and no save time is shown, because the recorded time belongs to an older revision

#### Scenario: Not reachable from the browser

- **GIVEN** the browser, or any other caller that is not the authenticated paired worker
- **WHEN** it sends a request to a status-only path
- **THEN** it is refused, and only the authenticated paired worker reaches the status endpoints

#### Scenario: One provider times out

- **GIVEN** a deployment running both providers, where Codex's credential process doesn't answer
- **WHEN** the server reads provider status
- **THEN** Claude's status is reported, Codex reads as unknown because it timed out, and the abandoned Codex request's own work stops on the guest; only a background Codex check keeps running, until its own timeout
