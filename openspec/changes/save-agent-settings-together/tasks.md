# Implementation and delivery tasks

## Plan context

- Change name: `save-agent-settings-together`.
- Linked item: [BI-040](../../../docs/PLANNED_FUNCTIONALITY.md#bi-040--save-agent-settings-together).
- Proposal, design and deltas: [proposal.md](proposal.md), [design.md](design.md), and the [app-settings](specs/app-settings/spec.md), [shared-vm-execution](specs/shared-vm-execution/spec.md) and [provider-runtime](specs/provider-runtime/spec.md) deltas.
- No new dependency.
  - BI-035's credential-command channel is extended with check, release, prepare, apply and abort commands (a two-phase commit, design decision 4).
  - `PUT /api/v1/agent-settings` is extended with credential changes.
  - React Hook Form becomes one form for the page.
- Every delivering branch and subject includes `save-agent-settings-together`.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its corresponding completed work. Stage the `tasks.md` update in the same commit as that work. Keep incomplete actions and parents with unfinished required subtasks unchecked. Review, publication, CI and merge actions remain pending until the actual event occurs. The final sync-and-archive PR checks lines whose actions were done but left unticked.

## Task map and dependencies

| Task | Type | Outcome | Prerequisites |
| --- | --- | --- | --- |
| 1 | Investigation | Recorded answers of Anthropic's models endpoint to a valid, revoked and malformed setup token, pinning the refusal and fallback classifier | None |
| 2 | Guest behaviour | Holds, checks, prepare, apply, abort, tombstones, resource locks, credential epochs and Codex generations in the guest; version 2 command, catalogue and status protocols; the old commands kept until task 9; turn credential identities; a draining `vm:setup`; Claude's subscription list read from the models endpoint | Task 1's recorded answers |
| 3 | Guest behaviour | API keys kept in the guest, checked, used only by their route, listed in the guest; the VM API-key route from coordinator to worker; egress for OpenAI | Task 2 (hold store and prepare) |
| 4 | Server behaviour | Contracts, hold records and the check, release and status routes; the intent, decision, hold and turn-identity migration | Task 2 (guest commands) |
| 5 | Server behaviour | Whole-page validation, gated by the page-save marker, and the two-phase save with recovery | Task 4 |
| 6 | Server behaviour | The readiness read | Task 5 (shared validation rules) |
| 7 | Frontend behaviour | One page form with the Save bar, refusal marks, conflict rebase, expiry and leave prompt | Tasks 4 and 5 |
| 8 | Frontend behaviour | Provider cards, credential dialogs that check and hold, API key dialogs, sign-out, and greyed off providers | Task 7 |
| 9 | Removal and docs | Old immediate credential routes, their guest commands and dialog-owned catalogue marking removed; docs and help text updated | Task 8 |
| 10 | Frontend behaviour | App-wide readiness strip | Task 6 |
| 11 | Qualification | Real-VM smoke of every credential route and the save failure paths | Tasks 3, 9 and 10 |
| 12 | Sync and archive | Specs synced and change archived | Every other PR merged |

Tasks 3 and 4 can run in parallel once task 2 is merged. Task 6 and task 7 can also run in parallel.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Guest can check, hold, prepare, apply, abort and release Claude tokens and ChatGPT sign-ins. Codex sign-ins swap by generation. Today's app keeps working through the old commands, fenced by the resource lock. The app and guest move together (design decision 10). Claude's subscription list is read from Anthropic's models endpoint, with the CLI read as fallback. The old immediate commands still work. | Tasks 1 and 2 | The guest contract can be reviewed and tested alone, and today's Settings keeps working on the new image. | None. Base `main`. | Branch `feat/save-agent-settings-together-guest-holds`. Subject `feat(save-agent-settings-together): hold credentials in the guest`. | Intake unit tests for the credential process, process tests covering the command socket, `pnpm lint:readability`, typecheck. Task 1's probe record on the PR. Independent review, CI green, merge authorized. |
| PR-B | API keys in the guest: hold, check, prepare and apply, status, the API-key turn route from coordinator to worker, catalogue reads, Codex egress for OpenAI | Task 3 | It reverses a security rule, so it gets its own review with egress and isolation tests. | PR-A merged. | Branch `feat/save-agent-settings-together-guest-keys`. Subject `feat(save-agent-settings-together): keep API keys in the agent VM`. | Intake tests, `pnpm test:deployment` (egress), turn environment tests. Independent review, CI green, merge authorized. |
| PR-C | Server: contracts, hold records, check and release routes, whole-page validation and the two-phase save, both used only by requests marked `page_save: 1`, with its sequence test, and the readiness read. The old routes and today's autosave keep working. | Tasks 4, 5 and 6 | One server boundary, reviewable against a scripted guest before any UI depends on it | PR-A merged. PR-B is not needed: API-key holds are refused until it merges. | Branch `feat/save-agent-settings-together-page-save`. Subject `feat(save-agent-settings-together): save agent settings and credentials together`. | `pnpm contracts:check`, intake unit tests, the seeded sequence test with its seed search, the PG test files for the intent, decision and receipt, typecheck, `pnpm lint:readability`. Independent review, CI green (full PG and process tiers), merge authorized. |
| PR-D | Settings › Agents with one Save: the page form, cards, dialogs and sign-out. The page-save marker becomes required. The old intake routes and their guest commands are removed together, with docs. | Tasks 7, 8 and 9 | Saving and the dialogs must change together, or credentials would still apply before Save. Removing the old routes needs the new dialogs. | PR-B and PR-C merged. | Branch `feat/save-agent-settings-together-settings-page`. Subject `feat(save-agent-settings-together): save Settings › Agents with one Save`. | `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, intake tests for the removed routes. Demo recording on the PR. Independent review, CI green, merge authorized. |
| PR-E | App-wide readiness strip, and the real-VM qualification of the whole change | Tasks 10 and 11 | The strip is a small shell change, and the smoke needs every other part merged. | PR-C and PR-D merged. | Branch `feat/save-agent-settings-together-readiness`. Subject `feat(save-agent-settings-together): warn on every page when agents can't run`. | Frontend checks, the smoke record on the PR, demo recording. Independent review, CI green, merge authorized. |
| PR-Z | Sync the delta specs into the main specs and archive the change. | Task 12 | It closes the change once its delivered work has merged. | PR-A to PR-E merged. | Base: `main`. Branch `docs/save-agent-settings-together-archive`. Subject `docs(save-agent-settings-together): sync specs and archive`. | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green. |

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
  - `openspec validate save-agent-settings-together --strict` if a design or spec detail changes.

- Risks and decisions: If the live answers differ from the design (for example a beta header is needed, or a revoked token answers 200), stop and tell Mitch before building on them.

- [ ] 1.1 Read the pinned Claude Code CLI version and the `anthropic-version` the reader will send.
- [ ] 1.2 Probe a valid, a revoked and a malformed setup token, and record each answer without the token.
- [ ] 1.3 Pin the OAuth refusal's discriminator from a recorded live answer, or record that the fallback ships disabled.
- [ ] 1.4 Update design decisions 5 and 6 if the answers differ, and note the evidence link in `notes.md`.

## 2. Guest holds, the two-phase commit and Codex generations

- PR delivery: PR-A.

- Outcome:
  - The guest credential processes check and hold a Claude token or a ChatGPT sign-in, and prepare, apply, abort or release it by server operation ID and step, with a resource lock, credential epochs and tombstones.
  - The command, catalogue and status protocols move to version 2, and a worker admits no version 1 connection for them (design decision 10).
  - Today's commands are reimplemented over holds and generations and refused as busy while their resource is prepared, until task 9 removes them.
  - Each VM turn reports the route and credential identity it started with.
  - Codex turns run on the generation they started with.
  - The old `save`, `remove`, `start`, `cancel`, `disconnect` and status promotion keep working, fenced, until task 9 removes them with their last caller. The new dialogs use the hold flow instead: `start_sign_in_hold`, `poll_sign_in_hold` and `cancel_sign_in_hold`.
  - A Claude subscription token is checked against Anthropic's models endpoint through the Anthropic-only egress socket, falling back to a shape-only hold only on the OAuth refusal.
  - Claude's subscription list in the guest is read from the models endpoint with the saved token, falling back to the CLI `initialize` read on the OAuth refusal.

- Scope and approach:
  - `intake-server/src/agents/shared-vm/credential-command.ts`, `claude-credential.ts`, `codex-login.ts`, `native-turn.ts` (resolve `account` at turn start) and `credential-status.ts`.
  - Generation pins: both launchers take `codex-state/pins/<n>.lock` under `link.lock` until confirmed teardown, and `session/session-adapters.ts` drops its `use.lock` `flock` wrapper (design decision 7).
  - Bridge scripts: `personal-claude.sh` creates `claude-holds` and mounts it, with the egress directory, only into `bench-claude-management`, which starts `providerProxy` for its checks. The Codex counterpart creates `codex-holds` and mounts it only into `bench-codex-management`, beside `codex-state`. Both turn launchers mount a Codex subscription turn's own generation only, never `codex-state` whole.
  - Prepared records, resource locks and tombstones (design decision 4) in the hold directories.
  - The Codex rollback conversion script (design decision 7).
  - `tooling/dev/vm-setup.cjs`: one refresh helper for `vm:setup` and `pnpm dev`'s auto-refresh, with a VM-wide admission fence every relay checks, a verified drain, and admission reopened only once the matching relays are active (design decision 10).
  - `model-catalog/readers.ts`: one request-shape helper for the models endpoint with either credential header, and the OAuth refusal classifier. `guestReader` and the publisher (`model-catalog/worker.ts`) keep each read's own `source`. `shared-vm/model-catalog.ts`, `credential-catalog.ts` and the coordinator greeting: the versioned catalogue reply and the trimmed models-endpoint answer (design decision 6).
  - Hold stores and prepared records in `claude-holds` and `codex-holds`, outside every turn mount. The Claude store is unchanged. Codex keeps generation directories in `codex-state`.
  - Contracts for the guest command frames.
  - Follow design decisions 3, 4, 5, 7 and 10, the Claude subscription list in decision 6, and the state table rows for held credential, prepared step, tombstone, Codex generation and turn credential identity.
  - An old-format Claude store and a plain `account` directory open as generation 0.

- Prerequisites: Task 1's recorded answers, for the fixtures.

- Acceptance: the shared-vm-execution delta's scenarios for:
  - "Held credentials in the guest";
  - "Credentials are checked before they are held" (token and sign-in);
  - "Committing held credentials";
  - "ChatGPT sign-in for the runner";
  - "Personal Claude subscription token";
  - "Read-only provider sign-in status" (a hold isn't reported as stored);
  - "Model lists read without a provider turn" (Claude with a subscription, its fallback and a refused token);
  - app-settings "A provider that lists no models for its sign-in" and "Models listed from each provider" (the stored row and source).

- TDD approach:
  - Baseline: `intake-server/tests/shared-vm-credential.test.ts`, the Codex login tests and the model-catalogue tests pass.
  - RED: add failing tests for the cases in 2.2. They fail because the commands don't exist.
  - GREEN: implement until they pass, with the existing tests unchanged.

- Verification:
  - `pnpm --filter @invimport/intake-server test` for the credential files.
  - The process test files for the command socket.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions:
  - Codex `app-server` behaviour with a staged home beside an active one is assumed from today's staging. The tests run it with the fake app-server, and task 11 checks it live.
  - Node's `fetch` needs a proxy route to reach the egress socket. Task 2.1 picks `NODE_USE_ENV_PROXY` or a CONNECT tunnel through `node:https`; neither adds a package.

- [ ] 2.1 Confirm the current command frames, the Claude store schema and its migrations, `CodexAccount.perform`, `recordSignInChange`, how turns set `CODEX_HOME`, the catalogue answer frame and how `fetch` will reach the egress proxy, against the design.
- [ ] 2.2 RED: add failing guest tests:
  - [ ] 2.2.1 A Claude token check calls only the models endpoint with a Bearer header through the egress proxy, holds, and answers a hold ID and model count with no token. A revoked token holds nothing, an unreachable provider reads as unavailable, and the OAuth refusal holds by shape only, marked as such. An unknown 401 body is a refusal, never the fallback.
  - [ ] 2.2.2 A hold isn't used by a turn, a catalogue read or status, and no turn container mounts a hold directory. A second check keeps the first hold, a fifth is refused without eviction, and a hold expires after an hour on a controlled clock.
  - [ ] 2.2.3 Prepare locks the resource and changes nothing in place; other writers, including today's commands, are refused as busy. Apply puts the token in place under the revision chosen at prepare, and a repeated apply changes nothing. A crash between the live write and the applied mark is reconciled on the next apply. Abort returns the hold to held with its original expiry. A prepared hold survives a controlled clock three hours on. A late prepare for an aborted save is refused by its tombstone. A stale revision is refused with the hold kept.
  - [ ] 2.2.4 A ChatGPT sign-in completed while another account is in place is held in `codex-holds`, not promoted, and closing its dialog cancels a pending login through `cancel_sign_in_hold`. Apply copies the held home into `codex-state` as the generation chosen at prepare, renames it into place, then swaps the `account` link. A crash at each point is finished on replay by the generation's marker, and a foreign `account-<n>` is refused. A turn started by today's relay, mounting `codex-state` whole, sees no hold. A turn mounts only its own generation and keeps it, and a replaced generation is logged out and deleted after the last turn's exit. A held sign-out applies and aborts. The rollback conversion refuses while a save is unsettled, and otherwise leaves a plain `account`, or none after a sign-out, that the old image's promotion and disconnect work on.
  - [ ] 2.2.5 An old-format store and a plain `account` directory open as generation 0, and today's commands behave as before when nothing is prepared. Every write raises the resource's epoch, including today's commands.
  - [ ] 2.2.7 A Claude or Codex subscription turn's start record carries its route and the token revision or Codex generation it used.
  - [ ] 2.2.8 Each step's outcome is recorded with its unlock and hold cleanup in one Claude store transaction, or for Codex first with cleanup pending that every later command finishes; a crash before, between and after these writes is tested. The outcome is answered to a replay after another save replaced the credential. `abort` records every step it names, including one never prepared. `forget` drops outcomes to a 7-day tombstone, and is refused while cleanup is pending. The Codex management container mounts `codex-state` and `codex-holds` by name only, and the Claude management container `claude-store`, `claude-holds` and the egress directory only.
  - [ ] 2.2.9 The guest opens command, catalogue and status connections as version 2. A version 2 worker admits no version 1 connection, and a check or save then answers `credential_guest_outdated` with nothing sent. Status facts carry identity and epoch.
  - [ ] 2.2.10 Both refresh paths close admission, drain and verify no turn container remains before installing; a start for an outstanding lane offer during the refresh is refused; no turn from the older launcher runs after it.
  - [ ] 2.2.11 A Codex turn on either launcher pins its generation from resolution to teardown; apply between resolution and mount can't retire it; a pinned generation isn't deleted.
  - [ ] 2.2.6 For a catalogue request, Claude's guest list reads every page of the models endpoint with the saved token, trims each entry to the fields the normaliser reads, and answers `source: 'api'`; the stored row keeps `api`, with exact IDs and efforts, not `not_listed`. The pinned OAuth refusal falls back to the CLI read, and a setup token's aliases are then `not_listed`. Any other 401 or 403 answers `signed_out`. An old worker with a new guest, and a new worker with an old guest, both get a CLI read. A token revision change during the read discards it.
- [ ] 2.3 GREEN: implement the hold store, the commands, the generation swap, turn-start resolution, the Claude check through the egress proxy, and the Claude list from the models endpoint.
- [ ] 2.4 Refactor shared framing between old and new commands without giving the status socket a mutating action, and share the models-endpoint request shape between the host key reader and the guest Bearer reads.
- [ ] 2.5 Run the checks above, and record results and limits in the PR description. Update #405's body: the `not_listed` path is now the fallback, and its live check still stands. #405 stays open (see the proposal's known issues).

## 3. API keys in the guest

- PR delivery: PR-B.

- Outcome:
  - Claude and OpenAI API keys can be checked, held, committed, removed and reported in the guest.
  - API-key turns on the shared-VM profile use the guest's key and never the worker environment.
  - API-key model lists are read in the guest.
  - Codex egress allows OpenAI's API host for API-key turns and checks.

- Scope and approach:
  - Guest credential processes and stores.
  - `intake-server/src/agents/environment.ts`: stop reading `host.env` keys on the shared-VM profile, and let the guest launcher inject them.
  - `model-catalog/readers.ts`: a guest route for `api_key` on VM profiles, including Codex's built-in catalogue marked by OpenAI's IDs in the guest. Catalogue requests name the authentication method, with a generation per method (design decisions 6 and 10).
  - The VM API-key route contract (design decision 6): `guestRoute` in `coordinator.ts`, `bench-lane/2` offers in `lane-offers.ts` for every lane, the API-key relays started by the managed launcher (`tooling/dev/vm.cjs`), a per-turn egress proxy and policy for plain API-key turns, the guest route check in `guest-turn.ts` taking the lane's route, `guest-main.ts` starting the loopback proxy for API-key turns and `environment.ts` passing it to the API-key child, the tool supervisor and terminal probes on the same route, and Check again for a key (a method-aware status refresh that checks the key in place, stored by epoch), the relay passing the route to both launchers (`tool-turn.sh` and its plain-turn arguments) before the container starts, credential mounts into the provider's turn container only and never the tool peer, and `worker-turn.ts` accepting API-key manifests only on an API-key lane. Turn start records carry the key revision.
  - `tooling/deployment/bridge/guest-egress.py` and the turn policy file, which gains the route, so only API-key turns, checks and API-key list reads reach `api.openai.com`.
  - Bridge scripts: `claude-key` and `codex-key` directories, mounted by route (design decision 6), plus read-only into the Claude catalogue container for Claude's API-key list, so no subscription turn, other provider or tool worker can read a key.
  - Design decisions 5 and 6.

- Prerequisites: Task 2 merged (PR-A).

- Acceptance:
  - shared-vm-execution: "API keys kept in the guest" and "Model lists read without a provider turn" (API key).
  - app-settings: "Models listed from each provider" (a VM API-key list is read, not built in).
  - provider-runtime: "Provider authentication route without fallback", including "Shared VM ignores the worker's key" and "Refused API key", and "Provider child environment allowlist" ("Shared VM token isolation").

- TDD approach:
  - Baseline: current environment, catalogue and egress tests pass.
  - RED: tests that a VM API-key attempt passes the guest's own route check and reaches its provider through the loopback proxy, on plain and tool profiles; that Check again for a key checks it in place and a late result for an older epoch is discarded; that a VM API-key turn gets the guest's key and not `host.env`'s; that a subscription turn, the other provider and a tool worker mount no key; that a refused key holds nothing; that API-key lists are read in the guest, Codex's as the marked built-in catalogue; that egress refuses `api.openai.com` for a Codex subscription turn, even with public pages on, but allows it for an API-key turn, a check and a list read; that a VM API-key attempt reaches an API-key lane on plain and tool profiles and a mismatched manifest is refused; and that an API-key catalogue read from a version 1 guest reads as outdated. They fail today.

- Verification:
  - Intake tests for the environment, catalogue and credential files.
  - `pnpm test:deployment` for egress.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions: If the policy file can't carry the route without a wider change, stop and ask Mitch. Widening egress for every Codex turn would break the spec's egress clause.

- [ ] 3.1 Confirm the turn launcher, `catalogRoute`, the egress host sets and the tool worker mounts against the design.
- [ ] 3.2 RED: add the failing tests in the TDD approach, with a fake provider HTTP server for checks and lists.
- [ ] 3.3 GREEN: implement the key store, checks, injection, the catalogue route and egress.
- [ ] 3.4 Use task 2's models-endpoint request helper for the guest key reads, with no second copy of the paging.
- [ ] 3.5 Run the checks above, and record results and limits in the PR description. The body names #404 as addressed: the shared VM's API-key lists are read. #404 closes in PR-Z, when the reworded "Models listed from each provider" is synced.

## 4. Server contracts, hold records and check routes

- PR delivery: PR-C.

- Outcome:
  - The intake API can check and hold, release and list holds.
  - Status reports API key states and the key's last check.
  - Migrations add `agent_credential_hold`, `agent_settings_save_intent`, `agent_settings_save_decision` and the turn credential identity on VM attempts.
  - `AgentSettingsUpdate` accepts `credentials`.

- Scope and approach:
  - `contracts/src/agents.ts` and `client-agents.ts`.
  - `intake-server/src/agents/credential-commands.ts` and `credential-routes.ts` (hold commands through the existing receipt and lock rules).
  - `schema.ts` and a new migration.
  - `provider-status.ts`.
  - The hold record keeps no secret (state table "Hold record"). Hold records past expiry are swept on read.

- Prerequisites: Task 2 merged (PR-A).

- Acceptance:
  - shared-vm-execution: "Credential changes go through the paired worker" (check and replay scenarios).
  - app-settings: "Credential changes held until the page saves" (server side).

- TDD approach:
  - Baseline: current credential route tests.
  - RED: tests that a check through the API stores a hold record with no secret and answers a hold ID; that a replay answers the remembered hold; that a refused check stores nothing; that an expired record is swept; that release removes it on both sides; and that an guest without the version 2 command protocol answers `credential_guest_outdated` with nothing sent.
  - RED: channel tests that guest operations carry their save ID, step and phase, that each delivery gets a fresh dispatch key, and that a recovery apply or abort after a lost reply reaches the guest with the worker still running.

- Verification: `pnpm contracts:check`, intake unit tests, the PG test file for the new tables, `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions: None beyond the design.

- [ ] 4.1 Confirm the current credential receipts, the route deadlines and #475's bounded receipt write against the design.
- [ ] 4.2 RED: add the failing route and PG tests.
- [ ] 4.3 GREEN: implement contracts, the migration, hold records and routes, with each route's deadline passed through its lock and receipt write.
- [ ] 4.4 Refactor within the credential command module.
- [ ] 4.5 Run the checks above, and record results and limits in the PR description.

## 5. Whole-page validation and the ordered save

- PR delivery: PR-C.

- Outcome:
  - `PUT /api/v1/agent-settings` validates the page as it would be after the save, and refuses with every problem.
  - A request marked `page_save: 1` prepares its credential steps, commits the settings with the decision and the catalogue marks, then applies. It aborts when a prepare fails, drives a pending decision or aborts an expired intent on retry or the next read, and answers `save_outcome_unknown` only when Postgres can't be read.
  - Unmarked requests keep today's checks until task 7 makes the marker required.
  - A confirmed save invalidates the provider-status cache for its scope.

- Scope and approach:
  - One `checkAgentSettingsPage` in contracts or the server, exported for the page.
  - `intake-server/src/agents/settings.ts` gets the intent with its owner and lease, the decision written with the settings and receipt, phase 2 and recovery from design decision 4, and the state table rows for save intent, save decision and step outcome. A busy scope or a prepared resource answers 409 `save_in_progress`. A lost `COMMIT` reply is reconciled on a fresh connection.
  - The settings read reports `unfinished_save` and `applying`.
  - Each step is marked sent in its own transaction before its prepare is dispatched, and no step is sent without a version 2 command connection for its provider. The server gives the intent its own operation ID, bound to scope, base revision and digest, and a reused `save_id` with another digest is refused before any guest command. The abort outcome records the providers it sent steps to and each `forget` acknowledgement. Abort fences every sent step only. Recovery selects pending decisions, expired intents and forget-pending abort outcomes.
  - Whole-page validation reads credential presence per profile: the guest status on a VM profile, and a key-present boolean from the worker environment on the host profile. Only a credential known to be missing blocks a save.

- Prerequisites: Task 4.

- Acceptance: app-settings scenarios for:
  - "Save refuses an invalid agent settings page" (server refusal, no provider, removal without replacement);
  - "Agent settings saves report their outcome" (swap fails, outcome unknown, changed in another tab);
  - "Credential changes held until the page saves" (expired hold).

- TDD approach:
  - Baseline: the current settings tests pass.
  - RED: unit tests of each validation rule, and scripted-guest tests of each failure row in the design's failure table.
  - A seeded randomized sequence test of the save. Its generator injects the events in the design's event-order row between every guest call and every Postgres write within one save: prepare ok, refused, busy or lost; decision write ok, failed or reply lost; apply and abort ok or lost; a crash mid-apply; another scope's and another tab's save; worker restart; lease takeover; and a same-save-ID retry. It checks the state-table invariants after every step and prints the seed and sequence on failure.
  - The scripted guest cites the `credential-command.ts` behaviour it models.

- Verification:
  - Intake unit tests, including the sequence test and a seed search of at least 2,000 seeds run locally.
  - The PG test files for the intent and receipt transactions.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.
  - Full PG and process tiers in CI after review is clean.

- Risks and decisions: Behaviour around existing rows that break the new rules: they load and are refused only on save.

- [ ] 5.1 Confirm `saveAgentSettings`, `writeSettings`, the lock, receipts and pruning against design decision 4.
- [ ] 5.2 RED: add the failing validation, failure-table and sequence tests.
  - [ ] 5.2.1 Each validation rule, including a held removal counted as gone and a hold of the wrong provider refused.
  - [ ] 5.2.2 Each failure-table row with a scripted guest, including an aborted save whose holds succeed on Try again, and a decision driven forward by the next read.
  - [ ] 5.2.4 PG tests: two requests saving one scope, a read during a live lease, takeover after the lease expires with the old owner's decision write refused, and a `COMMIT` reply lost after commit reconciled as saved.
  - [ ] 5.2.5 An unmarked request keeps today's checks, and a marked one gets the page rules.
  - [ ] 5.2.6 An aborted save writes a payload-bound outcome, and a retry with the same save ID is answered from it. A receipt alone, after its decision is deleted, reads as saved. No outcome is pruned while its save's decision, intent or `forget` is pending. `forget` is sent only after the save settles.
  - [ ] 5.2.7 The decision records each changed sign-in's target generation. Catalogue publication keeps the list marked until apply is confirmed, then clears it only for a read under the target or a later generation, for reads started before and after the decision during a slow apply, and for two scopes replacing one credential with no read between.
  - [ ] 5.2.8 Two scopes sending one `save_id` never share a guest operation. A two-provider abort with one `forget` acknowledged resends only the other. A guest without the version 2 command protocol gets no step sent, and the save answers `credential_guest_outdated`. A crash and a lost reply after the abort transaction leave a forget-pending outcome that the next read drives. The sequence test checks decision 4's four invariants after every step.
  - [ ] 5.2.9 A host-profile save with a working worker-environment key saves an unrelated edit, and one with no key is refused as today.
  - [ ] 5.2.3 The seeded sequence test and its generator.
- [ ] 5.3 GREEN: implement validation, the marker gate, the intent, prepare, the decision transaction, apply, abort, recovery and the `unfinished_save` and `applying` reads.
- [ ] 5.4 Refactor the save into named stages (validate, record intent, prepare, decide, apply), keeping their order visible.
- [ ] 5.5 Run the checks above, including the seed search, and record results and limits in the PR description.

## 6. Readiness read

- PR delivery: PR-C.

- Outcome: `GET /api/v1/agents/readiness` answers ready, `no_provider_can_run` or `default_cannot_run`, with reasons, from known facts only.

- Scope and approach:
  - `intake-server/src/agents/routes.ts`, a readiness module with its own projection keyed by provider, method and credential identity (design decision 9), the provider status, and contracts. `sign-in-failures.ts` keeps serving the card's historical line, unchanged.
  - Design decision 9.

- Prerequisites: Task 5 (shared rules).

- Acceptance: app-settings "Agent readiness strip on every page" (server side), including "Status unreadable".

- TDD approach: RED unit tests for each reason, for an unknown status not counting, for a saved replacement clearing a refusal at once, including while its apply is pending, for an older identity's late outcome not displacing a newer one, for status facts about an older identity being ignored while a decided save applies, for a subscription refusal not blamed on an older key, for an API-key refusal counting, and for attempts without an identity never counting. GREEN implements the projection and the read.

- Verification: intake unit tests, `pnpm contracts:check`, typecheck and `pnpm lint:readability`.

- Risks and decisions: None.

- [ ] 6.1 Confirm the provider status cache, the sign-in failure read, and where task 2 and 3's turn identities are stored.
- [ ] 6.2 RED: add the failing readiness tests.
- [ ] 6.3 GREEN: implement the read and route.
- [ ] 6.4 Run the checks above, and record results in the PR description.

## 7. One page form and the Save bar

- PR delivery: PR-D.

- Outcome: Settings › Agents edits one draft and saves it with one Save, with:
  - the Save bar and its count;
  - changed-field marks;
  - Discard;
  - refusal marks with Show first problem;
  - conflict rebase with both-changed marks;
  - Couldn't save, Couldn't confirm, Another save is in progress, and the expired hold's Save the rest, offered only when the page stays valid without the hold;
  - "Saved. Applying the new sign-in…" and "A save didn't finish";
  - the leave prompt.

  Pause all stays immediate.

- Scope and approach:
  - `frontend/src/components/settings/AgentsSection.tsx` and the `agents/` subsection components.
  - A new page form hook replaces `useSubsectionForm.ts`, `save-queue.ts`, the autosave half of `useSettingsSave.ts`, `AgentAutosaveStatus.tsx` and the per-subsection `SaveBar.tsx`.
  - The navigation guard through `useReportDirty`.
  - Requests carry `page_save: 1`, and the server makes the marker required in the same PR.
  - Try again after a confirmed outcome sends a new save ID; only "Couldn't confirm" resends the same one.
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

- [ ] 7.1 Confirm the current subsection forms, the guard and the tests against the design.
- [ ] 7.2 RED: add the failing page-level tests.
- [ ] 7.3 GREEN: implement the page form, bar, refusal marks, rebase, outcome states and leave prompt, and remove the queue and autosave status.
- [ ] 7.4 Refactor the subsection components to read and write the page form through named fields.
- [ ] 7.5 Run the checks above, and record results and limits in the PR description.

## 8. Provider cards and credential dialogs

- PR delivery: PR-D.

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
  - Provider status words for API keys (`provider-status.ts`).
  - Shared help and popover components.

- Prerequisites: Task 7 (same PR).

- Acceptance: app-settings scenarios for:
  - "Credential changes held until the page saves";
  - "Subscription sign-in in a dialog";
  - "Closing a sign-in dialog drops its work";
  - "Off providers stay chosen until the operator changes them";
  - "Provider cards keep a fixed height";
  - "Provider sign-in status is read automatically".

- TDD approach: RED tests for each acceptance scenario, by role and label. For the card height, assert the four-row structure in every state; the visual check is in the demo recording. GREEN implements them.

- Verification: frontend checks as in task 7, and a demo recording of the page made with `demo-record` and attached to PR-D.

- Risks and decisions: Fixes #402 (host steps on VM profiles), #496 (polls no longer promote a login) and #502 (Use is offered only for the checked text).

- [ ] 8.1 Confirm the card, dialogs and status words against the S1–S3 boards.
- [ ] 8.2 RED: add the failing card and dialog tests, including Check again sending the method the card shows, a newer token typed during a check, sign out then sign in as another account, closing after a check releasing the hold, and the default provider greyed but kept.
- [ ] 8.3 GREEN: implement the cards, help buttons, dialogs and API key dialogs.
- [ ] 8.4 Refactor shared dialog steps and help content.
- [ ] 8.5 Run the checks above, record the demo and attach it to PR-D.

## 9. Remove the immediate credential routes and update docs

- PR delivery: PR-D.

- Outcome:
  - The intake's credential `save`, `remove` and `disconnect` routes are gone, along with the dialogs' own catalogue marking (`afterSignInChange`). A Codex status poll completes into a hold, never into place.
  - The guest's old `save`, `remove`, `start`, `cancel`, `disconnect` and status promotion go in the same commit as their last caller, so the app and guest from one commit always agree (design decision 10). The hold-flow commands stay.
  - Docs say API keys on VM profiles live in the agent VM.
  - #402, #475, #495, #496 and #502 are closed by PR-D. #519's text is updated.

- Scope and approach:
  - `credential-routes.ts`, `credential-commands.ts`, the intake contracts, `AgentsSection.tsx`'s sign-in change marking, and the guest's old command handlers.
  - `docs/development.md`, `intake-server/src/agents/ARCHITECTURE.md`, `frontend/ARCHITECTURE.md` and `intake-server/ARCHITECTURE.md`.
  - Remove each fixed issue's TODOs.

- Prerequisites: Task 8 (same PR).

- Acceptance: shared-vm-execution "Credential changes go through the paired worker". No caller of the removed routes remains.

- TDD approach: RED tests asserting the removed routes answer 404, the guest refuses the old actions, no dialog marks a list itself, and the Codex dialog's close-and-reopen regression (final poll, then `cancel_sign_in_hold`) passes without them. GREEN removes them. Docs get a link and consistency check.

- Verification: intake tests, `pnpm contracts:check`, frontend checks, `rg` for the removed route names and actions, and a docs link check.

- Risks and decisions: None.

- [ ] 9.1 List every caller of the routes and actions being removed.
- [ ] 9.2 RED: add the removal tests.
- [ ] 9.3 GREEN: remove the routes, commands and callers, and update docs.
- [ ] 9.4 Remove the TODOs for the fixed issues, and update #519's description.
- [ ] 9.5 Run the checks above, and record results in the PR description.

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

- [ ] 10.1 Confirm the shell's alert block and query client policies.
- [ ] 10.2 RED: add the failing strip tests.
- [ ] 10.3 GREEN: implement the strip and its read.
- [ ] 10.4 Run the checks above, record the demo and attach it to PR-E.

## 11. Real-VM qualification

- PR delivery: PR-E.

- Outcome: Evidence from `bench-agent-m1-local` that:
  - each credential route checks, holds, saves and runs a turn;
  - a refused key is refused;
  - a running Codex turn survives a sign-in swap;
  - an expired hold is refused;
  - a save interrupted after prepare reads as unfinished and is aborted, with its holds still usable;
  - a save interrupted after its decision is applied on the next read.

- Scope and approach:
  - Rebuild the guest image and refresh the VM with `vm:setup`, keeping the VM's sign-ins and services.
  - Use real tokens and keys entered through the UI.
  - Shorten the hold expiry only through a documented test setting, and say so on the PR.

- Prerequisites: Tasks 3, 9 and 10 merged into the branch under test.

- Acceptance: the live halves of the shared-vm-execution delta and "Agent settings saves report their outcome".

- TDD approach: Manual qualification. It can't be test-first because it proves live provider and guest behaviour that mocks can't.

- Verification: a trimmed smoke record attached to PR-E, with each step's result.

- Risks and decisions: It uses real provider accounts; nothing costs model tokens except the one turn per route.

- [ ] 11.1 Refresh the VM image and confirm existing credentials survived as generation 0.
- [ ] 11.2 Run each route's check, save and turn, and the refusal and expiry cases. Confirm the Claude card lists models read from Anthropic's models API for the setup token, and read the stored catalogue row.
- [ ] 11.3 Swap the Codex sign-in during a running turn and confirm the turn finishes on its sign-in.
- [ ] 11.4 Interrupt a save after prepare and confirm abort on the next read, then interrupt one after its decision and confirm apply on the next read.
- [ ] 11.5 Attach the record to PR-E, and note any departure in `notes.md`.

## 12. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change's delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change save-agent-settings-together`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`.

- [ ] 12.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.
- [ ] 12.2 If `catch-version-skew-early` or `load-inventory-details-on-demand` is still active, check that their app-settings and shared-vm-execution deltas don't conflict with the synced requirements. Record any edit in their `notes.md`.
- [ ] 12.3 Run `pnpm openspec:overlap --change save-agent-settings-together`, then sync the delta specs into the main specs.
- [ ] 12.4 Record the final open items in `notes.md`, archive the change and update the BI-040 link to the archived path. The PR body says `Fixes #404`, now that the reworded "Models listed from each provider" is in the main spec.

## Delivery evidence and lifecycle follow-up

PR-A to PR-E each get local review rounds, then independent exact-head review and selected green CI before merge. Merge only with authorization. Record the reviewed commit and the merge in the PR description after they happen. Do not check those outcomes in this file early.

BI-040 stays Planned until the implementation is accepted and merged. The index link moves to the archive in task 12.4.
