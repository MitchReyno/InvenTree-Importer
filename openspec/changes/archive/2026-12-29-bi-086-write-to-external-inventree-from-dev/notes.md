# Implementation notes

PR-A adds the live app: `pnpm dev:designate`, the live settings, the code check and the runner for a designated external server. PR-B adds its [guide](../../../../docs/live-app.md). No real server has been written to: Mitch closed the change with a first write to the local test InvenTree instead.

## Changes to the plan

- **2026-12-29T02:50+11:00, task 1 (PR-A):** The live marker is `target.live` in `app.json`, not a field of its own. The directory name, the database's context and the mismatch check all come from the target already, so none needs a second rule.

- **2026-12-29T02:50+11:00, task 1 (PR-A):** The source watcher starts as soon as the app's lock is held, not once the app is up. A change during a long VM start then stops it at once. The comparison just before the runner starts stays, and there is one before setup too, because setup migrates.

- **2026-12-29T02:50+11:00, task 1 (PR-A):** `agents:reap` no longer writes the runner's configuration, for the local InvenTree either. It starts no runner, so the token had no reader.

- **2026-12-29T03:15+11:00, task 2 (PR-B):** The guide has the operator name `INTAKE_APP_STATE` and `INTAKE_SECRETS_DIR` outright. Discarding an app is then one known folder, and the sign-in secret survives it. The app's folder sits beside the default ones, because `inventree:dev reset` looks for running apps only there.

## Unexpected challenges

- **2026-12-29T02:50+11:00, task 1:** The transport sends over `node:https`, not `fetch`, so a preload can't answer for a server inside the setup process. The functional test lets the command fail to reach a server, then runs the same step in the test process through the send seam.

## Decisions made during implementation

- **2026-12-29T02:50+11:00, task 1:** `pnpm dev:designate` is a mode of `tooling/dev.cjs`, not a script of its own. It needs the same settings, lock and setup, and a second launcher could drift from the first.
- **2026-12-29T02:50+11:00, task 1:** Finishing a designation needs the same label as the first run, at every step. Otherwise the last step would quietly keep the old name.

### Impact check and adversarial pass before round 1

- **Readers of the target kind and `writer`** (`git grep` for `version ===`, `target.kind` and `.writer`): `stack.cjs` now follows `writer` for any version, which setup accepts only for the local stack and a live app. `qualify-local` still refuses everything but the local stack. `state.ts`, `setup.ts`, `target.ts` and `dev.cjs` changed. `readonly-setup.ts` needs nothing.
- **State directory users:** `codex-login`, `wipe-batches` and `qualify-local` share `tooling/dev/app-state.cjs`, which also refuses a directory of the other kind.
- **Order:** settings, then source, then services, lock, designation check, watcher, VM, setup and runner. On the way down: processes, then `runner.json`, then the lock.
- **Run for real** in a scratch clone against a stand-in HTTPS server and a throwaway database: undesignated, wrong address, designation, designation again, a read-only start on the live directory, a start, Ctrl-C, a frontend edit while running, an edit during startup, uncommitted code and an unmerged commit. Only the runner's process had the configuration path in its environment. The server had only identity reads from the writer.

### Round 1, at `87b3d5855`

Two reviewers, one for security. One blocking finding: a missing or shared token file was refused only after the database was prepared, without naming its setting. The launcher now checks the file's metadata and real path first, and never opens it.

Also fixed: source hidden by `skip-worktree`, `assume-unchanged` or this machine's own ignore files; a root manifest lost to the watcher once it was replaced; a second Ctrl-C that left `runner.json`; control characters in printed file names; the token file's path reaching `codex login`; and an address with a trailing slash, which is now refused in the settings, so the address to retype has one spelling. The root architecture guide names the live app.

`tests/dev/live-app.functional.serial.test.ts` now drives the real launcher from a repository of its own. The design's "prepare a run live, then start read-only" test is met another way: the two apps have different directories, and each kind refuses the other's.

**Impact check of the fixes.** The canonical address only narrows what a live app accepts; reading a server is unchanged. Every caller of `guardVmStop` passes the new option or keeps its result. The two lists of untracked source, for the digest and for the refusal, are now one function. The token check runs for `agents:reap` too, which has the same settings.

**Adversarial pass.** Tried a token file that is absent, shared, empty, too large, a link, a directory, in the repository, and in it through a linked folder; index flags on a tracked file; a file hidden by `.git/info/exclude`; a manifest replaced by the same bytes and then changed; and Ctrl-C twice with and without a VM.

### Round 2, at `a46d819da`

Both reviewers found it clean. Three small findings are fixed after it: an uncommitted `.gitignore` could still hide untracked source, so the check reads no ignore file and names what isn't source itself; the launcher test's cleanup now works after an early failure; and three comments are rewrapped.

**Impact check and adversarial pass of these.** The digest, the refusal and the watcher all use the one list. Tried a folder whose own `.gitignore` hides it, and checked that a working checkout with dependencies and build output is still clean.

## Open items

- Introduced: [#1542](https://github.com/MitchReyno/InvenTree-Importer/issues/1542), a live app keeps running with no source watcher when its launcher is force-killed. Low. The guide says to start the live app again after a crash.

## First write (task 3, 2026-12-29)

- **Decision.** Asked whether a real server was ready, Mitch chose the test InvenTree instead, and then agreed to close the change with the live app not yet used on a real server. This replaces EW-4.
- **What ran.** One lot of 10 diodes, entered through the app's API with a made-up photo, then reviewed, approved and sent on the app's own pages. The server was the local InvenTree 1.7.8 with writing on.
- **Result.** One stock item added, nothing uncertain or refused. Read back from InvenTree: the Part in its category with an image, its manufacturer part, 10 in the approved place, the packet photo, and provenance files on the Part and the stock item.
- **What it doesn't show.** No agent took part, and the local stack isn't a live app. Designation and the live settings have only met a stand-in HTTPS server.
- **Found, Pre-existing:** [#1550](https://github.com/MitchReyno/InvenTree-Importer/issues/1550), Changes' buttons are greyed out with no reason while the page is read, and [#1402](https://github.com/MitchReyno/InvenTree-Importer/issues/1402), its false warnings, were both met here. A separate change fixes them.

## Final open items (at archive, 2026-12-29)

This replaces "Open items" above.

**Before a first write to a real server.** The [guide](../../../../docs/live-app.md) has the steps. Mitch says when, and each of these still holds:

- the server has an HTTPS address, a supported InvenTree 1.7.x with sign-in set up, and a recent backup;
- Mitch agrees once before the server is designated and again before the run;
- the first run is one lot of one cheap Part, compared with InvenTree before anything larger.

**Before regular use.** The design's list under that name has no owner yet. A change planned when Mitch says the app's data is no longer disposable owns it.

**Open known issue, Introduced by this change:** Low, [#1542](https://github.com/MitchReyno/InvenTree-Importer/issues/1542).

**Open known issues, Pre-existing:** [#1550](https://github.com/MitchReyno/InvenTree-Importer/issues/1550) and [#1402](https://github.com/MitchReyno/InvenTree-Importer/issues/1402), both High and described above, and [#607](https://github.com/MitchReyno/InvenTree-Importer/issues/607), a crash during a run can leave runs blocked for that app instance.

## Sync and archive (2026-12-29)

- "Target development profiles" now excepts a designated live app, so the new requirement no longer has to call itself the exception.
- BI-011 also changes `development-launcher`. The overlap check finds no shared requirement.

**Review of the archive,** on `0645ff64d` (Claude Opus 5.6): one blocking finding, Introduced. "Writes to a real server" still said every write to an external server is refused, which #1541 made untrue. It now covers only missing or wrong live settings. Two small points were fixed too: the design named task 3 as evidence for real writes, and the final list left out #1550 and #1402.
