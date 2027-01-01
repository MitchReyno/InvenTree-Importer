# Implementation notes

PR-A delivers sign-in by permission, local sign-in from one setting and the way back after an InvenTree login. PR-B, the connect command, remains.

## Changes to the plan

- **2027-01-01T15:14+11:00, task 3 (PR-A):** the check that logs in through the real proxy is run by hand and recorded on the PR, because CI has no InvenTree. The page's own rules are tested without a browser. `tasks.md` says so.

## Unexpected challenges

- **2027-01-01T15:14+11:00, task 3:** a scripted browser that fills the login form at once fails about one time in five, on InvenTree's own page as well as through the rule. InvenTree's page is still starting then. A script must wait a moment first.

## Decisions made during implementation

- **2027-01-01T15:14+11:00, task 3:** the page asks whether the user is logged in only after InvenTree leaves its login page. Asking every second made InvenTree log a warning each time.

## Open items

- **Introduced:** [#1754](https://github.com/MitchReyno/InvenTree-Importer/issues/1754), everyone signed in shares eight live connections.

## Review rounds

### PR-A, before round 1

- **Impact:** searched for `owner`, `INTAKE_OWNER_USER_ID`, `not_the_owner`, `access_denied` and `SignInFailure`. Every sign-in match changed. The other `owner` matches are file, lease and lock owners. Sign-out, refresh, activity and checks all key on the session, so one user can't end another's.
- **Tried to break it:** two users at once, a user with no permissions, tokens naming different users, an owner left in either access mode, a reset local InvenTree, an operator's secrets directory, other return addresses, a repeated `next`, a second factor, and InvenTree's login page failing.
- **Found and fixed:** repeated warnings in InvenTree's log while its login page showed.
- **Known limit:** a user who logs in to InvenTree from another tab must press **Sign in with InvenTree** again, as before.

### PR-A, round 1 (`44c3df8f8`, Claude Opus 5.6)

Nothing blocking. Fixed: the server on its own now names the retired setting, the return page asks less often and stops after ten minutes, and the sign-in check recognises that page. Deferred: #1754.
