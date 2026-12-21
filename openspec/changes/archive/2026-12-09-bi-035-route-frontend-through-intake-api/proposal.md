# Change proposal

## Problem and intended outcome

Settings › Agents asks the operator to type the personal runner management key before a Claude token can be saved or a ChatGPT sign-in can start. Those dialogs are also the only programmatic requests the frontend sends that do not go to the intake API. They `POST` to `/personal-runner/claude` and `/personal-runner/codex`. In development the UI proxies those paths to loopback ports that an SSH tunnel forwards into the guest, and the guest's management server checks the key itself.

The intended outcome:

- The sign-in dialogs no longer ask for a management key. Saving or removing a Claude token, and starting, polling, cancelling or disconnecting a ChatGPT sign-in, are intake API commands.
- Every programmatic request the frontend makes, including the live WebSocket, goes to the intake API on the page's own origin.
- The dev proxy, the credential-port tunnel and the guest's browser-facing management listener are removed. The guest accepts credential changes only from the paired session worker.

## Change identity and linked items

Change name: `bi-035-route-frontend-through-intake-api`. Branches use a bundle suffix, for example `feat/route-frontend-through-intake-api-commands`; subjects follow `feat(route-frontend-through-intake-api): …`.

Linked item: [BI-035](./), planned here.

## Current behavior and evidence

**The dialogs talk to the guest.** `usePersonalClaudeCredential` and `useChatGPTSignIn` post to `/personal-runner/claude` and `/personal-runner/codex` with the typed key as a Bearer token (`frontend/src/components/agents/usePersonalClaudeCredential.ts`, `useChatGPTSignIn.ts`). The guest's `managementServer` (`intake-server/src/agents/shared-vm/credential-http.ts`) accepts only `POST` on those paths, and only when the Origin matches and the Bearer key matches. It listens on `0.0.0.0` ports 14315 and 14317 (`credential-main.ts`). The key is read from `/run/operator/key`.

**The intake API is not on that path.** In development, Vite proxies the two paths to those ports when personal management is on (`tooling/dev/ui.cjs`), and the launcher forwards `127.0.0.1:14315` and `127.0.0.1:14317` into the guest (`tooling/dev/vm.cjs`). A packaged install is documented to route the same paths through a private tunnel (`tooling/deployment/README.md`).

**Status already uses the paired worker.** `GET /api/v1/agents/provider-status` asks the session worker, which reads each credential process on a status-only socket that accepts only the paired worker and has no mutating action (`intake-server/src/agents/shared-vm/provider-status.ts`). The browser answer carries no token and no credential revision (`contracts/src/agents.ts`). The guest's own status answer does include Claude's revision; the display mapping drops it, so the public read cannot be used to save. The dialog therefore does a separate key-protected `status` read to learn the revision before Save or Remove.

**Codex sign-in is a long guest call.** One Codex action can run up to four provider RPCs of about 20 seconds each. The dialog allows about 90 seconds and queues calls so the guest sees one at a time. Closing the dialog takes one final poll, completes a login already approved, and cancels one still pending. A cancel can hit a login another tab started (the #403 TODO marker in `useChatGPTSignIn.ts`).

**Everything else the page fetches is already the API.** Other `fetch` calls and the live socket (`/api/v1/live`) stay on `/api/v1`. Images and downloads do too. Vite's development client and the production modulepreload polyfill are injected beside those calls; this change treats them as programmatic requests and removes them. The page also offers links the operator clicks: the InvenTree target URL, OpenAI's device-code page, ChatGPT's security settings, and agent-cited web pages the contract accepts. The app does not fetch those URLs.

**The app's own authority is origin and CSRF.** Access is single-operator development mode, not a verified login (`openspec/specs/access-identity/spec.md`). The management key is the extra check in front of credential changes. The earlier UI polish rejected remembering the key in the browser, because anyone using the page would then hold credential-change authority (`openspec/changes/archive/2026-12-07-bi-020-polish-ui-styling-and-loading/design.md`).

## Scope and non-goals

Included:

- Intake API commands for the Claude token and the ChatGPT sign-in, carried to the guest by the paired session worker on a command endpoint separate from the status-only socket.
- Settings dialogs that collect no management key. Save and Remove wait for a fresh credential read that returns Claude's revision. The Codex dialog still shows the device code and still finishes or cancels a login when it closes.
- A frontend rule that `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` and `EventSource` are called only by the intake transport and the live-socket module, and only for the intake API on the page origin. The transport refuses any other target before sending. Bundle assets, including lazy-loaded chunks, stay ordinary loads.
- Removal of the `/personal-runner` proxy, the SSH forwards of ports 14315 and 14317, and the guest HTTP management listener.
- Setup and image refresh stop requiring the operator key. Existing key files are left in place and are not deleted.
- Docs: `intake-server/src/agents/ARCHITECTURE.md`, `frontend/ARCHITECTURE.md`, `tooling/deployment/README.md`, the root `README.md`, `docs/development.md` and the reached-by line in `[#403](https://github.com/MitchReyno/InvenTree-Importer/issues/403)`.

Not included:

- A verified human login, or any new second factor. Credential changes use the same origin and CSRF gate as other Settings commands. That is the accepted authority change.
- Proxying links the operator clicks. InvenTree, the ChatGPT device page, ChatGPT security settings and agent-cited web pages stay navigation.
- Changing what the public provider-status read returns. It stays display-only, with no revision and no device code.
- Fixing #403. Closing a dialog can still cancel a ChatGPT login another tab started.
- `pnpm codex:login`. That command signs the host Codex CLI in and does not call the guest management listener.
- Deleting operator key files already on disk. An older guest image can still find one if it is rolled back onto a machine that has it.

Compatibility: the intake server, the frontend and the runner image ship together. An older guest image has no command endpoint, so a credential change fails and changes nothing; status pills keep working. When `pnpm dev` manages the VM, it already rebuilds a stale runner image before the relays start. An unmanaged VM is warned and left on the stale image. A setup made after this change has no operator key, so rolling its guest image back to one that still serves the management listener needs a key created again.

## Reuse and dependency assessment

The paired status path is the mechanism to extend: the credential process, the coordinator, the session worker and `GET /api/v1/agents/provider-status` already cross into the guest without a management key. The command gate already used by Settings (exact Origin, CSRF, idempotency key) is the browser's authority. No new runtime dependency is warranted. A proxy, gateway or auth library would sit beside this path rather than replace it, and would add a trust boundary this change is removing. Checked 2026-12-08 against `intake-server/src/agents/shared-vm/provider-status.ts`, `credential-http.ts`, `frontend/src/lifecycle/write-gate.ts` and `openspec/specs/access-identity/spec.md`. No package manifest change is involved.

| Option                                                                                                                       | Goal fit and strengths                                                                                                                                                           | Limitations, risks and total adoption cost                                                                                                                                                                                                                                                  | Primary evidence and date checked                                                                                                      | Unknowns / proof of fit                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Extend the paired worker with a sibling command endpoint, and authorize the browser through the existing intake command gate | Meets both goals. The key never enters the browser or the intake server. Status stays read-only. Same Origin, CSRF and idempotency rules as other commands for mutating actions. | The guest image, API and frontend must move together. Codex commands need their own deadline, longer than the status read, and the API-to-worker channel must encrypt payloads and avoid pinning a database pool connection. The intake server handles the token in memory for one request. | Existing status socket and display mapping, 2026-12-08. `provider-status.ts`, `provider-status-channel.ts`, `contracts/src/agents.ts`. | The command deadline, encrypted API-to-worker channel, and idempotent replay record are specified in the design and proved by tests; they are not built yet. |
| Keep the guest HTTP listener and have the intake server attach the management key                                            | The UI could stop asking.                                                                                                                                                        | The server would store the key, the listener would stay on `0.0.0.0` in the guest, and a misconfigured tunnel would still be a second backend.                                                                                                                                              | `credential-main.ts` binds `0.0.0.0` and reads `/run/operator/key`, 2026-12-08.                                                        | Rejected.                                                                                                                                                    |
| Remember the key in the browser                                                                                              | No server change.                                                                                                                                                                | Anyone who can use the page, or a script running in it, can change credentials. Already rejected for the status work.                                                                                                                                                                       | Archived polish design, 2026-12-07.                                                                                                    | Rejected.                                                                                                                                                    |

Recommendation: extend the paired worker. The status socket stays read-only. Credential changes use a separate paired endpoint. The browser calls only the intake API.

## Capabilities

### New capabilities

- `frontend-api-access`: the running frontend's programmatic requests go only to the intake API. Operator-activated links stay navigation.

### Modified capabilities

- `app-settings`: the sign-in dialogs no longer ask for a management key, and they change credentials through the intake API.
- `shared-vm-execution`: Claude token changes and ChatGPT sign-in go through the paired worker. The guest no longer serves a browser management listener.
- `development-launcher`: `pnpm dev` no longer proxies or tunnels the credential ports, and setup and image refresh no longer require the operator key.

## Impact and dependencies

- Frontend: `usePersonalClaudeCredential.ts`, `useChatGPTSignIn.ts`, their dialogs and tests, `lifecycle/write-gate.ts`, `frontend/ARCHITECTURE.md`.
- Intake server: a credential-command route and worker channel beside `provider-status`, the guest credential process, `agents/ARCHITECTURE.md`.
- Tooling: `tooling/deployment/bridge/relay.mjs`, `tooling/deployment/bridge/personal-claude.sh`, `tooling/deployment/bridge/personal-codex.sh`, `tooling/deployment/tests/test_operator_key.py`, `tooling/dev.cjs`, `tooling/dev/settings.cjs`, `tooling/dev/ui.cjs`, `tooling/dev/vm.cjs`, `tooling/dev/vm-provision.cjs`, `tooling/dev/vm-setup.cjs`, deployment README, launcher tests.
- Contracts: request and response schemas for the credential commands. The public `ProviderStatus` schema stays as it is.
- State: no database migration. An in-flight mutating command holds a session advisory lock, then inserts an idempotency row only after an action-specific acknowledgement. The row holds the outcome and new revision, or the Codex state and login id, and never the token or the device user code. A refusal, including a start that only cleans up an expired attempt, is not inserted. Claude's revision read is a GET and Codex `status` writes no idempotency row. The Claude token remains only in the guest store. The device code is dialog state, not a cached poll result. The API opens its reply listener and its lock connection inside the API role's existing limit of 6.
- Prerequisite: the paired provider-status path from BI-020 is merged. `bi-022-agent-stage-inputs-outputs` already modifies "Processing switches select the profile", so this change does not copy that requirement while that delta is pending. PR-C stays code and docs. Task 4 edits that change's "VM credential management" scenario in its own delta, and records the edit in its `notes.md`, or edits the landed text if that change has already synced. `bi-028-push-agent-activity-live` still describes the direct `/personal-runner` routes; whichever lands second updates the other, including `tooling/tests/dev-ui-no-database.test.cjs`. Other active changes touch the same capabilities on different requirements; sync order does not merge those texts.

## Open decisions and assumptions

No unresolved material question.

Assumptions, recorded rather than left open:

- "All connections and requests" means programmatic requests the frontend makes (`fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, `EventSource`), including the hot-reload socket the development server would otherwise inject. Those calls stay in the intake transport and the live-socket module. Links the operator clicks are not requests the app makes, and bundle assets are not either.
- Anyone who can send a Settings command can change subscription credentials. The management key is not replaced with another secret in the page.
- Existing operator key files stay on disk, unused by the new image, so an older image rolled back onto that machine can still start. New setup does not create a key.
