# Signing in with InvenTree

**Purpose** — Let people open Bench Intake with their InvenTree accounts.

**Include** — Registering the client in InvenTree, server settings, what people see, ending access and going back.

**Exclude** — See the [server architecture](../intake-server/ARCHITECTURE.md#signing-in-with-inventree) for how sessions and checks work, and [running the app](development.md) for everything else.

Bench Intake normally runs with a development key and doesn't ask who is using it. In sign-in mode, people sign in through InvenTree, and the app never sees their passwords.

Anyone whose InvenTree account has the permissions Bench Intake needs can sign in. They all share one workspace: the same batches, settings and AI agents. Bench Intake doesn't record who approved what, and InvenTree's history names the writer account.

## Before you start

- **InvenTree version.** Before 1.7.0, InvenTree doesn't limit sign-in tokens to what they were issued for ([GHSA-m4r7-7rrj-gfm2](https://github.com/inventree/InvenTree/security/advisories/GHSA-m4r7-7rrj-gfm2)).
  Any client registered there gets its user's full permissions. Use 1.7.0 or later for a real server; the sign-in check has passed on 1.7.8. To write to one, set up a [live app](live-app.md).
- **Address.** InvenTree needs an HTTPS address that both the browser and the Bench Intake server can reach. Plain HTTP is accepted only on this computer.
- **Same server.** Sign-in must use the InvenTree that the app reads. The mock inventory has no sign-in.

## Set up InvenTree

You need a superuser. The [local development InvenTree](development.md#signing-in-with-the-local-development-inventree) already has steps 1 to 3 done for `http://127.0.0.1:4330`.

1. Turn on the experimental provider with the `OIDC` flag, for example `INVENTREE_FLAGS='{"OIDC": [{"condition": "boolean", "value": true}]}'`, then restart InvenTree.

2. In the admin site, add an application under **Django OAuth Toolkit**:

   | Field                    | Value                                                                                                                              |
   | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
   | Client type              | Confidential                                                                                                                       |
   | Authorization grant type | Authorization code                                                                                                                 |
   | Algorithm                | RSA with SHA-2 256                                                                                                                 |
   | Hash client secret       | On                                                                                                                                 |
   | Redirect URIs            | Each address the app is opened at, followed by `/api/v1/session/callback`, such as `http://127.0.0.1:4330/api/v1/session/callback` |

   Copy the client secret before saving, because InvenTree stores only its hash.

3. Optionally turn on **Skip authorization**. Otherwise InvenTree asks people to approve Bench Intake at each sign-in.

4. Give each person who should use Bench Intake view permission on parts, part categories, stock, stock locations and purchase orders. A server that can write also needs add on all of these, and change on all except part categories.

   **Everyone with these permissions gets in.** A server that only reads needs no more than view, which many InvenTree users have.

5. Optionally [send people back after they log in](#send-people-back-after-they-log-in), so they press **Sign in with InvenTree** once.

### Send people back after they log in

InvenTree forgets where a person was going when it asks them to log in. They end on its home page and must press **Sign in with InvenTree** again. Version 1.7.8 does this. In 1.8.0 they would end on a page that doesn't exist, going by its source.

A rule in the proxy in front of InvenTree fixes this. The local development InvenTree already has it. For InvenTree's own Docker setup, which uses Caddy:

1. Copy [`return.html`](../tooling/inventree-dev/proxy/sign-in/return.html) to a folder the proxy can read, and mount it at `/srv/sign-in`.
2. Copy the `@sign_in_return` block from the local [`Caddyfile`](../tooling/inventree-dev/proxy/Caddyfile) to yours, before its last `reverse_proxy` line.
3. Restart the proxy.

It works for logging in with a password, with or without a second factor. People who log in to InvenTree through another provider still press the button twice. If InvenTree's pages aren't under `/web`, change that in `return.html`.

## Set up Bench Intake

With the local development InvenTree, `INTAKE_ACCESS_MODE=inventree-login` is enough.

For a real server with `pnpm dev`, run this in the checkout that will use it:

```bash
pnpm dev:connect
```

It asks for the address, the client, and the API token of a **reader**: an InvenTree user who can view parts, part categories, stock, stock locations and purchase orders. It checks each answer, then saves them privately. Plain `pnpm dev` in that checkout then uses the server.

- **More than one server.** `pnpm dev:connect --server workshop` saves another, and makes it this checkout's default. `pnpm dev --server workshop` uses it once, and `INTAKE_SERVER=workshop` chooses it for other commands.
- **Settings that win.** A mock, local or external InvenTree chosen in `.env` is used instead of the default, and `pnpm dev` says so. `INTAKE_INVENTREE_READ_ONLY=true` always keeps a server read-only.
- **Changing it.** Stop the app and run the command again. Enter keeps an answer. Everyone signs in again afterwards.
- **Removing it.** Delete its folder from `servers` in `~/.local/state/bench-intake`. In a checkout that used it by default, connect another server or set `INTAKE_USE_MOCK_INVENTREE=true`.

To let approvals add records, see [writing to a real InvenTree](live-app.md).

### Without the command

A server started on its own, or `pnpm dev` with an env file, needs these settings:

1. Put the client secret alone in a file named `sign-in-client-secret` in the secrets directory, readable only by the user the server runs as (`chmod 600`). The directory is `INTAKE_SECRETS_DIR`, or `secrets` in the app's state folder under `pnpm dev`.

2. Set these, then restart:

   ```dotenv
   INTAKE_ACCESS_MODE=inventree-login
   INTAKE_SIGN_IN_CLIENT_ID=<client ID>
   ```

   A server started without `pnpm dev` also needs `INTAKE_SIGN_IN_ISSUER`, the InvenTree address followed by `/o`, and `INTAKE_PUBLIC_ORIGINS`, a comma-separated list of any other addresses browsers use.

Remove `INTAKE_OWNER_USER_ID` if an earlier version's settings have it. Nothing starts while it is set.

If anything is missing, the page says sign-in isn't set up and the server's `sign_in_setup_required` log line names it. The server never falls back to the development key.

The server makes a `session-key` file beside the client secret on its first start. Keep it private and out of backups. Deleting it signs everyone out.

## What to expect

- **Pressing the button twice.** If you aren't logged in to InvenTree, its login page may not [send you back](#send-people-back-after-they-log-in). Log in there, return to Bench Intake and press **Sign in with InvenTree** again.
- **Sessions** end after 12 hours without use, and after 7 days at most.
- **Losing access.** Bench Intake checks permissions about once a minute. If InvenTree can't be reached, the last check stays good for 15 minutes. Unsaved edits stay in the page while access is lost.
- **Signing out** doesn't log you out of InvenTree. Do that too on a shared computer.
- **On `127.0.0.1`** cookies are shared between ports, so other programs on this computer that serve pages there can receive the session cookie. Use HTTPS on a machine you share.

## Stop someone's access

Remove the user's permissions or deactivate them in InvenTree. Bench Intake refuses them at its next check.

**This doesn't stop a run that has already started.** Runs write with the separate writer account. Cancel the run in the app if you still have access. Otherwise, revoke the writer's API token in InvenTree:

- A request already sent may still finish. Later writes are refused.
- A record whose creation was refused can stay unknown, and can block later rounds of that batch.
- A queued run waits, and **starts by itself** once the runner has a working token. Cancel it first if it must not run.

Stopping the apply runner isn't enough, because it finishes the run in progress first.

## Go back to the development key

Set `INTAKE_ACCESS_MODE=development-key`, remove the other sign-in settings and restart. Batches are the same in both modes. In development-key mode anyone who can reach the app can use it.
