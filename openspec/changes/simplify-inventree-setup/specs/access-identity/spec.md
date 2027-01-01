## ADDED Requirements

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

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: Only the configured owner may sign in

**Reason**: InvenTree permissions decide who may sign in, so there is no owner to configure.

**Migration**: Remove `INTAKE_OWNER_USER_ID`. To keep someone out, take the needed permissions from them in InvenTree.
