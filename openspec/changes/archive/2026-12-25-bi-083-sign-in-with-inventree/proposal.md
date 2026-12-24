# Change proposal

## Problem and intended outcome

Bench Intake doesn't know who is using it. Anyone who can reach its loopback or tailnet origin acts as one server-configured operator, and that operator's InvenTree permissions are never checked. This mattered less while approvals could only write to a test server. `bi-042-write-to-real-inventree` now lets an approval write to a designated InvenTree, and left "who may approve" out of its scope.

The intended outcome:

- The operator signs in with their InvenTree account. Bench Intake never sees the password.
- Before any workspace data is returned, the server checks that the account has every permission the running release needs.
- Permissions are checked again before each approval, and before starting or recovering a run.
- Signing out, or losing InvenTree access, ends access to Bench Intake without discarding saved work.

## Change identity and linked items

- Canonical change name: `bi-083-sign-in-with-inventree`, used in every delivering branch and commit and PR subject.
- Takes over: T11 in the archived [baseline design](../2026-11-07-baseline-specs/design.md), from "Authentication boundary" and "Mandatory access qualification" in [`01-identity.md`](../2026-11-07-baseline-specs/sources/typescript-data-model/01-identity.md).
- Follows: [`bi-042-write-to-real-inventree`](../2026-12-23-bi-042-write-to-real-inventree/proposal.md), which built the designated writer and left identity deferred.
- Coordinates with: [`bi-028-push-agent-activity-live`](../../bi-028-push-agent-activity-live/proposal.md), which also changes the live channel, and [`bi-054-read-config-at-the-edges`](../../bi-054-read-config-at-the-edges/README.md), which moves configuration reads.

## Current behavior and evidence

Checked in this repository at `5e66d861c`:

- `intake-server/src/config.ts` takes the actor, target and context from the environment. Bootstrap reports `mode: development-key` and `permission_gate: deferred_T11`.
- `intake-server/src/api/server.ts` checks Host and Origin on every request, and one per-start CSRF token on every command. Reads need no credential.
- `operator` (migration `0001_foundation.sql`) allows only `identity_kind = 'development'`. Batches, commands and idempotency records refer to that row.
- Inventory reads use a configured or replaced read token. Approved writes use a separate writer token that only the apply runner holds.
- `intake-server/src/execution/server-identity.ts` already reads `/api/user/me/` and `/api/user/me/roles/`. `intake-server/src/operations/designate.service.ts` already lists the roles that writing needs (`REQUIRED_ROLES`).
- `tooling/dev/tailnet.cjs` admits only the tailnet node's owner, then rewrites Host and Origin to loopback. The API therefore can't tell which origin the browser used.

Read from InvenTree 1.5.0 source. `pnpm inventree:dev check-sign-in` confirmed the ones sign-in depends on against the local instance on 2026-12-24:

- The provider is django-oauth-toolkit 3.4.0, mounted at `/o/` behind the experimental `OIDC` flag. `INVENTREE_FLAGS` can turn it on.
- The ID token's `sub` is the user's primary key as text, so it can be compared with `pk` from `/api/user/me/`. No username or email claim is added.
- Token scopes don't limit what a token can do. The source suggested they did, but the local instance showed otherwise. [GHSA-m4r7-7rrj-gfm2](https://github.com/inventree/InvenTree/security/advisories/GHSA-m4r7-7rrj-gfm2) describes this, and 1.7.0 fixes it.
- A deactivated user's identity read fails with a 500 instead of a refusal.
- `/api/user/me/roles/` accepts an OAuth token with `g:read`.
- PKCE is accepted but not required. Access tokens last 10 hours. Refresh tokens rotate on use, with no expiry and no grace period.
- RP-initiated logout is off, so Bench Intake can't end the InvenTree session.
- Signing in on InvenTree's own page loses the way back. `accounts/login/` redirects to the web app without the `next` address (`InvenTree/urls.py`), and the web app then opens its home page. Asking with `prompt=none` instead fails with a server error when `openid` is requested, because the provider doesn't implement a method that oauthlib calls.

## Scope and non-goals

In scope:

- Sign-in with InvenTree through OAuth2/OIDC, for one configured owner.
- Bench Intake sessions that expire and can be revoked, with sign-out.
- A permission check before workspace data, and again before approving and before starting or recovering a run.
- Sign-in, access-denied and access-unverified pages, and sign-in again after expiry without losing unsaved edits.
- Local development InvenTree support, setup instructions and backup behavior.

Not in scope:

- **Several operators**, roles inside Bench Intake, or sharing batches.
- **Writing as the signed-in user.** The runner keeps its designated writer token (decision PM-1).
- **Public or LAN exposure.** The API stays on loopback, and the tailnet gateway stays the only other route.
- **Provider sign-ins** for Claude and Codex, which are separate and unchanged.
- **The Python importer**, which keeps its own token.
- **Removing development-key mode.** It stays for local development and tests, and is never a fallback for a failed sign-in.

## Reuse and dependency assessment

Package versions and licences were read from the npm registry on 2026-12-24. None has been installed or run here.

| Option and relevant version                                    | Goal fit and strengths                                                                                       | Limitations, risks and total adoption cost                                                              | Primary evidence                                                                                                         | Unknowns / proof of fit                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| **InvenTree's OIDC provider** with `openid-client` 6.9.1 (MIT) | Uses the existing account and login page. The library covers discovery, PKCE, state, nonce and token checks  | InvenTree calls the provider experimental. Adds `jose` and `oauth4webapi`                               | [InvenTree API docs](https://docs.inventree.org/en/stable/api/), [openid-client](https://github.com/panva/openid-client) | Task 1 must prove the full flow against 1.5.0   |
| `@fastify/oauth2` 8.3.3 (MIT)                                  | Small Fastify plugin for the redirect flow                                                                   | An OAuth2 client: identity checks on the ID token would be ours to add                                  | [@fastify/oauth2](https://github.com/fastify/fastify-oauth2)                                                             | None needed; not chosen                         |
| `better-auth` 1.7.31 (MIT)                                     | Complete authentication framework                                                                            | Brings its own user model, tables and many dependencies for one owner and one provider                  | [better-auth](https://github.com/better-auth/better-auth)                                                                | None needed; not chosen                         |
| `cookie` 2.0.0 (MIT) with an application-owned session row     | Session, CSRF token, access check and revocation change in one PostgreSQL transaction. Only a hash is stored | We own expiry and rotation, about one service and one repository                                        | [@fastify/cookie](https://github.com/fastify/fastify-cookie)                                                             | Fastify 5.12.7 compatibility, checked in task 2 |
| `@fastify/session` 11.2.2 (MIT) with a custom PostgreSQL store | Maintained cookie and session lifecycle                                                                      | Still needs our store, and splits the session from the access check it must agree with                  | [@fastify/session](https://github.com/fastify/session)                                                                   | None needed; not chosen                         |
| Ask for an InvenTree username and password                     | Works without the experimental flag                                                                          | Bench Intake would handle passwords and bypass InvenTree's MFA and single sign-on. Ruled out by T11     | Baseline design                                                                                                          | Rejected                                        |
| Share InvenTree's session cookie or tables                     | No second sign-in                                                                                            | Couples to Django internals, and gives Bench Intake full use of the InvenTree session. Ruled out by T11 | Baseline design                                                                                                          | Rejected                                        |

**Recommendation:** InvenTree's OIDC provider through `openid-client`, with `cookie` and an application-owned session row. A maintained library handles the protocol, where mistakes are easy and serious. The session stays in our database because it must agree with the access check. T11 asked for a library-owned session store, so this departs from it (PM-4).

## Capabilities

### New capabilities

None. The behavior extends `access-identity`.

### Modified capabilities

- `access-identity`: sign-in, sessions, the access check and its refusals. Development-key requirements are limited to that mode.
- `approval-preparation`: a fresh access check before approval.
- `apply-execution`: a fresh check before starting or recovering a run.
- `debug-mode`: the Dev mode pill shows only in development-key mode.
- `app-settings`, `batch-navigation` and `header-workflow-status`: the masthead and phone menu hold the account in sign-in mode.
- `live-updates`: a live connection ends with its session.
- `operations-backup-restore`: readiness names the identity mode, backups leave out sign-in records, and a restore revives no session.

## Impact and dependencies

- `contracts`: bootstrap gains a sign-in mode and access states, plus session endpoints. Generated files change.
- `intake-server`: a new `access` module, one migration, a route gate in `api/server.ts`, and calls from approval, run commands and live updates.
- `frontend`: access pages around the existing app, an account menu, and clearing stored reads at sign-out.
- `tooling`: the local InvenTree enables the flag and registers a client. The launcher and tailnet gateway pass the public origin.
- External: a superuser must enable the `OIDC` flag and register a client on any real InvenTree. That is the operator's action, never the application's.

## Open decisions and assumptions

Mitch accepted all six recommendations on 2026-12-24, PM-5 and PM-6 after seeing the results of task 1.

| ID   | Question                                                    | Decision                                                                                                                                                                                                                       | Needed before |
| ---- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| PM-1 | Do approved writes use the signed-in user's own token?      | Not in this change. Keep the designated writer, and record who approved. T11 wanted no service account, but delegated writes would change the write credential `bi-042` has just proven                                        | Task 3        |
| PM-2 | What happens to an open session while InvenTree is down?    | Keep working for 15 minutes after the last successful check, except for approving and for starting or recovering a run. Then block until a check succeeds                                                                      | Task 3        |
| PM-3 | How long does a session last?                               | 12 hours idle, 7 days in total                                                                                                                                                                                                 | Task 2        |
| PM-4 | May the session row be ours instead of a library's?         | Yes, for the reason above                                                                                                                                                                                                      | Task 2        |
| PM-5 | What if task 1 shows the provider doesn't work well enough? | Task 1 showed it works, so the change continues. Sign-in stays off on a real InvenTree until Bench Intake can write to 1.7.0 or later, which limits tokens to their scopes. No fallback to passwords or to the development key | Task 2        |
| PM-6 | What happens when the browser isn't signed in to InvenTree? | Sign-in opens in a new tab. InvenTree leaves the user on its home page after they sign in there, so they return to Bench Intake and press the button again, as the page explains. Added in review                              | Task 2        |

Assumptions: one owner, one InvenTree, and InvenTree 1.5.0 or a later version that passes the task 1 checks.
