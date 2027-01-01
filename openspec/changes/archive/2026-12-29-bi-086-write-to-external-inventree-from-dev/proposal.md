# Change proposal

## Problem and intended outcome

Nothing can send writes to a real InvenTree server. `pnpm dev` writes only to the mock and the local development InvenTree, and refuses a real one. The packaged deployment has no network access, so it can't even read one.

After this change, the operator can designate one real server and run `pnpm dev` against it, and approved runs add records there.

Mitch chose this over a permanent installation on 2026-12-27. That installation stays a later change. Mitch isn't using Bench Intake on the main server yet, and data in any app instance can be thrown away, so this change protects the server and not the app's own data.

## Change identity and linked items

- Canonical change name: `bi-086-write-to-external-inventree-from-dev`.
- [`bi-085-write-to-inventree-1-7`](../2026-12-29-bi-085-write-to-inventree-1-7/proposal.md) makes writes work on InvenTree 1.7.x. Its decision WM-6 asked for this change.
- [`bi-043-import-parity-with-cli`](../2026-12-29-bi-043-import-parity-with-cli/proposal.md) task 8 proves `bench-effects-plan/5`, which the first designation will hold.
- [`bi-042-write-to-real-inventree`](../2026-12-23-bi-042-write-to-real-inventree/proposal.md) built designation and the runner.
- [`bi-083-sign-in-with-inventree`](../2026-12-25-bi-083-sign-in-with-inventree/proposal.md) built sign-in.

## Current behavior and evidence

Read in this repository on 2026-12-27. Nothing was run.

**What already works**

- `pnpm apply:designate` accepts an external HTTPS server, and the runner accepts its configuration (`intake-server/src/operations/designate.service.ts`, `review/runner/runner-config.ts`).
- `pnpm dev` designates the local InvenTree and starts its runner (`intake-server/src/dev/local-writer.ts`).
- Each external server already gets its own app database and state directory (`intake-server/src/dev/target.ts`).

**What stops it**

- `resolveReadOnly` (`tooling/dev/settings.cjs`) refuses writes to an external server, `startsApplyRunner` (`tooling/dev/stack.cjs`) never starts a runner for one, and `readonlyState` (`intake-server/src/dev/state.ts`) refuses writer state for one.

**What would be unsafe if only that were lifted**

| Today                                                                                                                          | With a real server                                                   |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| A source edit restarts the app and applies any new migration, from whatever is checked out. Frontend edits are served at once. | Unmerged code could write real records, or change the approval page. |
| Scripted agents are the default.                                                                                               | Made-up identifications could be approved into real stock.           |
| Development-key mode lets anyone who can reach the app use it.                                                                 | So could anyone approve real writes.                                 |

## Scope and non-goals

In scope:

- Settings that turn on writing to one named server, off by default.
- A one-time command that designates it.
- Data of its own, that a read-only start for the same server can't open.
- Running only code that is on `main`, with no live reload.
- A first small run on the real server, with Mitch, once Mitch says the server is ready for it.

Not in scope:

- A permanent installation, or running while the Mac is off or asleep.
- Moving existing batches from a read-only or local app into this one.
- Moving a designated server to a later effects plan than `/5`. See the design's risks.
- Writing as the signed-in user, which is BI-084.
- Plain HTTP servers. Designation already requires HTTPS.
- Undoing records in InvenTree.
- Backups, recovery, or protection of the app's own data from reset and wipe commands. The design lists what to settle before regular use.

## Reuse and dependency assessment

| Option                                                | Assessment                                                                                             | Decision |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------- |
| Extend `pnpm dev`, designation and the runner's setup | Each exists and is tested. The gaps are around them.                                                   | Extend   |
| Run the runner by hand beside `pnpm dev`              | The operator would manage roles, gates, configuration and restarts, with none of the safeguards above. | Reject   |
| The packaged deployment                               | A test fixture with no network, ingress or complete agent setup. Mitch chose to leave it for later.    | Not now  |

No new package.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `inventory-target-protection`: the launcher may write to a designated external server.
- `development-launcher`: the settings, the code check and no reload.

## Impact and dependencies

- **Launcher:** `tooling/dev.cjs`, `tooling/dev/`, and one new command.
- **Intake server:** `src/dev/`.
- **Frontend:** none expected. It already names a designated server as where approvals write.
- **Database:** no migration.
- **Operator:** the real server needs a separate writer user, and sign-in set up.
- **Dependencies:** BI-085, then BI-043's task 8.

## Open decisions and assumptions

Mitch decided these on 2026-12-27.

- **EW-1: Must the operator sign in with InvenTree?** Yes. Without it, anyone who can reach the app can approve real writes. It needs the real server to be on 1.7 with its sign-in provider turned on, which takes a superuser and a restart.
- **EW-2: When does the app's data stop being disposable?** Later, when Mitch says the real server is about to be used regularly. Until then it can be thrown away, and nothing in this change starts that rule.
- **EW-3: Should the app keep copies of its data?** No.
- **EW-4: What is the first real write?** One lot of one cheap Part, after a backup of the InvenTree server itself, with Mitch checking it in InvenTree before anything larger. It happens only when Mitch says the server is ready. On 2026-12-29 Mitch chose a write to the local test InvenTree to close this change, so the real one is still to come.

Assumed: the real server has an HTTPS address. If it doesn't, that comes first.
