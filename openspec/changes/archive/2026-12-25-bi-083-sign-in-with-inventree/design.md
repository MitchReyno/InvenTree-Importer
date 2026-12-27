# Design assessment

## Context and grounding

This is a nontrivial change across contracts, server, frontend and tooling. The [proposal](proposal.md) lists the repository and InvenTree evidence. Statements below about InvenTree come from its 1.5.0 source. `pnpm inventree:dev check-sign-in` confirms the ones sign-in depends on against the local instance.

Existing pieces it builds on:

- The Host, Origin and CSRF hook in `intake-server/src/api/server.ts`, which every browser request passes.
- `readCurrentUser` and `readRoles` in `intake-server/src/execution/server-identity.ts`.
- The owner-only secrets directory and its checks in `intake-server/src/inventory/credential-store.ts`.
- `registerSecret`, which keeps registered values out of logs.

Agent workers and the VM coordinator use their own listeners, so a gate on the browser API doesn't affect them.

## Goals and constraints

- No workspace data leaves the server before both identity and permissions are proved.
- Every unproved state refuses. No failure falls back to the development key.
- Losing access never discards saved work, approvals, journals or guards, and signing in again never replays a write.
- No InvenTree token, authorization code or session ID reaches a log, URL we generate, response body or browser storage.

## Decisions and alternatives

### Two explicit access modes

`INTAKE_ACCESS_MODE` is `development-key` (the default) or `inventree-login`. The mode is fixed at startup and reported by bootstrap. Incomplete sign-in settings leave the server in `setup_required`.

Rejected: choosing the mode from which settings are present. A missing setting would silently turn sign-in off.

Startup refuses `inventree-login` outside tests until task 5 finishes, so no half-built mode can be used.

Sign-in mode still needs the configured inventory read token, because reads keep using it. Without that token, or without any sign-in setting, the server reports `setup_required`. It also does so when the issuer and the inventory read target have different origins: checking permissions on one server would prove nothing about another.

### Authorization code flow with a confidential client

The server runs the authorization code flow with PKCE (`S256`), `state` and `nonce`, through `openid-client`. The client is dedicated, confidential and signs ID tokens with RS256. InvenTree's built-in public client isn't used, because its scopes are very wide.

- The issuer comes from configuration. Discovery must report the same issuer, and every endpoint must be on its origin.
- `openid-client` skips the ID token's signature in this flow unless told to check it, so the server turns that check on.
- InvenTree's discovery document doesn't name its revocation endpoint, so the server uses django-oauth-toolkit's fixed `revoke_token/` path.
- Plain HTTP is allowed only for a loopback issuer.
- The client secret is a file in the owner-only secrets directory.
- Requested scopes are only `openid` and `g:read`. The token is used to read who the user is and which roles they have, never to read or write inventory.

### Sign-in opens in its own tab

InvenTree 1.5.0 loses the way back when the browser has no InvenTree session. Its `accounts/login/` route is a redirect to the web app that drops the `next` address, so the user ends on InvenTree's home page.

**Sign in with InvenTree** therefore opens an ordinary authorization request in a new tab, and the Bench Intake page stays open behind it. The page opens the tab during the click and sets its address once the server answers, because browsers can block a tab opened later. It opens a blank tab, clears its `opener` and then sets the address; the `noopener` option would leave the page without a tab to direct. The page shows a plain link if it was blocked.

1. With an InvenTree session, sign-in completes. The new tab opens the page that was asked for, and the first tab notices and continues.
2. Without one, the new tab ends on InvenTree's home page once the user has signed in there. The Bench Intake page says so in advance, and **Sign in with InvenTree** works when pressed again.

Bench Intake can't tell the two cases apart beforehand, so the hint always shows. The same button and hint serve an expired session on an open page.

InvenTree asks for consent at each sign-in, because django-oauth-toolkit's `REQUEST_APPROVAL_PROMPT` defaults to `force`. An administrator can turn that off for this client with `skip_authorization` in InvenTree's admin. The setup guide explains it as optional.

To use another account, the operator signs out in InvenTree first. `prompt=login` takes the same broken route.

Rejected:

- `prompt=none`, to detect a missing InvenTree session. With the `openid` scope, oauthlib 3.3.1 calls `validate_silent_login`, which django-oauth-toolkit 3.4.0 doesn't implement, so InvenTree answers with a server error.
- A proxy rule that keeps `next`, which every InvenTree deployment would have to add.
- Waiting for an upstream fix. If a later version keeps the address, the hint can go.

### The owner is configured, and bound on first sign-in

`INTAKE_OWNER_USER_ID` names the InvenTree user ID allowed to sign in. After the token exchange the server requires all of these to agree:

1. the ID token's verified `sub`;
2. `pk` from `/api/user/me/`, read with the new access token;
3. the configured owner ID.

A browser that already has a sign-in in progress keeps the same cookie value for the next one, so pressing the button twice leaves either tab able to finish.

The first success creates a binding row for the existing `operator`: issuer, client ID, subject, target and target context. Batches keep their `actor_id`, so nothing is migrated.

Rejected: binding whoever signs in first, which is a race, and matching on username or email, which InvenTree lets people change.

A primary key identifies a user only within one InvenTree database. A restored or replaced InvenTree could reuse it, so the binding includes the target context, and a new context needs a new binding.

Configuration is the authority. Every session refers to its binding row. The gate compares that row and the owner ID with the current configuration on every request, and always before a stored token is decrypted or sent. A session that doesn't match is ended, so changing the owner, issuer, client, target or context signs everyone out, and one server's tokens are never sent to another. Startup removes such sessions too.

A new owner's first sign-in adds a new binding row. Batches stay with the same operator.

### Application-owned sessions

A session is a random 256-bit ID in a cookie. The database stores only its SHA-256.

- The cookie is `HttpOnly`, `SameSite=Lax` and `Path=/`. It is also `Secure`, with the `__Host-` prefix, when the chosen public origin is HTTPS. `Strict` would drop it on the way back from InvenTree.
- Sign-in always creates a new session ID.
- Each session has its own CSRF token, derived from the session ID with HMAC-SHA-256, using a key derived from the encryption key described below. It replaces the per-start token in this mode, so it survives a server restart.
- Sessions last 12 hours without use and 7 days in total (PM-3), checked on the server. An open tab sends reads, and some commands, by itself, so none of those count as use. Only an activity request does. The page sends it at most every five minutes, and only after pointer or keyboard input.

Starting sign-in is a `POST` that returns the InvenTree address to open. A signed-out browser has no session token, so this one route needs the exact Origin but no CSRF token. Another site can't send that Origin. The session routes also skip the client-level and history checks, so an outdated tab can still sign in or out. When 20 attempts are pending, a new one replaces the oldest.

Cookies aren't separated by port. On loopback, the browser also sends this cookie to a local InvenTree on `127.0.0.1`. That server already belongs to the operator, so this is accepted for development and noted in the setup guide.

### InvenTree tokens stay on the server, encrypted

Later checks need the user's access and refresh tokens. They are stored in the session row, encrypted with AES-256-GCM. The key is in the secrets directory, outside the database and its backups, and the session ID hash is the associated data.

Rejected: keeping tokens only in memory, because each restart would sign the operator out.

Checks use a small client of their own that sends `Authorization: Bearer`. The inventory transport always sends its configured token, and it doesn't change.

A check refreshes the access token first when it has less than an hour left. Refresh tokens rotate with no grace period, so a spent one must never be sent again:

1. One refresh runs per session at a time, in memory. The secrets directory already admits only one server process.
2. The server commits a "refresh started" mark, then calls InvenTree with no transaction or pooled connection held.
3. It stores the new pair only if the session still exists with that mark. Otherwise it revokes the new pair.

Only `invalid_grant` is a refusal, and it ends the session. Any other failure after sending, such as a proxy error or a rate limit, has an unknown outcome. A refused client ID or secret leaves the token unspent, because InvenTree checks those first. A refresh makes one request only, so a failure to connect proves the token was not sent. For that reason the new ID token's signature is not checked on a refresh: the keys would need a second request, and nothing reads that ID token. A refresh that was sent runs to its own 30-second limit and stores its pair even if the check that started it has given up. If the request was certainly never sent, the mark is cleared and a later check tries again. If the outcome is unknown, including after a crash, the server doesn't refresh that session again. It goes on using the current access token: when InvenTree rejects it, the session ends, and while InvenTree is unreachable the ordinary outage rule applies.

### One manifest decides what access means

A server-owned, versioned manifest lists the InvenTree roles each feature needs. `REQUIRED_ROLES` moves into it, so designation and sign-in share one list.

| When                    | Roles needed                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| Always                  | `view` on `part`, `part_category`, `stock`, `stock_location` and `purchase_order`                           |
| Approvals can write too | The existing `REQUIRED_ROLES`: `add` and `change` on `part`, `stock`, `stock_location` and `purchase_order` |

A check compares the user's roles with the manifest. It doesn't compare token scopes, because the token isn't used for inventory. It has one of three results:

- `granted`: everything needed is present.
- `denied`: InvenTree answered and something is missing. The result lists the missing roles by name.
- `unverified`: no complete, trustworthy answer. It never says a permission is missing.

There is no partial access. A superuser passes, as in InvenTree.

### One rule decides when a stored check may be used

Only a check that grants can widen access. Every other answer keeps access as it is or narrows it.

The session stores one result: `granted`, `denied` or `unusable`. Each check's answer changes it as follows, and no other change is possible:

| Stored result | Answer: grants | Answer: denies | Answer: unusable | InvenTree unreachable             |
| ------------- | -------------- | -------------- | ---------------- | --------------------------------- |
| None          | `granted`      | `denied`       | `unusable`       | None                              |
| `granted`     | `granted`      | `denied`       | `unusable`       | `granted`, with its original time |
| `denied`      | `granted`      | `denied`       | `denied`         | `denied`                          |
| `unusable`    | `granted`      | `denied`       | `unusable`       | `unusable`                        |

"Unreachable" means no connection, a timeout, or 502, 503 or 504. "Unusable" means any other answer that doesn't show the user's permissions, such as a 500 or an incomplete body. InvenTree 1.5.0 answers 500 for a deactivated user, so treating that as an outage would leave them 15 minutes of access.

Bootstrap, reads, commands, media and live connections all use the stored result the same way:

| Stored result                           | Access                                          | Checked again                            |
| --------------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| None                                    | `access_unverified`                             | On this request                          |
| `granted`, under 60 seconds old         | Allowed                                         | No                                       |
| `granted`, 60 seconds to 15 minutes old | Allowed if InvenTree is unreachable (PM-2)      | On this request                          |
| `granted`, older                        | `access_unverified` if InvenTree is unreachable | On this request                          |
| `denied`                                | `access_denied`                                 | After 60 seconds, or by **Check again**  |
| `unusable`                              | `access_unverified`                             | After ten seconds, or by **Check again** |

Some requests don't use a stored check:

| Request                                         | Access needed                                                         |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| End of sign-in                                  | A fresh check                                                         |
| A new approval, or starting or recovering a run | A fresh check, finished before any transaction opens. No grace period |

Other rules:

- One ordinary check runs per session at a time, and requests share its answer. A request that needs a fresh check never joins it: it starts its own after it arrives, and goes ahead only if that check's grant was stored. Otherwise it answers with the stored refusal, or `access_unverified` if there is none, and the operator can try again.
- Checks are ordered by when they started. An answer is stored only if no later-started check has completed, so a slow old answer can't undo a newer one. An unreachable check stores nothing and doesn't count as completed here. A stored start later than any this process has made is from before the clock was set back, and is ignored.
- If InvenTree rejects the current access token with 401, the session ends. If a refresh is running, or replaced that token during the check, the check waits for it and runs again with the new token.
- What is needed depends on whether approvals can write, as well as on the manifest version. They can only when the server was started with a deployment, so having one asks for the write permissions, even before it is designated. Without one, starting or recovering a run is refused: only read permissions were checked, and the run's writes could happen later from a server that has one. A stored check made for a different set is treated as none.
- A check gives up after three seconds. An unreachable result is remembered for ten seconds, so an outage doesn't slow every request. Requests that need a fresh check and **Check again** ignore that memory.
- A live connection applies the rule at each ten-second heartbeat, so it notices a denial, expiry or sign-out without any other request.

A repeated approval passes the ordinary rule, then the server looks for an approval of that preparation, as it does today. If one exists, the original result is returned without a fresh check. The lookup can't rely on the idempotency key, because the page makes a new key for each press.

Approval sends nothing to InvenTree; the separate start command does. A run that has started continues with the designated writer, which has its own checks, and signing out doesn't cancel it. T11 also asked for a check of the user before each write. Under PM-1 the write isn't made with the user's authority, so the start command is the last point where it decides anything. A permission lost after the start doesn't stop the run. The follow-up in "Risks" owns this limit.

A repeated start is handled like a repeated approval: if a start was already accepted for the run, so its start dispatch exists, the fresh check is skipped and the ordinary rule applies. The command then runs as it does today, with its idempotency and revision checks, so the same key returns the original result and an out-of-date revision is still refused.

Cancelling a run follows the ordinary rule and keeps its revision check. It therefore works during a short outage, but not once access is denied or unverified, or after the session ends.

Rejected: letting a page without access cancel. Every run command names the run's current revision, which changes with each write, and a page without access can't read it. Dropping the revision would put cancelling under the live-updates rule that commands without a revision wait for a settled read, which such a page can't make either. The outside stop under "Risks" covers this rare case without changing how cancelling works.

### An open page keeps its work

The live connection closes every five minutes, and the page then reads bootstrap again. Today a bootstrap without a CSRF token replaces the page and would discard drafts. In sign-in mode, a page that has shown a workspace is in one of three states:

- **Working:** as normal.
- **Paused:** the content stays visible, and commands are disabled.
- **Covered:** nothing from the workspace is visible, and commands are disabled.

Drafts stay in memory in all three. As on the server, only "allowed" widens access, so nothing else uncovers a page:

| What happens                                                | Working                                         | Paused  | Covered                      |
| ----------------------------------------------------------- | ----------------------------------------------- | ------- | ---------------------------- |
| Allowed, same operator, target and context                  | Working                                         | Working | Working                      |
| Allowed, but a different operator, target or context        | Paused, warns about unsaved edits, then reloads | Same    | Covered, warns, then reloads |
| `sign_in_required`, `access_unverified` or `setup_required` | Paused                                          | Paused  | Covered                      |
| `access_denied`                                             | Covered                                         | Covered | Covered                      |
| Signed out in another tab, with unsaved edits here          | Covered                                         | Covered | Covered                      |
| Signed out in another tab, with none                        | Cleared                                         | Same    | Same                         |
| Signed out in this tab, after any warning                   | Cleared                                         | Same    | Same                         |
| The operator discards edits after a sign-out in another tab | Not offered                                     | Same    | Cleared                      |

A paused or covered page says why, using the latest answer, and offers what helps: signing in through a new tab, checking again, or discarding the edits after a sign-out. A covered page clears its stored reads.

Bootstrap includes the session's CSRF token whenever there is a session, whatever its access, and the page always adopts it. **Check again** and signing out need it.

A cleared page has dropped the workspace and its drafts, and shows the sign-in page. It then counts as a tab that has not shown a workspace. Full access pages appear only in such a tab.

The page ignores an answer to a request that started before the request whose answer it last used, or before a sign-out it has heard of. Otherwise an "allowed" already on its way when another tab signed out would uncover the page.

The page asks for bootstrap again when another tab signs in, when it returns to the foreground without access, and after ignoring an answer. It never joins a request that started before a sign-out.

Only a bootstrap answer or a sign-out changes the page this way.

While access is lost, background reads wait rather than fail, so a paused page keeps showing what it last read under one notice. An edit the app was about to save by itself also waits: the operator chooses when to try again.

A refused command never changes the page: when a command's CSRF token is out of date, for example after signing in again from another tab, the page reads bootstrap again and leaves the edit unsaved for the operator to retry.

Tabs learn of a sign-in or a sign-out through a `BroadcastChannel` message. A sign-out is announced only after the server confirms that the session has ended. The tab signing out warns first if it has unsaved edits. "Unsaved edits" means everything the app already protects before a history restore: form input, drafts, and messages or answers not yet confirmed. Both use one helper.

### The gate refuses by default

The gate runs in the same hook as the Host and Origin check, after it. In sign-in mode every `/api/v1` route needs a session with access, unless it is on a short list: health, readiness, bootstrap and the session endpoints. The live upgrade applies the same rule but keeps its own refusal, 403 `live_unavailable`. A test walks the registered routes, so a new route is protected unless someone adds it to the list.

Media is covered because `<img>` requests carry the cookie. A bearer token in JavaScript would not have worked for them.

### The public origin is chosen from a fixed list

The redirect address must match the origin the browser uses, but the gateway hides it. The launcher passes the exact allowed public origins to the server, and the gateway names its own in a header that it always overwrites. The server uses that value only to choose from the list, so a forged header can select only an address already registered for the client.

InvenTree must be reachable at one address from both the browser and the server. The local InvenTree listens on loopback only, so a phone on the tailnet can't sign in against it.

### Signing out

Sign-out deletes the session, closes its live connections and clears stored reads in the browser. It then tries to revoke the InvenTree tokens. A failed revocation is logged and doesn't keep the user signed in. A session that expires is only deleted: nobody holds its tokens afterwards.

The InvenTree session itself stays open, because its RP-initiated logout is off. The signed-out page says so, and says to sign out in InvenTree as well to use another account.

## State, authority and failure behavior

New tables belong to a new `access` module.

| Field                                                                        | Meaning                                 | Set by                   | Cleared by                                                                | Read by                  | Invariant                                                                                                                          |
| ---------------------------------------------------------------------------- | --------------------------------------- | ------------------------ | ------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `operator_identity` operator, issuer, client ID, subject, target, context    | An InvenTree user bound to the operator | First successful sign-in | Never                                                                     | Sign-in, gate            | Rows don't change. A row gives access only while it matches configuration                                                          |
| `access_login` state hash, nonce, verifier, browser cookie hash              | A sign-in in progress                   | Starting sign-in         | Its callback, replacement at the cap, startup, or expiry after 10 minutes | Callback                 | Used once, only by the browser that started it                                                                                     |
| `access_login` public origin, return path, expiry                            | Where to go back to                     | Starting sign-in         | With the attempt                                                          | Callback, token exchange | The origin is on the fixed list. The path is on this app. The exchange uses the same redirect address                              |
| `access_session` ID hash, binding, created, last used                        | A signed-in browser                     | Successful callback      | Sign-out, expiry, a binding mismatch or a restore                         | Gate, live updates       | The raw ID is never stored                                                                                                         |
| `access_session` encrypted tokens                                            | InvenTree tokens for later checks       | Callback, refresh        | With the session                                                          | Access check, sign-out   | Sent only to the binding's issuer                                                                                                  |
| `access_session` key ID                                                      | Which key file sealed the tokens        | Successful callback      | With the session                                                          | Gate                     | A session made with another key is ended                                                                                           |
| `access_session` refresh started                                             | A refresh was sent, or may have been    | Before the refresh call  | A stored new pair, or proof that nothing was sent                         | Refresh                  | While set, the stored refresh token is never sent again                                                                            |
| `access_session` result, missing roles, check started, completed, needed set | The last access check                   | A completed check        | With the session                                                          | The access rule          | Changes only as the transition table allows, and never by a check that started earlier. Counts only for the permissions needed now |
| Encryption key file                                                          | Protects stored tokens                  | First start in this mode | Operator action                                                           | Token storage, CSRF      | Never in the database or a backup                                                                                                  |

Failure behavior:

| Failure                                              | Result                                                                             |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Wrong, expired or reused `state`, or no login cookie | Sign-in fails with a safe message. No session is made                              |
| Wrong issuer, audience, nonce or signature           | Same                                                                               |
| A different InvenTree user                           | `access_denied`. No session is made, and the new tokens are revoked                |
| Refresh refused                                      | The session ends and the operator signs in again                                   |
| Refresh outcome unknown                              | The current access token is used until InvenTree rejects it, then the session ends |
| Encryption key missing or changed                    | Existing sessions end. Nothing else is affected                                    |
| Session ends with unsaved edits                      | The page keeps them, offers sign-in in a new tab, then lets the operator retry     |

An approval that was refused for access can be sent again after sign-in, because the refusal comes before any record is written.

## Verification strategy

| Risk                                         | Evidence                                                                                                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| InvenTree doesn't behave as its source reads | Task 1 runs the whole flow against the local InvenTree 1.5.0. Results go on the PR                                                                                                                                        |
| Protocol attacks                             | Integration tests with a test issuer: state, nonce, audience, issuer, signature, reused code and account substitution                                                                                                     |
| A route without the gate                     | A test over every registered route, signed out and denied                                                                                                                                                                 |
| Session state depends on event order         | A seeded sequence test of sign-in, refresh, lost refresh response, role loss, an error answer, outage, expiry, sign-out and restart, a changed issuer, and overlapping checks, with events between the calls of a request |
| A result widens access without a grant       | Table tests of every stored result against every answer, and of every page state against everything that can happen to it                                                                                                 |
| Secrets leak                                 | Existing log-contract tests, extended with codes, tokens, session IDs and callback URLs                                                                                                                                   |
| Rights lost just before approval or start    | Integration tests that remove a role between preparation and approval, and between approval and start                                                                                                                     |
| An open page loses drafts                    | Feature tests that end the session, and stop InvenTree, with an unsaved edit and no save attempted, then let the live connection close                                                                                    |
| Pages and recovery                           | Frontend feature tests, and a recorded walkthrough against the local InvenTree                                                                                                                                            |

The test issuer must cite the InvenTree or django-oauth-toolkit source for each behavior it models. It can't prove real InvenTree behavior; task 1 and the task 5 walkthrough do that.

Core flows touched, from `tooling/test-obligations/register.json`:

- `access-bootstrap`: gains the sign-in mode. Extends `intake-server/src/api/server.integration.test.ts` and `frontend/src/App.bootstrap.feature.test.tsx`.
- `approval-prepare`: approval gains the fresh check. Extends the flow's registered server tests.
- `apply-run` and `apply-cancel-recover`: starting and recovering gain the fresh check, and cancelling follows the ordinary rule. Extends the flows' registered server tests.
- `live-updates`: connections end with the session. Extends the flow's registered server tests.
- `dev-launcher`: passes the mode and public origins. Extends the flow's registered tests.
- `access-sign-in`: a new flow, from the sign-in page to workspace data or a refusal. Task 3 writes its server tests. Task 5 adds its register entry with the UI evidence, because the register takes a new flow only with both.

## Migration, rollout and recovery

- One migration adds the three tables, and another adds the access result to `access_session` with the rule that uses it (task 3). It changes no existing row, and no test data has to be removed.
- Development-key mode stays the default, so merging changes nothing until the operator opts in.
- Going back is a setting: restart in `development-key` mode. The operator's batches are the same in both modes.
- Before a real InvenTree is used, a superuser enables the `OIDC` flag and registers the client. The setup guide gives the exact values.
- Backups keep the session and sign-in tables but none of their rows, as for `agent_session_raw_output`. A restore also deletes any rows, as a second guard. The operator signs in again.

## Risks and open decisions

- **Experimental provider.** An InvenTree upgrade could change or remove it. The task 1 checks stay as a repeatable script to run against a new version before relying on it.
- **Writes don't carry the user's identity in InvenTree.** Its history names the designated writer. Bench Intake records who approved. [`bi-084-write-as-signed-in-user`](../../bi-084-write-as-signed-in-user/README.md) owns delegated writes, and checks after a run starts.
- **InvenTree 1.5.0 doesn't limit tokens to their scopes.** Its advisory [GHSA-m4r7-7rrj-gfm2](https://github.com/inventree/InvenTree/security/advisories/GHSA-m4r7-7rrj-gfm2) covers versions up to 1.6.4, and 1.7.0 fixes it. With the `OIDC` flag on, a token for any registered client can act with its user's full permissions. Bench Intake encrypts its tokens and asks for the least it can, but it can't protect other clients. The setup guide recommends 1.7.0 or later. Approvals that write currently accept only API 530, which is 1.5.0, so a writable server needs that support first.
- **A lost refresh response** can cost a sign-in. This is accepted.
- **A signed-out InvenTree user presses the button twice**, because of the redirect described above (PM-6).
- **A started run can't be cancelled from the app after access is lost.** To stop it, an InvenTree administrator revokes the writer account's token, and InvenTree then refuses its later writes. A request already sent may finish. A create refused this way can stay unknown and block later rounds of that batch. A run that is queued but not yet claimed only waits, and starts when the runner next has a working token, so it should be cancelled first if it must not run. The setup guide explains this, and task 5 tries it. Stopping the apply runner isn't a reliable way, because it waits for the run in progress.
- **Decisions.** Mitch accepted PM-1 to PM-6. All are in the [proposal](proposal.md#open-decisions-and-assumptions).
