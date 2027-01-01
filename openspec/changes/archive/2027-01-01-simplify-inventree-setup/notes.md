# Implementation notes

PR-A delivered sign-in by permission, local sign-in from one setting and the way back after an InvenTree login. PR-B delivered the connect command and saved servers. Both have merged, as #1753 and #1760.

## Changes to the plan

- **2027-01-01T15:14+11:00, task 3 (PR-A):** the check that logs in through the real proxy is run by hand and recorded on the PR, because CI has no InvenTree. The page's own rules are tested without a browser. `tasks.md` says so.
- **2027-01-01, task 4 (PR-B):** the launcher holds a server's lock for one run, not through a pause, because a resumed run reads its settings again. `design.md` says so.
- **2027-01-01, task 4 (PR-B):** connect is tested by its questions, its terminal and its server checks apart, not by one functional test on a stand-in HTTPS server. The whole command was run by hand against the local InvenTree, then `pnpm dev` from what it saved.

## Unexpected challenges

- **2027-01-01T15:14+11:00, task 3:** a scripted browser that fills the login form at once fails about one time in five, on InvenTree's own page as well as through the rule. InvenTree's page is still starting then. A script must wait a moment first.

## Decisions made during implementation

- **2027-01-01T15:14+11:00, task 3:** the page asks whether the user is logged in only after InvenTree leaves its login page. Asking every second made InvenTree log a warning each time.

## Open items

- **Introduced:** [#1754](https://github.com/MitchReyno/InvenTree-Importer/issues/1754), everyone signed in shares eight live connections.
- **Limit:** connect doesn't remember the writer after the address changes or the saved server is damaged, so it can't warn about another one. The run is still refused.
- **Not tried:** designating a real HTTPS server from the command, and an approved write to one with a private certificate. None was available.

## Review rounds

### PR-A, before round 1

- **Impact:** searched for `owner`, `INTAKE_OWNER_USER_ID`, `not_the_owner`, `access_denied` and `SignInFailure`. Every sign-in match changed. The other `owner` matches are file, lease and lock owners. Sign-out, refresh, activity and checks all key on the session, so one user can't end another's.
- **Tried to break it:** two users at once, a user with no permissions, tokens naming different users, an owner left in either access mode, a reset local InvenTree, an operator's secrets directory, other return addresses, a repeated `next`, a second factor, and InvenTree's login page failing.
- **Found and fixed:** repeated warnings in InvenTree's log while its login page showed.
- **Known limit:** a user who logs in to InvenTree from another tab must press **Sign in with InvenTree** again, as before.

### PR-A, round 1 (`44c3df8f8`, Claude Opus 5.6)

Nothing blocking. Fixed: the server on its own now names the retired setting, the return page asks less often and stops after ten minutes, and the sign-in check recognises that page. Deferred: #1754.

### PR-B, before round 1

- **Impact:** searched for `developmentEnvironment(`. `pnpm dev`, `dev:wipe-batches`, `dev:clean` and `codex:login` now apply a saved server. `dev:qualify`, `vm:setup`, `dev:inventree`, `dev-services`, the media tests and `dev:intake` don't start that app, so they don't. Scanners of the state directory look for a lock in its direct children, and `servers` has none.
- **Tried to break it:** a server kept read-only from the shell or the file, settings that hide or contradict it, names that leave the folder, missing and damaged files, a failed or interrupted save, a server in use, another address or writer, secrets typed early, Ctrl-C during a question or a check, and no terminal.
- **Found and fixed:** a secret typed before its question showed on screen, Ctrl-C during the last check still saved, a hidden old version passed, and the closing advice missed a read-only setting.
- **Not tried:** designating a real HTTPS server from the command.

### PR-B, round 1 (`2e2bfa7f4`, Claude Opus 5.6)

Nothing blocking. Fixed: what to do after a server is removed, a changed writer called already designated or not noticed after approvals were turned off, a damaged server changed under a running API, designation offered when a setting refuses it, wrong closing advice, a new checkout inheriting an old one's server, the `--tailscale` address, an untrusted certificate called unreachable, text typed early, and four statements in the guides and design.

Left as is: the writer isn't remembered after the address changes or the saved server is damaged. A run with the wrong writer is still refused.

- **Impact of the fixes:** `defaults.json` is read and written only in `saved-servers.cjs`. The writer ID is read only by connect. An existing `defaults.json` of the old shape is refused, and none exists outside tests.

### PR-B, round 2 (`ceb3fb80c`, Claude Opus 5.6)

One blocking finding: the certificate advice named `NODE_EXTRA_CA_CERTS`, which `pnpm dev` didn't pass to its processes. It does now.

Also fixed: a server moved to another address was told to discard the app, a skipped discard warning never came back, wrong advice for a secrets folder with the wrong permissions and for an expired certificate, and a former default ignored without a word. The closing message no longer depends on the saved writer ID, which caused these findings in both rounds.

Left as is: Ctrl-\_ and Ctrl-Y can bring back text the operator typed or cut in their own terminal.

- **Impact of the fixes:** `hostEnvironment` replaces the one list in `dev.cjs`, so every direct child, Docker included, gets the variable. Agent sessions build their own environment and never contact InvenTree.

### PR-B, round 3 (`c905423cb`, Claude Opus 5.6)

One blocking finding: the process that writes to InvenTree is started by the runner with its own short environment, so it still lacked `NODE_EXTRA_CA_CERTS`. It gets it now. Also fixed: a relative certificate path, which the app's processes read from another folder.

- **Impact of the fix:** searched `intake-server/src` for `fork(`, `spawn(` and `env:`. The apply child is the only process below the launcher's own that contacts InvenTree.

### PR-B, round 4 (`0542081d0`, Claude Opus 5.6)

Clean.
