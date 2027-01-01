# Design assessment

## Context and grounding

See [proposal.md](proposal.md#current-behavior-and-evidence). The commands' own checks stay as they are: once the app is paused its lock is free, so they find no app running.

## Goals and constraints

- The app always comes back, including when the command fails or is killed.
- Ctrl-C works at every moment, and a VM this run booted is still stopped at the end.
- Nothing is wiped while an app process is alive.

## Decisions and alternatives

### A connection is the pause

The supervisor listens on a private socket and names it in `running.json`. The command connects, asks, and waits for the answer that the app has stopped. The app starts again when the connection closes.

A killed command closes its connection too, so no timeout or clean-up file is needed. Rejected: a signal with a marker file, which a killed command would leave behind.

The socket is in the shared state directory, because the app's own folder name can pass the 104 bytes macOS allows for a socket path.

### Restart the whole run

`superviseWithPauses` calls the supervisor's `main` again. It reads settings and tokens afresh and finds the right state folder. Rejected: the source reload's path, which keeps the old folder and token.

The VM keeps running through a pause, since booting it is slow. The next run takes over the duty to stop it, unless the settings name another VM by then, when it is stopped first.

The launcher takes the VM's host lock once and keeps it until it exits (`launcherVmLock`). A second claim would be refused by its own first one, and keeping it also holds `pnpm vm:setup` off during a pause.

### The command does the work, not the supervisor

The output and exit status stay in the terminal where the command was typed.

### One pause for `dev:clean`

It pauses once around both commands, which then find no app running. Otherwise the app would start and stop again between them. Each command shares the connection, so killing only `dev:clean` leaves the app paused until the command it started ends.

## State, authority and failure behavior

| State                  | Meaning                              | Set by                     | Cleared by                      | Read by        | Invariant                                                    |
| ---------------------- | ------------------------------------ | -------------------------- | ------------------------------- | -------------- | ------------------------------------------------------------ |
| `running.json` `pause` | Where the app at this root is paused | The supervisor, once ready | Ignored when the socket is gone | The commands   | Used only when its supervisor holds the lock and is alive    |
| The pause socket       | This app can be paused now           | The supervisor, once ready | The supervisor, as it stops     | The commands   | Absent for a live app, and while starting or stopping        |
| The open connection    | A command is working on paused data  | The command                | The command finishing or dying  | The supervisor | The app never starts while it is open                        |
| Carried VM boot        | An earlier run booted the VM         | The run that paused        | The run that ends for good      | The next run   | The VM is stopped once, by the last run or a failure between |

| Failure                               | Result                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------ |
| The app doesn't stop cleanly          | The command fails with `development_app_pause_failed` and wipes nothing. `pnpm dev` exits. |
| The command fails or is killed        | The app starts again.                                                                      |
| Ctrl-C in `pnpm dev` during the pause | It stops the VM it booted and exits. The command carries on.                               |
| The app can't start again             | `pnpm dev` exits with the reason, as any failed start does.                                |
| One of several apps can't be paused   | None is paused, and the reset refuses.                                                     |

## Verification strategy

- Tooling tests for the socket, the restart loop, each failure above and the order of each command's steps.
- `dev-pause.functional.serial.test.ts` wipes batches under a real `pnpm dev`, which must come back without them.
- The VM and a real InvenTree reset are covered only by the tooling tests, with fakes.

Core flows touched: None. This is development tooling.

## Migration, rollout and recovery

None. A `pnpm dev` started before this change can't be paused and is stopped by hand once.

## Risks and open decisions

- Two of these commands at once can keep the app from coming back: a `dev:wipe-batches` run while `dev:clean` has the app paused takes the lock without a pause of its own. `pnpm dev` then exits and is started by hand.
- A reset pauses every `local-inventree` app that uses the InvenTree, including one from another checkout. Until now it refused.
