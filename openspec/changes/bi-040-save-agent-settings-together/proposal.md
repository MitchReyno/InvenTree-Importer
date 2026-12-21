# Save agent settings together

## Problem and intended outcome

Settings › Agents saves each switch about 600 ms after it changes, and saves each credential the moment its dialog confirms. Every intermediate state therefore reaches the server, and the page has to stop the operator from creating invalid ones:

- the page refuses switches at the control;
- it quietly resets steps and the default provider;
- it shows a save status for each subsection.

The server still accepts some states the page forbids, such as every provider off. The provider cards carry long help text and a stack of status lines, and an operator who breaks their only working provider learns about it only when a step fails.

After this change, Settings › Agents edits a draft and saves it with one page-level **Save** and **Discard**, as approved in the Bench Intake Redesign design S3 (canvas v235). The design keeps S2's card layout and S1's dialog instructions. The outcome:

- **Credentials are checked, then held.** A new subscription token, API key or ChatGPT sign-in is checked on the agent VM. The VM holds it, unused, until the page saves. Removing a token or key, or signing out, is also held until Save.
- **Save is all or nothing for the page.** Save checks the whole page and refuses it with every problem listed when:

  - no provider is on;
  - a provider is on without a credential for its sign-in method or without a default model;
  - the default provider is off;
  - a step names a provider that is off.

  Otherwise the held credentials and the settings are saved together, in one transaction under one revision check.
- **Nothing changes without the operator.** Turning a provider off doesn't reset its steps or the default provider. Only an operator action turns a provider off, never a status check.
- **Claude subscription tokens are checked, and list their models.** A Claude subscription token is checked against Anthropic's models endpoint, and the agent VM reads Claude's subscription model list from the same endpoint. A setup token then lists Claude's models by exact ID, with their effort levels, instead of falling back to the built-in list.
- **API keys move into Settings.** Claude and OpenAI API keys are entered and checked in Settings and kept privately on the agent VM, like the subscription token. Today they come only from the host worker's environment.
- **An app-wide strip warns when agents can't run.** Every page shows a strip under the masthead in either of two cases:

  - no provider can run agents;
  - the default provider is on but can't run, so Default steps will fail.

  The strip uses known facts only and links to Settings › Agents.
- **The cards are calmer.** Each card keeps a fixed height. Explanations sit behind help buttons, and the Codex subscription sign-in has a Sign out action.

The other Settings pages keep saving as they change, and Pause all agents stays immediate.

## Change identity and linked items

- Change: `bi-040-save-agent-settings-together`
- Legacy ID: [BI-040 — Save agent settings together](.openspec.yaml)
- Design: Bench Intake Redesign canvas boards:

  - "Settings › Agents › Claude/Codex Authentication Modals" (S1);
  - the provider-card board (S2);
  - "Proposal · Settings › Agents with one Save (S3, second version of S2)", approved at v235.

  The design log entry for 2026-12-09 records the approval.
- Known issues addressed:
  - Fixed: #402, #496 and #502.
  - Fixed in PR-C by bounding pool, lock and receipt writes to the route deadline: #475.
  - Fixed when the specs sync in PR-Z: #404. The shared VM's API-key routes get real lists, and "Models listed from each provider" is reworded to match the host and Codex API-key reads.
  - Related, not claimed fixed: #495, #519, and #405. #495's commands are replaced, but the hold commands that replace them still cannot say a failure came before any effect, so it stays open with its text updated. Setup-token lists come from the models endpoint, so the `not_listed` path #405 asks to see live becomes a fallback. It still ships, and no planned check exercises it live, so the issue stays open with its text updated.
- Builds on BI-035 (`bi-035-route-frontend-through-intake-api`, Done), which routes credential changes through the intake API and the paired session worker.

## Current behavior and evidence

**Saving**

- Each subsection has its own React Hook Form wrapper (`frontend/src/components/settings/agents/useSubsectionForm.ts`) with two save channels: autosave for controls and an explicit Save for text.
- One serial queue per page (`save-queue.ts`) debounces autosaves by 600 ms and resends unanswered saves after 1, 2 and 4 seconds.
- Every save sends the whole `AgentSettingsUpdate` through `PUT /api/v1/agent-settings` (`contracts/src/agents.ts:102-120`). The request carries `expected_revision` and a `save_id` the server keeps a receipt for (`intake-server/src/agents/settings.service.ts`).

**Refusals before a save**

- At the control, the page refuses turning off the last provider and turning a provider on without a valid model (`ProvidersAndSteps.tsx:84-107`).
- On dispatch, `withUsableProviders` silently moves the default provider and resets steps (`settings-fields.ts:153-172`).
- The server refuses an off default provider and steps on an off provider. It accepts every provider off (`settings.service.ts`).

**Credentials**

- Credential changes take effect when the dialog confirms them: Claude token save and remove (`ClaudeTokenDialog.tsx`), and ChatGPT sign-in, cancel and disconnect (`ChatGPTSignInDialog.tsx`).
- They travel through the intake API's credential commands (`intake-server/src/agents/credential-commands.service.ts`), sealed Postgres notifications and the paired worker, to the guest credential processes (`intake-server/src/agents/shared-vm/credentials/credential-command.ts`).
- A Claude token gets only a shape check (`^sk-ant-oat01-…`) before it is stored in the guest's SQLite store under a revision compare-and-swap (`claude-credential.ts`).
- The Claude management container, which runs these commands, sits on Docker's default network and has no egress socket. Only the catalogue container reaches Anthropic, through the Anthropic-only egress socket (`tooling/deployment/bridge/personal-claude.sh`).
- A ChatGPT sign-in is staged in `/run/codex-state/login-*` and renamed onto `/run/codex-state/account` as soon as the device flow completes (`codex-login.ts:531-583`).

**API keys**

- There is no API-key route, store or dialog. Keys come only from `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` in the worker environment (`intake-server/src/agents/environment.ts:84-91`).
- The shared-vm-execution spec says no API key reaches the guest, so a VM profile's API-key route has no key at all and lists only the built-in models (`model-catalog/readers.ts:387-396`).
- `SignInHelp.tsx` tells the operator to set host environment variables, even on VM profiles (#402).

**Claude subscription model lists**

- The guest's catalogue container starts the pinned Claude CLI with the saved token and reads `models[]` from its `initialize` answer (`shared-vm/credential-catalog.ts`).
- For a setup token, the CLI names only aliases. The worker records that as `not_listed`, and Settings shows the built-in list with "Claude doesn't list models for a setup token" (`model-catalog/readers.ts:88-96`; app-settings "A provider that lists no models for its sign-in"). Whether that path stores and shows correctly has not been seen live (#405).
- Mitch confirmed that `GET https://api.anthropic.com/v1/models` with `Authorization: Bearer <token>`, an `anthropic-version` header and no beta header answers a subscription token with the full list: exact IDs, display names, per-level `capabilities.effort` and lifecycle. He tested an interactive login on 2026-12-04 and a `claude setup-token` token by 2026-12-10. Host Claude API-key lists already use that endpoint with `x-api-key` (`hostClaudeApiReader`).

**Status and warnings**

- Provider status reports only whether a credential is stored or signed in (`contracts/src/agents.ts:300-373`). A credential the provider refused shows only as the separate "Last session couldn't sign in" line, taken from the latest subscription session (`sign-in-failures.service.ts`).
- Nothing outside Settings warns that agents can't run. The app shell's alert block (`frontend/src/App.tsx:694-718`) holds only connection and write-block notices.

## Scope and non-goals

**In scope**

- One page-level Save and Discard for Settings › Agents. It covers providers, the default provider, steps, sessions at once, lots per session, instructions, step instructions, the description style, tag suggestions and web research. It comes with the leave prompt and with save, failure, conflict and expiry states.
- Whole-page validation, shared by the page and the server. The server also refuses no provider on and a provider on without a credential for its sign-in method.
- Held credentials on the agent VM:
  - check-and-hold commands for a Claude subscription token, a Claude API key, an OpenAI API key and a ChatGPT device sign-in;
  - held removal and sign-out;
  - a one-hour hold expiry;
  - swap on Save, with sessions already running keeping the credentials they started with.
- A checked Claude API key or subscription token shows the models its check listed before Save, and the save keeps that list for the new version until the regular read replaces it (decision 15, #1013).
- Claude subscription tokens checked with Anthropic's models endpoint, and the shared VM's Claude subscription model list read from that endpoint with the saved token. If Anthropic stops accepting subscription tokens there, the list falls back to today's CLI read and the check to a shape-only hold.
- API keys kept on the agent VM and injected only into API-key turns. This reverses the shared-vm-execution rule that no API key reaches the guest. The change adds Codex egress to `api.openai.com` for API-key turns and checks, and model-list reads for API-key sign-ins in the guest.
- The S2/S3 card layout: fixed height, a fixed-height header in every state, explanations behind help buttons, a Sign out action for ChatGPT, and the S1 dialog instructions.
- The default-provider control greys out providers that are off without changing its value, and the page warns prominently instead.
- An app-wide agent readiness strip under the masthead on every page, from one server read.

**Non-goals**

- Autosave on the other Settings pages is unchanged.
- Pause all agents stays an immediate command, outside the page save.
- API keys on the host profile (`native-agent/2`) stay in the worker environment. The dialogs there explain this and store nothing.
- No automatic fallback between sign-in methods, providers or models. A step whose credential is refused fails, as today.
- Sessions already queued keep their sealed provider, method and model; each new dispatch, including a queued session's next turn, uses the credential version in use at that moment. A running turn keeps the version it started with. Nothing re-seals or restarts them.
- No billing, spend or quota display.
- A subscription token calls no Anthropic endpoint except the models list. The host profile's Claude subscription list stays on the host CLI, which keeps its own sign-in.
- No change to how a batch copies new-batch instructions or tag defaults at creation.

## Reuse and dependency assessment

| Need                                     | Option                                                                                                                                                                                                                               | Decision                                                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Whole-page save with conflict detection  | The existing `PUT /api/v1/agent-settings` already sends the whole object with `expected_revision` and a receipt-backed `save_id`                                                                                                     | Reuse. Extend the body with the held credential changes rather than add a second save route.                                                                                                                                                         |
| Page draft, dirty state and leave prompt | React Hook Form (already a dependency) and the app navigation guard (`useDirtyForms`, `useReportDirty`)                                                                                                                              | Reuse: one form for the page replaces the per-subsection wrappers and the save queue.                                                                                                                                                                |
| Credential transport to the guest        | BI-035's credential-command channel (sealed notifications, paired worker, dedicated TLS command connection)                                                                                                                          | Reuse. Add check, `list` and `delete` commands over credential versions (design decisions 3 and 4). Today's commands stay until PR-D2c removes them with the intake routes that call them; PR-D2b removes the browser's calls to those routes first. |
| Hold storage on the guest                | The Claude SQLite store; Codex's staged `login-*` homes and sign-in generation                                                                                                                                                       | Replace with credential versions, one directory per kind; Postgres records which version is in use, and each turn mounts only its version (design decision 3). Today's store and `account` home are imported as the defaults.                        |
| API-key checks                           | Each provider's models endpoint (`GET /v1/models` on Anthropic and OpenAI), which `model-catalog/readers.ts` already calls on the host                                                                                               | Reuse the request shape in the guest. It needs no new package and starts no model request.                                                                                                                                                           |
| Claude subscription-token check          | Anthropic's `GET /v1/models` with the token as a Bearer credential, which Mitch confirmed answers a setup token. The CLI `initialize` read was the other candidate, but it may not contact Anthropic and can't tell a revoked token. | Reuse the models request shape with a Bearer header. Task 1 confirms the answers for a valid, revoked and malformed token. Fall back to a shape-only hold only on Anthropic's answer that the endpoint takes no OAuth tokens.                        |
| Claude subscription model list           | The same endpoint and paging as `hostClaudeApiReader`, normalised by `claudeApiModels`; or today's CLI `initialize` read                                                                                                             | Read the models endpoint in the guest with the saved token. Keep the CLI read as the fallback.                                                                                                                                                       |
| App-wide warning                         | The app shell alert block in `App.tsx` and the existing provider-status read                                                                                                                                                         | Reuse the shell slot, with one new server read that combines settings, status and the latest sign-in failure.                                                                                                                                        |
| New packages                             | None needed                                                                                                                                                                                                                          | None.                                                                                                                                                                                                                                                |

## Capabilities

### New Capabilities

None. The behaviour extends existing capabilities.

### Modified Capabilities

- `app-settings`:
  - The Agent settings section moves to a page-level Save.
  - Autosave on Settings › Agents and the separate text Save are replaced.
  - The sign-in dialogs check and hold credentials, and API-key dialogs are added.
  - Turning a provider off no longer resets choices.
  - Settings changed in another tab or window ask the page to reload; nothing is merged.
  - Each credential is shown one way across the card, the dialogs, the Save bar and the leave prompt.
  - The default-provider warning and the app-wide agent readiness strip are added.
  - The setup-token built-in list becomes the fallback for when Anthropic's models endpoint refuses subscription tokens.
  - A refused sign-in shows behind a help button in the credential row, so the card keeps its fixed height.
- `shared-vm-execution`:
  - The personal Claude token, ChatGPT sign-in and credential-command requirements change to check and hold versions, with a page save choosing the version in use.
  - API keys may be kept in the guest for API-key turns.
  - Model lists are read in the guest for API-key sign-ins, and Claude's subscription list is read from Anthropic's models endpoint.
  - A new held ChatGPT sign-in replaces this database's own pending held one, so a sign-in whose cancel was lost cannot block the next.
- `live-updates`: the live socket gains an `agent_settings` frame carrying the settings revision, so a page learns of a save made elsewhere.
- `provider-runtime`: the authentication route takes a VM profile's API key from the guest store rather than the worker environment.

## Impact and dependencies

**Contracts (`contracts`)**

- `AgentSettingsUpdate` gains held credential changes.
- New check, hold and release request and response schemas, and a readiness read.
- The save, remove and disconnect credential commands are removed.

**Intake server**

- `agents/settings.service.ts`: whole-page validation, the one-transaction save writing the in-use rows, and the `page_save` marker gate; a clean-up module that deletes unused versions.
- `agents/credential-commands.service.ts`: the check, `list` and `delete` commands.
- `agents/routes.ts`: a Check again route taking the method and version; the status GET loses `refresh`.
- `model-catalog/model-catalog.service.ts` and `worker.service.ts`: VM list rows keyed by credential version, and reads due for every version in use, or the observed default where none is chosen; held versions are never read.
- A new guest service, `bench-turn-keeper`, that creates and removes every turn container and journals each run.
- `agents/routes.ts`: the readiness route.
- `agents/environment.ts` and `shared-vm/native-turn.ts`: guest API keys.
- `model-catalog`: API-key reads in the guest, and `guestReader` taking the list's source (`api` or `cli`) from the guest's answer.
- `shared-vm/credential-catalog.ts`: the Claude reader calls the models endpoint with the saved token, falling back to the CLI read.
- Guest credential processes (`shared-vm/credentials/credential-command.ts`, `claude-credential.ts`, `codex-login.ts`) and a new guest key store.
- A migration adding hold records, the in-use rows and each VM attempt's credential version.

**Deployment**

- `tooling/deployment/bridge/guest-egress.py`: Codex API-key hosts.
- `tooling/deployment/bridge/personal-claude.sh` and the Codex counterpart: new version directories, mounted only into their provider's management container (and the Claude catalogue container, read-only), and the egress socket for Claude's checks.
- `tooling/deployment/bridge/tool-turn.sh` and the relay's plain turns: each turn mounts only the credential version its start line names, through the turn keeper, which holds it until the turn's containers are gone.
- The guest image and its bridge scripts.
- A guest image refresh is required, from the same commit as the app; `vm:setup` drains running turns first. The app and guest move to this change together: a mismatched pair refuses credential changes as "Agent VM needs an update", and rolling back across this change rolls back both (decided with Mitch on 2026-12-10, scoped to this change only).

**Frontend**

- `components/settings/AgentsSection.tsx` and `components/settings/agents/*`: one page form, the sticky Save bar, card layout and help popovers.
- `components/agents/*`: dialogs that check and hold.
- `App.tsx`: the readiness strip.
- Removal of `save-queue.ts`, `useSettingsSave.ts`'s autosave paths and `AgentAutosaveStatus.tsx`.

**Docs**

- `docs/development.md` and `intake-server/src/agents/ARCHITECTURE.md`: API keys are no longer only in the environment.
- The frontend and intake-server architecture documents.

**Prerequisites**

- BI-035 is Done.
- No other change must merge first. `bi-034-catch-version-skew-early` may land first. If it does, hold support is advertised through its capability map; otherwise the credential endpoint's own version answer is used (see design).

## Open decisions and assumptions

**Saving across the app and the agent VM**

- Decided with Mitch on 2026-12-10: the guest keeps credential versions and Postgres records which one is in use, so a save is one Postgres transaction (design decisions 3 and 4). This replaced first an apply-then-undo design and then a two-phase commit, after review rounds kept finding crash and lost-reply cases in both.

- Decided with Mitch on 2026-12-10, after review rounds 7 to 9 kept finding cases in the same three classes:
  - one guest service, the turn keeper, creates and removes every turn container and journals each run until Docker answers (design decision 7);
  - a save makes no guest call (design decision 4);
  - VM model lists are keyed by credential version (design decision 6).

- Decided with Mitch on 2026-12-10: this change doesn't support mixing app and guest versions across it. Its protocols get new version names, a mismatched pair refuses the new behaviour, and rollback across it moves both sides. This applies only to this change (design decision 10).

**Claude subscription tokens**

- Decided with Mitch on 2026-12-10: a subscription token is used against Anthropic's `GET /v1/models`, both to check it and to list Claude's subscription models, in this change. He parked the idea on 2026-12-04 because Anthropic's terms limit subscription OAuth to "ordinary use of Claude Code and other native Anthropic applications". He has now accepted that grey area for his personal use.
- He confirmed that a `claude setup-token` token gets the full list. Task 1 confirms the answers the code relies on.
- Fallbacks he chose, used only when Anthropic answers that the endpoint takes no OAuth tokens, recognised by an answer pinned from a recorded live reply. If none can be recorded, the fallback ships disabled and every 401 or 403 is a refusal:
  - the list falls back to the CLI `initialize` read, with today's `not_listed` built-in list for a setup token;
  - the check falls back to a shape-only hold, and the dialog says "Checked when a session first uses it".

**API keys**

- Assumption: an Anthropic or OpenAI key that answers `GET /v1/models` can run turns. A key with no model access, or no credit, fails at its first turn. That is a known fact the card and strip then show.
- Decided with Mitch on 2026-12-09: API keys are in scope and are kept on the agent VM, reversing "no API key reaches the guest".

**Readiness strip**

- Decided with Mitch on 2026-12-09: the strip's second line covers the default provider being on but unable to run. "Default provider is off" can no longer be saved.

**Fresh setup**

- Accepted trade-off: on a fresh setup, nothing on the page can be saved until one provider is on with a credential.
- The operator can add that credential in the same save, so instructions written first aren't lost.
