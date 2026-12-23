## ADDED Requirements

### Requirement: Held credentials in the guest

The guest SHALL keep each checked Claude token, API key, or ChatGPT sign-in as a version with an opaque ID and its owning database's `owner_id` (none for imported or legacy versions), never renamed, overwritten or answered with its secret, and SHALL delete a version only when its owning database asks. A held credential SHALL be a version no save has chosen, up to four per kind for one hour. No turn, tool worker or model-list read SHALL use a version unless asked for it.

#### Scenario: A hold isn't used

- **GIVEN** Claude subscription turns running with the saved token, and a newer token checked and held
- **WHEN** a new Claude subscription turn starts before the page saves
- **THEN** it uses the saved token, and the held token reaches no turn

#### Scenario: Hold expires

- **GIVEN** an OpenAI key held 61 minutes ago
- **WHEN** a save chooses it
- **THEN** the save is refused as the hold expired, the key in use is unchanged, and the held key's version is deleted by a later clean-up

#### Scenario: A second check keeps the first hold

- **GIVEN** a held Claude API key named in a draft
- **WHEN** another Claude API key is checked, and its hold is released when its dialog closes
- **THEN** the first hold is unchanged, and a save naming it puts it in use

#### Scenario: Too many holds

- **GIVEN** four held Claude API keys
- **WHEN** a fifth is checked
- **THEN** the check is refused as too many unsaved checks, and no hold is removed

#### Scenario: A turn can't read holds

- **GIVEN** a held Claude token and a held ChatGPT sign-in
- **WHEN** any Claude or Codex turn runs
- **THEN** its container mounts only the version its start line selected, and neither hold

### Requirement: Credentials are checked before they are held

The guest SHALL check a credential with its provider before holding it, with a request that starts no model turn and sends no user content: an API key or Claude subscription token against its provider's models endpoint, and a ChatGPT sign-in by completing the device flow and reading its account. A refusal SHALL hold nothing; only Anthropic's pinned refusal of OAuth there SHALL hold a Claude token checked by shape. An unreachable provider SHALL read as unavailable.

#### Scenario: A valid key

- **GIVEN** a Claude API key that Anthropic accepts
- **WHEN** the guest checks it
- **THEN** it calls only Anthropic's models endpoint with that key, holds the key, and answers with the hold ID, the check time, the number of models listed and the listed models, cut to the fields a catalogue read keeps

#### Scenario: A list too large for the answer

- **GIVEN** a key Anthropic accepts whose model list, cut to the catalogue's fields, would not fit the catalogue frame limit
- **WHEN** the guest checks it
- **THEN** it holds the key and answers with the count and no list, and the card waits for Save for that key's list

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
- **THEN** it calls only Anthropic's models endpoint, with the token as a Bearer credential and no beta header, through the Anthropic-only egress socket, holds the token, and answers with the hold ID, the check time, the number of models listed and the listed models, cut to the fields a catalogue read keeps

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

A page save SHALL choose which version each credential kind uses, or none, in the same Postgres transaction as its settings, under one revision check; nothing in the guest SHALL change for a save. Each turn SHALL mount only the version named when it was dispatched, and keep it until it ends. The guest SHALL refuse to delete a version a running turn uses.

#### Scenario: Commit a held token

- **GIVEN** a Claude token in use and a held token in a draft
- **WHEN** the page saves
- **THEN** the save's transaction records the held token's version as in use, turns dispatched after it use the held token, and no answer contains a token

#### Scenario: Commit repeated

- **GIVEN** a save that committed and whose answer was lost
- **WHEN** the same save ID arrives again with the same page
- **THEN** its receipt answers it, and nothing changes again

#### Scenario: A running Codex turn during a swap

- **GIVEN** a Codex subscription turn running with the ChatGPT sign-in in use
- **WHEN** a save puts a sign-in for another account in use
- **THEN** the running turn keeps its sign-in until it ends, later turns use the new one, and once no turn uses the old one, clean-up logs it out and deletes it, unless it is the guest's shared default, which stays

#### Scenario: Delete while a turn uses the version

- **GIVEN** a replaced Claude token version that this database owns and a running turn still uses
- **WHEN** the server's clean-up asks the guest to delete it
- **THEN** the guest refuses, and a later clean-up deletes it after the turn ends

#### Scenario: A lost check answer

- **GIVEN** a check whose version the guest stored with the calling database's `owner_id` but whose answer never reached that server
- **WHEN** an hour has passed
- **THEN** that owning database's clean-up deletes the version, no other database's clean-up can delete it, and no save could have chosen it

#### Scenario: Two databases share one agent VM

- **GIVEN** two intake databases A and B paired with the same agent VM, with an unowned shared default version, an active version owned by B that is over an hour old, and a retired version owned by A
- **WHEN** A saves a replacement moving off the default and runs clean-up
- **THEN** A deletes only its own eligible versions, B's active version and the shared default survive A's clean-up, and the guest refuses any delete naming a version owned by another database or the shared default

#### Scenario: A launcher dies while its turn starts

- **GIVEN** a turn whose launcher is killed after asking for its container and before the container exists
- **WHEN** clean-up asks the guest to delete that turn's version, or a refresh drains the VM
- **THEN** the guest refuses the delete and the drain waits until the turn keeper reports the container created and removed, or never created

#### Scenario: Remove while the agent VM is offline

- **GIVEN** Codex on and the default provider, Claude off with its token in use, and the agent VM stopped
- **WHEN** the operator removes Claude's token and saves
- **THEN** the save succeeds without calling the guest, no new turn uses the token, and once the VM is back, clean-up deletes its version, unless it is the guest's shared default, which stays

#### Scenario: Two scopes change one credential

- **GIVEN** two settings scopes on one agent VM, each saving a different Claude token at once
- **WHEN** both saves commit
- **THEN** they commit one after the other, the later token is in use for both scopes' new turns, and each save validated against the credential in use when it committed

### Requirement: API keys kept in the guest

The guest SHALL keep Claude and OpenAI API keys private and never return or log them. Only a page save SHALL put a checked version in use. A key SHALL serve only its own provider's checks, API-key lists and API-key turns. Only the turn container running that provider SHALL mount its selected key version read-only. Codex egress SHALL allow OpenAI's API host only for those uses.

#### Scenario: An API-key turn

- **GIVEN** Claude set to API key, with a key saved in the guest
- **WHEN** a Claude turn starts in the VM
- **THEN** it runs with that key and no subscription token, and Codex turns receive neither

#### Scenario: A plain-profile API-key turn

- **GIVEN** a plain VM profile with Codex set to an API key saved in the guest
- **WHEN** a Codex turn starts
- **THEN** it starts on an API-key lane with only that key mounted into the provider's turn container, and a manifest naming another route is refused

#### Scenario: A tool-profile API-key turn

- **GIVEN** a tool turn dispatched with a checked key version
- **WHEN** the keeper starts the worker, paired supervisor and egress sidecar
- **THEN** only the tool worker mounts that version, and only its selected provider child receives the matching API key in its environment

#### Scenario: A subscription turn can't read the key

- **GIVEN** a Claude API key and an OpenAI API key in the guest
- **WHEN** a Claude or Codex subscription turn runs, or a Codex API-key turn runs
- **THEN** a subscription turn's container mounts no API key and a Codex subscription turn's egress refuses OpenAI's API host, even with public pages on; a Codex API-key turn mounts only the OpenAI key version its turn command names, never the Claude key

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

Only an authorized Settings save choosing a checked version SHALL be able to set, replace and remove a masked write-only CLAUDE_CODE_OAUTH_TOKEN in Agent Settings. Reads SHALL expose configuration status only. The credential SHALL be stored privately in the VM and used only for Claude subscription execution and Anthropic's models endpoint, for its check and model list. Secret material SHALL be excluded from persistent application state, telemetry, error echoes, image layers and client storage.

#### Scenario: Replace or remove a credential

- **WHEN** a revision-checked page save choosing a held token, or removing the token, commits
- **THEN** future eligible launches use the new state, and a save at a stale settings revision fails without changing which token is in use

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

- **WHEN** the VM is offline while a check runs, the command is not an authorized Settings command, or the save has a stale revision
- **THEN** the operation cannot report a successful write, never queues plaintext for later delivery, and reveals no token. A page save needs no guest and can succeed while the VM is offline.

#### Scenario: Expired token

- **WHEN** Claude rejects the supplied credential
- **THEN** the session reports login required with a bounded diagnostic and incurs no automatic retry or switch to API billing

### Requirement: ChatGPT sign-in for the runner

Agent Settings SHALL support a runner-owned Codex device-code sign-in through the intake API. The operator SHALL see the verification URL and temporary user code, polling or receiving status until completion, expiry, cancellation or the sign-in dialog closing. A completed sign-in SHALL be held, not put in use, until a page save chooses it. A sign-in MAY be held while another account is signed in. Closing the dialog SHALL ask the guest once, through the intake API, to cancel a login still pending. Starting a held sign-in (`start_sign_in_hold`) while a held sign-in's login that this database started is still pending SHALL ask the provider to cancel that login, abandon it and its staging home whether or not the provider answers, and start the new one, so a cancel that never arrived leaves nothing that blocks the next sign-in or that the read-only status reports as signing in indefinitely. A start SHALL NOT end a live login another database started; it is refused, and that login is unchanged. A start that finds another database's login expired SHALL clean that login up and start nothing. Sign out SHALL be a held change made by a page save. Browser and application storage SHALL receive no provider access or refresh token.

#### Scenario: Approve from a different device

- **WHEN** the operator starts sign-in for the Pi worker, approves the displayed code on a phone and saves the page
- **THEN** the matching guest confirms its ChatGPT account and keeps it privately, and once the page saves, subsequent Codex sessions use it, without requiring a phone-to-VM loopback callback

#### Scenario: Denied, expired or stale attempt

- **WHEN** a sign-in is denied, expires, is cancelled or reports completion for a superseded login ID
- **THEN** it cannot be held, mark the selected worker connected, or trigger inference or a billing fallback

#### Scenario: Closing the dialog mid-sign-in

- **GIVEN** a Codex device sign-in in progress in its dialog
- **WHEN** the operator closes the dialog
- **THEN** one cancel is sent through the intake API, a login still pending is abandoned with its staging home, and the card then reads the status

#### Scenario: Signing in again after a cancel was lost

- **GIVEN** a held sign-in's device login that this database started with `start_sign_in_hold` is still pending, because its dialog's cancel never reached the guest
- **WHEN** the operator starts a held sign-in
- **THEN** the guest asks the provider to cancel the pending login, abandons it and its staging home, and answers with a new code, and a later poll or cancel for the old login, which never completed, reads as expired and leaves the new login pending

#### Scenario: A completed sign-in's lost answer, with a new login pending

- **GIVEN** a login that a poll completed into a held sign-in whose answer was lost, and a new login this database has since started
- **WHEN** the completed login is polled again
- **THEN** the guest answers the same held sign-in, and the new login stays pending

#### Scenario: The provider does not cancel the replaced login

- **GIVEN** this database's held sign-in login is pending, and the provider's cancel fails or times out
- **WHEN** the operator starts a held sign-in
- **THEN** the guest still abandons the old login and its staging home, so nothing can complete it into a version, and answers with a new code

#### Scenario: Another database's pending login

- **GIVEN** a device login another database started on the same agent VM is pending
- **WHEN** this database starts a sign-in
- **THEN** the start is refused and the other database's login is unchanged

#### Scenario: Another database's expired login

- **GIVEN** a device login another database started on the same agent VM has expired and has not yet been cleaned up
- **WHEN** this database starts a sign-in
- **THEN** the expired login is cancelled and abandoned, no sign-in starts, and the answer is not success

#### Scenario: Sign out on save

- **GIVEN** Codex signed in and a draft holding a sign-out
- **WHEN** the page saves
- **THEN** new turns stop using the sign-in, turns already running keep it, and once none uses it, clean-up logs it out and deletes it, unless it is the guest's shared default, which stays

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

#### Scenario: A guest catalogue from before this change

- **GIVEN** a worker from this change and a guest image from before it
- **WHEN** the worker reads Claude's or Codex's models, by either sign-in method
- **THEN** the worker admits no catalogue connection of the earlier version, the read is recorded as unavailable from an outdated guest, never as another method's list, and Settings shows the last stored or built-in list.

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

The intake server SHALL be the only component that asks a guest to check, confirm, list or delete a credential version. The credentials are a Claude token, a Claude or OpenAI API key, or a ChatGPT sign-in. The request SHALL use a command endpoint open only to the authenticated paired worker, not the status endpoint, and it SHALL NOT accept a management key. A save at a stale revision SHALL NOT change which version is in use. The answer SHALL carry no token or key. A guest without that endpoint or without credential versions SHALL refuse a check. A page save SHALL need no guest. One dispatch key SHALL reach the guest at most once while the worker process stays up.

#### Scenario: Save at the current revision

- **GIVEN** a paired guest with a Claude token in use and a held token
- **WHEN** an authorized page save at the current revision chooses the held token
- **THEN** later launches use it, the save makes no guest call, and no answer contains a token

#### Scenario: Stale revision

- **GIVEN** settings saved by another tab since this page's revision was read
- **WHEN** this page saves a held token
- **THEN** the save is refused as a conflict, the token in use is unchanged, and the answer is not success

#### Scenario: Answer lost after the guest saved

- **GIVEN** a check the guest carried out, storing a version, whose answer never reached the server
- **WHEN** the command's deadline passes
- **THEN** the dialog says the check didn't finish and nothing is held, no save can choose that version, and the server's clean-up deletes it after an hour.

#### Scenario: Start cleans up an expired attempt

- **GIVEN** a Codex login another database started that has expired and has not yet been cleaned up
- **WHEN** an authorized start from this database reaches the guest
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
- **THEN** the server returns the remembered outcome (a hold ID, or the Codex state and login id), does not call the guest again, and the remembered record contains no token or key

#### Scenario: Older guest image

- **GIVEN** a paired guest image that doesn't advertise held credentials
- **WHEN** the operator checks a token or key, or starts a ChatGPT sign-in
- **THEN** the server sends it no command, nothing is held, the credentials in place are unchanged, and the dialog says the agent VM needs an update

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

- whether a Claude subscription token is stored (with its save time where recorded);
- whether a Claude or OpenAI API key is stored, with its save time and its last check's time and outcome;
- whether Codex has a committed ChatGPT account. A pending sign-in is reported to its dialog's polls, not here.

Each known state SHALL say when it was checked. Held credentials SHALL NOT appear as stored. The answer SHALL carry no token, account identifier, key or pairing material. A guest that greets with an earlier status protocol SHALL read as outdated, not as signed out.

#### Scenario: Status without the key

- **GIVEN** a paired agent VM with a saved Claude token and Codex signed out
- **WHEN** the server reads provider status
- **THEN** it reports Claude saved with its time, and Codex not signed in, and the response holds no token or account detail.

#### Scenario: VM unreachable

- **GIVEN** the agent VM is stopped or unpaired
- **WHEN** the server reads provider status
- **THEN** it reports the VM as unreachable rather than any provider as signed out.

#### Scenario: A held key

- **GIVEN** no Claude API key in place and one held
- **WHEN** the server reads provider status
- **THEN** it reports Claude's API key as not saved

#### Scenario: Guest image from before the status protocol

- **GIVEN** a guest whose status service greets with an earlier protocol version
- **WHEN** the server reads provider status
- **THEN** it reports the guest as outdated, and no provider as signed out.

### Requirement: Codex checks stop and are forgotten

A background Codex check SHALL run for one sign-in version and stop at its own timeout, its account process killed and reaped. A failed check SHALL keep the previous result for that version with its time, or read as unknown when there is none. A result SHALL count only for the version it ran on. When a status read names another version, or that version is deleted, a running check of the old version SHALL stop rather than be waited for.

#### Scenario: A Codex check times out

- **GIVEN** a Codex account check of the version in use that never answers
- **WHEN** its timeout passes
- **THEN** its account process is gone, and Codex reads as that version's previous result with its time, or as unknown because it timed out when there was none.

#### Scenario: Sign-in change during a check

- **GIVEN** a Codex check of version A in progress
- **WHEN** a save chooses version B or none, and the next status read names it
- **THEN** the check of A stops without being waited for, its result is never reported for B, and B is checked afresh. Completing a held login creates a version and stops no check.

### Requirement: Relays carry concurrent turns

A provider's relay SHALL carry up to its turn capacity (`INTAKE_VM_RELAY_TURNS`, 1–8, default 8) of turn connections at once. A current relay SHALL keep that capacity as open offers and launched lanes, and SHALL NOT keep a ready guest while idle. A turn connection that was not started from a lane offer, such as an older relay's ready guest, SHALL be refused. The coordinator SHALL admit every relay's turns at full capacity, apart from status and catalogue connections.

#### Scenario: Two turns for one provider

- **GIVEN** a session limit of 2 and one tool-capable Claude relay
- **WHEN** two Claude sessions start turns at about the same time
- **THEN** both turns run at once on separate guest connections, and neither fails

#### Scenario: Idle relay

- **GIVEN** a relay with no turns running
- **WHEN** it has connected
- **THEN** it holds one open offer and no guest containers

#### Scenario: Capacity reached

- **GIVEN** a relay with turn capacity 1 carrying a running turn
- **WHEN** another turn for the same route needs a connection
- **THEN** the relay opens no second connection until the running turn's guest exits

#### Scenario: Older guest image

- **GIVEN** an older relay whose connection starts with TLS and keeps a ready guest, or a guest that greets without the lane it was started for
- **WHEN** it greets
- **THEN** the coordinator refuses it as outdated, and no turn is sent to it

#### Scenario: Relay stopped

- **GIVEN** a relay carrying turns and an open offer
- **WHEN** it receives SIGTERM
- **THEN** it closes every connection, opens no new one and exits once their guests have exited

### Requirement: Relays start guests only on demand

A relay lane SHALL offer itself to the coordinator with a plaintext line naming its route, without starting a guest, and the relay SHALL keep one offer open while below its turn capacity. The coordinator SHALL ask an offer for a guest only for one waiting turn or terminal probe of its route, with a start line naming the credential version the turn needs, the guest default, or a probe that mounts no credential. The guest SHALL greet with the start line it was started for, the version it mounted and its run, and only the waiter it was started for SHALL use it. The relay SHALL then open its next offer.

#### Scenario: Unclaimed started guest

- **GIVEN** a guest that has greeted and that its waiter has not used
- **WHEN** its waiter stops waiting, or 30 s pass after it greeted, whichever is first
- **THEN** the coordinator closes it and the guest's containers are removed

#### Scenario: Full relay

- **GIVEN** a relay at its turn capacity with every lane busy
- **WHEN** a turn of its route waits out its connection wait
- **THEN** the turn goes back to the queue, as for busy connections

#### Scenario: Idle relay

- **GIVEN** a relay with no turns
- **WHEN** it has connected to the coordinator
- **THEN** it holds one open offer and no guest containers

#### Scenario: A turn needs a connection

- **GIVEN** an idle relay with one open offer
- **WHEN** a turn of its route starts
- **THEN** the coordinator asks that offer for a guest for that turn, the relay starts one and opens another offer, and the turn runs on the new guest

#### Scenario: Two turns across a credential change

- **GIVEN** two waiting turns of one route, and a credential save between their starts
- **WHEN** each turn's guest greets
- **THEN** each turn runs on the guest started for it, with the version its start line named, and neither takes the other's guest

#### Scenario: The started version is missing

- **GIVEN** a turn whose start line names a version the guest no longer has, or a default of none
- **WHEN** its guest greets that its credential is missing
- **THEN** the turn sends nothing and waits for login

#### Scenario: A journal probe disconnects while the intake worker is still running

- **GIVEN** a turn with a recorded command and a lost terminal reply
- **WHEN** a probe disconnects before answering
- **THEN** the coordinator retries the same recorded command on another available probe within the original 45-second budget, subject to the cleanup hold below, and starts no provider
- **AND** an exact terminal journal settles the turn as recorded, while a removal record without a terminal result confirms interruption
- **AND** if the budget expires without an answer, the existing interruption and reap checks apply

#### Scenario: A probe disconnects before greeting

- **GIVEN** a live coordinator checking a lost terminal result with another relay offer available
- **WHEN** its probe disconnects before the guest greets
- **THEN** the coordinator holds new guest starts on all routes for 30 seconds to allow cleanup, counting that time against the original 45-second budget
- **AND** if time remains after cleanup, it requests a replacement probe for the same command
- **AND** if the budget expires during cleanup, it starts no replacement for that check and follows the existing pending-reap path

#### Scenario: Startup reap check

- **GIVEN** a worker starting with a held slot whose VM turn needs a removal proof
- **WHEN** it checks held capacity
- **THEN** it asks a relay of the turn's route for a probe guest, which mounts no credential, and that guest answers from the turn keeper's removal record of the turn's run, so a reap works after a sign-out or a deleted version
