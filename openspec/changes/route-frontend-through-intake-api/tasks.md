# Implementation and delivery tasks

## Plan context

Change name: `route-frontend-through-intake-api`. Linked item: [BI-035](../../../docs/PLANNED_FUNCTIONALITY.md#bi-035--route-the-app-through-the-intake-api).

Proposal, design and deltas: [proposal.md](proposal.md), [design.md](design.md), [frontend-api-access](specs/frontend-api-access/spec.md), [app-settings](specs/app-settings/spec.md), [shared-vm-execution](specs/shared-vm-execution/spec.md), [development-launcher](specs/development-launcher/spec.md).

The paired status path is extended with a sibling command endpoint. No new dependency. Every delivering branch and subject includes `route-frontend-through-intake-api`.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its corresponding completed work. Stage the `tasks.md` update in the same commit as that work. Keep incomplete actions and parents with unfinished required subtasks unchecked. Review, publication, CI and merge actions remain pending until the actual event occurs. The final sync-and-archive PR checks lines whose actions were done but left unticked.

## Task map and dependencies

Task 1 adds the command path while the guest HTTP listener still serves the current dialogs. Task 2 switches the dialogs and locks the frontend to the intake API. Task 3 removes the listener, proxy, tunnel and operator-key requirement. Task 3 depends on task 2. Task 2 depends on task 1. Task 4 runs after the three delivery PRs have merged.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Paired credential commands and intake API routes. The guest HTTP listener still answers `/personal-runner/*`. | Task 1 | The new path can be reviewed and tested without breaking the current dialogs. | None. Base is `interactive-app`. | Branch `feat/route-frontend-through-intake-api-commands`. Subject `feat(route-frontend-through-intake-api): add paired credential commands`. | Intake unit and process tests, `pnpm contracts:check`, `pnpm lint:readability`, typecheck. Independent review, CI green, merge authorized. |
| PR-B | Settings dialogs call the intake API and no longer ask for a key. Frontend source cannot request anything else. | Task 2 | The UI change is reviewable against a command path that already exists. | PR-A merged. | Branch `feat/route-frontend-through-intake-api-dialogs`. Subject `feat(route-frontend-through-intake-api): sign in through the intake API`. | Frontend tests, typecheck, lint and `pnpm build`. Independent review, CI green, merge authorized. |
| PR-C | No guest management listener, no dev proxy, no credential-port tunnel, and setup no longer requires the operator key. Code and docs only. | Task 3 | Removing the side channel before the dialogs have moved would break sign-in. | PR-B merged. | Branch `feat/route-frontend-through-intake-api-close-listener`. Subject `feat(route-frontend-through-intake-api): remove the guest management listener`. | Intake process tests, `pnpm test:dev`, `pnpm test:deployment`, docs check. Independent review, CI green, merge authorized. |
| PR-Z | Sync the delta specs into the main specs and archive the change. | Task 4 | It closes the change once its delivered work has merged. | PR-A, PR-B and PR-C merged. | Base: `interactive-app`. Branch `docs/route-frontend-through-intake-api-archive`. Subject `docs(route-frontend-through-intake-api): sync specs and archive`. | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green. |

## 1. Paired credential commands

- PR delivery: PR-A.

- Outcome: The intake API can read a Claude revision and save or remove a token, and can start, poll, cancel and disconnect a ChatGPT sign-in, through the paired worker. The guest HTTP listener still serves the current dialogs.

- Scope and approach: Add a command socket beside `STATUS_SOCKET` on the credential process (`intake-server/src/agents/shared-vm/provider-status.ts`, `credential-main.ts`, `credential-status.ts`), and update `tooling/deployment/bridge/relay.mjs` so the relay carries that command socket from `bench-claude-management` and `bench-codex-management` to the coordinator on its own connection. Between the API and the session worker (separate processes), do not copy `provider-status-channel.ts`'s plaintext-JSON + HMAC `pg_notify` or per-request `LISTEN` connection: use AEAD (AES-256-GCM) with a dedicated key derived from `INTAKE_PROCESSING_CHANNEL_SECRET`, a fresh nonce per message, and request-bound associated data (message kind, scope, request ID), paired with one shared reconnecting API-side `LISTEN` connection so a ~90 s Codex command does not pin a pool connection and no plaintext token is recoverable from the database, logs or notification payload. Contracts gain the command schemas. For mutating commands only — Claude `save` and `remove`, and Codex `start`, `cancel` and `disconnect` — check `retainedResponse` before the guest call and call `idempotent` only to retain the outcome after guest acknowledgement, keeping the guest call outside the database transaction (`intake-server/src/db/authority.ts`); semantic bytes hold the action, revision or login id, and a token digest, never the token. Claude's revision read and Codex `status` do not write `idempotency_records` rows; Codex `status` stays a `POST` with exact `Origin` and CSRF because `CodexAccount.action('status', loginId)` (`intake-server/src/agents/shared-vm/codex-login.ts`) can complete or cancel a pending login. Do not put the token in the row, logs or the response. Keep `managementServer` listening until task 3. Public `ProviderStatus` stays without a revision or device code.

- Prerequisites: None. The paired status path is already on `interactive-app`.

- Acceptance: shared-vm-execution "Credential changes go through the paired worker", including stale revision, lost acknowledgement, replay, older image and a caller that is not the paired worker. "Personal Claude subscription token" and "ChatGPT sign-in for the runner" for the API path. "Status reads never change the guest" stays true.

- TDD approach: Baseline is the current credential and provider-status tests. RED: a paired command save that the current guest refuses or cannot route, asserted as failure before the socket exists. GREEN: the cases below pass. Refactor only within this path.

- Verification: `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`, `pnpm --filter @invimport/intake-server test`, `pnpm test:intake:process`, `pnpm typecheck:intake`, `pnpm lint:readability`.

- Risks and decisions: None beyond the design. A Codex command's deadline is the existing dialog bound (~90 s), not the status read's (~2 s).

- [ ] 1.1 Confirm `provider-status-channel.ts`, `tooling/deployment/bridge/relay.mjs`, `retainedResponse`/`idempotent` in `authority.ts`, `CodexAccount.action` (`status`) in `codex-login.ts`, and the current `managementServer` actions against the design.

- [ ] 1.2 RED: add failing tests for a paired Claude save and remove, a stale revision, a replay that does not call the guest, a retained row with a digest and no token, no plaintext token crossing the API-to-worker channel, Claude's revision read and Codex `status` writing no `idempotency_records` row while Codex `status` requires `POST` with Origin and CSRF, a lost acknowledgement that is not success, a Codex start and cancel, a timeout that abandons the guest, an older image that refuses, and a caller other than the paired worker that is refused.

- [ ] 1.3 GREEN: implement the command socket, `tooling/deployment/bridge/relay.mjs` command-socket forwarding, the AEAD API-to-worker channel with a shared listener, contracts, and intake routes. Keep the guest call outside the database transaction, using `retainedResponse` before and `idempotent` after only for mutating commands. The HTTP listener still answers `/personal-runner/*`.

- [ ] 1.4 Refactor within the new path where it shares framing with status, without giving the status socket a mutating action.

- [ ] 1.5 Run the intake unit and process tests, `pnpm contracts:check`, `pnpm typecheck:intake` and `pnpm lint:readability`. Record results and limits in the PR description.

## 2. Sign-in dialogs through the intake API

- PR delivery: PR-B.

- Outcome: Settings › Agents no longer asks for a management key. The dialogs save, remove and sign in through the intake API. The frontend source has no programmatic request outside `/api/v1` on the page origin.

- Scope and approach: `usePersonalClaudeCredential.ts` and `useChatGPTSignIn.ts` call the task 1 routes through the existing client and write gate. Drop the key field, the key pause and the Bearer header. Save and Remove stay disabled until a fresh credential read returns the revision. Keep the token shape check, the Codex serial queue, the final poll and cancel on close, and the rule that a closed dialog ignores late answers. Add a source check for `fetch`, `XMLHttpRequest`, `sendBeacon` and `WebSocket` targets. Update the settings fixtures that answer `/personal-runner/*`. Leave the dev proxy in place until task 3, unused by the dialogs.

- Prerequisites: Task 1 merged.

- Acceptance: app-settings "Subscription sign-in in a dialog" and "Closing a sign-in dialog drops its work", including "Wrong management key" and "Editing the key while signing in" with no key field. frontend-api-access both requirements.

- TDD approach: RED against the current dialogs: a render that still shows a management-key field, and a source check that still finds `/personal-runner`. GREEN when both are gone and the dialog tests drive the intake routes.

- Verification: `pnpm test:frontend`, `pnpm --filter @invimport/frontend typecheck`, `pnpm lint:frontend`, `pnpm build`.

- Risks and decisions: KI-018 stays. Do not store the management key or the Claude token in the query cache.

- [ ] 2.1 Confirm the task 1 routes and the current dialog tests (`AgentsSection.test.tsx`, `ChatGPTSignIn.test.tsx`, `write-gate.test.ts`).

- [ ] 2.2 RED: tests that the dialogs render no management-key field, that Save and Remove stay disabled until the credential read, that a stale revision keeps the Claude dialog open, that closing the Codex dialog cancels a pending login and ignores a late answer, and that a frontend request target outside `/api/v1` fails the source check.

- [ ] 2.3 GREEN: point the dialogs at the intake API and add the source check.

- [ ] 2.4 Refactor the shared dialog generation so it no longer carries a key, and re-run the surrounding Settings tests.

- [ ] 2.5 Run `pnpm test:frontend`, frontend typecheck, `pnpm lint:frontend` and `pnpm build`. Attach the results to the PR description.

## 3. Remove the guest management listener

- PR delivery: PR-C.

- Outcome: The guest does not serve `/personal-runner/claude` or `/personal-runner/codex`. `pnpm dev` does not proxy those paths or forward ports 14315 and 14317. Setup and image refresh do not create or require an operator key, and they leave an existing key file in place. Architecture and deployment docs describe the intake API path.

- Scope and approach: Stop `credential-main.ts` from opening `managementServer` and from requiring `/run/operator/key` and `INTAKE_OPERATOR_ORIGIN`. Remove the Vite proxy (`tooling/dev/ui.cjs`), remove `personalManagementFlag` from `tooling/dev/settings.cjs` and stop `tooling/dev.cjs` from passing `INTAKE_PERSONAL_MANAGEMENT` to the UI (and drop its `origin` and `keyFile` arguments to `startManagedVm`), and remove the SSH forwards of ports 14315 and 14317 (`tooling/dev/vm.cjs`). Update `tooling/deployment/bridge/personal-claude.sh` and `tooling/deployment/bridge/personal-codex.sh` to drop the published ports (`14315`, `14317`), `INTAKE_OPERATOR_ORIGIN`, the `/run/operator` bind mount and the `operator-key.sh` call (and stop requiring `key_file`/`origin` arguments). Keep `tooling/deployment/bridge/operator-key.sh` on disk so an older rolled-back image can still use its key file format, and leave existing key files untouched, but new setup and refresh must not call it or fail on a missing or mismatched key. In `tooling/dev/vm-provision.cjs`, remove `'operator'` from `SERVICE_MOUNTS` for `bench-claude-management` and `bench-codex-management`, drop the `INTAKE_OPERATOR_ORIGIN` / `MANAGEMENT_CONTAINERS` origin check so an origin change does not reprovision guest services, and stop `vm-provision.cjs` and `vm-setup.cjs` from creating, comparing or failing on the operator key. Update `tooling/deployment/tests/test_operator_key.py` to keep direct `operator-key.sh` coverage while asserting that `personal-claude.sh` and `personal-codex.sh` publish no ports, omit `INTAKE_OPERATOR_ORIGIN` and `/run/operator`, and succeed without touching missing or mismatched key files. Update `intake-server/src/agents/ARCHITECTURE.md`, `frontend/ARCHITECTURE.md` and `tooling/deployment/README.md`. Delete tests that exist only to drive the browser listener, and keep a test that the paths are not served. PR-C stays code and docs and does not edit `openspec/specs/`.

- Prerequisites: Task 2 merged.

- Acceptance: shared-vm-execution "No browser-facing credential listener". development-launcher scenarios for no proxy, no credential tunnel, no operator-key failure, an origin change that does not by itself reprovision, and an existing key file left in place. Reconciling the "VM credential management" scenario under "Processing switches select the profile" (already pending in `agent-stage-inputs-outputs`) happens in task 4, not in PR-C.

- TDD approach: RED: a dev-UI test that still sees a `/personal-runner` proxy, a launcher test that still forwards 14315, a deployment test that still expects published management ports or `operator-key.sh` refusal from `personal-claude.sh`/`personal-codex.sh`, and a setup test that still fails with `vm_operator_key_mismatch`. GREEN when those behaviors are gone. The guest process test then asserts no management listener.

- Verification: `pnpm test:dev`, `pnpm test:deployment`, `pnpm test:intake:process`, `pnpm lint:tooling`. Read the three docs against the design.

- Risks and decisions: Do not delete `operator-key.sh` or existing operator key files. Do not change `pnpm codex:login` or the browser policy. Do not edit `openspec/specs/` in PR-C.

- [ ] 3.1 Confirm the proxy, forwards, `personalManagementFlag`, `SERVICE_MOUNTS`, key checks, origin reprovision and provisioning scripts against `tooling/dev.cjs`, `tooling/dev/settings.cjs`, `tooling/dev/ui.cjs`, `tooling/dev/vm.cjs`, `tooling/dev/vm-provision.cjs`, `tooling/dev/vm-setup.cjs`, `tooling/deployment/bridge/personal-claude.sh`, `tooling/deployment/bridge/personal-codex.sh`, `tooling/deployment/bridge/operator-key.sh` and `tooling/deployment/tests/test_operator_key.py`.

- [ ] 3.2 RED: failing launcher, dev-UI and deployment tests for the removed proxy, forwards, published management ports, `INTAKE_OPERATOR_ORIGIN`, `/run/operator` mount and operator-key failure, plus a guest test that `/personal-runner/claude` and `/personal-runner/codex` are not served.

- [ ] 3.3 GREEN: remove the listener, proxy (`personalManagementFlag`), tunnel, published management ports, `INTAKE_OPERATOR_ORIGIN`, `/run/operator` mount and `operator-key.sh` requirement from provisioning, setup and refresh. Leave `operator-key.sh` and existing key files untouched. Update the three docs.

- [ ] 3.4 Refactor setup only as far as the key and origin checks that this task removes, and re-run the surrounding VM setup and deployment tests.

- [ ] 3.5 Run `pnpm test:dev`, `pnpm test:deployment`, the intake process tier and `pnpm lint:tooling`. Note in the PR that a live provider sign-in was not run.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change's delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change route-frontend-through-intake-api`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`.

- [ ] 4.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.

- [ ] 4.2 Reconcile the "VM credential management" scenario under "Processing switches select the profile" in `development-launcher` before overlap and archive: if `agent-stage-inputs-outputs` has synced, update that scenario on the landed text so the UI does not proxy `/personal-runner` whether or not the VM switch is on; if `agent-stage-inputs-outputs` has not synced yet, coordinate the two deltas instead of editing `openspec/specs/` during PR-C.

- [ ] 4.3 Run `pnpm openspec:overlap --change route-frontend-through-intake-api`, then sync the delta specs into the main specs.

- [ ] 4.4 Record the final open items in `notes.md`, archive the change and update the BI-035 link to the archived path.

## Delivery evidence and lifecycle follow-up

PR-A, PR-B and PR-C each get independent exact-head review and selected green CI before merge. Merge only with authorization. Record the reviewed commit and the merge in the PR description after they happen. Do not check those outcomes in this file early.

BI-035 stays Planned until the implementation is accepted and merged. The index link moves to the archive in task 4.4.

`notes.md` is written when implementation starts, not as part of this plan.
