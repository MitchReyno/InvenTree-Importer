# Implementation notes

PR-A adds the live app: `pnpm dev:designate`, the live settings, the code check and the runner for a designated external server. The guide, the first real write and the archive remain.

## Changes to the plan

- **2026-12-29T02:50+11:00, task 1 (PR-A):** The live marker is `target.live` in `app.json`, not a field of its own. The directory name, the database's context and the mismatch check all come from the target already, so none needs a second rule.
- **2026-12-29T02:50+11:00, task 1 (PR-A):** The source watcher starts as soon as the app's lock is held, not once the app is up. A change during a long VM start then stops it at once. The comparison just before the runner starts stays, and there is one before setup too, because setup migrates.
- **2026-12-29T02:50+11:00, task 1 (PR-A):** `agents:reap` no longer writes the runner's configuration, for the local InvenTree either. It starts no runner, so the token had no reader.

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

## Open items

- Task 2's guide must give the live app's steps. Until then `.env.example` lists the settings.
