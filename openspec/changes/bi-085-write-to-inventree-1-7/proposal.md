# Change proposal

## Problem and intended outcome

Bench Intake writes only to InvenTree 1.5.0. That version has several published security holes, most of them fixed only in 1.7.x, and one of them ([GHSA-m4r7-7rrj-gfm2](https://github.com/inventree/InvenTree/security/advisories/GHSA-m4r7-7rrj-gfm2)) is why sign-in must stay off on a real InvenTree. So today no version is safe for sign-in and supported for writes.

After this change:

- Approved runs write to InvenTree 1.7.x, and sign-in is proven on the same version.
- A designated server that is upgraded, or downgraded, to a version nobody has tested gets no writes until Bench Intake supports it.

## Change identity and linked items

- Canonical change name: `bi-085-write-to-inventree-1-7`.
- [`bi-042-write-to-real-inventree`](../archive/2026-12-23-bi-042-write-to-real-inventree/proposal.md) built the writes and proved them on 1.5.0.
- [`bi-043-import-parity-with-cli`](../archive/2026-12-29-bi-043-import-parity-with-cli/proposal.md) adds `bench-effects-plan/5`. Its task 8 would prove `/5` on 1.5.0, which this change makes out of date. See decision WM-4.
- [`bi-083-sign-in-with-inventree`](../archive/2026-12-25-bi-083-sign-in-with-inventree/proposal.md) keeps sign-in off on a real InvenTree until this is done (its decision PM-5).
- [`bi-084-write-as-signed-in-user`](../bi-084-write-as-signed-in-user/README.md) needs this change.

## Current behavior and evidence

Checked on 2026-12-27 by reading this repository and InvenTree's source at tags 1.5.0, 1.7.0 and 1.7.8. Task 1 then recorded a running 1.7.8, and the table below holds what it found. [Notes](notes.md#what-differs-from-150) lists every difference.

**Bench Intake**

- `CAPABILITY_GATES` (`intake-server/src/execution/effects/effects-capability.ts`) lists API version 530 only, for both designated capabilities.
- The version is read once, by `checkServer` in `intake-server/src/operations/designate.service.ts`. Nothing that writes reads it again. The runner checks only whose token it holds before each dispatch. A server upgraded after designation keeps getting writes.
- The local InvenTree is pinned to the 1.5.0 image in `tooling/inventree-dev/`.

**InvenTree**

- 1.7.8 (2026-12-24) is the newest release. API version 570 covers 1.7.0 to 1.7.8, although patches changed behaviour. For example, a stock item's quantity and location could be changed directly in 1.7.0 and can't be in 1.7.8. The API version alone doesn't identify what was tested.
- 1.7.1 and 1.7.4 to 1.7.8 each fixed further security holes.

| What changed between 1.5.0 and 1.7.8                                                                                                 | Effect on Bench Intake                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stock, Part and company records lost their `notes` field. Notes are now separate records at `/api/note/` (API 537).                  | `/5` sends stock notes in the create. InvenTree would ignore the field, so the notes would be lost and the create's reply wouldn't match. They also carry "Quantity is approximate." `/4` sends no notes. |
| Creating a parameter template needs a staff user. It used to need only a signed-in user.                                             | `/5` creates templates. A writer that isn't staff is refused with a 403. The local writer is staff, which would hide this.                                                                                |
| Attachments, parameters and notes are listed only for record types the user may view.                                                | A role missing a view permission makes a list look empty instead of failing. The writer's required roles already include view on every type it reads.                                                     |
| New API tokens have a new format, and InvenTree stores only a digest of them. A token made before an upgrade keeps working after it. | The local setup, `pnpm dev` and the log redaction pattern expect the old format (design V6). A real server's new token works, but isn't recognised by its shape in logs.                                  |
| Notes are HTML, need a title, and are cleaned on save.                                                                               | Plain text would be changed on save and shown on one line (design V4).                                                                                                                                    |
| Part prices need the new `pricing` role.                                                                                             | None. The app doesn't read them.                                                                                                                                                                          |
| OAuth tokens are limited to their scopes.                                                                                            | None. Sign-in's `openid g:read` still reads the user and their roles, and a stock read or any write is refused with a 403. It can still list attachments, notes and templates.                            |
| A deactivated user's roles are all null. 1.5.0 failed with a 500.                                                                    | None in the app: no roles means access is denied at the next check. The sign-in check expects the 500 (task 4).                                                                                           |
| A stock item's quantity can't be changed by an edit.                                                                                 | None. The app never edits one.                                                                                                                                                                            |
| The stock tracking API is gone, and the `tags` filter is now `tag_name`.                                                             | None found. The app uses neither: its stock tag filter is `tags__name`, which remains.                                                                                                                    |
| Barcode scans, links and refusals answer as before.                                                                                  | None.                                                                                                                                                                                                     |

## Scope and non-goals

**In scope**

- Recording 1.7.x behaviour for every request the app sends, and making the fake follow it.
- Checking the server's version at designation and before every dispatch.
- Stock notes and parameter templates under `/5` on 1.7.x.
- Moving the local InvenTree to 1.7.x, and proving sign-in on it.

**Not in scope**

- Writing to 1.6.x, or to 1.8 when it is released.
- Keeping 1.5.0 writable (WM-2).
- Reads. The app keeps reading from any version it reads today.
- The Python CLI, which is to be decommissioned.
- Upgrading a real InvenTree, designating one or writing to one. Each needs Mitch's go-ahead at the time.
- Writing as the signed-in user, which is BI-084.
- A packaged runner for an external InvenTree. Today only `pnpm dev` runs one, for the local InvenTree (`tooling/deployment/release.md`). A real server needs this too, and no change owns it (WM-6).

No real batches exist, so development data that depends on 1.5.0 is wiped, not migrated.

## Reuse and dependency assessment

| Option                                                      | Goal fit and strengths                                                             | Limitations and cost                                                                                                                                                    | Evidence (2026-12-27)                                                                                                                     | Unknowns                          |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Extend BI-042's recordings, fake and executor (recommended) | Keeps one tested write path and its guarantees. Most `/4` requests look unchanged. | The recordings have to be made again for 1.7.x.                                                                                                                         | `intake-server/tests/fixtures/inventree-1.5.0/`; InvenTree source at 1.5.0 and 1.7.8                                                      | Real replies on 1.7.x             |
| InvenTree's Python client                                   | Maintained by InvenTree.                                                           | A second write path in another language, without this app's one-send and recovery rules. BI-042 rejected it for the same reason.                                        | BI-042's proposal, "Reuse and dependency assessment"                                                                                      | None that would change the choice |
| Backport fixes to 1.5.x and stay there                      | No change here.                                                                    | The sign-in hole's advisory names 1.7.0 as the first fixed version, and the last 1.5 release (1.5.8, 2026-10-17) came before it. We would maintain a private InvenTree. | [Release list](https://github.com/inventree/InvenTree/releases), [advisories](https://github.com/inventree/InvenTree/security/advisories) | None                              |

No new package is needed.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `inventory-target-protection`: which server versions may be written to, and the check before each dispatch.
- `apply-execution`: stock notes as their own effect.
- `approval-preparation`: a drafted parameter template blocks approval on a designated server.

## Impact and dependencies

- **Intake server:** effects capabilities, designation, the runner's check, the effects plan, preparation and the fake.
- **Frontend:** the wording of a run that waits for its server's version, and the note's row in Review and Changes.
- **Tooling:** the local InvenTree's image, seed and sign-in check.
- **Python backend:** one token pattern, to keep a parity test passing.
- **Docs:** `docs/sign-in.md`, `docs/development.md`, `tooling/deployment/release.md`, the execution architecture guide and `docs/InvenTree API.yaml`.
- **Order with BI-043:** see WM-4.

## Open decisions and assumptions

Mitch accepted all six recommendations on 2026-12-27. The wipe in WM-5 still needs a yes at the time, once what it deletes is listed.

- **WM-1: Which 1.7.x versions may be written to?** Decided: API 570 at the tested patch or newer, so 1.7.8 or whatever is newest when task 1 runs.
  InvenTree releases a patch about weekly. Allowing only tested patches would stop writes after most upgrades. A newer patch could still change something, but each reply is checked against the plan, so the likely result is a run that stops for checking, not a wrong record.
- **WM-2: Should 1.5.0 stay writable?** Decided: no. Supporting both means two sets of recordings, two fakes and two ways to save notes, to keep a version with known holes. A real server on 1.5.0 would have to be upgraded before it is designated.
- **WM-3: What happens to a new parameter template on a real server?** Decided: block it before approval and ask for it to be made in InvenTree first. The alternative is to make the writer a staff user, which also lets its token change InvenTree's global settings.
- **WM-4: Which comes first, this or BI-043's task 8?** Decided: this change's tasks 1 to 4, then BI-043's task 8, which then proves `/5` once, on 1.7.x. Otherwise `/5` is proven on 1.5.0 and has to be proven again.
- **WM-5: May the local InvenTree be wiped for the upgrade?** Decided: yes. BI-043's task 8 already plans a wipe, and an upgraded database can't go back to 1.5.0. Anything worth keeping can be exported first. The wipe itself still needs a yes at the time.
- **WM-6: Who builds the runner for a real server?** Decided: a separate change, planned next. It is a deployment task with its own secrets, volumes and recovery steps. This change can be proven on the local InvenTree without it, but **no real server can be written to until both are done**.
