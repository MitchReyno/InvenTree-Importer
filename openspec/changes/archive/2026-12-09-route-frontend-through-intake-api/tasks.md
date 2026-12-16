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
| PR-A | Paired credential commands and intake API routes. The guest HTTP listener still answers `/personal-runner/*`. | Task 1 | The new path can be reviewed and tested without breaking the current dialogs. | None. Base is `main`. | Branch `feat/route-frontend-through-intake-api-commands`. Subject `feat(route-frontend-through-intake-api): add paired credential commands`. | Intake unit and process tests, `pnpm contracts:check`, `pnpm lint:readability`, typecheck. Independent review, CI green, merge authorized. |
| PR-B | Settings dialogs call the intake API and no longer ask for a key. Frontend source cannot request anything else. | Task 2 | The UI change is reviewable against a command path that already exists. | PR-A merged. | Branch `feat/route-frontend-through-intake-api-dialogs`. Subject `feat(route-frontend-through-intake-api): sign in through the intake API`. | Frontend tests, typecheck, lint and `pnpm build`. Independent review, CI green, merge authorized. |
| PR-C | No guest management listener, no dev proxy, no credential-port tunnel, and setup no longer requires the operator key. Code and docs only. | Task 3 | Removing the side channel before the dialogs have moved would break sign-in. | PR-B merged. | Branch `feat/route-frontend-through-intake-api-close-listener`. Subject `feat(route-frontend-through-intake-api): remove the guest management listener`. | Intake process tests, `pnpm test:dev`, `pnpm test:deployment`, docs check. Independent review, CI green, merge authorized. |
| PR-Z | Sync the delta specs into the main specs and archive the change. | Task 4 | It closes the change once its delivered work has merged. | PR-A, PR-B and PR-C merged. | Base: `main`. Branch `docs/route-frontend-through-intake-api-archive`. Subject `docs(route-frontend-through-intake-api): sync specs and archive`. | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green. |

## 1. Paired credential commands

- PR delivery: PR-A.

- Outcome: The intake API can read a Claude revision and save or remove a token, and can start, poll, cancel and disconnect a ChatGPT sign-in, through the paired worker. The guest HTTP listener still serves the current dialogs.

- Scope and approach: Add a command socket beside `STATUS_SOCKET` on the credential process (`intake-server/src/agents/shared-vm/provider-status.ts`, `credential-main.ts`, `credential-status.ts`), and update `tooling/deployment/bridge/relay.mjs` so the relay carries that command socket from `bench-claude-management` and `bench-codex-management` to the coordinator on its own connection. One command at a time; a second is refused busy and nothing is queued. Between the API and the session worker, do not copy `provider-status-channel.ts`'s plaintext-JSON + HMAC `pg_notify` or per-request `LISTEN`: use AEAD (AES-256-GCM) with a dedicated key derived from `INTAKE_PROCESSING_CHANNEL_SECRET`, a fresh nonce, and associated data that includes message kind, scope, the dispatch key, request id and `expires_at`. The worker listens for commands on the connection `serveProviderStatusRequests` already holds, and replies with a short pool query. The API adds two connections inside the API role's existing limit of 6 (`tests/support/manual.ts` and `src/dev/readonly-setup.ts`): the reply listener and the advisory-lock connection. `dev/setup.ts`'s limit of 4 is the processing, media and fake roles, and stays there. Command notifications use a short HTTP-pool query. Admission and pruning share a clock that does not move backward, and the accepted-id set survives a listener reconnect. Deadlines nest: guest budget 90 s, then the worker, then the API, then the browser. On credential routes only, set the request socket timeout above the API wait so `connectionTimeout: 10000` in `intake-server/src/api/server.ts` does not drop a slow Codex command. `CodexAccount.action` is not aborted; a late reply is dropped and a committed write stays. Contracts gain the command schemas. For mutating commands only — Claude `save` and `remove`, and Codex `start`, `cancel` and `disconnect` — hold an in-process scope and `pg_try_advisory_lock` before reading the idempotency row, because a session lock on one connection is reentrant. The row check that allows the guest call happens while both are held, and they stay held until the insert commits. The worker keeps a guard for that dispatch key from the moment before the guest call until the worker process exits. A Codex `status` poll is effectful, so each logical poll has its own key too. A replay of that poll does not call the guest and stores no poll response; the next poll uses a new key. A timeout that releases the lock with no row does not let the same key call the guest again. A completed row is the only success receipt. A Codex `start` that only cancels an expired pending login is not an acknowledgement. Do not update or delete an idempotency row. Semantic bytes hold the action, revision or login id, and a token digest, never the token. Do not insert a timeout, a busy or unavailable guest, an older image, a stale revision, or an expired-attempt cleanup. A retained Codex start has no device user code. Claude's revision read is a `GET` and Codex `status` does not write an idempotency row; Codex `status` stays a `POST` with exact `Origin` and CSRF because `CodexAccount.action('status', loginId)` (`intake-server/src/agents/shared-vm/codex-login.ts`) can complete or cancel a pending login. Neither read is scheduled by live reconciliation. Do not put the token in the row, logs or the response. Keep `managementServer` listening until task 3. Public `ProviderStatus` stays without a revision or device code.

- Prerequisites: None. The paired status path is already on `main`.

- Acceptance: shared-vm-execution "Credential changes go through the paired worker", including stale revision, lost acknowledgement, replay, the same key after the guest was called, the same status poll again, the same command message again, a command already running, "Start cleans up an expired attempt", older image and a caller that is not the paired worker. "Personal Claude subscription token" and "ChatGPT sign-in for the runner" for the API path. "Status reads never change the guest" stays true for the display status. The dialog's Codex status command is separate.

- TDD approach: Baseline is the current credential and provider-status tests. RED: a paired command save that the current guest refuses or cannot route, asserted as failure before the socket exists. GREEN: the cases below pass. Refactor only within this path.

- Verification: `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`, `pnpm --filter @invimport/intake-server test`, `pnpm test:intake:process`, `pnpm typecheck:intake`, `pnpm lint:readability`.

- Risks and decisions: None beyond the design. Deadlines nest around the existing 90 s guest budget. A worker restart clears the accepted-request set and the dispatched-key guard, so a captured command can be replayed until its deadline.

- [x] 1.1 Confirm `provider-status-channel.ts` (`liveRequest`, `admit`, `REPLY_MARGIN_MS`, the shared listener), `session-worker-main.ts`, the four connections in `main.ts`, the API role's limit of 6 in `tests/support/manual.ts` and `src/dev/readonly-setup.ts`, `idempotent` in `authority.ts`, `idempotency_immutable` in `migrations/0001_foundation.sql`, `connectionTimeout` in `api/server.ts`, `tooling/deployment/bridge/relay.mjs`, `CodexAccount.perform`'s expired-start result in `codex-login.ts`, and the current `managementServer` actions against the design.

- [x] 1.2 RED: add failing tests for a paired Claude save and remove, a stale revision, a replay of a completed command that does not call the guest, the same ciphertext calling the guest once after a listener reconnect and after the clock steps backward, a retained row with a digest and no token, a retained Codex start with no device user code, a start that only cleans up an expired attempt and is not success, no plaintext token crossing the API-to-worker channel, Claude's revision read as a `GET` and Codex `status` writing no idempotency row while Codex `status` requires `POST` with Origin and CSRF, a lost acknowledgement that is not success and leaves a committed guest write in place, a Codex start and cancel, a guest reply slower than 10 seconds still reaching the client, a timeout that drops the late reply rather than cancelling the guest, an older image that refuses, a second command refused busy with nothing queued, two same-key requests that do not both call the guest, including the first API handler held after it has entered the in-process set and before it calls the guest, so the second handler does not call the guest, a timeout with no row followed by the same key on a new message that does not call the guest and is not success, a repeated Codex status poll that does not call the guest and stores no poll response, a refusal that is not inserted, and a caller other than the paired worker that is refused.

- [x] 1.3 GREEN: implement the command socket, `tooling/deployment/bridge/relay.mjs` command-socket forwarding, the AEAD channel, the worker listener on the existing status connection, the API's reply listener and lock connection, the per-route socket timeout, contracts, and intake routes. Keep the guest call outside the database transaction. Mutating commands take the in-process scope and the advisory lock before reading the row, hold both through the insert, and insert only an action-specific acknowledgement. The worker guard refuses a second guest call for a key already dispatched. The HTTP listener still answers `/personal-runner/*`.

- [x] 1.4 Refactor within the new path where it shares framing with status, without giving the status socket a mutating action.

- [x] 1.5 Run the intake unit and process tests, `pnpm contracts:check`, `pnpm typecheck:intake` and `pnpm lint:readability`. Record results and limits in the PR description.

## 2. Sign-in dialogs through the intake API

- PR delivery: PR-B.

- Outcome: Settings › Agents no longer asks for a management key. The dialogs save, remove and sign in through the intake API. `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` and `EventSource` are called only by the intake transport and the live-socket module.

- Scope and approach: `usePersonalClaudeCredential.ts` and `useChatGPTSignIn.ts` call the task 1 routes through the existing client and write gate. Drop the key field, the key pause and the Bearer header. Save and Remove stay disabled until a fresh `GET` credential read returns the revision. Keep the token shape check, the Codex serial queue, the final poll and cancel on close, and the rule that a closed dialog ignores late answers. Show the device code from the status read, not from a retained start, and keep it in dialog state. Both the `useQuery` seed (`initialData`) and the poll result omit `userCode`. `gcTime: 0` is not enough: the dialog is observing the query, and TanStack Query writes the seed before the first poll resolves. Move bootstrap in `App.tsx`, `frontend/src/context/IntakeConnection.tsx` and `frontend/src/debug/useReadiness.ts` onto the write-gate transport. Each calls `intakeClient` with that transport; none keeps the default global `fetch` in `contracts/src/client.ts`. `write-gate.ts` is then the only module that calls `fetch`, `XMLHttpRequest` or `sendBeacon`. `LiveUpdates.tsx` stays the only `WebSocket`. No module constructs an `EventSource`. The transport refuses a target outside the page origin's `/api/v1` before sending. `server.hmr: false` does not stop Vite 8.3.5 injecting `/@vite/client`. Add the plugin the design describes, in `frontend/vite.config.ts`, so the served HTML and every served module, including CSS, neither import that client nor call `import.meta.hot`, and a request for it is refused. Set `build.modulePreload.polyfill` to false. The check loads the served development modules and the production bundle, including where modulepreload is unavailable, and fails if `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` or `EventSource` is called for a target outside the page origin's `/api/v1`. Native module and stylesheet loads stay. Scanning `frontend/src` alone does not see a bundler injection. The browser abort is 5 seconds past the API socket timeout in the design. A repeated click, and each scheduled Codex poll, uses a new dispatch key. Update the settings fixtures that answer `/personal-runner/*`. Leave the dev proxy in place until task 3, unused by the dialogs. Update the sign-in steps in the root `README.md` so they no longer tell the operator to type the management key. In `[#403](https://github.com/MitchReyno/InvenTree-Importer/issues/403)`, stop saying the dialog's key was edited; keep the #403 TODO marker at the new cancel site. The revision read and Codex status stay off live-reconciliation schedulers, as `push-agent-activity-live` already requires for provider-status reads that reach the VM. These routes use the same request hook as other commands. History-id refusal lands with `push-agent-activity-live`; this task does not add a separate bypass.

- Prerequisites: Task 1 merged.

- Acceptance: app-settings "Agent settings section", including "Editing the key while signing in", plus "Subscription sign-in in a dialog" and "Closing a sign-in dialog drops its work", including "Wrong management key", "Revision read", "Device code from status" and "Device code stays out of the cache". frontend-api-access both requirements, including "Development page" and "Production bundle". Those scenario titles are carried forward on the modified requirements.

- TDD approach: RED against the current dialogs: a render that still shows a management-key field, and a source check that still finds a request API outside `write-gate.ts` and `LiveUpdates.tsx`. GREEN when both are gone, the transport refuses a foreign target, and the dialog tests drive the intake routes.

- Verification: `pnpm test:frontend`, `pnpm --filter @invimport/frontend typecheck`, `pnpm lint:frontend`, `pnpm build`.

- Risks and decisions: #403 stays. Do not store the management key, the Claude token or the device user code in the query cache.

- [x] 2.1 Confirm the task 1 routes and the current dialog tests (`AgentsSection.test.tsx`, `ChatGPTSignIn.test.tsx`, `write-gate.test.ts`).

- [x] 2.2 RED: tests that the dialogs render no management-key field, that Save and Remove stay disabled until the credential read, that a stale revision keeps the Claude dialog open, that the device code comes from status and is absent from the query cache as soon as the dialog shows it, including the seed before the next poll resolves, that closing the Codex dialog cancels a pending login and ignores a late answer, that a `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` or `EventSource` outside the transport and the live-socket module fails the source check, that the transport refuses a target outside `/api/v1`, that the served development page and its CSS modules do not import `/@vite/client`, and that the production bundle, loaded without modulepreload support, does not call `fetch` for an asset.

- [x] 2.3 GREEN: point the dialogs at the intake API, keep the device code out of the query seed and the poll result, move every remaining `fetch` onto the write-gate transport, add the source check and the transport refusal, and add the Vite plugin that keeps `/@vite/client` from running, with `build.modulePreload.polyfill` false. Pass the write-gate transport into every `intakeClient`. Update the root `README.md` sign-in steps and the #403 reached-by line. Load the development page in a browser and confirm it attempts no WebSocket except the intake live path.

- [x] 2.4 Refactor the shared dialog generation so it no longer carries a key, and re-run the surrounding Settings tests.

- [x] 2.5 Run `pnpm test:frontend`, frontend typecheck, `pnpm lint:frontend` and `pnpm build`. Attach the results to the PR description.

## 3. Remove the guest management listener

- PR delivery: PR-C.

- Outcome: The guest does not serve `/personal-runner/claude` or `/personal-runner/codex`. `pnpm dev` does not proxy those paths or forward ports 14315 and 14317. Setup and image refresh do not create or require an operator key, and they leave an existing key file in place. Architecture, deployment, the root README and `docs/development.md` describe the intake API path.

- Scope and approach: Stop `credential-main.ts` from opening `managementServer` and from requiring `/run/operator/key` and `INTAKE_OPERATOR_ORIGIN`. Remove the Vite proxy (`tooling/dev/ui.cjs`), remove `personalManagementFlag` from `tooling/dev/settings.cjs` and stop `tooling/dev.cjs` from passing `INTAKE_PERSONAL_MANAGEMENT` to the UI (and drop its `origin` and `keyFile` arguments to `startManagedVm`), and remove the SSH forwards of ports 14315 and 14317 (`tooling/dev/vm.cjs`). Update `tooling/deployment/bridge/personal-claude.sh` and `tooling/deployment/bridge/personal-codex.sh` to drop the published ports (`14315`, `14317`), `INTAKE_OPERATOR_ORIGIN`, the `/run/operator` bind mount and the `operator-key.sh` call (and stop requiring `key_file`/`origin` arguments). Keep `tooling/deployment/bridge/operator-key.sh` on disk so an older rolled-back image can still use its key file format, and leave existing key files untouched, but new setup and refresh must not call it or fail on a missing or mismatched key. In `tooling/dev/vm-provision.cjs`, remove `'operator'` from `SERVICE_MOUNTS` for `bench-claude-management` and `bench-codex-management`, drop the `INTAKE_OPERATOR_ORIGIN` / `MANAGEMENT_CONTAINERS` origin check so an origin change does not reprovision guest services, and stop `vm-provision.cjs` and `vm-setup.cjs` from creating, comparing or failing on the operator key. Update `tooling/deployment/tests/test_operator_key.py` to keep direct `operator-key.sh` coverage while asserting that `personal-claude.sh` and `personal-codex.sh` publish no ports, omit `INTAKE_OPERATOR_ORIGIN` and `/run/operator`, and succeed without touching missing or mismatched key files. Create the Claude store in `credential-main.ts` before `startStatusService` opens it read-only; today `managementServer` creates that store, and removing the listener must not leave status with no store. Keep refusing the retired name `INTAKE_PERSONAL_MANAGEMENT`, and change its hint so it is reported as unused rather than replaced by `INTAKE_RUN_AGENTS_IN_VM`. Update `intake-server/src/agents/ARCHITECTURE.md`, `frontend/ARCHITECTURE.md`, `tooling/deployment/README.md`, the root `README.md` (the operator-key file, the setup that creates it, and the SSH forward of port 14315) and `docs/development.md` (the credential tunnel and the retired-name sentence). Delete tests that exist only to drive the browser listener, and keep a test that the paths are not served. `tooling/tests/dev-ui-no-database.test.cjs` asserts the proxy; update it here. `push-agent-activity-live` still describes the direct `/personal-runner` routes: whichever of that change and this PR lands second updates the other's text. PR-C stays code and docs and does not edit `openspec/specs/`.

- Prerequisites: Task 2 merged.

- Acceptance: shared-vm-execution "No browser-facing credential listener". development-launcher scenarios for no proxy, no credential tunnel, no operator-key failure, an origin change that does not by itself reprovision, an existing key file left in place, and "Retired name" for an unused `INTAKE_PERSONAL_MANAGEMENT`. Reconciling the "VM credential management" scenario under "Processing switches select the profile" (already pending in `agent-stage-inputs-outputs`) happens in task 4, not in PR-C.

- TDD approach: RED: a dev-UI test that still sees a `/personal-runner` proxy, a launcher test that still forwards 14315, a deployment test that still expects published management ports or `operator-key.sh` refusal from `personal-claude.sh`/`personal-codex.sh`, and a setup test that still fails with `vm_operator_key_mismatch`. GREEN when those behaviors are gone. The guest process test then asserts no management listener.

- Verification: `pnpm test:dev`, `pnpm test:deployment`, `pnpm test:intake:process`, `pnpm lint:tooling`. Read the docs named in the scope against the design.

- Risks and decisions: Do not delete `operator-key.sh` or existing operator key files. Do not change the `pnpm codex:login` flow or the browser policy. That command shares the settings formatter, so the retired-name message it prints changes with the formatter. Do not edit `openspec/specs/` in PR-C.

- [x] 3.1 Confirm the proxy, forwards, `personalManagementFlag`, `SERVICE_MOUNTS`, key checks, origin reprovision and provisioning scripts against `tooling/dev.cjs`, `tooling/dev/settings.cjs`, `tooling/dev/ui.cjs`, `tooling/dev/vm.cjs`, `tooling/dev/vm-provision.cjs`, `tooling/dev/vm-setup.cjs`, `tooling/deployment/bridge/personal-claude.sh`, `tooling/deployment/bridge/personal-codex.sh`, `tooling/deployment/bridge/operator-key.sh` and `tooling/deployment/tests/test_operator_key.py`.

- [x] 3.2 RED: failing launcher, dev-UI and deployment tests for the removed proxy, forwards, published management ports, `INTAKE_OPERATOR_ORIGIN`, `/run/operator` mount and operator-key failure, plus a guest test that `/personal-runner/claude` and `/personal-runner/codex` are not served.

- [x] 3.3 GREEN: remove the listener, proxy (`personalManagementFlag`), tunnel, published management ports, `INTAKE_OPERATOR_ORIGIN`, `/run/operator` mount and `operator-key.sh` requirement from provisioning, setup and refresh. Create the Claude store before status opens it. Leave `operator-key.sh` and existing key files untouched. Report `INTAKE_PERSONAL_MANAGEMENT` as unused. Update the docs listed above, including the root `README.md` and `docs/development.md`, and the dev-UI proxy test.

- [x] 3.4 Refactor setup only as far as the key and origin checks that this task removes, and re-run the surrounding VM setup and deployment tests.

- [x] 3.5 Run `pnpm test:dev`, `pnpm test:deployment`, the intake process tier and `pnpm lint:tooling`. Note in the PR that a live provider sign-in was not run.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change's delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change route-frontend-through-intake-api`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`.

- [x] 4.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.

- [x] 4.2 Before overlap and archive, make "VM credential management" say the UI does not proxy `/personal-runner` whether or not the VM switch is on. If `agent-stage-inputs-outputs` is still active, edit that scenario in its delta `openspec/changes/agent-stage-inputs-outputs/specs/development-launcher/spec.md` and record the edit in that change's `notes.md`, so a later sync cannot copy the proxy sentence back. If that change has already synced, edit the landed scenario in `openspec/specs/development-launcher/spec.md`. Do not edit `openspec/specs/` in PR-C.

- [x] 4.3 Run `pnpm openspec:overlap --change route-frontend-through-intake-api`, then sync the delta specs into the main specs.

- [x] 4.4 Record the final open items in `notes.md`, archive the change and update the BI-035 link to the archived path.

## Delivery evidence and lifecycle follow-up

PR-A, PR-B and PR-C each get independent exact-head review and selected green CI before merge. Merge only with authorization. Record the reviewed commit and the merge in the PR description after they happen. Do not check those outcomes in this file early.

BI-035 stays Planned until the implementation is accepted and merged. The index link moves to the archive in task 4.4.
