# Design assessment

## Context and grounding

The access rule is small but is a security boundary, so it gets its own pull request. The rest is launcher work around settings that already exist and are already checked. See the [proposal](proposal.md) for the current behaviour.

## Goals and constraints

- Nobody gets in without the permissions InvenTree reports for their own token.
- No secret reaches the terminal, a log, a command line or the repository.
- A saved server starts exactly what the same settings in an env file would.
- No checkout uses a real server unless someone connected it there or named it.

## Decisions and alternatives

### S1. Permission decides who may sign in

The subject comes from the verified ID token. InvenTree must report the same user for the access token, or the sign-in fails. The identity row is then found or added for that user, and the existing permission check decides what they may see.

A session counts while its identity has this server's operator, issuer, client, target and context. The user is no longer compared, because there is nobody to compare with. Startup deletes sessions of other bindings by the same rule.

Someone without the permissions now gets a session and the page that lists what they lack, instead of a refusal that names nothing.

Rejected: the first account to sign in becomes the owner. Mitch prefers permission alone.

### S2. The retired setting is refused

`INTAKE_OWNER_USER_ID` set to anything stops both `pnpm dev` and a server started without it. Ignoring it would admit more people than its author asked for. It is refused before a saved server is applied, and the setting lists of `pnpm dev` and `pnpm dev:intake` keep its name so that it reaches the refusal.

### S3. The local client fills itself in

For the local InvenTree in sign-in mode, with no `INTAKE_SIGN_IN_CLIENT_ID`, the launcher takes the client ID from `inventree-dev.json` and keeps the client secret in the app's own `secrets` folder. It replaces a different one there, since a reset InvenTree has a new client.

With `INTAKE_SECRETS_DIR` set, the launcher never writes a secret there, because that folder can hold a real server's. It refuses and says to set the client ID and secret by hand, as now.

### S4. A saved server is a folder that becomes settings

`<state>/servers/<name>/` in the launcher's state directory, private to the user:

| File                            | Holds                                                              |
| ------------------------------- | ------------------------------------------------------------------ |
| `server.json`                   | version, address, client ID, and whether approvals may add records |
| `reader-token`                  | the reader's token                                                 |
| `writer-token`                  | the writer's token, only when approvals may add records            |
| `secrets/sign-in-client-secret` | the client secret. The server keeps its session key beside it      |

A step after `developmentEnvironment` turns the chosen server into the settings the launcher already takes. Only `pnpm dev`, `dev:designate`, `dev:wipe-batches`, `dev:clean` and `codex:login` apply it, so they all work on the same app. The other commands read settings for the local stack or their own API, and keep doing so. `dev:clean` still refuses anything but the local InvenTree.

What happens to the operator's own settings when a saved server is used:

| Setting                                                                                                    | Treatment                                                          |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `INTAKE_INVENTREE_READ_ONLY=true`                                                                          | Kept. The server starts read-only, even if approvals may write     |
| `INTAKE_INVENTREE_READ_ONLY=false`                                                                         | Dropped. Only the saved server can allow writing                   |
| The mock and local switches, the address, tokens, write origin, credential reference and writer token file | Dropped and named                                                  |
| The access mode, issuer, client ID and secrets directory                                                   | Dropped and named                                                  |
| `INTAKE_APP_STATE`                                                                                         | Dropped and named, since the server has its own app state          |
| `INTAKE_USE_MOCK_AI_AGENTS=true`                                                                           | Kept. A live app refuses it, as now. Unset means real agents there |
| Retired settings                                                                                           | Refused first                                                      |
| Everything else                                                                                            | Kept                                                               |

The writer token is passed on only as its path, as now.

Names are 1 to 32 lower-case letters, digits and hyphens, starting with a letter or digit. The default name is `default`.

Rejected: one file with everything. The server and the designation already read the secrets from files of their own.

### S5. Choosing the server

In this order:

1. `--server <name>`, or `INTAKE_SERVER`, which the other commands read too.
2. Any setting that chooses an inventory: the mock or local switch set to true, or an address. A switch set to false chooses nothing.
3. The checkout's default server, from `<state>/servers/defaults.json`, which maps a checkout's real path to a name. It also records when the checkout's folder was made, so a new checkout at the same path doesn't inherit the server.
4. The mock.

A named server that isn't saved is refused. So is a default whose folder is missing or damaged, rather than falling back to the mock. When step 2 hides a default server, the launcher says so. It always names the saved server it uses.

The launcher's children never read saved servers. An empty `INTAKE_ENV_FILE`, which tests use for a clean start, skips step 3, so they never start on a checkout's real server.

`pnpm dev` refuses an option it doesn't know. It ignores them today, so a mistyped `--server` would start the default server instead. `dev:designate` takes `--server` too.

### S6. `pnpm dev:connect`

It needs a terminal, and asks in this order. Each answer is checked before the next question, and a wrong one is asked again.

1. **Address.** HTTPS, or HTTP on this computer's own addresses. Only its origin is saved. It must publish sign-in's discovery document for the same address. If it doesn't, the command says how to turn sign-in on.
2. **Client.** It prints what to enter in InvenTree, including every return address this checkout uses. The ID and secret are checked by asking for a token with a made-up code: InvenTree answers `invalid_grant` when it accepts the client, and `invalid_client` when it doesn't.
3. **Reader's token.** InvenTree 1.7.0 or later, and the reader's view permissions.
4. **Whether approvals may add records.** No by default, and not asked for an HTTP address, which a live app refuses.
5. **Writer's token.** A different user with the writer's permissions.

Secrets are typed hidden. Requests go only to the address given, follow no redirect and have a time limit. Nothing is saved until every check has passed. `server.json` is written last, so a folder without it is not a saved server.

For a server that approvals write to, it then offers to designate: the operator retypes the address, and it runs `pnpm dev:designate` for the saved server. The label is the server's name, so finishing an interrupted designation uses the same one. A server that is already designated needs nothing more. The command learns that from the app's own state, because `designation_exists` is also the answer to an unfinished designation with another label or writer. Any other refusal leaves the server saved and says how to try again.

Running it again for a saved name offers the current address and client ID, and keeps each secret when Enter is pressed. A changed address asks for every secret again, so none goes to another server.

The secrets folder starts empty apart from the client secret. Reconnecting therefore signs everyone out, and drops a read token replaced in Settings, which would otherwise win over the one just entered. A designation belongs to one writer account. `server.json` keeps that account's ID, and a token for another one is accepted only after the command says that the app's state must be discarded before it can write.

Each saved server has a lock beside its folder. The launcher holds it from reading the server until that run ends, including for a designation. A run resumed after a pause reads the server and takes the lock again. Connect holds it from its first question until the server is saved, and refuses when the launcher has it. It lets go before designating, which takes the lock itself. A lock whose holder has died can be taken over, but connect also refuses while an API still claims the server's secrets folder, since one can outlive a killed launcher. Without this, a server reconnected during a start could send one server's token to another.

It ends by saying how to start the server. If settings in this checkout choose another inventory, it names them and says that plain `pnpm dev` won't use the server until they are removed.

Rejected: checking the client by signing in. That needs a browser, a listening port and a second callback address.

### S7. InvenTree's proxy brings the user back

The rule answers `/accounts/login/` itself when `next` starts with `/o/authorize/?`. Every other login request passes through. It serves a short page that loads InvenTree's own login page in place, then waits for InvenTree to leave it. From then on it asks `/api/user/me/` once a second, for at most the ten minutes a sign-in lasts. Once InvenTree says the user is logged in, the page goes to `next`.

- The address must start with `/o/authorize/?` in both the rule and the page, so it can't lead to another site.
- The password is typed into InvenTree's own page, on InvenTree's own origin. The added script never reads it.
- InvenTree still checks the authorization request and asks for consent.
- If the script fails, the user ends on InvenTree's home page, as now.

Logging in through an outside provider leaves the page, so those users still press the button twice. Bench Intake can't tell whether an InvenTree has the rule, so its hint stays.

Tried on 2027-01-01 against the local InvenTree 1.7.8, with the page served by the test browser: both seeded accounts reached the authorise prompt straight after logging in.

Rejected:

- Waiting for InvenTree, or upgrading to 1.8.0, for the reason in the [proposal](proposal.md#current-behavior-and-evidence).
- Steering the tab from Bench Intake. InvenTree sends `Cross-Origin-Opener-Policy: same-origin`, which cuts the link between the two.
- Sending the Bench Intake page itself to InvenTree when the user returns to it. It can't know whether they logged in, and could strand them there.
- Changing InvenTree's own code in the local image, which a real server wouldn't have.

## State, authority and failure behavior

| State                                 | Meaning                                       | Set by                                  | Cleared by                                                | Read by                      | Invariant                                 |
| ------------------------------------- | --------------------------------------------- | --------------------------------------- | --------------------------------------------------------- | ---------------------------- | ----------------------------------------- |
| `servers/<name>/server.json`          | A server that passed every check              | `dev:connect`, last                     | The operator removes the folder                           | The launcher's commands      | Present only with every secret it needs   |
| The writer's user ID in `server.json` | The account a designation is for              | `dev:connect`, from the writer's token  | The next connect                                          | `dev:connect`                | Matches `writer-token`                    |
| `servers/<name>.lock`                 | The server is in use or being changed         | The launcher or `dev:connect`           | The same process when it ends, or the next one if it died | Both                         | At most one live holder                   |
| The secret files beside it            | One credential each                           | `dev:connect`                           | The same                                                  | The launcher, the API, setup | Sent only to the address in `server.json` |
| `servers/defaults.json`               | The server plain `pnpm dev` uses, by checkout | `dev:connect`                           | The next connect there                                    | The launcher's commands      | Affects only the checkouts it lists       |
| The app's local client secret         | The local InvenTree's client secret           | `pnpm dev`, when it fills the client in | Replaced when it differs                                  | The API                      | Only in the app's own folder              |
| `operator_identity` row               | One InvenTree user who has signed in          | That user's first sign-in               | Never                                                     | Sessions                     | Gives no access by itself                 |

- **Concurrency.** `defaults.json` and `server.json` are replaced whole. Two connects at once for one name end with one complete set or an unfinished one that is refused, never a mix: each run writes its files in a new folder, then swaps the folder in.
- **Interrupted connect.** The swap is two renames. If it stops between them, the name isn't saved and connecting again starts afresh. Every connect first removes folders an earlier one left for its name, since they hold tokens.
- **A running app** keeps the settings it started with, and blocks connecting again for its own server.

## Verification strategy

| Claim                                                              | Evidence                                                                                                                                                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Any user with the permissions gets in, and others don't            | Integration tests against the fake provider, with two users                                                                                                                                     |
| Sessions from before end when the server, client or target changes | The existing integration table, without the owner row                                                                                                                                           |
| The owner setting is refused                                       | Unit tests for both settings parsers                                                                                                                                                            |
| Local sign-in from one setting                                     | Unit tests, and one real start against the local InvenTree                                                                                                                                      |
| Each saved server gives the settings an env file would             | Unit tests comparing both through `resolveDevelopmentSettings`                                                                                                                                  |
| A real server never starts by accident                             | Unit tests for the order in S5, other checkouts and damaged files                                                                                                                               |
| Logging in leads to the authorise prompt                           | A headless browser starts signed out, presses the button once, logs in, accepts, and ends signed in to Bench Intake through the real local proxy                                                |
| Connect checks, hides and saves                                    | Unit tests of the questions, the hidden input and each check against a loopback server. By hand, the real command on a terminal against the local InvenTree, then `pnpm dev` from what it saved |
| No secret is shown                                                 | The same test searches all output and arguments                                                                                                                                                 |

Core flows touched:

- `access-sign-in`: changed, and renamed in the register, since it names the owner. Evidence: `intake-server/src/access/routes.integration.test.ts` and `frontend/src/App.access.feature.test.tsx`.
- `dev-launcher`: extended with saved servers. Evidence: `intake-server/tests/dev/live-app.functional.serial.test.ts` starts the launcher with a live app's settings, and a unit test shows that a saved server gives those settings.
- `target-protection`: unchanged. A saved live server still needs its designation.

## Migration, rollout and recovery

No migration. An operator's existing owner signs in again with the same identity row, and their batches stay. An env file with the owner setting must drop it. Everything else in existing env files keeps its meaning.

## Risks and open decisions

- **A reading app admits anyone who can view stock.** They can then use the operator's agents and settings. The guide says so, and how to keep someone out: take the permissions away in InvenTree.
- **Nobody can see who approved a round.** InvenTree names the writer. BI-084 owns this. The server log records the InvenTree user ID at each sign-in.
- **The proxy rule depends on InvenTree's login page** loading this way. A later InvenTree could break it, and the user would be back to pressing twice.
- **The client check relies on error names** from InvenTree's provider. An answer that is neither name is shown as "couldn't check", and the operator may go on.
- **Plain `pnpm dev` can write to a real server** in the checkout that connected it. That is what was asked for. The live app's own rules still apply, and the first lines say it is live.
