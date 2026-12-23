# Design assessment

## Context and grounding

This is a nontrivial change across contracts, server, frontend and tooling. The [proposal](proposal.md) lists the repository and InvenTree evidence. Statements below about InvenTree come from reading its 1.5.0 source, until task 1 exercises them.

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

Until task 4 delivers the pages, startup refuses `inventree-login` outside tests, so no half-built mode can be used.

### Authorization code flow with a confidential client

The server runs the authorization code flow with PKCE (`S256`), `state` and `nonce`, through `openid-client`. The client is dedicated, confidential and signs ID tokens with RS256. InvenTree's built-in public client isn't used, because its scopes are very wide.

- The issuer comes from configuration. Discovery must report the same issuer.
- Plain HTTP is allowed only for a loopback issuer.
- The client secret is a file in the owner-only secrets directory.
- Requested scopes are `openid`, `g:read` and the role scopes the access manifest needs. No `a:` or `delete` scope is requested.

### The owner is configured, and bound on first sign-in

`INTAKE_OWNER_USER_ID` names the InvenTree user ID allowed to sign in. After the token exchange the server requires all of these to agree:

1. the ID token's verified `sub`;
2. `pk` from `/api/user/me/`, read with the new access token;
3. the configured owner ID.

The first success binds issuer, subject and target context to the existing `operator` row. Batches keep their `actor_id`, so nothing is migrated.

Rejected: binding whoever signs in first, which is a race, and matching on username or email, which InvenTree lets people change.

A primary key identifies a user only within one InvenTree database. A restored or replaced InvenTree could reuse it, so the binding includes the target context, and a new context needs a new binding.

Configuration is the authority. When `INTAKE_OWNER_USER_ID` changes, startup ends every session, and the new owner's first sign-in replaces the binding. The earlier row is kept as history, and the batches stay with the same operator.

### Application-owned sessions

A session is a random 256-bit ID in a cookie. The database stores only its SHA-256.

- The cookie is `HttpOnly`, `SameSite=Lax` and `Path=/`. It is also `Secure`, with the `__Host-` prefix, when the public origin is HTTPS. `Strict` would drop it on the way back from InvenTree.
- Sign-in always creates a new session ID.
- Each session has its own CSRF token, derived from the session ID with HMAC-SHA-256, using a key derived from the encryption key described below. It replaces the per-start token in this mode, so it survives a server restart.
- Idle and absolute limits follow PM-3 and are checked on the server.

Cookies aren't separated by port. On loopback, the browser also sends this cookie to a local InvenTree on `127.0.0.1`. That server already belongs to the operator, so this is accepted for development and noted in the setup guide.

### InvenTree tokens stay on the server, encrypted

Later checks need the user's access and refresh tokens. They are stored in the session row, encrypted with AES-256-GCM. The key is in the secrets directory, outside the database and its backups, and the session ID hash is the associated data.

Rejected: keeping tokens only in memory, because each restart would sign the operator out.

Refresh tokens rotate with no grace period, so two concurrent refreshes would lose the session. One refresh runs per session at a time, under a row lock and with a short timeout. If the response is lost, the session asks for sign-in again; it doesn't retry with a spent token.

### One manifest decides what access means

A server-owned, versioned manifest lists the InvenTree roles each feature needs. `REQUIRED_ROLES` moves into it, so designation and sign-in share one list.

| When                    | Roles needed                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| Always                  | `view` on `part`, `part_category`, `stock`, `stock_location` and `purchase_order`                           |
| Approvals can write too | The existing `REQUIRED_ROLES`: `add` and `change` on `part`, `stock`, `stock_location` and `purchase_order` |

A check compares both the user's roles and the granted scopes with the manifest, and has one of three results:

- `granted`: everything needed is present.
- `denied`: InvenTree answered and something is missing. The result lists the missing roles by name.
- `unverified`: no complete, trustworthy answer. It never says a permission is missing.

There is no partial access. A superuser passes, as in InvenTree.

### When access is checked

| Moment                                   | Rule                                                                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| Sign-in and bootstrap                    | A fresh check. Anything but `granted` returns no workspace data                               |
| Other requests                           | Use the last `granted` result for up to 60 seconds, then check again                          |
| InvenTree unreachable in an open session | Keep the last `granted` result for up to 15 minutes (PM-2), then refuse as `unverified`       |
| Approval                                 | A fresh check, finished before the approval transaction opens. No grace period                |
| An approval replayed by idempotency key  | The session and access are still required; the original result is returned                    |
| A run already approved                   | Continues with the designated writer, which has its own checks. Signing out doesn't cancel it |

A `denied` result takes effect at once and ends the grace period.

T11 also asked for a check of the user at dispatch and before each write. With PM-1's recommendation the write isn't made with the user's authority, so approval is the last point where it decides anything. A permission lost between approval and dispatch doesn't stop that run. The follow-up in "Risks" owns this limit.

### The gate refuses by default

The gate runs in the same hook as the Host and Origin check, after it. In sign-in mode every `/api/v1` route needs a session with access, unless it is on a short list: health, readiness, bootstrap and the session endpoints. A test walks the registered routes, so a new route is protected unless someone adds it to the list.

Media is covered because `<img>` requests carry the cookie. A bearer token in JavaScript would not have worked for them.

### The public origin is chosen from a fixed list

The redirect address must match the origin the browser uses, but the gateway hides it. The launcher passes the exact allowed public origins to the server, and the gateway names its own in a header that it always overwrites. The server uses that value only to choose from the list, so a forged header can select only an address already registered for the client.

InvenTree must be reachable at one address from both the browser and the server. The local InvenTree listens on loopback only, so a phone on the tailnet can't sign in against it.

### Signing out

Sign-out deletes the session, closes its live connections and clears stored reads in the browser. It then tries to revoke the InvenTree tokens. A failed revocation is logged and doesn't keep the user signed in.

The InvenTree session itself stays open, because its RP-initiated logout is off. The signed-out page says so. "Use another account" asks InvenTree to prompt again (`prompt=login`), which task 1 verifies.

## State, authority and failure behavior

New tables belong to a new `access` module.

| Field                                                     | Meaning                                  | Set by                   | Cleared by                                                                  | Read by                | Invariant                                                                            |
| --------------------------------------------------------- | ---------------------------------------- | ------------------------ | --------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------ |
| `operator_identity` issuer, subject, context, replaced at | The InvenTree user bound to the operator | First successful sign-in | Marked replaced when a newly configured owner first signs in; never deleted | Sign-in                | At most one current row for each operator and context, equal to the configured owner |
| `access_login` state hash, nonce, verifier                | A sign-in in progress                    | Starting sign-in         | Its callback, or expiry after 10 minutes                                    | Callback               | Used once, only by the browser that holds its cookie. At most 20 are pending         |
| `access_session` ID hash, created, last used              | A signed-in browser                      | Successful callback      | Sign-out, expiry, a changed owner or a restore                              | Gate, live updates     | The raw ID is never stored                                                           |
| `access_session` encrypted tokens                         | InvenTree tokens for later checks        | Callback, refresh        | With the session                                                            | Access check, sign-out | Only the latest rotated pair is kept                                                 |
| `access_session` result, checked at, manifest             | The last access check                    | Every completed check    | With the session                                                            | Gate                   | `granted` counts only for the current manifest version and within its age limit      |
| Encryption key file                                       | Protects stored tokens                   | First start in this mode | Operator action                                                             | Token storage          | Never in the database or a backup                                                    |

Failure behavior:

| Failure                                              | Result                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| Wrong, expired or reused `state`, or no login cookie | Sign-in fails with a safe message. No session is made                          |
| Wrong issuer, audience, nonce or signature           | Same                                                                           |
| A different InvenTree user                           | `access_denied`. No session is made, and the new tokens are revoked            |
| Refresh refused                                      | The session ends and the operator signs in again                               |
| Encryption key missing or changed                    | Existing sessions end. Nothing else is affected                                |
| Session ends with unsaved edits                      | The page keeps them, offers sign-in in a new tab, then lets the operator retry |

An approval that was refused for access can be sent again after sign-in with the same idempotency key, because the refusal comes before any record is written.

## Verification strategy

| Risk                                         | Evidence                                                                                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| InvenTree doesn't behave as its source reads | Task 1 runs the whole flow against the local InvenTree 1.5.0. Results go on the PR                                                                             |
| Protocol attacks                             | Integration tests with a test issuer: state, nonce, audience, issuer, signature, reused code and account substitution                                          |
| A route without the gate                     | A test over every registered route, signed out and denied                                                                                                      |
| Session state depends on event order         | A seeded sequence test of sign-in, refresh, lost refresh response, role loss, outage, expiry, sign-out and restart, with events between the calls of a request |
| Secrets leak                                 | Existing log-contract tests, extended with codes, tokens, session IDs and callback URLs                                                                        |
| Rights lost just before approval             | An integration test that removes a role between preparation and approval                                                                                       |
| Pages and recovery                           | Frontend feature tests, and a recorded walkthrough against the local InvenTree                                                                                 |

The test issuer must cite the InvenTree or django-oauth-toolkit source for each behavior it models. It can't prove real InvenTree behavior; task 1 and the task 5 walkthrough do that.

Core flows touched, from `tooling/test-obligations/register.json`:

- `access-bootstrap`: gains the sign-in mode. Extends `intake-server/src/api/server.integration.test.ts` and `frontend/src/App.bootstrap.feature.test.tsx`.
- `approval-prepare`: approval gains the fresh check. Extends the flow's registered server tests.
- `live-updates`: connections end with the session. Extends the flow's registered server tests.
- `dev-launcher`: passes the mode and public origins. Extends the flow's registered tests.
- `access-sign-in`: a new flow, from the sign-in page to workspace data or a refusal. Task 3 adds its server evidence and register entry, and task 4 its UI evidence.

## Migration, rollout and recovery

- One migration adds the three tables and their grants. It changes no existing row, and no test data has to be removed.
- Development-key mode stays the default, so merging changes nothing until the operator opts in.
- Going back is a setting: restart in `development-key` mode. The operator's batches are the same in both modes.
- Before a real InvenTree is used, a superuser enables the `OIDC` flag and registers the client. The setup guide gives the exact values.
- Backups contain encrypted tokens but not the key. A restore deletes all sessions and pending sign-ins, so the operator signs in again.

## Risks and open decisions

- **Experimental provider.** An InvenTree upgrade could change or remove it. The task 1 checks stay as a repeatable script to run before an upgrade.
- **Writes don't carry the user's identity in InvenTree.** Its history names the designated writer. Bench Intake records who approved. If PM-1 is accepted, a follow-up change for delegated writes is created before this one is archived, and it owns the check at dispatch.
- **Endpoints with their own permission classes.** Scopes may not limit them as expected. Task 1 lists each endpoint the app reads and what it enforces.
- **A lost refresh response** costs a sign-in. This is accepted.
- **Decisions PM-1 to PM-5** are written here and in the specs as recommended. A different answer updates both before the task it affects. They are in the [proposal](proposal.md#open-decisions-and-assumptions).
