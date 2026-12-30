# Writing to a real InvenTree

**Purpose** — Let `pnpm dev` add approved records to a real InvenTree, and stop or start over safely.

**Include** — Accounts, settings, designating the server, daily use, recovery after a crash and discarding an app instance.

**Exclude** — See [signing in](sign-in.md) for the sign-in client, [running the app](development.md) for everything else and [release designation](../tooling/deployment/release.md#designating-a-writable-inventree) for other installations.

A **live app** is `pnpm dev` with writes to an external InvenTree turned on. Approving a round there adds real records. Nothing in Bench Intake can undo them.

## Know the limits first

- **The app's own data can be lost.** Its batches and its record of what it wrote live only in this app instance. There is no backup, and an update or a crash can force you to start a new one. The new one doesn't know what the old one added.
- **Two development commands delete that data.** `pnpm inventree:dev reset --yes --database-server`, from any checkout, wipes the database server the live app shares, and refuses only while the app runs from the folder below. `pnpm dev:wipe-batches --write --yes` with the live settings empties it. Don't run either while you still need the record.
- **Back up InvenTree** before the first write, and start with one lot of one cheap part.
- **Versions.** Only InvenTree 1.7.8 and later 1.7 patches are supported. If the server moves to another version, writes stop until it is supported.

## Set up InvenTree

1. Make three separate users. None needs to be staff or a superuser, except that only a staff writer can create parameter templates.

   | User   | Permissions                                                                                                    |
   | ------ | -------------------------------------------------------------------------------------------------------------- |
   | Owner  | You. The permissions a server that can write needs, in [signing in](sign-in.md#set-up-inventree)               |
   | Reader | View on parts, part categories, stock, stock locations and purchase orders                                     |
   | Writer | View, add and change on parts, stock, stock locations and purchase orders, and view and add on part categories |

2. Create an API token for the reader and one for the writer.

3. If batches will make purchase orders, turn off **Auto Complete Purchase Orders** in InvenTree's system settings, as a staff user. While it is on, InvenTree completes an order as soon as its last line is received, and later rounds of the batch can't add to it. The app warns before each such round.

4. [Register the sign-in client](sign-in.md#set-up-inventree) with the redirect address `http://127.0.0.1:4330/api/v1/session/callback`.

## Set up Bench Intake

1. Use a separate checkout of `main`, where nobody edits code, and run `pnpm install --frozen-lockfile` there. A live app refuses uncommitted, untracked or unmerged source, and stops when its source changes.

2. Make a private folder outside every checkout (`chmod 700`). Put the writer's token alone in a file there, and the sign-in client secret alone in `sign-in-client-secret` in a `secrets` folder. Make both files readable only by you (`chmod 600`).

3. Copy `.env.example` to `.env.live` in that checkout, make it private too, and set:

   ```dotenv
   INTAKE_APP_STATE=/home/you/.local/state/bench-intake/live-workshop
   INTAKE_SECRETS_DIR=/private/folder/secrets
   INTAKE_INVENTREE_URL=https://inventory.example.invalid
   INTAKE_INVENTREE_TOKEN=<reader's token>
   INTAKE_INVENTREE_READ_ONLY=false
   INTAKE_INVENTREE_WRITE_ORIGIN=https://inventory.example.invalid
   INTAKE_INVENTREE_WRITER_TOKEN_FILE=/private/folder/writer-token
   INTAKE_ACCESS_MODE=inventree-login
   INTAKE_SIGN_IN_CLIENT_ID=<client ID>
   INTAKE_OWNER_USER_ID=<owner's user ID>
   INTAKE_USE_MOCK_AI_AGENTS=false
   ```

   Give `INTAKE_APP_STATE` a new folder name in `.local/state/bench-intake` in your home folder, written out in full. There, a database reset sees the app running and refuses.

   Write both addresses identically: HTTPS, lower case, and nothing after the host and port. For agents in the VM, add the [VM settings](development-vm.md).

Every command below needs `INTAKE_ENV_FILE=.env.live`. Without it, `pnpm dev` uses your usual `.env`.

## Designate the server, once

Stop the app if it is running, then retype the address:

```bash
INTAKE_ENV_FILE=.env.live pnpm dev:designate \
  --confirm-origin=https://inventory.example.invalid --label='Workshop InvenTree'
```

This checks the version, that the reader and writer are different users, and the writer's permissions. It adds nothing to InvenTree. The label is the name approvals show. If the command stops part-way, run it again with the same label.

## Start and stop

```bash
INTAKE_ENV_FILE=.env.live pnpm dev
```

- The first lines must say `external InvenTree (LIVE: approvals add records to it)` and name the commit. If they don't, stop.
- **Settings › InvenTree** names the server and the account that approvals write with.
- **Ctrl-C** lets the write in hand finish or stop first, and removes the runner's copy of the writer token. Press it once and wait.
- **To update,** stop the app, `git pull`, `pnpm install --frozen-lockfile` and start again.
- **One VM.** A live app and a development app can't use the agent VM together. Stop one first.
- **To only read the same server,** use another env file without the live settings. That app has its own data and can't see the live app's batches.

## After a crash

Start the live app again **before you edit or pull anything** in its checkout. If the launcher was force-killed, its processes keep running and nothing watches the source ([#1542](https://github.com/MitchReyno/InvenTree-Importer/issues/1542)). A new start stops them.

A run that was in progress is settled in **Changes**. If its result is unknown, check InvenTree before you do anything else. If runs then stay queued and never start, the crash may have left the instance blocked ([#607](https://github.com/MitchReyno/InvenTree-Importer/issues/607)). Discard it.

## Discard an app instance

This permanently deletes the app's photos and private files, and nothing can open its batches or its record of what it wrote again. Those rows stay in a database on the development server until it is reset. Records in InvenTree stay.

1. Stop the app. Check that no runner is left: `pgrep -fl runner-main.ts` should show none from the live checkout.
2. In InvenTree, note what this instance added. Search for the lots it had approved.
3. Remove the `INTAKE_APP_STATE` folder, and nothing beside it.
4. Designate the server again, then start.

**Before approving the same lots again, check that InvenTree doesn't already have them.** The new instance can't tell, and would add them twice.

## If it refuses

| Message                                                     | What to do                                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `inventree_writes_need_designation`                         | Fix each setting it names                                                                   |
| `writer_token_file_refused`                                 | Check the file's path, `chmod 600`, and that it is outside the checkout                     |
| `live_app_source_changed`                                   | Undo or move the files it names, including local files Git ignores                          |
| `live_app_commit_not_on_main`, `live_app_source_unreadable` | Check out `main` and run `git fetch origin`                                                 |
| `live_app_not_designated`                                   | Run `pnpm dev:designate`                                                                    |
| `live_app_setup_interrupted`                                | Remove the folder it names and designate again. Nothing had been designated                 |
| `live_app_gate_missing`                                     | The permission to write was deleted. [Discard the instance](#discard-an-app-instance)       |
| `development_target_binding_changed`                        | `INTAKE_APP_STATE` belongs to another kind of app or another server. Use a different folder |
| `designation_permission_missing`                            | Give the writer the permissions it lists                                                    |

## Stop all writes at once

Revoke the writer's token in InvenTree. A request already sent may still finish. A queued run **starts by itself** once the runner has a working token, so cancel it in the app before you replace the token. See [stopping someone's access](sign-in.md#stop-someones-access).
