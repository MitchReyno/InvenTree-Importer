# access-identity Specification

## Purpose

Describe who may use Bench Intake and how the web API enforces it. The app runs in one of two access modes: InvenTree sign-in, where each user's own InvenTree permissions decide what they may use, or a single-operator development key, which is not a verified human login. In both modes the actor and target come from server configuration, commands need the exact same origin, and requests and responses follow strict contracts.

## Requirements

### Requirement: Access development-key bootstrap

In development-key mode, bootstrap SHALL report the single-operator development-key mode with its server-configured actor, target and context, `mutation_enabled: false` and `permission_gate: not_checked`. It MUST NOT return the key, contact the target or claim a verified session or permissions.

#### Scenario: Configured development key

- **GIVEN** the server is started with a development API key and credential reference
- **WHEN** the browser reads bootstrap
- **THEN** it receives `configured`, the stable server-configured IDs and a 64-hex-character CSRF token, and the response body does not contain the key.

#### Scenario: Missing key or reference

- **GIVEN** no API key, or the default `unconfigured` reference
- **WHEN** bootstrap is read
- **THEN** it returns `setup_required` with `csrf_token: null`, and no login or target request is attempted.

#### Scenario: Fixed development descriptor

- **GIVEN** any server configuration in development-key mode
- **WHEN** bootstrap is read
- **THEN** it reports `mode: development-key`, the banner "Single-operator development mode — not a verified human session", and `status: configured` only when a nonempty key and a credential reference other than `unconfigured` are supplied.

#### Scenario: Masthead mode badge

- **GIVEN** the application shell is open in development-key mode
- **WHEN** the masthead renders
- **THEN** it shows a "Dev mode" pill beside the wordmark, as a button whose accessible name says it opens developer tools, and activating it opens the Dev mode popover.

### Requirement: Access setup-required refusal

While the server is in `setup_required`, workspace routes (Capture, operator review, manual review, media, attention, records and header work) SHALL refuse with `setup_required` (HTTP 503), every state-changing request SHALL be refused, and live-update upgrades SHALL be refused. Health and bootstrap SHALL remain available.

#### Scenario: Unconfigured workspace read

- **GIVEN** a database is configured but no development key is supplied
- **WHEN** the browser lists batches
- **THEN** the response is 503 `setup_required` and contains no batch data.

### Requirement: Access server-configured attribution

The actor, target and target-context IDs SHALL come only from server configuration (`INTAKE_ACTOR_ID`, `INTAKE_TARGET_ID`, `INTAKE_TARGET_CONTEXT_ID`, with stable development placeholders), and SHALL remain stable across web restarts. Requests MUST NOT be able to choose an actor, target, context, origin or credential, and in development-key mode the CSRF token SHALL be regenerated at every server start. In sign-in mode the actor SHALL be the configured operator bound to the signed-in InvenTree user, so records made in either mode stay with that operator.

#### Scenario: Web restart

- **GIVEN** a web entry point started twice with the same development-key configuration
- **WHEN** bootstrap is read after each start
- **THEN** both report the same actor, target and context IDs, and the CSRF tokens differ.

#### Scenario: Browser-supplied actor

- **GIVEN** a command body carrying an unexpected `actor` property
- **WHEN** it reaches the API
- **THEN** strict validation rejects it with HTTP 400 rather than attributing the command to that actor.

#### Scenario: Batches kept when sign-in is turned on

- **GIVEN** batches made in development-key mode
- **WHEN** the server restarts in sign-in mode with the same actor and the owner signs in
- **THEN** the same batches are listed.

### Requirement: Access exact Host and Origin

The configured origin SHALL be a canonical `http://127.0.0.1` origin (default port 4310), and the server MUST refuse to start otherwise with `loopback_origin_required`. Every request whose Host differs from that origin's host, or that carries a different Origin, SHALL be refused with HTTP 403 `access_denied`; no CORS is enabled.

#### Scenario: Hostile Host or Origin

- **GIVEN** a configured server
- **WHEN** a request arrives with Host `evil.example` or Origin `http://evil.example`
- **THEN** it receives 403 `access_denied` before any route runs, including bootstrap.

### Requirement: Access command authorization

Every request other than GET, HEAD or OPTIONS SHALL require a configured server, the exact configured Origin and the current CSRF token in `X-Intake-CSRF`, or be refused with HTTP 403 `access_denied`. In sign-in mode, a server that isn't set up SHALL answer 503 `setup_required` instead, and a request without a session 401 `sign_in_required`. The current token is the per-start token in development-key mode, and the signed-in session's own token in sign-in mode. Starting a sign-in SHALL require the exact Origin but no CSRF token, because a signed-out browser has none. Domain commands SHALL also require a payload-bound UUID `Idempotency-Key`.

#### Scenario: Valid command token

- **GIVEN** a server in development-key mode, the CSRF token from bootstrap and the exact Origin
- **WHEN** a command is posted
- **THEN** it reaches its route; the same request with a different 64-hex token, without Origin or after a server restart is refused with 403.

#### Scenario: Replayed idempotency key

- **GIVEN** a committed command under one idempotency key
- **WHEN** the same key is sent with reordered properties, and again with a changed value
- **THEN** the first replay returns the original result and the second fails with `payload_conflict`.

#### Scenario: Missing idempotency key

- **GIVEN** a valid Origin and CSRF token
- **WHEN** a Capture command is posted without an `Idempotency-Key`
- **THEN** it is refused with `idempotency_key_required` (HTTP 400).

#### Scenario: Another session's token

- **GIVEN** two sessions in sign-in mode
- **WHEN** a command carries one session's cookie and the other's CSRF token
- **THEN** it is refused with 403 `access_denied`.

### Requirement: Access scoped records

Batch lists, reads, commands and derived projections SHALL include only records owned by the configured actor, target and target context. Records created under another actor, or the same actor with another target or context, MUST NOT appear in lists, searches or live projections.

#### Scenario: Foreign batch

- **GIVEN** a batch retained under a different actor, and another under the same actor for a different target
- **WHEN** the configured operator searches the inbox by their titles
- **THEN** neither batch is returned.

### Requirement: Access strict request decoding

JSON request bodies SHALL be decoded as fatal UTF-8, parsed strictly and validated against the registered Draft 2020-12 contract with no coercion, default injection or removal of unknown fields. Invalid bodies MUST be refused with HTTP 400 and bodies over 256 KiB with HTTP 413.

#### Scenario: Adversarial command bodies

- **GIVEN** bodies with a duplicate escaped key, invalid UTF-8, 65 levels of nesting, a numeric revision, `1e999`, a revision above the signed 64-bit maximum, a quantity with seven fractional digits or an extra `raw_url` field
- **WHEN** each is posted
- **THEN** each is rejected with 400 and nothing is executed.

#### Scenario: Valid exact values

- **GIVEN** a revision of `9223372036854775807` and a quantity of `0.000001`, or an omitted, cleared or inherited selection
- **WHEN** it is posted
- **THEN** it is accepted and echoed byte-for-byte as exact strings and modes.

### Requirement: Access validated responses and safe errors

Responses SHALL be validated against their complete registered contract before serialization, so an unexpected private field fails as HTTP 500 instead of being sent. Error responses SHALL use the `code`, `message`, `recovery` (`refresh`, `wait`, `review` or `none`) and `correlation_id` shape and MUST NOT include original exception messages, SQL, request bodies, keys or connection strings.

#### Scenario: Private field leak

- **GIVEN** a route that returns an object with an undeclared field
- **WHEN** it responds
- **THEN** the client receives a 500 `internal_error` whose body omits the field's value.

### Requirement: Access server-only credentials

The development API key SHALL be supplied only by explicit server-side injection (`INTAKE_DEV_API_KEY` with a credential reference matching `^[a-zA-Z0-9_-]{1,128}$`). Runtime entry points MUST NOT discover an environment file, fall back to a username and password, or place any credential in bootstrap, readiness, error or log output; only the explicit development launchers load their selected env file.

**Replacement read token.** The InvenTree read token MAY be replaced through Settings by a write-only request. The server SHALL:

- check the candidate against the target before saving it;
- save it only in a server-owned secret file under an explicitly configured secrets directory, with owner-only permissions, replaced whole;
- use it for inventory reads in place of the injected key;
- never return it in any response.

Without a configured secrets directory, replacement SHALL be refused with `secret_store_unavailable`. Bootstrap's development-key status SHALL keep depending only on the injected key.

#### Scenario: Invalid credential reference

- **GIVEN** a credential reference containing characters outside the allowed set
- **WHEN** the server configuration is loaded
- **THEN** startup fails with `invalid_credential_reference`.

#### Scenario: Replacement never leaves the server

- **GIVEN** a saved replacement token
- **WHEN** settings, connection status, readiness, Copy debug info and error responses are read, and the server logs are inspected
- **THEN** none contains the token

#### Scenario: Saved replacement survives a restart

- **GIVEN** a saved replacement token
- **WHEN** the server restarts
- **THEN** inventory reads use the saved token, and bootstrap still reports the development-key status from the injected key

#### Scenario: No secrets directory

- **GIVEN** no secrets directory is configured
- **WHEN** a replacement is submitted
- **THEN** it fails with `secret_store_unavailable`, nothing is written, and Settings explains that the server must be configured for it

### Requirement: Access mode is explicit

The server SHALL run in either development-key mode or sign-in mode, chosen by configuration at startup and reported by bootstrap. Development-key mode SHALL be the default. With incomplete sign-in configuration, or an issuer whose origin differs from the inventory read target's, the server SHALL report `setup_required`. A failed sign-in, check or configuration MUST NOT fall back to development-key mode.

#### Scenario: Incomplete sign-in configuration

- **GIVEN** sign-in mode without a client secret, and a valid development key
- **WHEN** bootstrap is read
- **THEN** it reports `setup_required`, and workspace routes are refused.

#### Scenario: Issuer and target are different servers

- **GIVEN** sign-in mode with an issuer on one InvenTree and inventory reads from another
- **WHEN** bootstrap is read
- **THEN** it reports `setup_required`, and nobody can sign in.

### Requirement: Sign in with InvenTree

In sign-in mode the operator SHALL sign in through the configured InvenTree's OpenID Connect provider, using the authorization code flow with PKCE. Bench Intake MUST NOT ask for or receive an InvenTree password. Each attempt SHALL be single-use, belong to the browser that started it and expire after 10 minutes. A session SHALL be created only when state, nonce, issuer, audience and signature are all valid.

#### Scenario: Successful sign-in

- **GIVEN** a user with the needed permissions, signed out of Bench Intake and signed in to InvenTree in the same browser
- **WHEN** they choose **Sign in with InvenTree**
- **THEN** sign-in completes in a new tab, which opens the page they asked for, and the first tab continues with the new session.

#### Scenario: Not signed in to InvenTree

- **GIVEN** a user with the needed permissions, signed out of both
- **WHEN** they choose **Sign in with InvenTree**
- **THEN** InvenTree's sign-in opens in a new tab while Bench Intake stays open and explains that InvenTree may not return them, and choosing **Sign in with InvenTree** again after signing in there completes sign-in.

#### Scenario: Sign-in started by another site

- **GIVEN** a page on another origin
- **WHEN** it asks the server to start a sign-in
- **THEN** the request is refused with 403 `access_denied`, and no attempt is stored.

#### Scenario: Forged or repeated callback

- **GIVEN** a callback with an unknown, expired or already used state, or one started in another browser
- **WHEN** it reaches the server
- **THEN** no session is created, and the page offers to start again without showing protocol details.

#### Scenario: Token for another client

- **GIVEN** an ID token with a wrong issuer, audience, nonce or signature
- **WHEN** the callback is processed
- **THEN** no session is created.

### Requirement: Permissions checked before workspace data

In sign-in mode the server SHALL refuse every API route without a session with granted access, except health, readiness, bootstrap and the session routes. The live upgrade SHALL be refused as the live-updates specification says. Access SHALL be granted only when the user's InvenTree permissions cover everything the running release needs, including writing when approvals can write. There SHALL be no partial access.

#### Scenario: Signed out

- **GIVEN** a server in sign-in mode and no session
- **WHEN** each registered workspace route other than the live upgrade is requested, including media
- **THEN** each is refused with HTTP 401 `sign_in_required` and returns no workspace data.

#### Scenario: One permission missing

- **GIVEN** an owner with every needed permission except `stock` `change`, on a server whose approvals can write
- **WHEN** they sign in
- **THEN** access is refused, and no batch, media or setting is returned.

### Requirement: Access refusals name their cause

Bootstrap and refused requests SHALL distinguish `sign_in_required`, `access_denied` and `access_unverified`. The access check SHALL answer `access_denied` only when InvenTree's answer shows that a permission is missing, or while an earlier denial still stands. Otherwise, when no earlier grant may still be used, an unreachable InvenTree, or an incomplete or unreadable answer, SHALL give `access_unverified`.

#### Scenario: Missing permissions page

- **GIVEN** a signed-in owner without a needed permission
- **WHEN** the app loads
- **THEN** it says "Your InvenTree account does not have the permissions required to use Bench Intake", lists the missing permissions, suggests asking the InvenTree administrator, and offers to check again or sign out.

#### Scenario: InvenTree unreachable at sign-in

- **GIVEN** an InvenTree that can't be reached
- **WHEN** the app loads with a session that has no completed check
- **THEN** it says access couldn't be checked and offers to try again, without saying a permission is missing.

### Requirement: Refusals reveal nothing about the workspace

Before access is granted, responses MUST NOT contain batch data, credentials or target addresses beyond InvenTree's own sign-in address.

#### Scenario: Refused bootstrap

- **GIVEN** a workspace with batches, and an owner without a needed permission
- **WHEN** the app loads
- **THEN** the answer names the refusal and contains no batch data, credentials or inventory addresses.

### Requirement: Access is rechecked while a session is open

In sign-in mode, bootstrap, reads, commands and live connections SHALL follow this rule, except where another requirement needs a check made for the request. A granted check SHALL be used for at most 60 seconds before InvenTree is asked again. If InvenTree is unreachable, meaning no connection, a timeout or a 502, 503 or 504 answer, it SHALL remain usable for at most 15 minutes after it was made. Losing access MUST NOT delete saved work, approvals or results.

#### Scenario: Permission removed during use

- **GIVEN** an open session whose owner loses a needed permission
- **WHEN** they use the app more than 60 seconds after the last check
- **THEN** access is refused with `access_denied`, and their saved batches are unchanged.

#### Scenario: Short InvenTree outage

- **GIVEN** a granted check made 5 minutes ago and an InvenTree that has stopped
- **WHEN** the owner saves an edit
- **THEN** the edit is saved.

#### Scenario: Bootstrap during a short outage

- **GIVEN** a granted check made 5 minutes ago and an InvenTree that has stopped
- **WHEN** an open page reconnects and reads bootstrap again
- **THEN** access is still granted, and the page is unchanged.

#### Scenario: Token revoked in InvenTree

- **GIVEN** an open session whose InvenTree tokens were revoked there
- **WHEN** access is next checked
- **THEN** the session ends, and the owner is asked to sign in.

#### Scenario: Approvals become able to write

- **GIVEN** a session granted while approvals couldn't write, whose owner lacks `stock` `add`
- **WHEN** the server restarts with approvals able to write
- **THEN** the earlier check isn't used, and access is refused with `access_denied`.

#### Scenario: InvenTree answers with an error

- **GIVEN** a granted check made 2 minutes ago, and an InvenTree that now answers identity reads with a 500
- **WHEN** the owner opens a batch
- **THEN** the request is refused with `access_unverified`, without the outage allowance.

#### Scenario: Long InvenTree outage

- **GIVEN** a granted check made 16 minutes ago and an InvenTree that has stopped
- **WHEN** the owner opens a batch
- **THEN** the request is refused with `access_unverified`.

#### Scenario: Owner deactivated in InvenTree

- **GIVEN** a granted check made 2 minutes ago, and an owner since deactivated in InvenTree, which now answers their role read with no roles
- **WHEN** access is next checked
- **THEN** access is refused with `access_denied`, without the outage allowance.

### Requirement: Only a granted check widens access

A denied check, or an answer that can't be used, SHALL take effect at once and end the use of any earlier granted check, including during an outage. After a denial, access SHALL stay `access_denied` until a later check grants it, whatever other answers come in between. The answer to a check that started earlier MUST NOT replace a later one.

#### Scenario: Outage after an error answer

- **GIVEN** a granted check made 4 minutes ago, followed by an identity read that InvenTree answered with a 500
- **WHEN** InvenTree then becomes unreachable and the owner opens a batch
- **THEN** the request is refused with `access_unverified`.

#### Scenario: Error answer after a denial

- **GIVEN** a denied check on an open page whose workspace is covered
- **WHEN** the owner checks again and InvenTree answers with a 500
- **THEN** access is still `access_denied`, and the workspace stays covered.

#### Scenario: Slow answer from before a denial

- **GIVEN** a check that started before a permission was removed, and a later one that was denied
- **WHEN** the earlier check's granted answer arrives last
- **THEN** access stays denied.

### Requirement: Sessions expire and can be ended

A session SHALL end after 12 hours without use, 7 days after sign-in, on sign-out, or when its binding no longer matches the configuration. Only pointer or keyboard activity reported by the page SHALL count as use; requests the page sends by itself SHALL NOT. Its cookie SHALL be unreadable by page scripts, and SHALL be sent only over HTTPS when the app is served over HTTPS. Signing in SHALL always create a new session. Signing out SHALL end the session even when InvenTree can't be reached.

#### Scenario: Sign-out during an outage

- **GIVEN** a signed-in owner and an InvenTree that has stopped
- **WHEN** they sign out
- **THEN** the old cookie no longer gives access, and the page says they may still be signed in to InvenTree.

#### Scenario: Tab left open

- **GIVEN** a tab left open and untouched for 12 hours, still refreshing by itself
- **WHEN** it next asks for data
- **THEN** the session has ended.

#### Scenario: Server restart

- **GIVEN** a signed-in owner
- **WHEN** the server restarts with the same configuration
- **THEN** they are still signed in.

### Requirement: Losing access keeps unsaved edits

When a session ends or access is lost while a page is open, the app SHALL keep edits that are not yet saved, stop sending commands and offer sign-in or another check without leaving the page. Once a denial or a sign-out in another tab has covered workspace data, it SHALL stay covered until access is granted again, whatever refusals come in between. It MUST NOT resend a command by itself afterwards.

#### Scenario: Session ends before saving

- **GIVEN** an unsaved lot edit
- **WHEN** the session expires, the live connection closes and the page reads bootstrap again, with no save attempted
- **THEN** the edit is still there, commands are disabled, and sign-in is offered in a new tab.

#### Scenario: Save after signing in again

- **GIVEN** an unsaved lot edit on a page whose session has ended
- **WHEN** the owner signs in from the offered tab and returns
- **THEN** the edit is still there and saves when they choose to save.

#### Scenario: Old command token after signing in again

- **GIVEN** an unsaved lot edit, and a new sign-in completed in another tab
- **WHEN** the owner saves before the page has read bootstrap again
- **THEN** the save is refused, the edit stays, the page doesn't show an access-denied page, and saving again works.

#### Scenario: Access denied and then restored

- **GIVEN** an unsaved lot edit on an open page
- **WHEN** a needed permission is removed, then given back, and the owner chooses to check again
- **THEN** workspace data is covered while access is denied, and the edit is there afterwards.

### Requirement: Signing out clears the browser

Signing out SHALL remove workspace data held by the app in memory and in browser storage, in every open tab of that browser. Unsaved edits SHALL NOT be discarded without asking. The tab signing out SHALL warn about its own. Another tab that has some SHALL cover its workspace, remove its stored reads, and offer to discard them or to sign in again.

#### Scenario: Shared computer

- **GIVEN** a signed-in owner with two tabs open and no unsaved edits
- **WHEN** they sign out in one
- **THEN** both show the sign-in page, and session storage holds no workspace reads.

#### Scenario: Unsaved edit in another tab

- **GIVEN** an unsaved lot edit, or a message not yet confirmed, in one tab
- **WHEN** the owner signs out in another
- **THEN** the first tab covers its workspace and asks, signing in again brings the edit back, and discarding clears it.

#### Scenario: Allowed answer from before a sign-out

- **GIVEN** a tab with an unsaved lot edit that has asked for bootstrap
- **WHEN** another tab signs out, and the first tab then receives an allowed answer to that earlier request
- **THEN** the answer is ignored and the workspace stays covered.

#### Scenario: Covered tab reads bootstrap again

- **GIVEN** a tab covered after a sign-out elsewhere, with an unsaved lot edit
- **WHEN** its live connection closes and bootstrap answers `sign_in_required`, `access_unverified` or `setup_required`
- **THEN** the workspace stays covered and the edit is kept.

### Requirement: Sign-in secrets stay on the server

InvenTree tokens, the client secret, authorization codes and session identifiers MUST NOT appear in API response bodies, page addresses made by the app after sign-in, browser storage or logs. Stored tokens SHALL be encrypted with a key kept outside the database and its backups. The session identifier SHALL reach the browser only in its cookie.

#### Scenario: Logs after a sign-in

- **GIVEN** a completed sign-in, a failed one and a sign-out
- **WHEN** the server logs and the database are inspected
- **THEN** they contain no usable code, token, client secret or session identifier.

### Requirement: The return address comes from a fixed list

The address InvenTree returns to after sign-in SHALL be chosen only from the public origins configured on the server. A request MUST NOT be able to supply another address, before or after sign-in.

#### Scenario: Sign-in through the tailnet gateway

- **GIVEN** the tailnet origin is configured
- **WHEN** the owner signs in there
- **THEN** they return to the tailnet origin.

#### Scenario: Forged return address

- **GIVEN** a sign-in request naming an origin that isn't configured, or an outside page to open afterwards
- **WHEN** it is processed
- **THEN** that address is never used.

### Requirement: InvenTree permissions decide who may sign in

Any user of the configured InvenTree SHALL be able to sign in, and SHALL get access only as their own InvenTree permissions allow. The server SHALL create a session only when the ID token's subject is the user InvenTree reports for the new access token. Everyone who signs in SHALL share the configured operator's workspace.

#### Scenario: Two users

- **GIVEN** two InvenTree users who both have the needed permissions
- **WHEN** each signs in from their own browser
- **THEN** both have access and see the same batches, and signing one out doesn't end the other's session.

#### Scenario: User without the permissions

- **GIVEN** an InvenTree user who lacks a needed permission
- **WHEN** they sign in
- **THEN** they get no workspace data, and the page lists the missing permissions.

#### Scenario: Tokens for different users

- **GIVEN** an ID token for one user, and an access token InvenTree reports as another's
- **WHEN** the callback is processed
- **THEN** no session is created.

#### Scenario: Renamed user

- **GIVEN** a user whose InvenTree username has changed
- **WHEN** they sign in
- **THEN** they reach the same batches as before.

### Requirement: A session belongs to one server

A session's binding SHALL include its user, issuer, client, target and target context. It SHALL give access only while all but the user match the current configuration. Its InvenTree tokens MUST NOT be sent anywhere but the issuer they came from.

#### Scenario: Server moved to another InvenTree

- **GIVEN** an open session made against one InvenTree by the user with ID 1
- **WHEN** the server restarts against another InvenTree, which also has a user with ID 1
- **THEN** the session gives no access, no earlier token is sent to the new server, and the user is asked to sign in.

### Requirement: The owner setting is refused

A server with `INTAKE_OWNER_USER_ID` set SHALL refuse to start and name the setting, because ignoring it would let in people it was set to keep out.

#### Scenario: Setting left from an earlier version

- **GIVEN** settings that still name an owner, with or without a saved server
- **WHEN** `pnpm dev` or the server on its own starts
- **THEN** it refuses, and nobody can sign in.
