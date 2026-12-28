# Signing in with InvenTree

**Purpose** — Set up sign-in so that only the owner's InvenTree account can open Bench Intake.

**Include** — Registering the client in InvenTree, server settings, what the operator sees, ending access and going back.

**Exclude** — See the [server architecture](../intake-server/ARCHITECTURE.md#signing-in-with-inventree) for how sessions and checks work, and [running the app](development.md) for everything else.

Bench Intake normally runs with a development key and doesn't ask who is using it. In sign-in mode, one InvenTree user signs in through InvenTree, and the app never sees their password.

## Before you start

- **InvenTree version.** Before 1.7.0, InvenTree doesn't limit sign-in tokens to what they were issued for ([GHSA-m4r7-7rrj-gfm2](https://github.com/inventree/InvenTree/security/advisories/GHSA-m4r7-7rrj-gfm2)).
  Any client registered there gets its user's full permissions. Use 1.7.0 or later for a real server; the sign-in check has passed on 1.7.8. Bench Intake can't write to a real server yet, because no packaged runner exists for one.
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

3. Optionally turn on **Skip authorization**. Otherwise InvenTree asks the owner to approve Bench Intake at each sign-in.

4. Give the owner's account view permission on parts, part categories, stock, stock locations and purchase orders. A server that can write also needs add on all of these, and change on all except part categories.

5. Note the owner's user ID, the number in the address of their page in the admin site. A username isn't accepted, because it can change.

## Set up Bench Intake

1. Put the client secret alone in a file named `sign-in-client-secret` in the secrets directory, readable only by the user the server runs as (`chmod 600`). The directory is `INTAKE_SECRETS_DIR`, or `secrets` in the app's state folder under `pnpm dev`.

2. Set these, then restart:

   ```dotenv
   INTAKE_ACCESS_MODE=inventree-login
   INTAKE_SIGN_IN_CLIENT_ID=<client ID>
   INTAKE_OWNER_USER_ID=<user ID>
   ```

   A server started without `pnpm dev` also needs `INTAKE_SIGN_IN_ISSUER`, the InvenTree address followed by `/o`, and `INTAKE_PUBLIC_ORIGINS`, a comma-separated list of any other addresses browsers use.

If anything is missing, the page says sign-in isn't set up and the server's `sign_in_setup_required` log line names it. The server never falls back to the development key.

The server makes a `session-key` file beside the client secret on its first start. Keep it private and out of backups. Deleting it signs everyone out.

## What to expect

- **Pressing the button twice.** If you aren't logged in to InvenTree, its login page may not send you back. Log in there, return to Bench Intake and press **Sign in with InvenTree** again.
- **Sessions** end after 12 hours without use, and after 7 days at most.
- **Losing access.** Bench Intake checks permissions about once a minute. If InvenTree can't be reached, the last check stays good for 15 minutes. Unsaved edits stay in the page while access is lost.
- **Signing out** doesn't log you out of InvenTree. Do that too on a shared computer.
- **On `127.0.0.1`** cookies are shared between ports, so other programs on this computer that serve pages there can receive the session cookie. Use HTTPS on a machine you share.

## Stop someone's access

Remove the user's permissions or deactivate them in InvenTree. Bench Intake refuses them at its next check. Restarting with another `INTAKE_OWNER_USER_ID` also ends their session.

**This doesn't stop a run that has already started.** Runs write with the separate writer account. Cancel the run in the app if you still have access. Otherwise, revoke the writer's API token in InvenTree:

- A request already sent may still finish. Later writes are refused.
- A record whose creation was refused can stay unknown, and can block later rounds of that batch.
- A queued run waits, and **starts by itself** once the runner has a working token. Cancel it first if it must not run.

Stopping the apply runner isn't enough, because it finishes the run in progress first.

## Go back to the development key

Set `INTAKE_ACCESS_MODE=development-key`, remove the other sign-in settings and restart. Batches are the same in both modes. In development-key mode anyone who can reach the app can use it.
