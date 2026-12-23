# Implementation and delivery tasks

## Plan context

- Change name: `bi-040-save-agent-settings-together`.
- Linked item: [BI-040](.openspec.yaml).
- Proposal, design and deltas: [proposal.md](proposal.md), [design.md](design.md), and the [app-settings](specs/app-settings/spec.md), [shared-vm-execution](specs/shared-vm-execution/spec.md) and [provider-runtime](specs/provider-runtime/spec.md) deltas.
- No new dependency.
  - BI-035's credential-command channel is extended with check, `list` and `delete` commands over credential versions (design decisions 3 and 4).
  - `PUT /api/v1/agent-settings` is extended with credential changes.
  - React Hook Form becomes one form for the page.
- Every delivering branch and subject includes `bi-040-save-agent-settings-together`.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its corresponding completed work. Stage the `tasks.md` update in the same commit as that work. Keep incomplete actions and parents with unfinished required subtasks unchecked. Review, publication, CI and merge actions remain pending until the actual event occurs. The final sync-and-archive PR checks lines whose actions were done but left unticked.

## Task map and dependencies

| Task | Type                          | Outcome                                                                                                                                                                                                                                                                                                         | Prerequisites                    |
| ---- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 1    | Investigation                 | Recorded answers of Anthropic's models endpoint to a valid, revoked and malformed setup token, pinning the refusal and fallback classifier                                                                                                                                                                      | None                             |
| 13   | Guest behaviour               | The turn keeper owns every turn container, journals runs and keeps removal records; the refresh helper and per-VM serialisation                                                                                                                                                                                 | None                             |
| 2    | Guest behaviour               | Credential versions, the guest default and its import, `list` and `delete` in the guest; turns mounting the version their start line names; version 2 command, catalogue and status protocols; today's commands kept until task 9; a draining refresh; Claude's subscription list read from the models endpoint | Tasks 1 and 13                   |
| 14   | Guest behaviour               | Lanes started for one credential version; the turn command carries the version and run; probes read removal records                                                                                                                                                                                             | Tasks 2 and 13                   |
| 3    | Guest behaviour               | API keys kept in the guest, checked, used only by their route, listed in the guest; the VM API-key route from coordinator to worker; egress for OpenAI                                                                                                                                                          | Task 2 (versions and mounts)     |
| 4    | Server behaviour              | Contracts, hold records and the check, release and status routes; the hold, in-use and attempt-version migration                                                                                                                                                                                                | Task 2 (guest commands)          |
| 5    | Server behaviour              | Whole-page validation, gated by the page-save marker; the one-transaction save writing in-use rows; dispatch naming the version in use; clean-up                                                                                                                                                                | Task 4                           |
| 6    | Server behaviour              | The readiness read                                                                                                                                                                                                                                                                                              | Task 5 (shared validation rules) |
| 7    | Frontend behaviour            | One page form with the Save bar, refusal marks, conflict rebase, expiry and leave prompt                                                                                                                                                                                                                        | Tasks 4 and 5                    |
| 8    | Frontend behaviour            | Provider cards, credential dialogs that check and hold, API key dialogs, sign-out, and greyed off providers                                                                                                                                                                                                     | Task 7                           |
| 9    | Removal and docs              | Old immediate credential routes, their guest commands and dialog-owned catalogue marking removed; docs and help text updated                                                                                                                                                                                    | Task 8                           |
| 10   | Frontend behaviour            | App-wide readiness strip                                                                                                                                                                                                                                                                                        | Task 6                           |
| 11   | Qualification                 | Real-VM smoke of every credential route and the save failure paths                                                                                                                                                                                                                                              | Tasks 3, 9 and 10                |
| 15   | Server and frontend behaviour | The live socket sends the agent settings revision when it changes, and the browser refreshes its reads on the hint                                                                                                                                                                                              | Task 7                           |
| 16   | Guest behaviour               | A new ChatGPT sign-in replaces this database's own pending login                                                                                                                                                                                                                                                | Task 2                           |
| 17   | Frontend behaviour            | Settings changed elsewhere ask for a reload; the conflict merge and its marks are removed                                                                                                                                                                                                                       | Tasks 8 and 15                   |
| 18   | Frontend behaviour            | One view of each credential for the whole page, with its sequence test; the dialog's clean-up after closing is removed                                                                                                                                                                                          | Tasks 16 and 17                  |
| 19   | Frontend behaviour            | Read the model list again by hand, from the card's model row and from an open list                                                                                                                                                                                                                              | Task 18                          |
| 12   | Sync and archive              | Specs synced and change archived                                                                                                                                                                                                                                                                                | Every other PR merged            |

Tasks 3, 4 and 14 can run in parallel once task 2 is merged. Task 6 and task 7 can also run in parallel.

## PR delivery map

| Bundle            | Outcome and included work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Task/checklist coverage                                                          | Why this boundary is sensible                                                                                                                                                | Prerequisites and merge order                                                 | Base, branch and subject                                                                                                                                                         | Verification and merge gates                                                                                                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A0             | The turn keeper: every turn container created and removed by `bench-turn-keeper`, removal records, the refresh helper with first install and per-VM serialisation. Turns keep today's mounts.                                                                                                                                                                                                                                                                                                                                                                                      | Task 13                                                                          | Container ownership is a self-contained guest change that later credential work relies on, and it can be qualified on the real VM before credentials move.                   | None. Base `main`.                                                            | Branch `feat/bi-040-save-agent-settings-together-turn-keeper`. Subject `feat(bi-040-save-agent-settings-together): own turn containers in a guest keeper`.                       | Bridge and tooling tests, `pnpm lint:readability`, typecheck, a real-VM refresh. Independent review, CI green, merge authorized.                                                                                                                                     |
| PR-A              | Guest keeps credential versions: check and hold Claude tokens and ChatGPT sign-ins as versions, `list` and `delete`, the import, and turns mounting the default through the keeper. Today's app keeps working through today's commands, which move the guest default. The app and guest move together (design decision 10). Claude's subscription list is read from Anthropic's models endpoint                                                                                                                                                                                    | Tasks 1 and 2                                                                    | The guest contract can be reviewed and tested alone, and today's Settings keeps working on the new image.                                                                    | None. Base `main`.                                                            | Branch `feat/bi-040-save-agent-settings-together-guest-holds`. Subject `feat(bi-040-save-agent-settings-together): hold credentials in the guest`.                               | Intake unit tests for the credential process, process tests covering the command socket, `pnpm lint:readability`, typecheck. Task 1's probe record on the PR. Independent review, CI green, merge authorized.                                                        |
| PR-A2             | Lanes started for one credential version, the turn command's credential field, probes reading removal records.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Task 14                                                                          | It changes the coordinator's lane contract, separately reviewable from the guest stores.                                                                                     | PR-A merged.                                                                  | Branch `feat/bi-040-save-agent-settings-together-version-lanes`. Subject `feat(bi-040-save-agent-settings-together): start each lane for one credential version`.                | Intake unit and process tests for the coordinator, `pnpm lint:readability`, typecheck. Independent review, CI green, merge authorized.                                                                                                                               |
| PR-B              | API keys in the guest as versions: check, status and Check again by version, the API-key turn route from coordinator to worker, catalogue reads, Codex egress for OpenAI                                                                                                                                                                                                                                                                                                                                                                                                           | Task 3                                                                           | It reverses a security rule, so it gets its own review with egress and isolation tests.                                                                                      | PR-A merged.                                                                  | Branch `feat/bi-040-save-agent-settings-together-guest-keys`. Subject `feat(bi-040-save-agent-settings-together): keep API keys in the agent VM`.                                | Intake tests, `pnpm test:deployment` (egress), turn environment tests. Independent review, CI green, merge authorized.                                                                                                                                               |
| PR-C              | Server: contracts, hold records, check and release routes, whole-page validation and the one-transaction save, both used only by requests marked `page_save: 1`; its credential writes are built and tested against a scripted guest but stay off, so a marked request with `credentials` is refused and writes no in-use row; dispatch naming the version in use, clean-up with its sequence test, and the readiness read. The old routes and today's autosave keep working.                                                                                                      | Tasks 4, 5 and 6                                                                 | One server boundary, reviewable against a scripted guest before any UI depends on it                                                                                         | PR-A merged. PR-B is not needed: API-key holds are refused until it merges.   | Branch `feat/bi-040-save-agent-settings-together-page-save`. Subject `feat(bi-040-save-agent-settings-together): save agent settings and credentials together`.                  | `pnpm contracts:check`, intake unit tests, the seeded sequence test with its seed search, the PG test files for the hold, in-use and receipt writes, typecheck, `pnpm lint:readability`. Independent review, CI green (full PG and process tiers), merge authorized. |
| PR-D1             | Settings › Agents as one draft with one Save: the page form, the Save bar, change and refusal marks, conflict rebase, the outcome states and the leave prompt. Requests carry `page_save: 1`. Off providers stay chosen with warnings. Today's sign-in dialogs keep applying at once, and the server is unchanged.                                                                                                                                                                                                                                                                 | Task 7, and task 8's "Off providers stay chosen until the operator changes them" | The form and its save states are reviewable alone against the server PR-C merged; the cards, dialogs and route removal then change one smaller surface.                      | PR-C merged.                                                                  | Branch `feat/bi-040-save-agent-settings-together-page-form`. Subject `feat(bi-040-save-agent-settings-together): save Settings › Agents with one Save`.                          | `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, demo recording. Independent review, CI green, merge authorized.                                                                                                                          |
| PR-D2             | Provider cards, credential dialogs and sign-out, with credential changes held in the draft. Delivered as three pull requests: PR-D2a makes the page-save marker required (task 9.0); PR-D2b delivers the cards and dialogs, turns credential changes on in a page save and stops the app calling today's commands (task 8), itself in two parts: PR-D2b1 the cards with their status, PR-D2b2 the dialogs on holds, Check again by version and the credential change-over; PR-D2c removes the old intake routes and their guest commands together, with docs (the rest of task 9). | The rest of task 8, and task 9 (including the server half of task 7's marker)    | The dialogs and the credential authority must change together, or credentials would still apply before Save. Removing the old routes needs the new dialogs.                  | PR-B and PR-D1 merged.                                                        | Branch `feat/bi-040-save-agent-settings-together-settings-page`. Subject `feat(bi-040-save-agent-settings-together): hold credential changes until the page saves`.              | `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, intake tests, `pnpm contracts:check`, demo recording. Independent review, CI green, merge authorized.                                                                                    |
| PR-D2b3           | The live socket says when the agent settings change: the `agent_settings` frame, and `LiveUpdates` refreshing its reads on it. Carries the plan revision of 2026-12-17 (design decisions 8 and 11 to 13).                                                                                                                                                                                                                                                                                                                                                                          | Task 15                                                                          | A contract and server change with its own PG-tier test, useful on its own and small enough to review alone.                                                                  | PR-D2b1 merged. Base `main`. Merges before PR-D2b2.                           | Branch `feat/bi-040-save-agent-settings-together-settings-notice`. Subject `feat(bi-040-save-agent-settings-together): say on the live socket when agent settings change`.       | Contracts check, live route unit and PG-tier files, frontend checks; full PG and process tiers in CI.                                                                                                                                                                |
| PR-D2b4           | A new ChatGPT sign-in replaces this database's own pending login in the guest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Task 16                                                                          | A guest change with its own tests, which the dialogs then rely on.                                                                                                           | PR-D2b3 merged, so the plan is on `main`. Base `main`. Merges before PR-D2b2. | Branch `feat/bi-040-save-agent-settings-together-replace-pending-sign-in`. Subject `feat(bi-040-save-agent-settings-together): let a new ChatGPT sign-in replace a pending one`. | Guest unit tests, intake fast suite; full PG and process tiers in CI. The real VM gets it at task 11.1's refresh.                                                                                                                                                    |
| PR-D2b2 (revised) | As in the PR-D2 row, and after merging `main` with PR-D2b3 and PR-D2b4: settings changed elsewhere ask for a reload, one view of each credential, and the dialog's clean-up after closing removed.                                                                                                                                                                                                                                                                                                                                                                                 | Task 8 (done in this PR), tasks 17 and 18                                        | The dialogs were reviewed thirteen times without a clean round; these two tasks remove the two classes of finding in the frontend, in the pull request that introduced them. | PR-D2b3 and PR-D2b4 merged.                                                   | Branch `feat/bi-040-save-agent-settings-together-dialogs-on-holds` (#975).                                                                                                       | Frontend checks, the three sequence tests at `ci` and `deep`, the demo re-recorded.                                                                                                                                                                                  |
| PR-E              | App-wide readiness strip, and the real-VM qualification of the whole change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Tasks 10 and 11                                                                  | The strip is a small shell change, and the smoke needs every other part merged.                                                                                              | PR-C, PR-D1 and PR-D2 merged.                                                 | Branch `feat/bi-040-save-agent-settings-together-readiness`. Subject `feat(bi-040-save-agent-settings-together): warn on every page when agents can't run`.                      | Frontend checks, the smoke record on the PR, demo recording. Independent review, CI green, merge authorized.                                                                                                                                                         |
| PR-Z              | Sync the delta specs into the main specs and archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then.                                                                                                                                                                                                                                                                                                                                                                                      | Task 12                                                                          | It closes the change once its delivered work has merged.                                                                                                                     | PR-A to PR-E merged.                                                          | Base: `main`. Branch `docs/bi-040-save-agent-settings-together-archive`. Subject `docs(bi-040-save-agent-settings-together): sync specs and archive`.                            | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green.                                          |

## 1. Confirm Anthropic's models endpoint for subscription tokens

- PR delivery: PR-A.

- Outcome: Recorded answers of `GET https://api.anthropic.com/v1/models` to subscription tokens, attached to PR-A, that pin the check and fallback rules in design decisions 5 and 6.

- Scope and approach:
  - Mitch decided on 2026-12-10 to use this endpoint for the token check and the Claude subscription list, and confirmed that a `claude setup-token` token gets the full list. This task confirms the answers the code relies on; it doesn't reopen the choice.
  - Probe on the developer's machine, never in CI, with the headers the reader will send: `Authorization: Bearer`, the `anthropic-version` the reader pins, and no beta header.
  - Probe a valid setup token, a revoked token and a malformed token. Record each status, the error `type` and message, and whether paging (`has_more`, `last_id`) appears.
  - Pin the fallback classifier only from a recorded, sanitized live answer that refuses OAuth on the models endpoint: its status, error type and message. Don't call any other Anthropic endpoint with the token to provoke one. If none can be recorded, the fallback ships disabled (design decision 5) and the PR body lists it as a deferred limit.
  - Trim tokens from the record before attaching it.

- Prerequisites: None.

- Acceptance: shared-vm-execution "Credentials are checked before they are held" (the Claude subscription token scenarios) and "Model lists read without a provider turn" ("Claude with a subscription"), as evidence for task 2's fixtures.

- TDD approach: An investigation; no production code. Its recorded answers become task 2's fake-server fixtures.

- Verification:
  - Probe results attached to PR-A.
  - `openspec validate bi-040-save-agent-settings-together --strict` if a design or spec detail changes.

- Risks and decisions: If the live answers differ from the design (for example a beta header is needed, or a revoked token answers 200), stop and tell Mitch before building on them.

- [x] 1.1 Read the pinned Claude Code CLI version and the `anthropic-version` the reader will send.

- [x] 1.2 Probe a valid, a revoked and a malformed setup token, and record each answer without the token.

- [x] 1.3 Pin the OAuth refusal's discriminator from a recorded live answer, or record that the fallback ships disabled.

- [x] 1.4 Update design decisions 5 and 6 if the answers differ, and note the evidence link in `notes.md`.

## 2. Guest credential versions

- PR delivery: PR-A.

- Outcome:
  - The guest credential processes check a Claude token or a ChatGPT sign-in and keep it as a version (design decision 3). They answer `list` and an idempotent `delete`, and never delete a version on their own clock.
  - On first start, the image imports Claude's stored token and Codex's `account` home as versions and makes them the defaults.
  - Each turn mounts the guest default, resolved and held by the turn keeper (task 13) until Docker reports the turn's containers gone. The keeper journals the version it mounted; task 14's lane greeting reports it at turn start, and lets a lane name a version.
  - The command, catalogue and status protocols move to version 2, and a worker admits no version 1 connection for them (design decision 10). Status and catalogue requests name a version.
  - Today's `save`, `remove`, `start`, `cancel`, `disconnect` and status promotion keep working, creating versions and moving the default, until task 9 (PR-D2c) removes them with the intake routes that call them. Task 8 (PR-D2b) removes the browser's calls to those routes first. The new dialogs use the hold flow instead: `start_sign_in_hold`, `poll_sign_in_hold` and `cancel_sign_in_hold`.
  - A Claude subscription token is checked against Anthropic's models endpoint through the Anthropic-only egress socket, falling back to a shape-only hold only on the OAuth refusal.
  - Claude's subscription list in the guest is read from the models endpoint with the token version in use, falling back to the CLI `initialize` read on the OAuth refusal.

- Scope and approach:
  - `intake-server/src/agents/shared-vm/credentials/credential-command.ts`, `claude-credential.ts`, `codex-login.ts`, `native-turn.ts` (read the token from the mounted version) and `credential-status.ts`.
  - Bridge scripts: `personal-claude.sh` creates `claude-versions` and mounts it, with the egress directory, only into `bench-claude-management`, which starts `providerProxy` for its checks, and read-only into the Claude catalogue container. The Codex counterpart creates `codex-versions` and mounts it only into `bench-codex-management`. Each mounts its directories by name.
  - Turns mount the guest default through the turn keeper (task 13), which resolves `default` when it journals a run and holds the version until the run's containers are gone; `session/session-adapters.ts` drops its `use.lock` `flock` wrapper (design decision 7). Task 14 adds `go <version_id>` and `go probe`.
  - The rollback conversion (design decision 7).
  - `model-catalog/readers.ts`: one request-shape helper for the models endpoint with either credential header, and the OAuth refusal classifier. `guestReader` and the publisher (`model-catalog/worker.service.ts`) keep each read's own `source` and version. `shared-vm/model-catalog.ts` and `credential-catalog.ts`: the version 2 catalogue protocol, with `default` resolved by the guest and the concrete version in each answer, and the trimmed models-endpoint answer (design decision 6).
  - Contracts for the guest command frames.
  - Follow design decisions 3, 5, 7 and 10, the Claude subscription list in decision 6, and the state table rows for credential version, guest default and turn keeper journal.

- Prerequisites: Task 1's recorded answers, for the fixtures; task 13 merged (the keeper mounts the default).

- Acceptance: the shared-vm-execution delta's scenarios for:
  - "Held credentials in the guest";
  - "Credentials are checked before they are held" (token and sign-in);
  - "Committing held credentials" (the guest side: a running Codex turn during a swap, delete while a turn uses the version, a lost check answer);
  - "ChatGPT sign-in for the runner";
  - "Personal Claude subscription token";
  - "Read-only provider sign-in status" (a hold isn't reported as stored);
  - "Model lists read without a provider turn" (Claude with a subscription, its fallback and a refused token);
  - app-settings "A provider that lists no models for its sign-in" and "Models listed from each provider" (the stored row and source).

- TDD approach:
  - Baseline: `intake-server/src/agents/environment.test.ts`, the Codex login tests and the model-catalogue tests pass.
  - RED: add failing tests for the cases in 2.2. They fail because the commands don't exist.
  - GREEN: implement until they pass, with the existing tests unchanged.

- Verification:
  - `pnpm --filter @invimport/intake-server test` for the credential files.
  - The process test files for the command socket.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions:
  - Codex `app-server` behaviour in a version home beside the one in use is assumed from today's staging. The tests run it with the fake app-server, and task 11 checks it live.
  - Node's `fetch` needs a proxy route to reach the egress socket. Task 2.1 picks `NODE_USE_ENV_PROXY` or a CONNECT tunnel through `node:https`; neither adds a package.

- [x] 2.0 Resolve deferred limits PM-1, PM-2, PM-3 (PR-A's part), PM-5 and PM-8 (PR-A's part) in design.md "Risks and open decisions": update the design and these tasks, or stop and ask Mitch. Split the turn keeper and version lanes into tasks 13 and 14, so each top-level task fits one PR.

- [x] 2.1 Confirm the current command frames, the Claude store schema, `CodexAccount.perform`, `recordSignInChange`, how turns set `CODEX_HOME` and read the token, every thread path the pinned Codex keeps under `CODEX_HOME`, the lane start line, the catalogue answer frame and how `fetch` will reach the egress proxy, against the design.

- [x] 2.2 RED: add failing guest tests:
  - [x] 2.2.1 A Claude token check calls only the models endpoint with a Bearer header through the egress proxy, stores a version, and answers its ID and model count with no token. A revoked token stores nothing, an unreachable provider reads as unavailable, and, since task 1 recorded no OAuth refusal, every 401 or 403 is a refusal: the shape-only fallback ships disabled (decision 5), and an OAuth-shaped 401 is tested as a refusal.
  - [x] 2.2.2 A version isn't used by a turn, a catalogue read or status unless named. A turn container mounts only its named version, never a versions directory. The 33rd version of a kind is refused. The guest deletes nothing on its own clock.
  - [x] 2.2.3 `list` reports versions with their age and the default; `delete` is idempotent, answers an unknown ID as deleted, refuses a version the turn keeper's journal names, including after its launcher was killed, and refuses the default unless told an in-use row exists. A retired version is never started, and a version deleted before mount fails the turn as waiting for login.
  - [x] 2.2.4 A ChatGPT sign-in completed while another account is in use becomes a version, not promoted, and closing its dialog cancels a pending login through `cancel_sign_in_hold`. A turn mounts its sign-in version read-write and keeps it; deleting a sign-in version logs it out first. The rollback conversion leaves `codex-state/account`, or none after a sign-out, and the Claude store token that the old image's promotion, disconnect and turns work with.
  - [x] 2.2.5 Every start imports legacy material present in `claude-store` or `codex-state/account`: threads moved first, the version found by content hash or created, made the default, then the legacy secret removed; an import interrupted at each step finishes on the next start; upgrade, paired rollback, a token changed on the older release, then upgrade again imports the new token as the default. Today's commands create versions and move the default, and `go default` turns follow it.
  - [x] 2.2.6 For a catalogue request, Claude's guest list reads every page of the models endpoint with the named token version, trims each entry to the fields the normaliser reads, and answers `source: 'api'` and the version; the stored row keeps `api`, with exact IDs and efforts, not `not_listed`. With the OAuth refusal unrecorded (task 1), the CLI fallback ships disabled and every 401 or 403 answers `signed_out`.
  - [x] 2.2.11 Codex threads live in `codex-threads/<route>`, bind-mounted over the thread paths in `CODEX_HOME`. A second turn resumes its thread after the sign-in is replaced and the old version deleted (the API-key rotation half moved to task 3, which builds the API-key route); the import moves existing threads out of `account` first.
  - [x] 2.2.14 A poll that completed a login answers the same version to a later poll under a new dispatch key, and the device code is never stored.
  - [x] 2.2.18 The versions store keeps `epoch` and `generation`; every default change bumps `generation`; `list`, status and today's Claude command answers carry both (today's Codex answers don't; its default comes from `list` and status, see notes); catalogue `/2` requests always name a concrete version, found through `list` when no version is named.
  - [x] 2.2.15 Codex account checks run for one version: a status read naming another version, or a delete of the checked version, stops the running check without waiting, and its result is never reported for another version.
  - [x] 2.2.8 The Codex management container mounts `codex-versions` by name only, and the Claude management container `claude-versions` and the egress directory only; the Claude catalogue container mounts `claude-versions` read-only.
  - [x] 2.2.9 The guest opens command, catalogue and status connections as version 2. A version 2 worker admits no version 1 connection, and a check then answers `credential_guest_outdated` with nothing sent. Status facts name their version.

- [x] 2.3 GREEN: implement versions, the import, default mounts through the keeper, the commands, the Claude check through the egress proxy, and the Claude list from the models endpoint.

- [x] 2.4 Refactor shared framing between old and new commands without giving the status socket a mutating action, and share the models-endpoint request shape between the host key reader and the guest Bearer reads.

- [x] 2.5 Run the checks above, and record results and limits in the PR description. Update #405's body: the `not_listed` path is now the fallback, and its live check still stands. #405 stays open (see the proposal's known issues).

## 3. API keys in the guest

- PR delivery: PR-B.

- Outcome:
  - Claude and OpenAI API keys can be checked and kept as versions, and reported and checked again by version, in the guest.
  - API-key turns on the shared-VM profile use the guest's key and never the worker environment.
  - API-key model lists are read in the guest.
  - Codex egress allows OpenAI's API host for API-key turns and checks.

- Scope and approach:
  - Guest credential processes and stores.
  - `intake-server/src/agents/environment.ts`: stop reading `host.env` keys on the shared-VM profile, and let the guest launcher inject them.
  - `model-catalog/readers.ts`: a guest route for `api_key` on VM profiles, including Codex's built-in catalogue marked by OpenAI's IDs in the guest. Catalogue requests name the authentication method and the version (design decisions 6 and 10).
  - The VM API-key route contract (design decision 6): `guestRoute` in `coordinator.ts`, `bench-lane/2` offers in `lane-offers.ts` for every lane, the API-key relays started by the managed launcher (`tooling/dev/vm.cjs`), a per-turn egress proxy and policy for plain API-key turns, the guest route check in `guest-turn.ts` taking the lane's route, `guest-main.ts` starting the loopback proxy for API-key turns and `environment.ts` passing it to the API-key child, the tool supervisor and terminal probes on the same route, and Check again for a key (a `recheck(version_id)` command that checks the key version in use, stored with that version), the relay passing the route to both launchers (`tool-turn.sh` and its plain-turn arguments) before the container starts, credential mounts into the provider's turn container only and never the tool peer, and `worker-turn.ts` accepting API-key manifests only on an API-key lane. Turn start records carry the key version.
  - `tooling/deployment/bridge/guest-egress.py` and the turn policy file, which gains the route, so only API-key turns, checks and API-key list reads reach `api.openai.com`.
  - Bridge scripts: the `claude-versions/key` and `codex-versions/key` kinds, mounted one version per turn by route (design decision 6), so only the plain guest or tool worker running the selected provider can read that key during a turn.
  - Design decisions 5 and 6.

- Prerequisites: Task 2 merged (PR-A).

- Acceptance:
  - shared-vm-execution: "API keys kept in the guest" and "Model lists read without a provider turn" (API key).
  - app-settings: "Models listed from each provider" (a VM API-key list is read, not built in).
  - provider-runtime: "Provider authentication route without fallback", including "Shared VM ignores the worker's key" and "Refused API key", and "Provider child environment allowlist" ("Shared VM token isolation").

- TDD approach:
  - Baseline: current environment, catalogue and egress tests pass.
  - RED: tests that a VM API-key attempt passes the guest's own route check and reaches its provider through the loopback proxy, on plain and tool profiles; that Check again for a key checks it in place and a late result for a replaced version never marks the new one; that a VM API-key turn gets the guest's key and not `host.env`'s; that only the provider-running plain guest or tool worker mounts the named key, that subscription turns, the other provider, paired supervisor and egress sidecar mount none, and that only the selected provider child gets the key in its environment; that a refused key holds nothing; that API-key lists are read in the guest, Codex's as the marked built-in catalogue; that egress refuses `api.openai.com` for a Codex subscription turn, even with public pages on, but allows it for an API-key turn, a check and a list read; that a VM API-key attempt reaches an API-key lane on plain and tool profiles and a mismatched manifest is refused; and that an API-key catalogue read from a version 1 guest reads as outdated. They fail today.

- Verification:
  - Intake tests for the environment, catalogue and credential files.
  - `pnpm test:deployment` for egress.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions: If the policy file can't carry the route without a wider change, stop and ask Mitch. Widening egress for every Codex turn would break the spec's egress clause. From task 2.1: the design names one durable `codex-api` home, but plain API-key turns use `sessions` and tool ones `tool-sessions` today; choose which is the API-key thread store (`codex-threads/api_key`), and keep `CODEX_HOME` at one fixed in-container path, since Codex's state database stores absolute rollout paths. Moved from task 2.2.11: test that a second API-key turn resumes its thread after a key rotation.

- [x] 3.0 Resolve deferred limit PM-6 in design.md "Risks and open decisions" before the isolation tests are written.

- [x] 3.1 Confirm the turn launcher, `catalogRoute`, the egress host sets and the tool worker mounts against the design.

- [x] 3.2 RED: add the failing tests in the TDD approach, with a fake provider HTTP server for checks and lists.

- [x] 3.3 GREEN: implement the key store, checks, injection, the catalogue route and egress.

- [x] 3.4 Use task 2's models-endpoint request helper for the guest key reads, with no second copy of the paging.

- [x] 3.5 Run the checks above, and record results and limits in the PR description. The body names #404 as addressed: the shared VM's API-key lists are read. #404 closes in PR-Z, when the reworded "Models listed from each provider" is synced.

## 4. Server contracts, hold records and check routes

- PR delivery: PR-C.

- Outcome:
  - The intake API can check and hold, release and list holds.
  - Status reports API key states and the key's last check.
  - Migrations add `agent_credential_owner`, `agent_credential_hold`, `agent_credential_in_use` and the credential version on VM attempts.
  - `AgentSettingsUpdate` accepts `credentials`.

- Scope and approach:
  - `contracts/src/agents.ts` and `client-agents.ts`.
  - `intake-server/src/agents/credential-commands.service.ts` and `credential-routes.ts` (hold commands through the existing receipt and lock rules).
  - `schema.ts` and a new migration.
  - `provider-status.service.ts`.
  - The hold record keeps no secret (state table "Hold record"). A record past its hour can no longer be chosen; clean-up (task 5) deletes its version.

- Prerequisites: Task 2 merged (PR-A).

- Acceptance:
  - shared-vm-execution: "Credential changes go through the paired worker" (check and replay scenarios).
  - app-settings: "Credential changes held until the page saves" (server side).

- TDD approach:
  - Baseline: current credential route tests.
  - RED: tests that a check through the API stores a hold record with no secret and answers a hold ID; that a replay answers the remembered hold; that a refused check stores nothing; that release marks the record `released` for clean-up; and that an guest without the version 2 command protocol answers `credential_guest_outdated` with nothing sent.

- Verification: `pnpm contracts:check`, intake unit tests, the PG test file for the new tables, `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions: None beyond the design.

- [x] 4.1 Confirm the current credential receipts, the route deadlines and #475's bounded receipt write against the design.

- [x] 4.2 RED: add the failing route and PG tests.

- [x] 4.3 GREEN: implement contracts, the migration, hold records and routes, with each route's deadline passed through its lock and receipt write.

- [x] 4.4 Refactor within the credential command module.

- [x] 4.5 Run the checks above, and record results and limits in the PR description. PR-C closes #475 (`Fixes #475`), because task 4 bounds all pool, lock and receipt writes on both the new and legacy credential command paths and removes its TODO.

## 5. Whole-page validation, the one-transaction save and clean-up

- PR delivery: PR-C.

- Outcome:
  - `PUT /api/v1/agent-settings` validates the page as it would be after the save, and refuses with every problem.
  - A request marked `page_save: 1` (with credentials only from PR-D2, design decision 10) makes no guest call: it writes the settings, receipt, in-use rows and hold states in one transaction under the scope lock and the VM credential lock, answers on commit, and runs its after-commit work in the background (design decision 4).
  - Unmarked requests keep today's checks until task 7 makes the marker required.
  - Dispatch names the version in use, or `default`, in the lane start line. The turn command records the mounted version outside the sealed manifest.
  - Clean-up deletes versions nothing uses, after saves and releases and on reads at most every ten minutes.
  - A confirmed save invalidates the provider-status cache and schedules list reads for the changed kinds.

- Scope and approach:
  - One `checkAgentSettingsPage` in contracts or the server, exported for the page. It reads credential presence per profile: the in-use rows and hold records in the save's transaction, the guest status of the default while there is no in-use row, and a key-present boolean from the worker environment on the host profile. Only a credential known to be missing blocks a save.
  - `intake-server/src/agents/settings.service.ts`: the VM credential lock, always taken after the scope lock; the in-use and hold writes; today's receipt replay unchanged.
  - The dispatch path (`coordinator.ts`, `session-worker-main.ts`) reads the in-use row at dispatch.
  - A clean-up module following decision 4's steps, with the state table rows for credential version, hold record and in use.

- Prerequisites: Task 4.

- Acceptance: app-settings scenarios for:
  - "Save refuses an invalid agent settings page" (server refusal, no provider, removal without replacement, host profile key);
  - "Agent settings saves report their outcome" (saved while the agent VM is offline, outcome unknown, outcome no longer provable, changed in another tab);
  - "Credential changes held until the page saves" (expired hold);
  - shared-vm-execution "Committing held credentials" (commit, commit repeated, two scopes change one credential, a lost check answer).

- TDD approach:
  - Baseline: the current settings tests pass.
  - RED: unit tests of each validation rule, and tests of each failure row in the design's failure table with a scripted guest that cites the `credential-command.ts` behaviour it models.
  - A seeded randomized sequence test over saves, checks and clean-up, with the events in the design's event-order row, injected between the clean-up's list, mark and delete and between a turn's dispatch and its mount. It checks the row's invariants after every step and prints the seed and sequence on failure.

- Verification:
  - Intake unit tests, including the sequence test and a seed search of at least 2,000 seeds run locally.
  - The PG test files for the save and clean-up transactions.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.
  - Full PG and process tiers in CI after review is clean.

- Risks and decisions: Behaviour around existing rows that break the new rules: they load and are refused only on save.

- [x] 5.0 Resolve deferred limits PM-3 and PM-8 (PR-C's parts), PM-7 (PR-C's part) and PM-9 in design.md "Risks and open decisions".

- [x] 5.1 Confirm `saveAgentSettings`, `writeSettings`, the lock, receipts and pruning, and where dispatch builds the manifest, against design decision 4.

- [x] 5.2 RED: add the failing validation, failure-table and sequence tests.
  - [x] 5.2.1 Each validation rule, including a held removal counted as gone, a hold of the wrong provider refused, and an expired, released or `deleting` hold refused.
  - [x] 5.2.2 Each failure-table row. A save makes no guest call: it succeeds with the agent VM offline, and a chosen version the guest has since lost is saved, then read as missing at its first turn and status read.
  - [x] 5.2.3 The seeded sequence test and its generator.
  - [x] 5.2.4 PG tests: a committed save's retry answered from its receipt with the VM offline and with its version since deleted; prune, replay, watermark and revision in today's order; settings, receipt, in-use rows and hold states written together; two scopes changing one kind serialising, each validating against the row it reads; a lost `COMMIT` answer replayed from the receipt.
  - [x] 5.2.5 An unmarked request keeps today's checks, and a marked one gets the page rules. In PR-C a marked request with `credentials` is refused and no in-use row is written; PR-D2's tests turn credential changes on.
  - [x] 5.2.10 Clean-up settles a `deleting` record whose delete answer was lost and whose version the guest no longer lists, and an expired hold whose version a reset removed: both end `deleted`. A version retired less than ten minutes ago is never chosen, whether or not the guest lists it. Its guest `list` holds no lock, so a save never waits on it.
  - [x] 5.2.11 `POST /api/v1/agents/providers/{provider}/check` with method and version: 409 `credential_changed` when a save from another tab changed the version; otherwise `recheck` for that version, a Codex account check under today's interval rules, and a list read for that method and version. Keep the status GET’s `refresh` and the provider-only refresh request until PR-D2 switches the client and removes them together (PM-7).
  - [x] 5.2.9 The session worker runs clean-up on start, when the guest's command connection returns and every ten minutes, so a removal made offline is cleaned up without a page read.
  - [x] 5.2.6 An expired `held` record doesn't count toward the four-hold limit, a check succeeds after expiry, and clean-up deletes the expired version but keeps its record as `deleted`, so a save naming it is still refused as not saved in time; expiry racing a save's adoption is serialised by the VM credential lock. A removal-only save succeeds with the VM offline. Clean-up never chooses an in-use, unexpired `held` or `adopted` version, or one retired less than ten minutes ago; deletes an owned unknown version (lost check reply) only past an hour; keeps a refused or lost delete `deleting` and sends it again. With two isolated databases sharing one simulated guest: an old version active in B survives A's clean-up; A's lost check becomes reclaimable by A only after an hour; unknown, imported and shared default versions stay protected even after A moves off the default; guest `delete` refuses `is_default` and `not_owned`; Codex pending login, completion, crash recovery and repeat polls preserve `owner_id`.
  - [x] 5.2.7 The observed default is recorded from each guest `list`, status and legacy command answer, including `none`; VM list rows are keyed by version; the worker reads every version in use, and the observed default for kinds with no in-use row, always by concrete ID, worked out from the in-use rows rather than its configured scope, and never a held version; a read that fails before naming a version changes no row; a late list, `not_listed` or failure changes only its own version's row; a scope shows each projection state as design decision 6 lists, including `not_listed` showing the built-in list and a failed new read showing the earlier list, kept after its version is deleted. Dispatch names the version in use, or `default` with no row; an attempt queued before a save and dispatched after it keeps its sealed provider, method and model and uses the new version; settles `none` as waiting for login without a lane, and an attempt whose version was deleted before mount retries with the row read again.
  - [x] 5.2.8 A host-profile save with a working worker-environment key saves an unrelated edit, and one with no key is refused as today.

- [x] 5.3 GREEN: implement validation, the marker gate, the transaction, dispatch by version and clean-up.

- [x] 5.4 Refactor the save into named stages (replay and revision, validate, write, after-commit), keeping their order visible.

- [x] 5.5 Run the checks above, including the seed search, and record results and limits in the PR description.

## 6. Readiness read

- PR delivery: PR-C.

- Outcome: `GET /api/v1/agents/readiness` answers ready, `no_provider_can_run` or `default_cannot_run`, with reasons, from known facts only.

- Scope and approach:
  - `intake-server/src/agents/routes.ts`, a readiness module with its own projection keyed by route and version (design decision 9), the in-use rows, the provider status, and contracts. `sign-in-failures.service.ts` keeps serving the card's historical line, unchanged.
  - Design decision 9.

- Prerequisites: Task 5 (shared rules).

- Acceptance: app-settings "Agent readiness strip on every page" (server side), including "Status unreadable".

- TDD approach: RED unit tests for each reason, for an unknown status not counting, for a saved replacement clearing a refusal as the save commits, for a late outcome or status fact about another version not counting, for a subscription refusal not blamed on an older key, for an API-key refusal counting, for attempts without a version never counting, and for validation and readiness naming the same version. GREEN implements the projection and the read.

- Verification: intake unit tests, `pnpm contracts:check`, typecheck and `pnpm lint:readability`.

- Risks and decisions: None.

- [x] 6.1 Confirm the provider status cache, the sign-in failure read, and where task 2 and 3's turn identities are stored.

- [x] 6.2 RED: add the failing readiness tests.

- [x] 6.3 GREEN: implement the read and route.

- [x] 6.4 Run the checks above, and record results in the PR description.

## 7. One page form and the Save bar

- PR delivery: PR-D1. The server making `page_save` required moves to PR-D2 with task 9.

- Outcome: Settings › Agents edits one draft and saves it with one Save, with:

  - the Save bar and its count;
  - changed-field marks;
  - Discard;
  - refusal marks with Show first problem;
  - conflict rebase with both-changed marks;
  - Couldn't save, Couldn't confirm, and the expired hold's Save the rest, offered only when the page stays valid without the hold;
  - the leave prompt.

  Pause all stays immediate.

- Scope and approach:
  - `frontend/src/components/settings/AgentsSection.tsx` and the `agents/` subsection components.
  - A new page form hook replaces `useSubsectionForm.ts`, `save-queue.ts`, the autosave half of `useSettingsSave.ts`, `AgentAutosaveStatus.tsx` and the per-subsection `SaveBar.tsx`.
  - The navigation guard through `useReportDirty`.
  - Requests carry `page_save: 1`. The server makes the marker required in PR-D2, with task 9.
  - Try again after a confirmed outcome sends a new save ID; only "Couldn't confirm" resends the same one. While a save is unconfirmed, its payload and ID stay frozen, later edits are kept apart, and Save is disabled until it is settled; a confirmed replay reads the settings, and a failed read shows saved with Reload. Tests cover an edit made after a lost answer.
  - Before confirming a save, the page cancels its catalogue queries for the changed sign-ins and marks them stale locally.
  - Design decisions 1, 8 and 10, and the frontend guidelines on Effects and form editing.

- Prerequisites: Tasks 4 and 5 merged (PR-C).

- Acceptance: app-settings scenarios for:
  - "Agent settings save with one page Save";
  - "Save refuses an invalid agent settings page" (the page side);
  - "Agent settings saves report their outcome";
  - "Leaving Settings › Agents with unsaved changes";
  - the modified "Agent settings section" and "Model list states" (lists marked by the save).

- TDD approach:
  - Baseline: the current Agents tests pass (`AgentsAutosave.test.tsx`, `AgentsSignInOrder.test.tsx`, `AgentsModels.test.tsx`).
  - RED: page-level tests by role and label for each acceptance scenario. They fail against autosave.
  - GREEN implements the form. The autosave tests are replaced, and the reason is noted in the PR.

- Verification: `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend` and `pnpm build`.

- Risks and decisions: Dirty reporting must come from input events, not an Effect watching `isDirty`.

- [x] 7.0 Resolve deferred limit PM-4 in design.md "Risks and open decisions" (the page's part; the dialogs' release is 8.0).

- [x] 7.1 Confirm the current subsection forms, the guard and the tests against the design.

- [x] 7.2 RED: add the failing page-level tests.

- [x] 7.3 GREEN: implement the page form, bar, refusal marks, rebase, outcome states and leave prompt, and remove the queue and autosave status.

- [x] 7.4 Refactor the subsection components to read and write the page form through named fields.

- [x] 7.5 Run the checks above, and record results and limits in the PR description.

## 8. Provider cards and credential dialogs

- PR delivery: PR-D2b, except "Off providers stay chosen until the operator changes them", delivered in PR-D1. PR-D2 is delivered as three pull requests: PR-D2a makes `page_save` required (9.0); PR-D2b is this task, and turns credential changes on in a page save with their first caller; PR-D2c is the rest of task 9.
  - PR-D2b is delivered in two parts. **PR-D2b1** is the card: its four rows, help buttons, the status words for each sign-in method, and Check again shown only on a failed check (8.1, and the card parts of 8.2 and 8.3). Its credential button still opens today's subscription dialogs, the API key method has no dialog yet, and Check again is still the fresh status read. **PR-D2b2** is the rest but one item: the dialogs on holds, the API key dialogs, Sign out, the pending-change text, credential changes turned on in a page save, the browser's last calls to today's commands removed, and 8.0a. Check again by method and version (8.6) moves to **PR-D2c**, which removes the two legacy request shapes it replaces together with the routes that serve them.

- Outcome:
  - The cards follow S2/S3:
    - four fixed rows and a fixed-height header;
    - help buttons in place of help text;
    - a Sign out action for ChatGPT;
    - after a pending removal or sign-out, the card offers Add or Sign in again.
  - The dialogs follow S1's instructions, check through the VM and add a hold to the draft with "Use this …".
  - Claude and OpenAI API key dialogs exist. On the host profile they explain the environment variables.
  - The default provider control and the step picker grey out off providers without changing values, and the page warns prominently.

- Scope and approach:
  - `frontend/src/components/settings/agents/ProviderCard.tsx`, `ProvidersAndSteps.tsx`, `StepModels.tsx`, `provider-form.ts` and `SignInHelp.tsx` (removed).
  - In `frontend/src/components/agents/`: `ClaudeTokenDialog.tsx`, `ChatGPTSignInDialog.tsx`, `useChatGPTSignIn.ts`, `usePersonalClaudeCredential.ts`, and new API key dialogs.
  - Provider status words for API keys (`provider-status.service.ts`).
  - Shared help and popover components.

- Prerequisites: Task 7 (PR-D1) and task 9.0 (PR-D2a).

- Acceptance: app-settings scenarios for:
  - "Credential changes held until the page saves";
  - "Subscription sign-in in a dialog";
  - "Closing a sign-in dialog drops its work";
  - "Off providers stay chosen until the operator changes them";
  - "Provider cards keep a fixed height";
  - "Provider sign-in status is read automatically".

- TDD approach: RED tests for each acceptance scenario, by role and label. For the card height, assert the four-row structure in every state; the visual check is in the demo recording. GREEN implements them.

- Verification: frontend checks as in task 7, and a demo recording of the page made with `demo-record` and attached to PR-D2.

- Risks and decisions: Fixes #402 (host steps on VM profiles), #496 (polls no longer promote a login) and #502 (Use is offered only for the checked text).

- [x] 8.0 Resolve deferred limit PM-4 (the dialogs' release) in design.md "Risks and open decisions", in PR-D2b2. PM-7's client switch is 8.6.

- [x] 8.0a Derive the Save bar's "wasn't saved in time" state and its Save the rest from the credentials the draft holds now, so replacing a hold that ran out returns the bar to Save (found in PR-D1's review, where no dialog could add a hold yet). Add holds to the `frontend/agents-page` sequence test.

- [x] 8.1 Confirm the card, dialogs and status words against the S1–S3 boards.

- [x] 8.2 RED: add the failing card and dialog tests, including a newer token typed during a check, sign out then sign in as another account, closing after a check releasing the hold, and the default provider greyed but kept.

- [x] 8.3 GREEN: implement the cards, help buttons, dialogs and API key dialogs.

- [x] 8.4 Refactor shared dialog steps and help content.

- [x] 8.5 Run the checks above, record the demo and attach it to PR-D2.

- [x] 8.6 (PR-D2c2) Check again sends the version-bound check with the method and version the card shows, and re-reads on `credential_changed`, under the rules PM-7 lists. RED tests first. `useProviderStatus.signInChanged`, which has no caller after PR-D2b2, goes with its `state` and `late` options; `credentialsSaved` is the one way a change is marked. The status GET loses `refresh` in the same PR, with the flag's path through the API, the worker channel, the coordinator and the guest's status request: the first status read after a save or a check route shares no read in flight instead (design.md "Check again"). Check again asks for no list read of its own; the provider-only list refresh stays, as Read again and Try again use it (decision 14). A refused or failed check says nothing on the card ([#1023](https://github.com/MitchReyno/InvenTree-Importer/issues/1023)).

- [x] 8.7 (PR-D2c3) The catalogue refresh request loses `authentication` and `invalidate`, which nothing sends since PR-D2b2: the contract fields and `refreshModelCatalog`'s use of them. Delivered with one departure: the tests that reached an invalidation through the request do not move to a save, because a save marks lists by version and never sets the scope row's mark. They set it through the stored function instead (`tests/support/catalog-mark.ts`), and the test of a dialog naming a method other than the saved one is removed with that field. The worker's handling of a marked scope list stays, unreached by any route (`design.md`, "Risks and open decisions").

## 9. Remove the immediate credential routes and update docs

- PR delivery: PR-D2c1, on its own, before task 8.6 (PR-D2c2). PR-D2a delivers 9.0 first.

- Outcome:
  - The intake's credential `save`, `remove` and `disconnect` routes are gone, along with the dialogs' own catalogue marking (`afterSignInChange`). A Codex status poll completes into a hold, never into place.
  - The guest's old `save`, `remove`, `start`, `cancel`, `disconnect` and status promotion go in the same commit as the intake routes that call them, so the intake and guest from one commit always agree (design decision 10). The browser's calls to those routes went earlier, in PR-D2b. The hold-flow commands stay.
  - Docs say API keys on VM profiles live in the agent VM.
  - \#402, #496 and #502 are closed by PR-D2 (#475 is closed earlier by PR-C). #495 stays open: the hold commands have the same limit. Its text and #519's are updated.

- Scope and approach:
  - `credential-routes.ts`, `credential-commands.service.ts`, the intake contracts, `AgentsSection.tsx`'s sign-in change marking, and the guest's old command handlers.
  - `docs/development.md`, `intake-server/src/agents/ARCHITECTURE.md`, `frontend/ARCHITECTURE.md` and `intake-server/ARCHITECTURE.md`.
  - Remove each fixed issue's TODOs.

- Prerequisites: Task 8 (PR-D2b, merged first).

- Acceptance: shared-vm-execution "Credential changes go through the paired worker". No caller of the removed routes remains.

- TDD approach: RED tests asserting the removed routes answer 404, the guest refuses the old actions, no dialog marks a list itself, and the Codex dialog's close-and-reopen regression (one `cancel_sign_in_hold`, then the new dialog's start, as task 18 leaves it) passes without them. GREEN removes them. Docs get a link and consistency check.

- Verification: intake tests, `pnpm contracts:check`, frontend checks, `rg` for the removed route names and actions, and a docs link check.

- Risks and decisions: None.

- [x] 9.0 (PR-D2a) Make `page_save` required in `AgentSettingsUpdate`, so every save checks the exact revision and the whole page. `credential_changes_disabled` stays until PR-D2b. Update the intake tests that saved an unmarked or invalid page.

- [x] 9.1 List every caller of the routes and actions being removed.

- [x] 9.2 RED: add the removal tests.

- [x] 9.3 GREEN: remove the routes, commands and callers, and update docs.

- [x] 9.4 Remove the TODOs for the fixed issues, and update #519's description.

- [x] 9.5 Run the checks above, and record results in the PR description.

## 10. App-wide readiness strip

- PR delivery: PR-E.

- Outcome: Every page shows the strip under the masthead when no provider can run, or when the default provider can't run. It links to Settings › Agents › Providers and clears with its reason.

- Scope and approach:
  - `frontend/src/App.tsx` alert block, a strip component under `components/`, and a readiness query read every 60 seconds and after a confirmed agent settings save.
  - Design decision 9.

- Prerequisites: Task 6 merged (PR-C).

- Acceptance: app-settings "Agent readiness strip on every page".

- TDD approach: RED frontend tests for both lines on two routes, for no strip on an unknown status, and for the strip clearing after a save. GREEN implements the strip.

- Verification: frontend checks, and a demo recording attached to PR-E.

- Risks and decisions: None.

- [x] 10.1 Confirm the shell's alert block and query client policies.

- [x] 10.2 RED: add the failing strip tests.

- [x] 10.3 GREEN: implement the strip and its read.

- [x] 10.4 Run the checks above, record the demo and attach it to PR-E.

## 11. Real-VM qualification

- PR delivery: PR-E.

- Outcome: Evidence from `bench-agent-m1-local` that:
  - each credential route checks, holds, saves and runs a turn;
  - a refused key is refused;
  - a running Codex turn survives a sign-in swap;
  - an expired hold is refused;
  - a replaced credential's version is deleted after the clean-up delay, and not while a turn still uses it.

- Scope and approach:
  - Rebuild the guest image and refresh the VM with `vm:setup`, keeping the VM's sign-ins and services.
  - Use real tokens and keys entered through the UI.
  - Shorten the hold expiry only through a documented test setting, and say so on the PR.

- Prerequisites: Tasks 3, 9 and 10 merged into the branch under test.

- Acceptance: the live halves of the shared-vm-execution delta and "Agent settings saves report their outcome".

- TDD approach: Manual qualification. It can't be test-first because it proves live provider and guest behaviour that mocks can't.

- Verification: a trimmed smoke record attached to PR-E, with each step's result.

- Risks and decisions: It uses real provider accounts; nothing costs model tokens except the one turn per route.

- [x] 11.1 Refresh the VM image and confirm existing credentials were imported as the defaults and turns still run on them.

- [x] 11.2 Run each route's check, save and turn, and the refusal and expiry cases. Confirm the Claude card lists models read from Anthropic's models API for the setup token, and read the stored catalogue row.

- [x] 11.3 Swap the Codex sign-in during a running turn and confirm the turn finishes on its sign-in.

- [ ] 11.4 Replace a token while a turn uses the old one, and confirm clean-up refuses to delete it until the turn ends, then deletes it. Deferred at Mitch's request on 2026-12-23 to #1200.

- [x] 11.5 Attach the record to PR-E, and note any departure in `notes.md`.

## 13. The turn keeper

- PR delivery: PR-A0.

- Outcome:
  - One guest service, `bench-turn-keeper`, creates and removes every turn container for both launchers, journals each run before calling Docker, and keeps a removal record for every run (design decision 7).
  - Launchers keep their keeper connection open for the run; its close stops the run. A keeper restart with runs journaled restarts Docker and settles them.
  - The refresh helper closes and drains through the keeper; `vm:setup` and `pnpm dev` are serialised per VM; the refresh reopens admission when it finishes (design decision 10).
  - Turns mount exactly what they mount today. Credentials don't change in this task.

- Scope and approach:
  - A new guest service with its journal and root-only socket: a dependency-free Node program run by OpenRC on the VM's Alpine host (Node from `apk`), installed and updated by the refresh helper. It can't be a container, since it restarts Docker.
  - The relay launches every turn through the keeper's client, `bench-turn launch`, which asks the keeper to `start`, attaches to the container the keeper created with `docker start -ai`, and asks it to `stop`; the relay's overdue path runs `bench-turn stop`. `tool-turn.sh` is retired: the keeper builds both launches' containers, owns the tool turn's working directory and writes the tool worker's digest-checked reap receipt.
  - `tooling/dev/vm-setup.cjs` and `vm.cjs`: the per-VM host lock, the running-relay check, first install, close, drain and install, and the managed launcher's `open`.
  - The coordinator's interruption path asks for a run's removal record through a `go probe` lane once task 14 adds it; until then, it reads the reap receipt as today.

- Prerequisites: None. Base `main`.

- Acceptance: shared-vm-execution "Committing held credentials" ("A launcher dies while its turn starts", "Delete while a turn uses the version") as far as the keeper's side, and the main spec's "Fenced execution lifecycle" kept.

- TDD approach: bridge tests of the keeper with a fake Docker; tooling tests of the refresh helper with a fake `limactl`; RED first, then GREEN.

- Verification: the bridge and tooling test suites, `pnpm lint:readability`, typecheck, and a real-VM refresh of `bench-agent-m1-local` from the current release.

- Risks and decisions: a keeper restart with runs journaled ends every turn on the VM. That path is only for a keeper crash. A create that ends without Docker's answer is handled the same way. Docker restarts at once and ends every turn, and starts are refused until the restart is done. Waiting for the other turns first deadlocked in review, and a stalled Docker breaks them anyway.

- [x] 13.1 Confirm the relay's plain launch and overdue path, `tool-turn.sh`'s cleanup and reap receipt, and both refresh entry points against design decisions 7 and 10.

- [x] 13.2 RED: add failing tests:
  - [x] 13.2.1 First install: from the current release's image, `vm:setup` refuses while any relay for the VM runs on the host, of either release; with none running, both refresh entry points restart Docker so a create that outlived its launcher settles, remove every turn container in any state and install the keeper closed before any new turn starts.
  - [x] 13.2.2 A launcher whose keeper connection closes without `stop` has its run stopped; a tool worker removed by the keeper, including after its launcher died, gets the digest-checked reap receipt; a keeper restart with a run in any phase restarts Docker, writes receipts and keeps retirements, and every removed run, plain or tool, gets a `runs/<run_id>.removed` record kept for seven days. Settling an interrupted attempt from that record is task 14.2.3.
  - [x] 13.2.3 With a fake Docker: a launcher killed between `start` and Docker's answer leaves the run journaled, so delete and the drain wait for it; an overdue `stop` after its launcher died still removes every container of the run; a keeper restarted with a create in flight restarts Docker and clears its journal before answering.
  - [x] 13.2.4 `vm:setup` and `pnpm dev` take one host lock per VM, so two refreshes, or a refresh and a relay start, never overlap; `vm:setup` reopens the keeper with `open` and the loaded image's digest as its last step, and `pnpm dev`'s refresh reopens it only after `confirmChildren`; a wrong digest can't open it. Both refresh paths close admission and drain through the keeper, which answers drained only with an empty journal, before installing; a `start` in flight when `close` arrives is either journaled first and drained, or refused; a start for an outstanding lane offer during the refresh is refused; no turn from the older launcher runs after it.

- [x] 13.3 GREEN: implement the keeper, the launchers through it, and the refresh helper.

- [x] 13.4 Refresh `bench-agent-m1-local` from the current release with both entry points, and record the result on the PR.

## 14. Lanes started for one credential version

- PR delivery: PR-A2.

- Outcome:
  - A lane is started for one waiting attempt with `go <version_id>`, `go default` or `go probe`. Its greeting names the offer, the mounted version and the keeper's `run_id`, and only that attempt can claim it (design decision 6).
  - The turn command carries the route, version and `run_id`, recorded before it is sent. The guest refuses a command whose version doesn't match its mount. Probes resend the recorded command unchanged and read the keeper's removal record.
  - The worker sends `go default` until task 5 names the version in use.

- Scope and approach: `lane-offers.ts`, `coordinator.ts`, `relay.mjs`'s start-line reader, `guest-turn.ts`, `worker-turn.ts`, and the turn command's protocol.

- Prerequisites: tasks 2 and 13 merged.

- Acceptance: shared-vm-execution "Committing held credentials" ("A running Codex turn during a swap") and the main spec's "Fenced execution lifecycle".

- TDD approach: coordinator, lane-offer and relay tests; RED first, then GREEN.

- Verification: intake unit and process tests for the coordinator, `pnpm lint:readability`, typecheck.

- Risks and decisions: none beyond design decision 6.

- [x] 14.1 Confirm the lane offer, greeting, claim and probe paths against design decision 6.

- [x] 14.2 RED: add failing tests:
  - [x] 14.2.1 A Claude or Codex subscription turn's start record carries its route and the version it mounted. Two waiting attempts of one route across a credential save each claim a peer of their own version, including when the second guest greets first. A reap after a sign-out starts with `go probe` and succeeds.
  - [x] 14.2.2 The start line carries `<version_id>`, `default` or `probe`; `default` resolves once, when the keeper journals the run; a greeting binds to its offer, and only that attempt claims it; a start line split across reads is read whole.
  - [x] 14.2.3 Record the command with its route, version and `run_id` before sending it. The guest refuses a different mount. After rotation the probe resends the command byte for byte. A live coordinator retries a dropped probe within the same 45-second budget and settles an exact terminal journal as recorded. Cover a loss before greeting with time for another start after the 30-second cleanup hold and with the budget exhausted during that hold. With only a removal record for that run, interrupt the attempt and release its slot without replay or success. Cover plain and tool launches, including a guest that never read the command. Worker restart keeps the session interruption rule.
  - [x] 14.2.4 The fresh-boot sweep of exited turn containers (`reclaimSuperseded` with `leftoverTurns` in `tooling/dev/vm-setup.cjs`) removes them through the keeper, keeping its fresh-boot, exited-only and by-ID checks. Deferred from PR-A0 review round 3; known issue #568.
  - [x] 14.2.5 Every managed start, including `pnpm dev`'s no-refresh path, coordinates with the guest install lock before it starts relays or opens admission, and an installer abandoned by a force-quit host can't change the keeper after another refresh takes over. Test with two checkouts, a paused guest installer, delayed claims, a keeper handler still reading configuration after its client dies, stale open, close and drain requests, and a force-quit host. Require earlier installers without claims to finish before upgrading. Deferred from PR-A0 review round 7; known issue #569; see design "Refreshes across two checkouts".
  - [x] 14.2.6 The guest's greeting reports the version its turn mounted (moved from task 2 by PR-A review round 1; the keeper already journals it).

- [x] 14.3 GREEN: implement selectors, greetings, the command's credential field and probe lanes.

## 15. The live socket says when the agent settings change

- PR delivery: PR-D2b3.

- Outcome: A page on Settings › Agents learns within about a second that the settings were saved elsewhere (design decision 11). The frame is a hint to read; it carries only the revision.

- Prerequisites: Task 7 (the page reads the settings through one retained read).

- TDD approach:
  - Contract: `LiveFrame` accepts the `agent_settings` frame with a revision, and refuses it with any other field or without one.
  - Server, PG tier (`live.integration.test.ts`): a committed save sends one frame to each socket; a pass with the revision unchanged sends none; an uncommitted save's revision is not announced until it commits; a save before the first pass sends none.
  - Frontend (`LiveUpdates.test.tsx`): the frame refreshes the retained reads as a `changed` frame does and marks a hint for commands; a frame with an unknown field closes the socket as an invalid frame and asks for a reload.

- Verification: `pnpm contracts:check`, `pnpm test:intake`, `pnpm db:intake test:files src/live/live.integration.test.ts`, the frontend checks, and `openspec validate bi-040-save-agent-settings-together --strict`.

- [x] 15.1 Confirm against the code: where a pass reads the heads, how the agent settings revision is scoped and read, and what `LiveUpdates` does on `ready` and on a frame it does not know.

- [x] 15.2 RED: add the failing contract, server and frontend tests.

- [x] 15.3 GREEN: implement the contract, the pass's revision read and frame, and the browser's refresh.

- [x] 15.4 Update `intake-server/ARCHITECTURE.md` and `frontend/ARCHITECTURE.md`, run the checks above, and record results in the PR description.

## 16. A new ChatGPT sign-in replaces a pending one

- PR delivery: PR-D2b4.

- Outcome: No pending device login of this database's own held sign-in flow can block its next sign-in (design decision 13). A live pending login another database started still refuses the start and is unchanged; an expired one is cleaned up by the start, which starts nothing.

- Prerequisites: Task 2.

- TDD approach, guest tests beside `shared-vm/credentials/codex-login.ts`:
  - `start_sign_in_hold` with this owner's hold login pending cancels it at the provider, removes its staging home and answers a new device code; a poll or cancel for the old login then answers expired and leaves the new one pending;
  - a poll for a login that already completed into a version answers that version again while a new login is pending;
  - the same with the old login already approved but not yet polled: it is abandoned, and no version is made from it;
  - a live pending login of another owner still refuses the start and is unchanged (the case for a login of the immediate dialog went with that dialog's commands in task 9);
  - a provider cancel that fails still abandons the old login and its staging home and starts the new one;
  - the server's start route: a second start under a new key reaches the guest while it remembers an earlier start (confirmed in 16.1, with a route test if anything refuses it).

- Verification: the guest and credential route unit tests, `pnpm test:intake`, the credential integration files that cover a Codex hold start, `pnpm lint:readability`.

- [x] 16.1 Confirm `CodexAccount.perform` and `performPending`, the expiry timer, and whether the server's start route or receipts refuse a second start.

- [x] 16.2 RED: add the failing tests.

- [x] 16.3 GREEN: implement the replacement, with the timer and staging home of the old login cleared.

- [x] 16.4 Update the state table's "Pending device login" row if the code differs, `intake-server/src/agents/ARCHITECTURE.md`, run the checks above, and record results in the PR description.

## 17. Settings changed elsewhere ask for a reload

- PR delivery: PR-D2b2 (#975), after `main` with PR-D2b3 is merged into it.

- Outcome: Design decision 8. The conflict merge delivered in task 7, the "changed in both places" marks, and the draft's per-credential baselines (`seen`, `unread`, the page's sent versions) are removed.

- Prerequisites: Tasks 8 and 15.

- TDD approach, by role and label:
  - nothing unsaved and a newer settings read: the page shows it, with no message;
  - unsaved changes and a newer read: the message, Save disabled with the reason, values kept; Reload releases each held credential once and opens the form on the newer settings;
  - a save refused as a conflict reaches the same state;
  - a lost answer settled as saved by Try again, with the read at the receipt's revision, shows no message, and one settled as not applied with a newer revision shows it;
  - a lost answer settled as saved at revision 11 while the read shows 12: with an edit made while the save was unsettled, the edit is kept, Save is disabled and the message shows; with none, the page shows revision 12 with no message;
  - the page's own confirmed save followed by its own notice shows no message;
  - leaving and returning while the message shows opens the form on the newer settings;
  - while this page's own save is unsettled, a newer read shows no message and the unsettled state stays; the message is worked out only after Try again settles it.

- Verification: the frontend checks, `useAgentsPage` and `AgentsSection` tests, and the page's sequence tests at `ci` and `deep`.

- [x] 17.1 Search for every reader of the merge, the both-places mark and the credential baselines, and record the search and each match in `notes.md`.

- [x] 17.2 RED: add the failing tests, and remove the tests of the merge.

- [x] 17.3 GREEN: implement `changedElsewhere`, the message, Reload, and remove the merge, the marks and the baselines with their state-table rows.

- [x] 17.4 Update `frontend/ARCHITECTURE.md`, run the checks above, and record results in the PR description.

## 18. One view of each credential

- PR delivery: PR-D2b2 (#975), after `main` with PR-D2b4 is merged into it.

- Outcome: Design decision 12, and the browser's side of decision 13: the dialog sends one cancel when it closes, for a login it knows is pending, and keeps nothing afterwards; a hold that a late answer hands the browser is released once.

- Prerequisites: Tasks 16 and 17.

- TDD approach:
  - unit tests of `credentialView` over its inputs, one table per answer;
  - the seeded sequence test of decision 12, with its four rules, a hand-written regression for each of rounds 5, 8, 10 and 13's findings, and the seed and sequence printed on failure;
  - dialog tests: closing sends one cancel and no poll; a lost start is offered again under a new key; reopening starts at once, with no request for the old login; a hold the dialog already has when it closes is released; a poll in flight at the close that answers with a hold has that hold released once, when its answer arrives, with and without the dialog opened again first, and the reopened dialog and the draft show nothing of it; the same poll's answer never arriving sends nothing; a start answered after the close sends nothing;
  - the ChatGPT dialog's sequence test, with its rule now "after its dialog closes, a login gets at most one cancel, and one release for each hold an answer hands the browser; nothing else, and nothing is retried".

- Verification: the frontend checks, the three sequence tests at `ci` and `deep` with a seed search, each rule mutated once, and the demo re-recorded and attached to PR-D2b2.

- [x] 18.1 Search for every place that reads whether a credential is in place, pending or being read, and record the search and each match in `notes.md`.

- [x] 18.2 RED: add the failing unit and sequence tests.

- [x] 18.3 GREEN: implement `credentialView`, move every reader onto it, and remove the dialog's clean-up after closing (`unansweredStart`, `unended`, `startsQueued`, the cancel retries and the final poll).

- [x] 18.4 Update `frontend/ARCHITECTURE.md`, run the checks above, record the demo and results in the PR description.

- [x] 18.5 Card styling against the Screens board (canvas v353, asked for by Mitch on 2026-12-17), by role and computed style where a test can see it, and in the demo: a light border between a card's top strip and its body; the top strip darker and the provider name muted while the switch is off; field labels in the design system's grey uppercase label style above their controls; Default provider as a plain row under the cards, not a card of its own, with no separator line above it; the help buttons' icon as the design's info icon.

- [x] 18.7 The Save bar spans the whole window width, pinned to the bottom, and its text and buttons sit on the Settings page's own margins: the text lines up with the sidebar's left edge and the buttons with the content's right edge (asked for by Mitch on 2026-12-17, canvas v354). Check at a wide and a phone width.

- [x] 18.6 The four credential dialogs show their instructions as the Screens boards "Claude Authentication Modals" and "Codex Authentication Modals" do (asked for by Mitch on 2026-12-17): the numbered steps and the note above the input or around the device code, with the boards' wording. Compare each dialog with its board in the demo, and keep the boards' check-then-save wording out: this change's dialogs check and then offer "Use this …".

- [x] 18.8 Review round 14's findings, fixed by rule (decisions 12 and 13): `undoable`, `confirmed` and `unread` in the view; a fresh status read after a revision saved elsewhere; sign-in starts sent one at a time. `notes.md` has the findings, the impact check and the pass.

- [x] 18.9 Review round 15, findings 1 and 4: Undo over an unsettled save restores the change that save carries; the start gate waits for the earlier start with no bound of its own.

- [x] 18.10 Review round 15, findings 2 and 3, by design (Mitch, 2026-12-17; decision 12):
  - [x] 18.10.1 Contract and server: `credentials.settings_revision` on the provider status, read with the credentials in use in one transaction, revision first. Unit or integration test that a save's credentials never appear under an older revision.
  - [x] 18.10.2 Browser: gate the status on the revision the page needs; unknown presence waits and is never treated as absent, on the card and in open dialogs; one fresh read per revision. Remove `ownCredentials`, `ownRevisions`, `confirmed` and `unread`.
  - [x] 18.10.3 Tests: the view table, the page sequence test (its status model stamps a revision and may answer late or fail), page tests for the open-time race and the failed read after returning; fixtures stamp what their settings server holds.
  - [x] 18.10.4 Docs, checks, PR body, then review round 16.
  - [x] 18.10.5 Review round 16: the freshness decision moves into `useProviderStatus` (pill, key status and presence all follow it); the revision needed is kept per scope across mounts and raised by save answers and revision refusals; a removal on record outranks the worker's answer in the pill.
  - [x] 18.10.6 Review round 17: a replay's answer reports its revision and starts the reads at once; Save's changed-elsewhere check reads the revision needed, and a refusal after leaving has the settings read again; a plain status read already out is waited for, not replaced.
  - [x] 18.10.7 Review round 18, option A: the cards show a credential's state only when the settings read and the status read are both at least as new as the revision needed; a plain status read counts for a revision only when its own answer is adopted.
  - [x] 18.10.8 Review round 19: a change carried by a save that got no answer is shown as "save not confirmed" (`unconfirmed` in the credential view); the two-tab case where a status runs ahead of the settings is known issue #1008.

## 19. Read the model list again by hand

- PR delivery: its own pull request, PR-D2b5, after PR-D2b2.

- Outcome: Design decision 14 (board S9, "Read the model list again"). An operator can start a model list read for a provider at any time, and retry one that failed, without opening a list first.

- Prerequisites: Task 18.

- TDD approach, by role and label:
  - the model row's info popover names the list's source and time and offers Read again; after a failed read its button is amber and it offers Try again;
  - the built-in list's note in an open list offers Try again, and a current list has a footer with its time and Read again;
  - while a read runs the action is disabled and says Reading…, on the card and in an open list; a second press starts no second read;
  - a read never changes a saved or drafted model, never adds to the Save bar, and works with unsaved changes;
  - the card keeps its four rows in every one of these states.

- Verification: the frontend checks, the model picker and provider card tests, and a demo recording attached to the PR.

- [x] 19.1 Confirm what today's Try again calls, whether that read can be started with no failed read, and how a read in progress is known to the card and every open list. If the server needs a change, plan it here before building.

- [x] 19.2 Add the tests. They were written with the code, not before it; each rule was then proved by a mutant its test catches (`notes.md`).

- [x] 19.3 GREEN: implement the action in the popover, the list note and the list footer.

- [x] 19.4 Update `frontend/ARCHITECTURE.md`, run the checks above, record the demo and results in the PR description.

- [x] 19.5 From review round 1: the catalogue answer says whether a read is requested or running (`read_underway`), apart from the list's state, so a list from an earlier sign-in offers no second read while its own runs. It is a read level 3 field: a build that asks at a lower level gets the answer without it, and the page reads an answer without it by its state. Contract, server answer, fixtures and the action's rule change together; no stored field is added.

## 20. Show a checked credential's model list before Save

- PR delivery: its own pull request, after the plan update that adds this task.

- Outcome: Design decision 15 (Mitch, 2026-12-19). A checked Claude API key or subscription token shows its model list on the card before Save, and the save publishes that list as the new version's list until the regular read replaces it. Resolves #1013.

- Prerequisites: Task 19.

- TDD approach:
  - guest: a check answer carries the cut pages and the count; a list over the catalogue frame limit answers the count with no list; a request over `COMMAND_FRAME_LIMIT` is still refused; the protocol version moved up and an earlier guest reads as outdated;
  - server: the worker stores the normalised list before a reply that stays within the notification limit, through the real worker-to-API channel, and never changes it; a refused, unavailable, shape-only, Codex, ChatGPT or imported hold has none, and a list the normaliser refuses leaves the hold without one; the hold reply carries it; adoption writes the version's catalogue row with source `api` and the check time, leaves a row with a later list alone, and writes nothing for a hold without a list; a release, expiry or Discard writes no catalogue row;
  - sequence: the catalogue sequence test's generator gains check, adopt-with-list and the save's read landing, in any order with worker rounds, and checks that a version's row only ever moves to a later list;
  - frontend, by role and label: the held list in the popover and pickers with its note and time; chosen models kept and marked; no Read again on a held list; the after-Save note for a method with no list; Discard and expiry return the card to today's list; after Save, the page's first catalogue answer shows the published list as current with no VM read in between, and a replayed save does the same, and a same-method replacement with no list shows the earlier list marked, with no warnings.

- Verification: the guest and server checks, the catalogue sequence test at `TEST_PROFILE=deep`, the frontend checks, a demo recording, and a real VM check after `pnpm vm:setup` (asked first).

- [x] 20.1 Search for every reader of the check answer, the hold record and reply, `COMMAND_FRAME_LIMIT`, the command protocol version and `agent_vm_model_catalog` writers, and record the search and each match in `notes.md`. Check the Bench Intake Redesign artifact for a model row state that covers a list read at check time; if none does, use the card's existing popover pattern and record the departure.

- [x] 20.2 RED: add the failing guest, server, sequence and frontend tests above.

- [x] 20.3 GREEN: the guest answer and frame limit, the protocol version, the migration adding `agent_credential_check_list` with its grants (runner inserts, API reads) and clean-up, including a version a lost reply left without a hold record (regression), the worker writing it before its reply, the contract (the hold reply's `models`), the API role's column grants on `agent_vm_model_catalog` with a regression under the restricted role, the hold service and the save's publish.

- [x] 20.4 GREEN: the card, popover and pickers, and the after-Save note.

- [x] 20.5 Update `intake-server/src/agents/credentials.md` (the two `ARCHITECTURE.md` files needed no change; see the departure in `notes.md`), run the checks above, record the demo and results in the PR description, and remove the #1013 markers if any; the PR says `Fixes #1013`.

- [ ] 20.6 With Mitch's approval, run `pnpm vm:setup`, check a Claude key and a Claude token, confirm each card shows its list before Save and after it, check a Codex key and confirm its card says the list is read after the save, and record the result in `notes.md`. A Claude key's list before Save is confirmed; the rest is deferred at Mitch's request on 2026-12-23 to #1200.

## 12. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change's delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-040-save-agent-settings-together`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`. After this pull request has merged into `main`, the change's worktrees and local branches are removed, and only then is the change fully archived.

- [ ] 12.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.

- [ ] 12.2 If `bi-034-catch-version-skew-early` or `load-inventory-details-on-demand` is still active, check that their app-settings and shared-vm-execution deltas don't conflict with the synced requirements. Record any edit in their `notes.md`.

- [ ] 12.3 Run `pnpm openspec:overlap --change bi-040-save-agent-settings-together`, then sync the delta specs into the main specs.

- [ ] 12.4 Record the final open items in `notes.md`, archive the change and update the BI-040 link to the archived path. The PR body says `Fixes #404`, now that the reworded "Models listed from each provider" is in the main spec.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

PR-A to PR-E each get local review rounds, then independent exact-head review and selected green CI before merge. Merge only with authorization. Record the reviewed commit and the merge in the PR description after they happen. Do not check those outcomes in this file early.

BI-040 stays Planned until the implementation is accepted and merged. Repair active links to the archive in task 12.4.
