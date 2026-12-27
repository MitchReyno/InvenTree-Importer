# Change proposal

## Problem and intended outcome

Nothing can send writes to a real InvenTree server. `pnpm dev` writes only to the mock and the local development InvenTree, and refuses a real one. The packaged deployment has no network access, so it can't even read one.

After this change, the operator can designate one real server and run `pnpm dev` against it, and approved runs add records there. The history of those writes is safe from ordinary development commands.

Mitch chose this over a permanent installation on 2026-12-27. That installation stays a later change.

## Change identity and linked items

- Canonical change name: `bi-086-write-to-external-inventree-from-dev`.
- [`bi-085-write-to-inventree-1-7`](../bi-085-write-to-inventree-1-7/proposal.md) makes writes work on InvenTree 1.7.x. Its decision WM-6 asked for this change.
- [`bi-043-import-parity-with-cli`](../bi-043-import-parity-with-cli/proposal.md) task 8 proves `bench-effects-plan/5`, which the first designation will hold.
- [`bi-042-write-to-real-inventree`](../archive/2026-12-23-bi-042-write-to-real-inventree/proposal.md) built designation and the runner.
- [`bi-083-sign-in-with-inventree`](../archive/2026-12-25-bi-083-sign-in-with-inventree/proposal.md) built sign-in.

## Current behavior and evidence

Read in this repository on 2026-12-27. Nothing was run.

**What already works**

- `pnpm apply:designate` accepts an external HTTPS server, and the runner accepts its configuration (`intake-server/src/operations/designate.service.ts`, `review/runner/runner-config.ts`).
- `pnpm dev` designates the local InvenTree and starts its runner (`intake-server/src/dev/local-writer.ts`).
- Each external server already gets its own app database and state directory (`intake-server/src/dev/target.ts`).

**What stops it**

- `resolveReadOnly` (`tooling/dev/settings.cjs`) refuses writes to an external server, `startsApplyRunner` (`tooling/dev/stack.cjs`) never starts a runner for one, and `readonlyState` (`intake-server/src/dev/state.ts`) refuses writer state for one.

**What would be unsafe if only that were lifted**

| Today                                                                                                                                                | With a real server                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `pnpm inventree:dev reset --database-server` deletes the database volume that every app database shares.                                             | The only record of what was written would go too. Preparing the same lots again could add them twice.               |
| `pnpm dev:wipe-batches` removes apply history.                                                                                                       | The same.                                                                                                           |
| A source edit restarts the app and applies any new migration, from whatever is checked out. Frontend edits are served at once.                       | Unmerged code could write real records, change the approval page or change the database for good.                   |
| Scripted agents are the default.                                                                                                                     | Made-up identifications could be approved into real stock.                                                          |
| Development-key mode lets anyone who can reach the app use it.                                                                                       | So could anyone approve real writes.                                                                                |
| Backup needs writing turned off, refuses a database older than the code, uses the host's `pg_dump`, and restores into a database the app can't open. | It can't run before an upgrade or on a host with an older PostgreSQL, and what it saves can't be put back into use. |
| [Database contents](../../../AGENTS.md#database-contents) allows incompatible rows to be removed "until real batches exist".                         | They would exist.                                                                                                   |

## Scope and non-goals

In scope:

- Settings that turn on writing to one named server, off by default.
- A one-time command that designates it.
- A separate database server for this data, out of reach of the development reset and wipe commands.
- Running only code that is on `main`, with no live reload.
- A copy of the live data at every start and stop, commands to open a copy for reading and to clear an interrupted writer, and a rehearsal of recovery.
- A first small run on the real server, with Mitch.

Not in scope:

- A permanent installation, or running while the Mac is off or asleep.
- Moving existing batches from a read-only or local app into this one.
- Moving a designated server to a later effects plan than `/5`. See the design's risks.
- Writing as the signed-in user, which is BI-084.
- Plain HTTP servers. Designation already requires HTTPS.
- Undoing records in InvenTree.
- Putting a copy back into use for writing. A copy can only be read (design L6).

## Reuse and dependency assessment

| Option                                                   | Assessment                                                                                                                                      | Decision    |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Extend `pnpm dev`, designation and the runner's setup    | Each exists and is tested. The gaps are around them.                                                                                            | Extend      |
| Keep real data on the shared development database server | Every command that resets it, now or later, would need to know about this data. One that didn't would destroy it.                               | Reject      |
| A second PostgreSQL container with its own volume        | The same pinned image and ownership checks, under another project name. Existing development commands name their own volume, so can't reach it. | Extend      |
| Run the runner by hand beside `pnpm dev`                 | The operator would manage roles, gates, configuration and restarts, with none of the safeguards above.                                          | Reject      |
| The existing archive tool                                | Built for a supervised installation. Using it here means weakening its rules (design L5).                                                       | Leave alone |
| The packaged deployment                                  | A test fixture with no network, ingress or complete agent setup. Mitch chose to leave it for later.                                             | Not now     |

No new package.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `inventory-target-protection`: the launcher may write to a designated external server.
- `development-launcher`: the settings, the code check, no reload, the separate database, copies and recovery.

## Impact and dependencies

- **Launcher:** `tooling/dev.cjs`, `tooling/dev/`, `tooling/codex-login.cjs`, and four new commands.
- **Intake server:** `src/dev/`.
- **Frontend:** none expected. It already names a designated server as where approvals write.
- **Known issues:** fixes [#607](https://github.com/MitchReyno/InvenTree-Importer/issues/607), pre-existing.
- **Database:** no migration. From the first real run, migrations must keep this data (EW-2).
- **Operator:** Docker runs one more PostgreSQL. The real server needs a separate writer user, and sign-in set up.
- **Dependencies:** BI-085, then BI-043's task 8.

## Open decisions and assumptions

These need Mitch. Each has a recommendation, and the plan is written as if it were accepted.

- **EW-1: Must the operator sign in with InvenTree?** Recommended: yes. Without it, anyone who can reach the app can approve real writes. It needs the real server to be on 1.7 with its sign-in provider turned on, which takes a superuser and a restart.
- **EW-2: When does this data stop being disposable?** Recommended: just before the first designation of a real server. From then on every migration must keep it, for every change in the repository. That costs some work on each later database change, and it's the point of keeping the history.
- **EW-3: Where do backups go, and for how long?** Recommended: a directory the operator must name, on another disk or synced. A copy is made at every start and stop, and nothing is deleted automatically. Without the directory the app doesn't start.
- **EW-4: What is the first real write?** Recommended: one lot of one cheap Part, after a backup of the InvenTree server itself, with Mitch checking it in InvenTree before anything larger.

Assumed: the real server has an HTTPS address. If it doesn't, that comes first.
