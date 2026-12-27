# Design assessment

## Context and grounding

Designation, the runner and sign-in all exist. `pnpm dev` joins the first two for the local InvenTree. This change does the same for a real server, and adds what the local one didn't need: protection for data that can't be made again. The [proposal](proposal.md) lists what is unsafe today, with sources.

This is a medium change. Most of it is in the launcher.

In this plan, the **live app** is `pnpm dev` with writes to a designated external server turned on.

## Goals and constraints

- Nothing is written to a real server unless the operator named that server in settings and designated it.
- No development command deletes the live app's data.
- Only reviewed code writes real records or changes the live database.
- BI-042's rules for sending a request at most once are unchanged.

## Decisions and alternatives

### L1. Three settings, checked together

**Decision.** The live app needs all of these. Anything missing or different refuses to start, before any service or state is touched.

| Setting                              | Rule                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `INTAKE_INVENTREE_READ_ONLY=false`   | As for the local InvenTree                                                          |
| `INTAKE_INVENTREE_WRITE_ORIGIN`      | Must equal `INTAKE_INVENTREE_URL` exactly                                           |
| `INTAKE_INVENTREE_WRITER_TOKEN_FILE` | An absolute path outside the repository to a private file that holds only the token |

It also needs `INTAKE_ACCESS_MODE=inventree-login` (EW-1), real agents, and `INTAKE_BACKUP_DIR` (L5), a directory outside the repository and the app's state. It refuses `INTAKE_DEV_ADMIN_URL` and `INTAKE_APP_STATE`, which would move the data somewhere L3 doesn't protect.

The operator keeps these in their own file and starts with `INTAKE_ENV_FILE=.env.live pnpm dev`. The usual `.env` stays on test data.

**Why.** `READ_ONLY=false` is already in many `.env` files for the local InvenTree. Naming the server again means that changing only the URL can't turn on writes to it.

**Rejected.** *The writer token in the environment.* The launcher would hold it, and could pass it on. Only setup reads the file.

### L2. Designation is a separate command, run once

**Decision.** `pnpm dev:designate --confirm-origin=<origin> --label=<name>` reads the same settings, prepares the live database, and calls `designate`. The gate goes in the app's private state, as for the local InvenTree. It refuses while the app is running. The live app refuses to start until the server is designated, and names the command.

After that, each start refreshes the runner's roles, grants and private configuration with the code in `local-writer.ts`, made general. The launcher removes that configuration when the app stops. A read-only start can't, because it uses another database and state directory (L3).

- **No designating at startup.** `ensureLocalWriter` designates again when `activation.json` is missing, which makes a new gate with no witnesses. The live app doesn't. A designated database whose gate is missing or incomplete refuses to start, and points to recovery (L6).
- **One live app.** The state directory depends on the address and the credential reference, so changing either would look like a new, undesignated server. `dev:designate` therefore refuses when the live database server holds any app other than a history app, or `INTAKE_BACKUP_DIR` holds any copy, and says what it found. `--start-again` overrides that (L6).

**Rejected.** *Designate at startup, as for the local InvenTree.* Giving write authority over a real server should be a deliberate act, with the address retyped.

### L3. The live app has its own database server

**Decision.** A second Compose project, `bench-intake-live`, runs the same pinned PostgreSQL with its own container, volume, loopback port and secrets file. `pg-identity.ts` describes both servers, and the target decides which one is used. No command deletes the live volume.

- State directories are already scoped to the database server, so the live app never opens a read-only app's data.
- `pnpm inventree:dev reset` names its own volume and secrets, so it can't reach the live one. It counts running apps in every state directory, which still works.
- `pnpm dev:wipe-batches` refuses live settings, and refuses any database that holds an external designation.

**Rejected.** *Share the server and teach each command to skip live data.* It fails open: a command that forgets destroys the data.

### L4. Only code on `main`, and no reload

**Decision.** One list of source paths serves both the check at the start and the watcher: `frontend/`, `contracts/`, `intake-server/`, `media-decoder/`, `tooling/`, and the root manifests and lockfile, without dependencies, build output or `*.test.*` and `*.spec.*` files. Test support files stay in the list, because setup loads some of them.

- **At the start.** Every live command refuses unless those paths have no uncommitted or untracked files and the commit is on `origin/main`, as last fetched. It doesn't fetch. The startup output names the commit.
- **While running.** A change to any of those paths stops the app as Ctrl-C does. It never restarts on the new code, and makes no copy (L5), because the copy would run the changed code.
- **In between.** The launcher takes the watcher's first snapshot before the Git check, and compares it again just before the runner starts. Setup and the VM can take minutes.

Every live command means `pnpm dev`, `dev:designate`, `dev:backup`, `dev:open-copy`, `dev:release-writer`, `agents:reap` and `codex:login`. The last two use the app's state too, so with live settings they resolve the live server and follow the same check.

**Why.** Today's watcher covers only the server's packages, but Vite serves `frontend/` straight from disk, and the runner starts a child for each run that reads source from disk. A child or page can still load in the moment before the watcher notices. That is accepted, and the guide recommends a separate checkout.

**Rejected.** *A built release.* It is the right answer for a permanent installation, and there is no such build yet.

### L5. A cold copy at every start and stop

**Decision.** The launcher copies the live app's data while the app is stopped: at every start, before setup migrates anything, and again after a clean stop. `pnpm dev:backup` does the same on demand. If the copy at the start fails, the app doesn't start. A failed copy at the stop is reported.

Each copy is a new dated directory under `INTAKE_BACKUP_DIR`. It is written under a temporary name and renamed when it is complete and checked. It holds:

- the database and its roles, dumped by the tools in the live database's own container, so that they always match the server;
- the state file, the live server's secrets file and the whole gate;
- the commit, the list of migrations, and a digest of every file.

Photos go in one shared directory by digest, so each is copied once. A missing photo that the database still needs is reported and doesn't stop the copy.

A copy holds passwords for the loopback database, so its directory is private. It holds no InvenTree token, sign-in secret, session or raw agent output. Nothing deletes a copy.

**Why this is safe without turning writing off.** The launcher holds the app's lock, the live server has no other users, and the copy refuses while any other connection to the database is open. So nothing can write, and the gate and the database agree.

**Rejected:**

- *The existing archive tool.* It needs the activation disabled, refuses a database older than the code, and restores only into a quarantined database that the app can't open. Changing all three would weaken rules that a permanent installation needs. This change leaves it alone.
- *Copy only before an upgrade.* DBOS changes its own tables too, and a disk failure would lose every write since the last upgrade.

### L6. Recovery never writes again

**Decision.** A copy can only be read. No command puts one back in place of the live app, or lets one write.

| State     | What it is                                                           | Entered by                    | Can write |
| --------- | -------------------------------------------------------------------- | ----------------------------- | --------- |
| Live      | The one app that `pnpm dev` runs with live settings                  | `dev:designate`               | Yes       |
| Set aside | An earlier live app, kept whole and never started                    | `dev:designate --start-again` | No        |
| History   | A copy opened for reading, with its own database and state directory | `dev:open-copy --from=<copy>` | No        |

No state leads back to Live.

- **`dev:open-copy`** checks every digest, and that the copy's migrations are the first part of the checkout's list with matching digests. It creates new database roles, never loading or changing existing ones. It loads the copy into a new database and a new state directory marked as history, and starts the app on it. A history app gets no deployment, runner or agents, and its queued runs are never delivered. The copy's gate stays inside the copy. The command never touches the live app's files.
- **`dev:designate --start-again`** finds the earlier live app by looking through the live server and its state directories, not from the current address. If it finds more than one, it names them and refuses, and the operator moves the wrong ones away. It refuses while that app holds a writer claim. It makes a last copy if that app can still be read. That copy may come from data that fails the check below, so it is marked as set aside and is ignored by the check. Then it renames the earlier state directory to a dated name, and designates as if for the first time. The old database stays. If it stops part-way, running it again finishes. It prints that the old records can be read with `dev:open-copy`, and that lots they show as added mustn't be approved again.
- **One check for old data.** A disk restore can put back a state directory that looks live but lacks later sends. One helper decides whether the live app's data is current. It runs before every live start and before every copy, so a copy is never made from data that fails it. It refuses when:
  - any copy of this deployment holds a witness that the gate lacks;
  - any copy came from a deployment that was designated later, going by the designation time that each copy's manifest records;
  - the state directory's inode number isn't the one that `app.json` recorded at designation, which means that the directory was restored or copied. The device number isn't compared, because macOS can change it at a restart.
- **The first copy.** `dev:designate` ends by making it. Running the command again makes one that was missed, but only while the gate has no witnesses.

| What happened                                      | What the operator does                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A migration failed                                 | Go back to the previous commit on `main`. Migrations run in one transaction, so nothing changed.  |
| An upgrade finished but was bad                    | Stop, and wait for a fix on `main`. The copy made at that start can be read meanwhile.            |
| The data can't be used again, or the disk was lost | Open the latest copy to see what was added. Check InvenTree for anything newer. Then start again. |
| Power was lost, or the runner was killed           | The runner's writer claim stays behind, and every run refuses to start. Use `dev:release-writer`. |

**`dev:release-writer`** runs while the app is stopped, and holds the app's lock throughout. It checks that no connection holds the runner's, apply or scheduler role, waits longer than one request can last, and checks again. Then it moves the claim aside. The interrupted run is settled in Changes as usual. A writer that lost its database connection or its claim can't start another send.

A power loss can also leave a witness or claim file half-written ([#607](https://github.com/MitchReyno/InvenTree-Importer/issues/607)), and one such witness blocks every later run. Task 2 publishes both whole. The temporary files go outside `witnesses/` and the claim directory, because a leftover file in either is itself refused.

**Rejected.** *Restore a copy over the live app when nothing was sent since.* It would save redoing unfinished batches after a bad upgrade. But it can bring back a run that was cancelled, and a mistake in deciding "nothing was sent" adds stock twice. Fixing forward is safer, and bad upgrades should be rare.

## State, authority and failure behavior

| Field                                                           | Meaning                                                             | Set by                                         | Cleared by                                   | Read by                                               | Invariant                                                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------- |
| Live database secrets file                                      | Which live server exists, and its passwords                         | First `dev:designate` or `dev:open-copy`       | Never by a command                           | Launcher, setup                                       | Without it, no live app starts                                 |
| `app.json` with a new live version, and its directory's file ID | This state directory belongs to a live app, and is the original one | `dev:designate`                                | Never. `--start-again` renames the directory | Setup, launcher, wipe command, the check for old data | At most one such directory has its original name               |
| `writer` in that `app.json`                                     | The runner's roles, deployment and config path                      | `dev:designate`, after designation             | Never                                        | Setup, launcher                                       | Present only when the deployment and its activation exist      |
| `retained/runner.json`                                          | The runner's configuration, with its token                          | Each live start                                | The launcher, when the app stops             | The runner                                            | Names the designated server and no other                       |
| `history` in an `app.json`                                      | This app is for reading only                                        | `dev:open-copy`, when it creates the directory | Never                                        | Setup, launcher, API                                  | Such an app has no `writer`, deployment, gate or runner        |
| The gate's `writer` claim                                       | A writer may still be sending                                       | The apply child, as today                      | That child's parent; `dev:release-writer`    | The apply child                                       | Moved aside by a command only when no writer connection exists |

- **Authority:** approval, the writer check and the version check are unchanged. Settings alone never grant it.
- **Stopping:** Ctrl-C and a source change let the runner finish or stop the request in hand, as today. A sleeping Mac looks like a lost connection, and the run is settled in Changes.
- **Secrets:** the writer token is read only by setup and `dev:designate`, and saved only in `runner.json`, as for the local InvenTree. Copies hold no InvenTree token.

## Verification strategy

| Outcome or risk                                   | Evidence                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Each missing or wrong setting refuses, untouched  | Unit table over the settings, checking that no service started                                                                                                                                                                                                                                               |
| Only clean code on `main` runs                    | Unit tests against small temporary Git repositories: clean, changed, untracked, other branch, behind `main`, no `origin/main`; a change made between the check and the runner's start                                                                                                                        |
| A source change stops the app                     | Launcher tests with a scripted runner: a server, frontend, tooling and lockfile change each                                                                                                                                                                                                                  |
| Resets and wipes can't reach live data            | Tests that list every volume, file and database those commands name; a functional test that wipe refuses an external designation                                                                                                                                                                             |
| Designation and start work for an external server | Functional test through the existing send seam, with the owned fake answering as an HTTPS server                                                                                                                                                                                                             |
| Copies are complete, and never partial            | Functional test that copies, upgrades and opens a copy; a table test that stops after each step of a copy, an open and a start again, then runs it again                                                                                                                                                     |
| Recovery can't lead to a second send              | A seeded sequence test over send, cancel, copy, stop, crash, release, open a copy, start again, put an old state directory back, change the address or the backup directory, and start. It checks that no witnessed create is sent again, that at most one app can write, and that a history app never sends |
| Real writes                                       | Task 5, with Mitch                                                                                                                                                                                                                                                                                           |

Core flows touched:

- `dev-launcher`: gains the live app's refusals and start. Its tests are extended.
- `target-protection`: gains an external server written from the launcher. Its flow test is extended.
- `apply-cancel-recover`: a run interrupted by a kill is settled after `dev:release-writer`. Its flow test is extended.
- `apply-run` and `access-sign-in`: unchanged, and used by task 5.

## Migration, rollout and recovery

Everything before task 5 leaves real servers alone, and existing apps behave as before. To go back, stop using the live settings. A read-only app for the same server has its own data, so it doesn't show the live app's batches. Records already in InvenTree stay.

Task 4 changes [Database contents](../../../AGENTS.md#database-contents) before the first designation, so no migration that drops data can merge in between.

## Risks and open decisions

- **Later plan versions.** A designated deployment keeps the plan version it was made with, and nothing moves one to a newer version. After this change, a `bench-effects-plan/6` would leave the live app unable to use it without starting afresh. The change that adds `/6` must plan that move. Task 5 files this as a known issue, so that it has an owner.
- **InvenTree upgrades.** BI-085's version check stops writes when the server moves to an untested version. The operator should upgrade InvenTree only between runs.
- **Slow or full backup disks.** The app won't start if its copy can't be made. Only new photos are copied, so the time is mostly the database dump. The guide says how to choose the directory.
- **What the check can't see.** Sends made after the last copy are in no copy. If an old database and gate are put back inside the original directory, both can agree and the check passes. A block-level clone of the disk can do the same. The guide says to start again after any disk restore.
- **What a copy can't cover.** A disk failure loses what was written since the last start or clean stop. Those records are still in InvenTree.
- **One agent VM.** The live app and a development app can't both use it at once. The guide says to stop one first.
- **Spec wording.** "Target development profiles" says an external target never starts a runner, and BI-043 has a pending edit to it. This change adds its rule as a requirement of its own, and task 6 corrects the old wording once BI-043 is archived.
- **Decisions for Mitch:** EW-1 to EW-4 in the proposal.
