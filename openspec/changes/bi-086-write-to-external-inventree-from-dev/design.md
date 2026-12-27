# Design assessment

## Context and grounding

Designation, the runner, sign-in and backup all exist. `pnpm dev` joins the first two for the local InvenTree. This change does the same for a real server, and adds what the local one didn't need: protection for data that can't be made again. The [proposal](proposal.md) lists what is unsafe today, with sources.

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

It also needs `INTAKE_ACCESS_MODE=inventree-login` (EW-1), real agents, and `INTAKE_BACKUP_DIR` (L5). It refuses `INTAKE_DEV_ADMIN_URL` and `INTAKE_APP_STATE`, which would move the data somewhere L3 doesn't protect.

The operator keeps these in their own file and starts with `INTAKE_ENV_FILE=.env.live pnpm dev`. The usual `.env` stays on test data.

**Why.** `READ_ONLY=false` is already in many `.env` files for the local InvenTree. Naming the server again means that changing only the URL can't turn on writes to it.

**Rejected.** *The writer token in the environment.* The launcher would hold it, and could pass it on. Only setup reads the file.

### L2. Designation is a separate command, run once

**Decision.** `pnpm dev:designate --confirm-origin=<origin> --label=<name>` reads the same settings, prepares the live database, and calls `designate`. The gate goes in the app's private state, as for the local InvenTree. It refuses while the app is running. The live app refuses to start until the server is designated, and names the command.

After that, each start refreshes the runner's private configuration with `ensureLocalWriter`'s code, made general. The launcher removes it when the app stops. A read-only start can't, because it uses another database and state directory (L3).

**Rejected.** *Designate at startup, as for the local InvenTree.* Giving write authority over a real server should be a deliberate act, with the address retyped.

### L3. The live app has its own database server

**Decision.** A second Compose project, `bench-intake-live`, runs the same pinned PostgreSQL with its own container, volume, loopback port and secrets file. `pg-identity.ts` describes both servers, and the target decides which one is used. No command deletes the live volume.

- State directories are already scoped to the database server, so the live app never opens a read-only app's data.
- `pnpm inventree:dev reset` names its own volume and secrets, so it can't reach the live one. It counts running apps in every state directory, which still works.
- `pnpm dev:wipe-batches` refuses live settings, and refuses any database that holds an external designation.

**Rejected.** *Share the server and teach each command to skip live data.* It fails open: a command that forgets destroys the data.

### L4. Only code on `main`, and no reload

**Decision.** The live app, `dev:designate` and `dev:backup` refuse unless the checkout has no uncommitted or untracked source changes and its commit is on `origin/main`, as last fetched. They don't fetch. The startup output names the commit.

The existing source watcher stays, but a change stops the app as Ctrl-C does. It never restarts on the new code.

**Why.** The runner starts a child process for each run, and that child reads source from disk. A start-up check alone would let later edits write real records. A child can still start in the moment before the watcher notices. That is accepted, and the guide recommends a separate checkout for the live app.

**Rejected.** *A built release.* It is the right answer for a permanent installation, and there is no such build yet.

### L5. Back up before an upgrade

**Decision.** When a live start finds migrations to apply, it takes a backup first, and stops if the backup fails. `pnpm dev:backup` takes one on demand while the app is stopped. Both use the existing archive tool, with three changes:

- **An older database.** The tool accepts one whose migrations are the first part of the code's list, with matching digests, when the caller asks for it. The manifest lists the migrations the database has. Any other difference is still refused.
- **Writing turned off.** The tool still refuses an enabled activation and never changes it. The launcher does that, under the app's lock and with no writer claim. It writes `maintenance.json` in the gate's parent, replaces the activation with a disabled copy, runs the backup, puts the enabled one back and removes the file. If it stops part-way, the next start finds the file and finishes. An activation that is disabled without the file was disabled by a person, and stays so.
- **The right `pg_dump`.** The launcher passes tools that run inside the live database's own container, so they always match the server. The password goes through the container's environment, never its arguments.

Each backup goes in a new dated directory under `INTAKE_BACKUP_DIR`. Nothing deletes one. Startup says how old the newest is.

**Rejected.** *A backup at every start.* It copies every photo each time.

### L6. Recovery

- **A failed upgrade** rolls back, because migrations run in one transaction. The operator goes back to the previous commit on `main`.
- **A bad upgrade that committed** is recovered from the backup into a new database with the existing restore. The gate must be the surviving one. If the gate holds evidence of a write that the backup doesn't, the runner refuses to write, as it does today.
- **A lost disk** loses the gate as well. The backup can be restored and read, but it can't write again. The operator designates the server from a fresh live app, and mustn't approve the old lots again.

Task 4 rehearses the second and third on test data and writes the steps down. The restore tool leaves its database quarantined on purpose, so the rehearsal decides how the app is pointed at it. If that needs more than a documented step, it goes in this design first.

## State, authority and failure behavior

| Field                                     | Meaning                                        | Set by                               | Cleared by                             | Read by                       | Invariant                                                                  |
| ----------------------------------------- | ---------------------------------------------- | ------------------------------------ | -------------------------------------- | ----------------------------- | -------------------------------------------------------------------------- |
| Live database secrets file                | Which live server exists, and its passwords    | First `dev:designate`                | Never by a command                     | Launcher, setup               | Without it, no live app starts                                             |
| `app.json` with a new live version        | This state directory belongs to a live app     | First `dev:designate`                | Never                                  | Setup, launcher, wipe command | Its target is external and its database is on the live server              |
| `writer` in that `app.json`               | The runner's roles, deployment and config path | `dev:designate`, after designation   | Never                                  | Setup, launcher               | Present only when the deployment and its activation exist                  |
| `retained/runner.json`                    | The runner's configuration, with its token     | Each live start                      | The launcher, when the app stops       | The runner                    | Names the designated server and no other                                   |
| `retained/maintenance.json`               | We turned writing off for a backup             | Launcher, before disabling           | Launcher, after enabling               | Next start, `dev:backup`      | While present, the runner doesn't start                                    |
| `enabled` in the gate's `activation.json` | Writes are allowed                             | Designation; launcher after a backup | Launcher before a backup; the operator | The runner's gate, the backup | Re-enabled only if `maintenance.json` shows that we disabled it, unchanged |

- **Authority:** approval, the writer check and the version check are unchanged. Settings alone never grant it.
- **Stopping:** Ctrl-C and a source change let the runner finish or stop the request in hand, as today. A sleeping Mac looks like a lost connection, and the run is settled in Changes.
- **Secrets:** the writer token is read only by setup and `dev:designate`, and saved only in `runner.json`, as for the local InvenTree. Backups hold no tokens.

## Verification strategy

| Outcome or risk                                   | Evidence                                                                                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Each missing or wrong setting refuses, untouched  | Unit table over the settings, checking that no service started                                                                               |
| Only clean code on `main` runs                    | Unit tests against small temporary Git repositories: clean, changed, untracked, other branch, behind `main`, no `origin/main`                |
| A source change stops the app                     | Launcher test with a scripted runner                                                                                                         |
| Resets and wipes can't reach live data            | Tests that list every volume, file and database those commands name; a functional test that wipe refuses an external designation             |
| Designation and start work for an external server | Functional test through the existing send seam, with the owned fake answering as an HTTPS server                                             |
| Backup before upgrade, and stopping at each step  | Functional test on a database one migration behind; a table test that stops after each step of turning writing off and on, then starts again |
| Recovery                                          | A rehearsal on test data, recorded on the PR                                                                                                 |
| Real writes                                       | Task 5, with Mitch                                                                                                                           |

Core flows touched:

- `dev-launcher`: gains the live app's refusals and start. Its tests are extended.
- `target-protection`: gains an external server written from the launcher. Its flow test is extended.
- `operations-maintenance`: gains the older database. Its flow test is extended.
- `apply-run` and `access-sign-in`: unchanged, and used by task 5.

## Migration, rollout and recovery

Everything before task 5 leaves real servers alone, and existing apps behave as before. To go back, stop using the live settings. A read-only app for the same server has its own data, so it doesn't show the live app's batches. Records already in InvenTree stay.

Task 5 changes [Database contents](../../../AGENTS.md#database-contents) in the same PR that records the first designation, so the rule and the data change together.

## Risks and open decisions

- **Later plan versions.** A designated deployment keeps the plan version it was made with, and nothing moves one to a newer version. After this change, a `bench-effects-plan/6` would leave the live app unable to use it without starting afresh. The change that adds `/6` must plan that move. Task 5 files this as a known issue, so that it has an owner.
- **InvenTree upgrades.** BI-085's version check stops writes when the server moves to an untested version. The operator should upgrade InvenTree only between runs.
- **Backup limits.** The archive tool stops at 8 GiB of photos or 10,000 files. Past that, upgrades would stop too. Startup warns at 75 % of either.
- **One agent VM.** The live app and a development app can't both use it at once. The guide says to stop one first.
- **Spec wording.** "Target development profiles" says an external target never starts a runner, and BI-043 has a pending edit to it. This change adds its rule as a requirement of its own, and task 3 corrects the old wording once BI-043 is archived.
- **Decisions for Mitch:** EW-1 to EW-4 in the proposal.
