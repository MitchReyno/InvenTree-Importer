## ADDED Requirements

### Requirement: Local sign-in needs one setting

With the local development InvenTree and `INTAKE_ACCESS_MODE=inventree-login`, the launcher SHALL use the sign-in client that InvenTree's own setup registered, unless a client ID is set. It MUST NOT print the client secret, or write it to a secrets directory the operator named.

#### Scenario: Only the mode is set

- **GIVEN** the local development InvenTree and no other sign-in setting
- **WHEN** `pnpm dev` starts
- **THEN** the seeded owner account can sign in.

#### Scenario: The local InvenTree was reset

- **GIVEN** an app that has started with sign-in before
- **WHEN** the local InvenTree is reset and `pnpm dev` starts again
- **THEN** sign-in uses the new client.

#### Scenario: The operator's own secrets directory

- **GIVEN** `INTAKE_SECRETS_DIR` and no client ID
- **WHEN** `pnpm dev` starts
- **THEN** it refuses, naming both settings, and the directory is unchanged.

### Requirement: Local InvenTree login returns to the authorise prompt

When a sign-in reaches the local development InvenTree in a browser that isn't logged in there, logging in with a password SHALL lead to InvenTree's authorise prompt for that sign-in. The return address MUST be InvenTree's own authorization page.

#### Scenario: Not logged in to InvenTree

- **GIVEN** a browser logged out of both Bench Intake and the local InvenTree
- **WHEN** the user presses **Sign in with InvenTree** once and logs in
- **THEN** the authorise prompt opens, and accepting it completes the sign-in.

#### Scenario: Another return address

- **GIVEN** a login link whose return address isn't the authorization page
- **WHEN** it is opened
- **THEN** InvenTree handles it as it does without the rule.

### Requirement: Guided setup saves a checked server

`pnpm dev:connect` SHALL ask for an InvenTree's address, sign-in client and tokens, check each against that server, and save them under a name only when every check has passed. It SHALL show what to enter in InvenTree before asking for the client. Secrets MUST NOT be shown, logged, passed on a command line, or sent to any address but the one given. Without `--server` the name SHALL be `default`.

#### Scenario: First server

- **GIVEN** an InvenTree with sign-in on, a registered client, and a reader with the needed permissions
- **WHEN** the operator answers each question
- **THEN** the server is saved as `default` in files only they can read, and `pnpm dev` in that checkout starts with it and asks browsers to sign in.

#### Scenario: Wrong client secret

- **GIVEN** a client secret that InvenTree refuses
- **WHEN** it is entered
- **THEN** the command says the client was refused and asks again, and nothing is saved.

#### Scenario: Sign-in is off in InvenTree

- **GIVEN** an InvenTree without its sign-in provider turned on
- **WHEN** its address is entered
- **THEN** the command says how to turn it on, and asks for no secret.

#### Scenario: Stopped part-way

- **GIVEN** a saved server, and a second run for the same name stopped before its last check
- **WHEN** `pnpm dev` next starts
- **THEN** it uses the server as it was saved before.

#### Scenario: Address changed for a saved name

- **GIVEN** a saved server
- **WHEN** the command runs again for its name and another address is entered
- **THEN** every secret is asked for again, and none of the saved ones is sent to the new address.

#### Scenario: Settings that hide the new server

- **GIVEN** a checkout whose env file chooses the local InvenTree
- **WHEN** the command saves a server there
- **THEN** it names the setting to remove before plain `pnpm dev` uses the server.

#### Scenario: Server in use

- **GIVEN** an app starting or running with a saved server
- **WHEN** the command runs for its name
- **THEN** it refuses, and the app is unaffected.

#### Scenario: No terminal

- **GIVEN** input that isn't a terminal
- **WHEN** the command runs
- **THEN** it refuses and asks for nothing.

### Requirement: Saved servers can receive approvals

For a server that approvals may add records to, `pnpm dev:connect` SHALL also ask for and check a writer that is a different user, and SHALL offer to designate the server by having the operator retype its address. A saved server MUST NOT become writable without that designation.

#### Scenario: Designated while connecting

- **GIVEN** a checkout that may run a live app
- **WHEN** the operator allows approvals to add records and retypes the address
- **THEN** `pnpm dev` starts that server as a live app.

#### Scenario: Designation refused

- **GIVEN** a checkout with uncommitted source
- **WHEN** the operator retypes the address
- **THEN** designation is refused, the server stays saved, and `pnpm dev` refuses to start it until it is designated.

#### Scenario: Writer token replaced

- **GIVEN** a designated server
- **WHEN** the command runs again with a new token for the same writer
- **THEN** the server is saved, stays designated and needs no further step.

#### Scenario: Reader and writer are one user

- **GIVEN** a writer token that belongs to the reader
- **WHEN** it is entered
- **THEN** the command refuses it and asks again.

### Requirement: The server to use is chosen in a fixed order

The launcher SHALL use the server named with `--server` or `INTAKE_SERVER`; otherwise the inventory its settings choose; otherwise the server last connected in this checkout; otherwise the mock. It SHALL name the saved server it uses. A saved server MUST NOT override a setting that asks for read-only access. The launcher MUST NOT fall back to another inventory when a chosen server is missing or unreadable.

#### Scenario: Another checkout

- **GIVEN** a server connected in one checkout
- **WHEN** `pnpm dev` starts in another with no settings
- **THEN** it uses the mock.

#### Scenario: Settings choose the local InvenTree

- **GIVEN** a checkout with a saved server and `INTAKE_USE_LOCAL_INVENTREE=true`
- **WHEN** `pnpm dev` starts
- **THEN** it uses the local InvenTree, and says the saved server isn't used and why.

#### Scenario: Named server with other settings

- **GIVEN** the same checkout
- **WHEN** `pnpm dev --server default` starts
- **THEN** it uses the saved server, and names the settings it ignores.

#### Scenario: Read-only asked for

- **GIVEN** a default server that is designated for writing
- **WHEN** `pnpm dev` starts with `INTAKE_INVENTREE_READ_ONLY=true`, in the env file or the shell
- **THEN** it starts that server read-only, with no writer token and nothing that can write.

#### Scenario: Mistyped option

- **GIVEN** a checkout with a default server
- **WHEN** `pnpm dev --sever other` runs
- **THEN** it refuses the option and starts nothing.

#### Scenario: Saved server damaged

- **GIVEN** a default server with a missing token file
- **WHEN** `pnpm dev` starts
- **THEN** it refuses, naming the server and the command that repairs it, before any service starts.
