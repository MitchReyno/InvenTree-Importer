# Design assessment

## Context and grounding

Designation, the runner and sign-in all exist. `pnpm dev` joins the first two for the local InvenTree. This change does the same for a real server, and adds safeguards for that server. The [proposal](proposal.md) lists what is unsafe today, with sources.

This is a medium change, almost all in the launcher. The app's own data is still disposable, so nothing here protects it.

In this plan, the **live app** is `pnpm dev` with writes to a designated external server turned on.

## Goals and constraints

- Nothing is written to a real server unless the operator named that server in settings and designated it.
- Only reviewed code writes real records.
- BI-042's rules for sending a request at most once are unchanged.

## Decisions and alternatives

### L1. Three settings, checked together

**Decision.** The live app needs all of these. Anything missing or different refuses to start, before any service or state is touched.

| Setting                              | Rule                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `INTAKE_INVENTREE_READ_ONLY=false`   | As for the local InvenTree                                                                                          |
| `INTAKE_INVENTREE_WRITE_ORIGIN`      | Must equal `INTAKE_INVENTREE_URL` exactly, which must be a plain HTTPS address with nothing after the host and port |
| `INTAKE_INVENTREE_WRITER_TOKEN_FILE` | An absolute path outside the repository to a private file that holds only the token                                 |

It also needs `INTAKE_ACCESS_MODE=inventree-login` (EW-1) and real agents.

The operator keeps these in their own file and starts with `INTAKE_ENV_FILE=.env.live pnpm dev`. The usual `.env` stays as it is.

**Why.** `READ_ONLY=false` is already in many `.env` files for the local InvenTree. Naming the server again means that changing only the URL can't turn on writes to it.

**Rejected.** *The writer token in the environment.* The launcher would hold it, and could pass it on. Only setup and designation read the file.

### L2. The live app has its own data

**Decision.** Complete live settings are part of what the state directory is named for (`developmentStateRoot` in `intake-server/src/dev/target.ts`), so the live app gets its own directory and database, on the same database server. `app.json` records that it is live. A start whose settings don't match that record refuses, which also covers an explicit `INTAKE_APP_STATE`.

**Why.** Today the directory depends only on the address, credential reference and database server. A read-only start for the same server would open the live app's data with none of its safeguards. Without sign-in, starting an approved run or resuming one isn't checked against the deployment (`review/run-commands.service.ts`), so it could queue a write that the live app sends later. Scripted agents and unmerged code could change its batches too.

**Rejected.** *Refuse a read-only start for a designated server.* The operator couldn't read that server with test settings any more.

### L3. Designation is a separate command, run once

**Decision.** `pnpm dev:designate --confirm-origin=<origin> --label=<name>` reads the same settings, prepares the app's database, and calls `designate`. The gate goes in the app's private state, as for the local InvenTree. It refuses while the app is running. The live app refuses to start until the server is designated, and names the command.

- **Each start** refreshes the runner's roles, grants and private configuration with the code in `local-writer.ts`, made general. The launcher removes that configuration when the app stops. One that a crash left stays, private to the operator, until the next live start replaces it.
- **An interrupted designation.** Running the command again finishes it, whether it stopped before the activation was written or before `writer` was saved. If setup stopped before it saved `app.json`, nothing was designated, and the command says to remove the directory and run it again.
- **A missing gate.** `ensureLocalWriter` designates again when `activation.json` is missing. The live app doesn't. It refuses to start, and points to `dev:designate`. When `writer` was already saved, designation had finished, so the gate was deleted since. Then `dev:designate` refuses as well, and that app instance can't write any more.

**Rejected.** *Designate at startup, as for the local InvenTree.* Giving write authority over a real server should be a deliberate act, with the address retyped.

### L4. Only code on `main`, and no reload

**Decision.** One list of source paths serves both the check at the start and the watcher: `frontend/`, `contracts/`, `intake-server/`, `media-decoder/`, `tooling/`, and the root manifests and lockfile, without dependencies, build output or `*.test.*` and `*.spec.*` files. Test support files stay in the list, because setup loads some of them.

- **At the start.** The live app, `dev:designate`, and `agents:reap` with live settings refuse unless those paths have no uncommitted or untracked files and the commit is on `origin/main`, as last fetched. They don't fetch. The startup output names the commit.
- **While running.** A change to any of those paths stops the app as Ctrl-C does. It never restarts on the new code.
- **In between.** The launcher takes the watcher's first snapshot before the Git check, and compares it again just before the runner starts. Setup and the VM can take minutes.

**Why.** Today's watcher covers only the server's packages, but Vite serves `frontend/` straight from disk, and the runner starts a child for each run that reads source from disk. A child or page can still load in the moment before the watcher notices. That is accepted, and the guide recommends a separate checkout.

**Rejected.** *A built release.* It is the right answer for a permanent installation, and there is no such build yet.

## State, authority and failure behavior

| Field                                    | Meaning                                          | Set by                                | Cleared by                       | Read by         | Invariant                                                      |
| ---------------------------------------- | ------------------------------------------------ | ------------------------------------- | -------------------------------- | --------------- | -------------------------------------------------------------- |
| A live marker in `app.json`              | This directory and database belong to a live app | `dev:designate`, when it creates them | Never                            | Setup, launcher | Present exactly when the directory was named for live settings |
| `writer` in a live app's `app.json`      | The runner's roles, deployment and config path   | `dev:designate`, last                 | Never                            | Setup, launcher | Present only when the deployment and its activation were made  |
| `retained/runner.json` in that directory | The runner's configuration, with its token       | Each live start                       | The launcher, when the app stops | The runner      | Names the designated server and no other                       |

- **Authority:** approval, the writer check and the version check are unchanged. Settings alone never grant it.
- **Stopping:** Ctrl-C and a source change let the runner finish or stop the request in hand, as today. A sleeping Mac looks like a lost connection, and the run is settled in Changes.
- **Secrets:** the writer token is read only by setup and `dev:designate`, and saved only in `runner.json`, as for the local InvenTree.

## Verification strategy

| Outcome or risk                                   | Evidence                                                                                                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each missing or wrong setting refuses, untouched  | Unit table over the settings, checking that no service started                                                                                                                        |
| Only clean code on `main` runs                    | Unit tests against small temporary Git repositories: clean, changed, untracked, other branch, behind `main`, no `origin/main`; a change made between the check and the runner's start |
| A source change stops the app                     | Launcher tests with a scripted runner: a server, frontend, tooling and lockfile change each                                                                                           |
| Designation and start work for an external server | Functional test through the existing send seam, with the owned fake answering as an HTTPS server                                                                                      |
| A read-only app and the live app share nothing    | Functional test that prepares a run live, then starts read-only for the same server and finds no batch, run or writer; and a start with the other kind's `INTAKE_APP_STATE` refuses   |
| An interrupted designation can be finished        | Table test that stops after each step, then runs the command again                                                                                                                    |
| The writer token stays put                        | A test that searches environments, logs, arguments and state files for a known value                                                                                                  |
| Real writes                                       | Not exercised: task 3 wrote to the local test InvenTree                                                                                                                               |

Core flows touched:

- `dev-launcher`: gains the live app's refusals and start. Its tests are extended.
- `target-protection`: gains an external server written from the launcher. Its flow test is extended.
- `apply-run` and `access-sign-in`: unchanged. Task 3 used `apply-run` on the local test InvenTree.

## Migration, rollout and recovery

Everything before task 3 leaves real servers alone, and existing apps behave as before. To go back, stop using the live settings. A read-only app for the same server has its own data, so it doesn't show the live app's batches. Records already in InvenTree stay.

An app instance that breaks is thrown away, and the server is designated again from a new one. The guide gives the steps: stop the app, check that no apply process is left, then remove the state directory. The new one doesn't know what the old one added, so the operator checks InvenTree before approving the same lots again.

## Risks and open decisions

- **Before regular use.** These are safe to leave only while the app's data is disposable. Mitch says when that ends, and a change planned then owns them:
  - `pnpm inventree:dev reset --database-server` and `pnpm dev:wipe-batches` delete the record of what was written.
  - [Database contents](../../../../AGENTS.md#database-contents) lets a migration drop old rows.
  - There is no usable backup of the app's data.
  - A crash during a run leaves the runner's writer claim behind, or a half-written gate file ([#607](https://github.com/MitchReyno/InvenTree-Importer/issues/607), pre-existing), and nothing releases it. Runs stay blocked for that app instance.
- **Later plan versions.** A designated deployment keeps the plan version it was made with. A later `bench-effects-plan/6` needs a new app instance, which is fine while data is disposable.
- **InvenTree upgrades.** BI-085's version check stops writes when the server moves to an untested version.
- **One agent VM.** The live app and a development app can't both use it at once. The guide says to stop one first.
- **Spec wording.** "Target development profiles" says an external target never starts a runner, and BI-043 has a pending edit to it. This change adds its rule as a requirement of its own, and task 4 corrects the old wording once BI-043 is archived.
