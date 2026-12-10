## ADDED Requirements

### Requirement: Held credentials in the guest

The guest SHALL hold a checked Claude token, Claude or OpenAI API key, or ChatGPT sign-in without using it, where no turn, tool worker or model-list read can read it. Each hold SHALL have an opaque hold ID, its check time and an expiry one hour later. The guest SHALL keep at most four holds per kind, refuse a check beyond that, remove a hold only on its release, expiry or its save's apply, and never answer with the secret.

#### Scenario: A hold isn't used

- **GIVEN** Claude subscription turns running with the saved token, and a newer token checked and held
- **WHEN** a new Claude subscription turn starts before the page saves
- **THEN** it uses the saved token, and the held token reaches no turn

#### Scenario: Hold expires

- **GIVEN** an OpenAI key held 61 minutes ago
- **WHEN** a save prepares it
- **THEN** the guest refuses it as expired, the key in place is unchanged, and the held key is removed

#### Scenario: A second check keeps the first hold

- **GIVEN** a held Claude API key named in a draft
- **WHEN** another Claude API key is checked, and its hold is released when its dialog closes
- **THEN** the first hold is unchanged, and a save naming it puts it in place

#### Scenario: Too many holds

- **GIVEN** four held Claude API keys
- **WHEN** a fifth is checked
- **THEN** the check is refused as too many unsaved checks, and no hold is removed

#### Scenario: A turn can't read holds

- **GIVEN** a held Claude token and a held ChatGPT sign-in
- **WHEN** any Claude or Codex turn runs
- **THEN** its container mounts neither hold, nor any prepared save

### Requirement: Credentials are checked before they are held

The guest SHALL check a credential with its provider before holding it, with a request that starts no model turn and sends no user content: an API key or Claude subscription token against its provider's models endpoint, and a ChatGPT sign-in by completing the device flow and reading its account. A refusal SHALL hold nothing; only Anthropic's pinned refusal of OAuth there SHALL hold a Claude token checked by shape. An unreachable provider SHALL read as unavailable.

#### Scenario: A valid key

- **GIVEN** a Claude API key that Anthropic accepts
- **WHEN** the guest checks it
- **THEN** it calls only Anthropic's models endpoint with that key, holds the key, and answers with the hold ID, the check time and the number of models listed

#### Scenario: A refused key

- **GIVEN** an OpenAI key that OpenAI answers with 401
- **WHEN** the guest checks it
- **THEN** it answers refused, holds nothing, and the key is not written anywhere

#### Scenario: Provider unreachable

- **GIVEN** the provider's API does not answer within the check's time limit
- **WHEN** the guest checks a key
- **THEN** it answers unavailable, holds nothing, and doesn't report the key as refused

#### Scenario: A Claude subscription token

- **GIVEN** a `claude setup-token` token that Anthropic accepts
- **WHEN** the guest checks it
- **THEN** it calls only Anthropic's models endpoint, with the token as a Bearer credential and no beta header, through the Anthropic-only egress socket, holds the token, and answers with the hold ID, the check time and the number of models listed

#### Scenario: A revoked Claude subscription token

- **GIVEN** a token Anthropic answers with 401 as invalid
- **WHEN** the guest checks it
- **THEN** it answers refused and holds nothing

#### Scenario: Anthropic takes no OAuth token on the models endpoint

- **GIVEN** Anthropic answers the models endpoint's Bearer request with the refusal of OAuth tokens pinned from a recorded live answer
- **WHEN** the guest checks a Claude subscription token of the right shape
- **THEN** it holds the token checked by shape only, and the dialog says it is checked when a session first uses it

#### Scenario: An unknown 401

- **GIVEN** a 401 or 403 answer that doesn't match the pinned refusal, or no refusal pinned at all
- **WHEN** the guest checks a Claude subscription token
- **THEN** it answers refused and holds nothing

### Requirement: Committing held credentials

Only the intake server SHALL prepare, apply, abort or release a hold. Prepare SHALL lock the credential against other writers and change nothing in place. Apply, sent only after the save's settings commit, SHALL put the prepared change in place under the identity chosen at prepare. Abort SHALL return holds to held. Each SHALL be idempotent by save ID and step, with each step's outcome kept until the server forgets the save. Running turns SHALL keep their credential.

#### Scenario: Commit a held token

- **GIVEN** a Claude token in place at revision 7 and a held token
- **WHEN** the server prepares the hold for save S, commits the settings, and applies save S
- **THEN** the token in place is unchanged until apply, then the held token is in place at the revision chosen at prepare, and no answer contains a token

#### Scenario: Commit repeated

- **GIVEN** a step of save S already applied
- **WHEN** the same apply arrives again
- **THEN** the guest answers with the same revision and changes nothing

#### Scenario: An aborted save keeps its holds

- **GIVEN** two holds prepared for save S, and the settings write for save S failing
- **WHEN** the server aborts save S
- **THEN** nothing in place changed, both credentials are unlocked, both holds are held again with their original expiry, and a new save naming them can succeed

#### Scenario: A running Codex turn during a swap

- **GIVEN** a Codex subscription turn running with the current ChatGPT sign-in
- **WHEN** a held sign-in for another account is applied
- **THEN** the running turn keeps its sign-in until it ends, later turns use the new one, and the old sign-in's files are removed once no turn uses them

#### Scenario: Stale revision

- **GIVEN** a Claude token replaced since the prepare's revision was read
- **WHEN** the prepare reaches the guest
- **THEN** the guest refuses it, the token in place is unchanged, and the hold is kept until it expires

#### Scenario: Another writer while prepared

- **GIVEN** the Codex sign-in prepared for save S
- **WHEN** another scope's save prepares a Codex sign-in, or a legacy command or status poll would change the sign-in
- **THEN** each is refused as busy, as is a release of save S's hold, and nothing changes until save S is applied or aborted

#### Scenario: A crash during apply

- **GIVEN** the guest wrote save S's token in place and stopped before recording the step as applied
- **WHEN** save S's apply arrives again after a restart
- **THEN** the guest sees the prepared revision in place, records the step as applied, and changes nothing more

#### Scenario: A lost apply reply after a replacement

- **GIVEN** save S's token applied, its reply lost, and save T then replacing the token
- **WHEN** recovery sends save S's apply again with a fresh delivery
- **THEN** the guest answers applied from save S's recorded outcome and changes nothing

#### Scenario: A Codex crash between rename and link

- **GIVEN** save S's held ChatGPT sign-in renamed to its new generation, and the guest stopped before the `account` link changed
- **WHEN** save S's apply arrives again
- **THEN** the guest recognises the generation as save S's by its marker, switches the link, and records the step as applied

#### Scenario: Apply after a long outage

- **GIVEN** save S prepared, its settings committed, and the agent VM unreachable for three hours
- **WHEN** the VM is back and recovery applies save S
- **THEN** the prepared credential goes in place, though its hold's hour has passed

#### Scenario: A late prepare after abort

- **GIVEN** save S aborted
- **WHEN** a prepare for save S arrives from a request that lost ownership
- **THEN** the guest refuses it and nothing changes

### Requirement: API keys kept in the guest

For a shared-VM profile, a Claude and an OpenAI API key SHALL be kept privately in the guest, set only by applying a checked hold and never readable back. A key SHALL be used only for its check, its provider's API-key model-list reads and API-key turns, never by a subscription turn, the other provider, tool workers, logs or answers. Codex egress SHALL allow OpenAI's API host only for those uses.

#### Scenario: An API-key turn

- **GIVEN** Claude set to API key, with a key saved in the guest
- **WHEN** a Claude turn starts in the VM
- **THEN** it runs with that key and no subscription token, and Codex turns receive neither

#### Scenario: A plain-profile API-key turn

- **GIVEN** a plain VM profile with Codex set to an API key saved in the guest
- **WHEN** a Codex turn starts
- **THEN** it starts on an API-key lane with only that key mounted into the provider's turn container, and a manifest naming another route is refused

#### Scenario: A subscription turn can't read the key

- **GIVEN** a Claude API key in the guest
- **WHEN** a Claude subscription turn or a Codex turn runs
- **THEN** its container mounts no API key, and a Codex subscription turn's egress refuses OpenAI's API host, even with public pages on

#### Scenario: Key absent

- **GIVEN** Codex set to API key with no key in the guest
- **WHEN** a Codex turn is claimed
- **THEN** no turn starts and the attempt settles `waiting_for_login`

#### Scenario: Status answer

- **GIVEN** a Claude API key in the guest
- **WHEN** the server reads provider status
- **THEN** the answer says a key is saved, with its save time and its last check's time and outcome, and holds no part of the key

## MODIFIED Requirements

### Requirement: Personal Claude subscription token

Only a committed hold from an authorized Settings save SHALL be able to set, replace and remove a masked write-only CLAUDE_CODE_OAUTH_TOKEN in Agent Settings. Reads SHALL expose configuration status only. The credential SHALL be stored privately in the VM and used only for Claude subscription execution and Anthropic's models endpoint, for its check and model list. Secret material SHALL be excluded from persistent application state, telemetry, error echoes, image layers and client storage.

#### Scenario: Replace or remove a credential

- **WHEN** a revision-checked prepare and apply of a held token, or of a held removal, is acknowledged by the paired runner
- **THEN** future eligible launches use the new state, and stale prepares fail without changing the secret

#### Scenario: Guest unavailable

- **WHEN** the operator asks for a token to be checked while the paired runner is unreachable
- **THEN** settings report a retryable failure without persisting the payload for later delivery or claiming success

#### Scenario: Save and reopen

- **WHEN** an authorized operator saves a page holding a checked token through the intake API
- **THEN** the input clears after the check, reopening shows "Token saved", and the value is absent from read responses, browser persistence, events, logs, traces, app databases, backups and images

#### Scenario: Replace or remove safely

- **WHEN** the operator replaces or removes the current credential and saves the page
- **THEN** future Claude subscription launches use the new state, independent Codex and API-key routes receive no token, and removal prevents new token-backed sessions until reconfigured

#### Scenario: Management refusal

- **WHEN** the VM is offline, the command is not an authorized Settings command, or the prepare has a stale revision
- **THEN** the operation cannot report a successful write, never queues plaintext for later delivery, and reveals no token

#### Scenario: Expired token

- **WHEN** Claude rejects the supplied credential
- **THEN** the session reports login required with a bounded diagnostic and incurs no automatic retry or switch to API billing

### Requirement: ChatGPT sign-in for the runner

Agent Settings SHALL support a runner-owned Codex device-code sign-in through the intake API. The operator SHALL see the verification URL and temporary user code, polling or receiving status until completion, expiry, cancellation or the sign-in dialog closing. A completed sign-in SHALL be held, not put in place, until a page save applies it. A sign-in MAY be held while another account is signed in. Closing the dialog SHALL first make one final poll through the intake API, which completes a login already approved into a hold, then cancel a login still pending, so none is left for the read-only status to report as signing in indefinitely. Sign out SHALL be a held change applied by a page save. Browser and application storage SHALL receive no provider access or refresh token.

#### Scenario: Approve from a different device

- **WHEN** the operator starts sign-in for the Pi worker, approves the displayed code on a phone and saves the page
- **THEN** the matching guest confirms its ChatGPT account, holds it, and on apply stores the login privately for subsequent Codex sessions without requiring a phone-to-VM loopback callback

#### Scenario: Denied, expired or stale attempt

- **WHEN** a sign-in is denied, expires, is cancelled or reports completion for a superseded login ID
- **THEN** it cannot be held, mark the selected worker connected, or trigger inference or a billing fallback

#### Scenario: Closing the dialog mid-sign-in

- **GIVEN** a Codex device sign-in in progress in its dialog
- **WHEN** the operator closes the dialog
- **THEN** one final poll runs through the intake API, an approved login is held and then released because it wasn't added to the draft, a login still pending is cancelled, and the card then reads the status

#### Scenario: Sign out on save

- **GIVEN** Codex signed in and a draft holding a sign-out
- **WHEN** the page saves
- **THEN** the guest stops using the sign-in for new turns, keeps it for turns already running, and logs it out once they end

### Requirement: Model lists read without a provider turn

For a shared-VM profile, the session worker SHALL read each sign-in's model list in the guest with the credential turns use, sending no user message: Codex's subscription from the pinned CLI's catalogue requests, and Claude's subscription token and each API key from the provider's models endpoint. The read SHALL be bounded in time and size, and SHALL change no sign-in state.

#### Scenario: Codex with a ChatGPT sign-in

- **GIVEN** Codex signed in with ChatGPT in the guest
- **WHEN** the worker reads Codex's models
- **THEN** the guest answers from app-server `model/list` with each model's name, hidden flag, default effort and accepted efforts, no turn starts and the sign-in is unchanged.

#### Scenario: Claude with a subscription

- **GIVEN** a Claude setup token saved in the guest
- **WHEN** the worker reads Claude's models
- **THEN** the guest calls Anthropic's models endpoint with the saved token as a Bearer credential through the Anthropic-only egress socket, reading every page; the list holds each model's exact ID, name and accepted effort levels, is recorded as read from Anthropic's models API in the agent VM, and no CLI starts and no user message is sent.

#### Scenario: Claude's models endpoint takes no subscription token

- **GIVEN** Anthropic answers the guest's Bearer request with its refusal of OAuth tokens there
- **WHEN** the worker reads Claude's subscription models
- **THEN** the guest starts the pinned Claude CLI, sends only `initialize`, reads `models[]` with each model's accepted effort levels, and stops it. A reply that names models, all valid and none by its exact ID, which the pinned CLI gives for a setup token, is recorded as listing no models for this sign-in, and the built-in list is shown; an empty or invalid reply fails as before.

#### Scenario: Claude refuses the saved token

- **GIVEN** Anthropic answers the guest's Bearer request with any other 401 or 403
- **WHEN** the worker reads Claude's subscription models
- **THEN** the read fails as signed out, keeps the last good list, and does not fall back to the CLI.

#### Scenario: Claude with an API key

- **GIVEN** Claude set to an API key
- **WHEN** the worker reads Claude's models
- **THEN** on a host profile the read calls Anthropic's models API with the worker's key; in the shared VM the guest calls Anthropic's models API with the key in place there. An API-key read never sends the subscription token, and a held key that isn't in place is never used.

#### Scenario: Catalogue replies across versions

- **GIVEN** a guest and a worker where either is from before Claude's subscription list moved to the models endpoint
- **WHEN** the worker reads Claude's subscription models
- **THEN** the guest does the CLI read and answers in the earlier shape, the worker stores it as a CLI read, and neither side refuses the other.

#### Scenario: An API-key list from an older guest

- **GIVEN** a guest that doesn't advertise the version 2 catalogue reply
- **WHEN** the worker reads Claude's or Codex's API-key models
- **THEN** the read is recorded as unavailable from an outdated guest, never answered with the subscription list, and Settings shows the last stored or built-in list.

#### Scenario: Codex with an API key in the guest

- **GIVEN** Codex set to an API key, with a key in the guest
- **WHEN** the worker reads Codex's models
- **THEN** the guest lists the pinned Codex's built-in catalogue, marked by the IDs OpenAI's models endpoint gives for the key; without a key the read answers signed out.

#### Scenario: Guest without the catalogue read

- **GIVEN** a guest image without the model catalogue read
- **WHEN** the worker asks it for a model list
- **THEN** the read is recorded as unavailable from an outdated guest, and Settings shows the last stored or built-in list.

#### Scenario: Oversized or slow answer

- **GIVEN** a guest answer over the catalogue frame limit, or none within the read's time limit
- **WHEN** the worker reads it
- **THEN** the read fails, the reader process is stopped, and the last good list is kept.

### Requirement: Credential changes go through the paired worker

The intake server SHALL be the only component that asks a guest to check, hold, prepare, apply, abort or release a credential. The credentials are a Claude token, a Claude or OpenAI API key, or a ChatGPT sign-in. The request SHALL use a command endpoint open only to the authenticated paired worker, not the status endpoint, and it SHALL NOT accept a management key. A stale revision SHALL NOT write. The answer SHALL carry no token or key. A guest without that endpoint, or without held credentials, SHALL refuse the change. One dispatch key SHALL reach the guest at most once while the worker process stays up.

#### Scenario: Save at the current revision

- **GIVEN** a paired guest with a Claude token at a known revision and a held token
- **WHEN** an authorized page save prepares the hold with that revision, commits its settings and applies it
- **THEN** the guest puts the held token in place, later launches use it, and the answer names the new revision and contains no token

#### Scenario: Stale revision

- **GIVEN** a Claude token replaced since the prepare's revision was read
- **WHEN** the prepare reaches the guest
- **THEN** the guest refuses it, the stored token is unchanged, and the answer is not success

#### Scenario: Answer lost after the guest saved

- **GIVEN** an apply the guest carried out, whose acknowledgement never reached the server
- **WHEN** the command's deadline passes
- **THEN** the save's settings stay saved, its decision stays until the apply is confirmed, and the next apply answers with the same revision without a second change.

#### Scenario: Start cleans up an expired attempt

- **GIVEN** a Codex login that has expired and has not yet been cleaned up
- **WHEN** an authorized start reaches the guest
- **THEN** the expired attempt is cleaned up, no new sign-in starts, the answer is not success, and nothing is remembered as a started login

#### Scenario: Same key after the guest was called

- **GIVEN** a mutating command whose guest call has started, and no completed receipt
- **WHEN** the same idempotency key is presented again, including as a new message after the lock was released
- **THEN** the guest is not called again and the answer is not success

#### Scenario: Same status poll again

- **GIVEN** a Codex status poll that can complete a login into a hold or cancel it
- **WHEN** that same poll is presented again
- **THEN** the guest is not called again, the poll response is not stored, the dispatch key is kept, and the next scheduled poll uses a new key

#### Scenario: Replayed command

- **GIVEN** a credential command the server has already completed
- **WHEN** the same idempotency key is presented again with the same payload
- **THEN** the server returns the remembered outcome (a hold ID, a Claude revision, or the Codex state and login id), does not call the guest again, and the remembered record contains no token or key

#### Scenario: Older guest image

- **GIVEN** a paired guest image that doesn't advertise held credentials
- **WHEN** the operator checks a token or saves a credential change
- **THEN** the server sends it no command, the stored token is unchanged, and the dialog or Save bar says the agent VM needs an update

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

### Requirement: Read-only provider sign-in status

The intake server SHALL be able to read each VM provider's sign-in status without the management key:

- whether a Claude subscription token is stored (with its revision, and its save time where recorded);
- whether a Claude or OpenAI API key is stored, with its save time and its last check's time and outcome;
- whether Codex has a committed ChatGPT account or a sign-in in progress.

Each known state SHALL say when it was checked. Held credentials SHALL NOT appear as stored. The answer SHALL carry no token, account identifier, key or pairing material.

#### Scenario: Status without the key

- **GIVEN** a paired agent VM with a saved Claude token and Codex signed out
- **WHEN** the server reads provider status
- **THEN** it reports Claude saved with its revision and time, and Codex not signed in, and the response holds no token or account detail.

#### Scenario: VM unreachable

- **GIVEN** the agent VM is stopped or unpaired
- **WHEN** the server reads provider status
- **THEN** it reports the VM as unreachable rather than any provider as signed out.

#### Scenario: A held key

- **GIVEN** no Claude API key in place and one held
- **WHEN** the server reads provider status
- **THEN** it reports Claude's API key as not saved
