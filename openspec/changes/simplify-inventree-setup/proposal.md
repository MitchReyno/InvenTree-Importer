# Change proposal

## Problem and intended outcome

Turning on InvenTree sign-in takes too many steps. The local test InvenTree needs three settings and a hand-made secret file, all copied from values the repository's own setup generated. A real server with writing needs eleven settings and two secret files, and most of them are paths, fixed choices or repeats.

After this change:

- One setting turns on sign-in for the local test InvenTree.
- Anyone whose InvenTree account has the permissions Bench Intake needs can sign in. There is no owner to configure.
- A guided command asks for what only the operator knows about a real server, checks it and saves it under a name.
- Plain `pnpm dev` then uses that server in the checkout where it was saved.
- Logging in to the local InvenTree leads straight to its authorise prompt, without pressing **Sign in with InvenTree** again.

Mitch asked for this on 2027-01-01.

## Change identity and linked items

- Canonical change name: `simplify-inventree-setup`.
- [`bi-083-sign-in-with-inventree`](../archive/2026-12-25-bi-083-sign-in-with-inventree/proposal.md) built sign-in for one configured owner. This change replaces that rule.
- [`bi-086-write-to-external-inventree-from-dev`](../archive/2026-12-29-bi-086-write-to-external-inventree-from-dev/proposal.md) built the live app and its settings. This change fills them in.
- [`bi-084-write-as-signed-in-user`](../bi-084-write-as-signed-in-user/README.md) would name the person in InvenTree's history and remove the writer account. It stays separate.

## Current behavior and evidence

Read in this repository at `3e31b8911`. Nothing was run.

- `INTAKE_OWNER_USER_ID` names the only user who may sign in. `completeSignIn` refuses anyone else, and a session counts only while its identity is that owner's (`intake-server/src/access/`).
- Permissions are already checked for every session about once a minute (`checks.service.ts`), so the owner rule isn't what stops someone who lacks them.
- The workspace belongs to one configured operator. Who is signed in isn't recorded on batches or approvals.
- `pnpm dev:inventree up` generates the client and keeps its ID and secret in `inventree-dev.json`. `pnpm dev` already derives the issuer and the return addresses.
- A browser without an InvenTree session loses the way back. `/accounts/login/` in 1.7.8 drops `next`, so the user ends on InvenTree's home page and must press the button again. Mitch reported this on 2027-01-01, and a headless browser reproduced it.
- InvenTree 1.8.0 keeps `next` ([#13279](https://github.com/inventree/InvenTree/pull/13279)) but opens it with its page router. From its source, `/o/authorize/` would become `/web/o/authorize/`, which has no page. This was read, not run.
- Every launcher command reads its settings through `developmentEnvironment` (`tooling/dev/environment.cjs`).

## Scope and non-goals

In scope:

- Sign-in by permission, and refusing the retired owner setting.
- Sign-in on the local InvenTree from `INTAKE_ACCESS_MODE=inventree-login` alone.
- A rule in the local InvenTree's proxy that returns the user to the authorise prompt, and the same rule in the guide for real servers.
- `pnpm dev:connect`, saved servers, `--server`, and a default server for each checkout.

Not in scope:

- Telling users apart. Everyone who signs in shares one workspace, and approvals still write as the writer account.
- Creating anything in InvenTree. An administrator still turns sign-in on, registers the client and makes the accounts.
- A setup page in the browser. It would take secrets before anyone can sign in.
- Installations that don't use `pnpm dev`. They keep their settings, without the owner.
- Deleting a saved server. The guide says which folder to remove.

## Reuse and dependency assessment

| Option                                             | Assessment                                                                                                           | Decision |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------- |
| Fill in the existing settings from a saved server  | Every check in `pnpm dev`, designation and setup keeps working, and env files keep working.                          | Extend   |
| A new configuration format that replaces env files | Changes every command and existing checkouts for no gain here.                                                       | Reject   |
| A prompt library                                   | Node's `readline` covers a few questions and hidden input. A package would be one more to trust with tokens.         | Reject   |
| The operating system's keychain                    | Hides tokens better at rest, but the writer token and client secret are already private files that other code reads. | Not now  |

No new package, so no external research was needed.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `access-identity`: who may sign in.
- `development-launcher`: sign-in on the local InvenTree, saved servers and the connect command.

## Impact and dependencies

- **Intake server:** `src/access/`, and the error codes `main.ts` explains.
- **Contracts and frontend:** the `access_denied` sign-in failure goes, because only the owner rule used it.
- **Tooling:** `tooling/dev.cjs`, `tooling/dev/`, the local InvenTree's proxy and a new command.
- **Database:** no migration. Identity rows already hold one user each.
- **Operator:** an env file that still sets `INTAKE_OWNER_USER_ID` is refused with a line saying to remove it.
- **Open pull requests:** #1743 also changes `tooling/dev.cjs` and the `development-launcher` spec.

## Open decisions and assumptions

Mitch decided these on 2027-01-01.

- **IS-1: Who may sign in?** Anyone with the needed InvenTree permissions.
- **IS-2: How is a server named?** The command saves it under a name, with a default, so `pnpm dev` needs no argument.

Assumed, and easy to change:

- The default server applies only in the checkout that saved it. Other worktrees would otherwise start against a real server instead of the mock.
- Settings that choose an inventory in the env file win over the default server, and `pnpm dev` says so. `--server` wins over both.
