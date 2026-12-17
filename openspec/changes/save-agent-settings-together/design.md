# Design assessment

## Context and grounding

This change crosses all three applications:

- the Settings › Agents frontend;
- the intake server's settings save, credential commands and status reads;
- the guest credential processes on the agent VM, with their egress and image.

It also replaces a save model the frontend has invested in: a queue of debounced autosaves with resends and per-subsection status. The complexity is high because one Save must change both a Postgres row and secrets held on another machine, and report honestly when it can't tell which happened.

### What exists today

**Settings save**

- The whole object is sent by `PUT /api/v1/agent-settings` with `expected_revision` and `save_id` (`contracts/src/agents.ts:102-120`).
- The server serializes saves per scope with an advisory lock. It refuses a stale revision with 412, and keeps a receipt per `save_id` (payload digest, base revision, new revision) written in the save's own transaction (`intake-server/src/agents/settings.service.ts`, `schema.ts:65-74`).
- Receipts are pruned to 200 per scope and 7 days. A resend older than the pruning watermark answers `save_outcome_unknown`.

**Validation**

- `checkAgentSettings` refuses an enabled provider without a valid model, an off default provider, and steps on an off provider. It accepts every provider off (`settings.service.ts`).
- The frontend refuses more at the controls and silently normalizes on dispatch (`ProvidersAndSteps.tsx:84-107`, `settings-fields.ts:153-172`).

**Frontend save stack**

- `useSubsectionForm` gives one React Hook Form per subsection, with `auto` and `text` channels (`frontend/src/components/settings/agents/useSubsectionForm.ts`).
- `createSaveQueue` serializes and debounces saves per page (`save-queue.ts`).
- `useSettingsSave` maps server codes to `conflict`, `unresolved` and `invalid`.
- `useDirtyForms` feeds the app navigation guard and flushes the queue before leaving.

**Credential path (BI-035)**

1. `credential-commands.service.ts` takes an advisory lock and keeps a receipt keyed by idempotency key.
2. It sends an AES-GCM sealed request over `bench_credential_command_request/reply` notifications.
3. The session worker carries it over a dedicated TLS command connection.
4. The guest credential process serves it on `/tmp/bench-status/command.sock`.

Each change takes effect at once:

- **Claude:** a SQLite store with a revision compare-and-swap (`shared-vm/claude-credential.ts`). Turns read the token at start and pass it as `CLAUDE_CODE_OAUTH_TOKEN` (`environment.ts:66-74`).
- **Claude's management container** runs these commands on Docker's default network, with no egress socket mounted (`tooling/deployment/bridge/personal-claude.sh`).
- **Codex:** a device sign-in runs in a staged home `/run/codex-state/login-*`. When status sees completion, it is renamed onto `/run/codex-state/account`, after `recordSignInChange` bumps a sign-in generation (`codex-login.ts:531-583`). Disconnect calls `account/logout` and renames `account` away.

**API keys**

- They are read from the worker environment only (`environment.ts:84-91`).
- On shared-VM profiles the guest's environment has none, and the spec forbids sending one.
- Codex egress allows only `auth.openai.com` and `chatgpt.com` (`tooling/deployment/bridge/guest-egress.py:28-29`).

**Claude subscription model lists**

- The `bench-claude-catalog` container has no network except the Anthropic-only egress socket. It starts the pinned CLI with the saved token and reads `models[]` from `initialize` (`shared-vm/credential-catalog.ts`).
- A setup token gets aliases only. The worker's `guestReader` records them as `not_listed`, and Settings shows the built-in list (`model-catalog/readers.ts:88-96`). The guest answer carries no source, so `guestReader` always reports `cli`.
- `hostClaudeApiReader` already pages `GET /v1/models` (`limit=1000`, `after_id`, at most `MAX_ANTHROPIC_PAGES`). It maps 401 and 403 to `signed_out` without reading the body, and `claudeApiModels` keeps exact IDs, names and per-level efforts.

**Status**

- `GET /api/v1/agents/provider-status` reads the guest status socket with a 5-second cache (`provider-status.service.ts`).
- Claude reports only whether a token is stored. Codex reports its last `account/read`.
- Refusals are seen only as `last_sign_in_failure` from the latest subscription session (`sign-in-failures.service.ts`).

**App shell**

- The app-wide alert block sits inside `<Main>` after `<AppMasthead>` (`frontend/src/App.tsx:694-718`).
- There is no live topic for agent settings, and the query client doesn't refetch on focus (`frontend/src/queries/client.ts:27`).

## Goals and constraints

The goal is the behaviour in [the proposal](proposal.md) and the delta specs:

- [app-settings](specs/app-settings/spec.md);
- [shared-vm-execution](specs/shared-vm-execution/spec.md);
- [provider-runtime](specs/provider-runtime/spec.md).

**Constraints**

- Secrets never reach the app database, the browser after the check request, logs, receipts or notifications in clear. The existing sealed channel stays the only transport.
- One save is all or nothing as the operator sees it. Where the server can't know, it says so and never sends a second, different save.
- Running turns keep the credentials they started with.
- Only an operator action changes a provider's switch, the default provider or a step.
- The other Settings pages and Pause all keep their current behaviour.
- An app and guest from different sides of this change refuse its new behaviour as outdated, rather than half working (decision 10).

## Decisions and alternatives

### 1. One page form replaces the subsection forms and the save queue

The page gets one React Hook Form whose values are the whole `AgentSettingsUpdate` draft plus the held credential references. Its default values are the loaded settings.

- `isDirty` and `dirtyFields` drive the Save bar, its change count and the field marks.
- Save builds one request from the form values and awaits it. There is no debounce, no automatic resend and no queue.
- The navigation guard is told about dirty changes from input events, as the frontend guidelines require (`useReportDirty`).
- Leaving within the app asks "Discard N unsaved changes?".

The following are removed with their tests replaced by page-level ones:

- `save-queue.ts`;
- the `auto` and `text` channels;
- `AgentAutosaveStatus.tsx`;
- per-subsection `SaveBar.tsx`;
- `withProvidersKept` and `withUsableProviders`.

**Rejected alternatives**

- *Keep subsection forms and add a page bar that flushes them all.* This keeps two save models and the queue's ordering problems, and can't refuse a page that is invalid only as a whole.
- *Hold the draft in a custom store.* React Hook Form already owns dirty state and is the frontend standard.

**Trade-off:** a lost answer is no longer resent automatically. The operator sees "Couldn't confirm" and chooses Try again, which resends the same `save_id`, answered by its receipt if it saved. **The unsettled save stays frozen.** While a save's outcome is unconfirmed, the page keeps its payload and `save_id` unchanged, and keeps later edits apart from them. Save is disabled until Try again settles it, or Reload replaces it after a `save_outcome_unknown`. Once settled, the later edits are applied on top of the settings it produced, and only then can a new save, with a new `save_id`, be sent. A confirmed replay answers only the revision (`contracts/src/agents.ts:111-120`), so the page then reads the settings; a failed read shows the save as saved and offers Reload, never a failed save.

### 2. One save request carries the settings and the credential changes

`AgentSettingsUpdate` gains `credentials`: for each provider and sign-in method, either nothing, `{ hold_id }` or `{ remove: true }`. Codex subscription's removal is a sign-out. The server validates the page as it would be after the save. For that check:

- a provider "has a credential" for its method if a hold is named, or if the credential in use for that method (decision 4) isn't being removed and is known to be present. On a VM profile, presence comes from the in-use row, or, while there is none, from the guest status of its default. On the host profile, `native-agent/2`, it's the presence of the key in the worker environment, read as a boolean that never carries the key;
- an unknown status doesn't block the save: only a credential known to be missing does, as today's server check does;
- the hold must be known to the server, `held`, unexpired, and of that provider and method.

**Rejected alternative:** *a separate "commit credentials" call before the settings save.* Two requests from the browser can't be all or nothing, and the second can be lost after the first applied.

### 3. The guest keeps credential versions; Postgres says which one is in use

Mitch chose this design on 2026-12-10, after six review rounds kept finding crash and lost-reply cases in a two-phase commit between Postgres and the guest. The guest no longer has a credential "in place" that a save changes. It keeps **versions**, and Postgres records which version each credential kind uses. A save is then one Postgres transaction, as today.

**Versions**

- A check request carries the secret once, sealed through the existing channel, to the guest, together with the database's immutable random `owner_id`. The guest checks it with the provider and stores it as a new version with a random 128-bit `version_id` and that `owner_id`. The check's answer gives that ID as the `hold_id`.
- A version never changes identity and is never renamed, moved or overwritten. A Claude token or API key version is immutable. A ChatGPT sign-in version is a Codex home, which Codex itself updates when it refreshes its tokens; it keeps its identity.
- The four kinds have their own directories: `claude-versions/token`, `claude-versions/key`, `codex-versions/signin` and `codex-versions/key`.
- **Layout on disk.** Each kind's directory holds:
  - one directory per version, named by its `version_id` (32 lowercase hex characters). It is created under a temporary name and renamed into place, so a version either exists whole or not at all. A token or key version holds one file, `secret`, mode 0600. A sign-in version is a Codex home. The key list and the 32-version limit count only recorded versions with a nonempty regular secret file. Missing material does not change the default or authorize removal.
  - `<version_id>.json` beside it, with its creation time, how it was checked, its model count, its `owner_id` (the owning database's UUID, or `null` for imported, legacy and pre-ownership versions) and the content hash the import matches. It sits outside the version's directory, so no turn mount can change it.
  - `store.json`, holding the kind's `epoch`, `generation` and default (a `version_id` or none). It is replaced by write, `fsync` and rename. Only the provider's management process writes it, one change at a time, and the turn keeper reads it to resolve `default`.
- **Every multi-step change records its intent first.** Mitch chose this on 2026-12-11, after review rounds 1 and 2 of PR-A kept finding interrupted changes misread on the next start. A change that takes more than one step writes its intent into `store.json` before its first effect. Each start of the management process finishes any recorded intent before it serves anything, and a crash test stops each change after every step and checks the invariants on restart. `store.json` also holds:
  - `pending`: the one change under way, or none:
    - `import`: the default chosen, with the legacy material still to remove;
    - `sign_out`: a version being signed out, to be retired, logged out and removed, the default moving to none;
    - `remove_replaced`: the default that today's Claude save or remove, or today's Codex sign-in, replaced, to be retired, logged out (Codex) and removed. It is recorded in the same write that moves the default;
    - `complete_login`: a Codex login completing into a version, with its `login_id`, `version_id`, `owner_id` (the starting database's UUID for hold flows, or `null` for legacy promotion) and deadline. The start's sweep spares the staging or unrecorded directory it names, and the start places it with the same `owner_id`, so a poll after a stop answers the same version.
  - A removal ends only after the keeper has released the version, so no retirement is left journaled. The keeper answering `in_use` leaves a `sign_out` recorded, and status reads show the default as signed out meanwhile; a `remove_replaced` is dropped and left to the server's clean-up. A keeper the start can't reach is retried for about a minute (`START_KEEPER_RETRY`), then the start fails, so the ready file is never written with a sign-out unfinished.
  - `rolled_back`: set by the rollback conversion. While set, the legacy layout is authoritative: its absence is a removal made on the older release, and its threads replace the store's, including those in each `signed-out-*` home the older release renamed its sign-out to. Such a home's threads move to the thread store and the home goes; its credential is never restored. It is cleared in the same write that sets the default the import chose.
  - **Reusing a version.** When the import finds a version with the legacy material's content hash, it asks the keeper to `release` it before choosing it, since a delete may have retired it (`release` of a version never retired answers `released`). Without the keeper's answer, it makes a new version instead.
  - `completed`: each completed login's `login_id`, `version_id`, `owner_id` and deadline, never the device code, so a repeated poll by the owning database answers the same version after a restart. Entries past their deadline are dropped.
- The guest deletes a version only when its owning database asks (decision 4). It never deletes one on its own clock, so a version Postgres names is never missing because of an expiry.
- The intake server records each version it learns of in a hold record: ID, provider, method, check time, model count, whether it was checked with the provider or by shape only, its state and its expiry. It never records the secret. The browser keeps only the `hold_id` and the display facts.

**Holds are versions no save has chosen**

- A hold record is `held` for one hour after its check. Everywhere it counts, for the four-hold limit, for a save choosing it and for clean-up skipping it, "held" means `state = held` and unexpired, read under the VM credential lock, so a save and clean-up can't both act on one record.
- A new check never touches another hold, because one may already be in a draft (another dialog, or another tab).
- Each provider and method has at most four `held` records. A fifth check is refused with "Too many unsaved checks"; it never evicts a hold. The guest also refuses a check when a kind already has 32 versions, so a stalled clean-up shows as a refusal rather than a full disk.
- **An expired hold's record outlives its version.** Clean-up deletes the version but keeps the record as `deleted`, noting it expired, for seven days, the receipts' retention. A save naming it, before or after clean-up, is refused with "… wasn't saved in time" and Save the rest. Released, adopted-then-retired and unknown versions keep their records the same way.
- Closing a dialog releases only that dialog's own unadopted hold. "Use this …" moves a hold into the draft and releases the hold it replaces there. Release marks the record `released`; the version is deleted by the clean-up.

**Who can read a version**

- A turn mounts exactly the one version its sealed manifest names (decision 6). No turn mounts a version directory, a hold or another kind's version.
- Each provider's management container mounts its own `*-versions` directory read-write; the Claude catalogue container mounts `claude-versions` read-only. They read only the version a request names. No container mounts the other provider's versions, and each mounts its directories by name, never their common parent.
- Today's turns mount `claude-store` read-only and the whole of `codex-state` read-write. Since task 13, the turn keeper's container specs say so: `tooling/deployment/keeper/container-specs.mjs`, for plain turns and tool workers. Decisions 6 and 7 replace those mounts.

**The guest default.** Until a page save first chooses a credential for a kind, there is no in-use row for it, and the guest's **default** for that kind is used. On its first start, the new image imports today's credentials as versions and makes them the defaults: the Claude store's token, and Codex's `account` home. Until PR-D2 removes them, today's `save`, `remove`, `start` promotion and `disconnect` commands create a version and move the default, or set it to none. After PR-D2 nothing changes a default.

**Rejected alternatives**

- *Browser keeps the secret until Save.* The secret would sit in page memory for up to an hour and be sent twice. A reload would lose it silently.
- *Server keeps the sealed secret in Postgres until Save.* That puts secrets in the app database and its backups, which the spec forbids.
- *One hold per kind, newest wins.* Checking a second key would silently drop a hold the draft already uses.
- *A two-phase commit that changes the credential in place in the guest* (this plan's earlier design). Every save needed prepare, apply, abort, locks, recovery and a way to forget settled saves, and each review round found more crash and lost-reply gaps between them.

### 4. A save is one Postgres transaction

**The in-use rows.** `agent_credential_in_use` has one row per credential kind (Claude token, Claude key, Codex sign-in, Codex key) in each intake database: the `version_id` in use, or `none`, and when it changed. There is no row until a page save first chooses a credential for that kind; until then the guest default is in use. The rows are shared by every settings scope in that database. Multiple intake databases may share one paired agent VM (decided with Mitch on 2026-12-15); each database holds its own `agent_credential_owner` UUID and its own `agent_credential_in_use` selections, and shares only the unowned guest default as a fallback until it chooses its own version.

**The save**

```text
txn: scope lock         pg_advisory_xact_lock on the settings scope (settings.service.ts), as today
txn: VM credential lock pg_advisory_xact_lock on the paired VM's credentials, always after the scope lock
txn: replay?            the receipt, after pruning, as today (settings.service.ts,360-370) -> answer it
txn: pruned?            expected_revision below the pruning watermark (settings.service.ts) -> 409 save_outcome_unknown
txn: check revision     expected_revision == current                                   else 412 conflict
txn: validate page      against the in-use rows and hold records read in this txn      else 422 with every problem
txn: write              settings rows, receipt, in-use rows, hold records adopted or retired
after commit:           invalidate the provider-status cache; schedule list reads for changed kinds; run clean-up
```

- **A save calls no guest.** It chooses only holds whose server records are `held` and unexpired, so its answer comes only from Postgres, in today's order: prune, replay, watermark, revision, then validation. It works while the agent VM is offline, and no guest error can hide a saved outcome, a conflict or an expired hold.
- A version the guest has lost since its check, for instance after a VM reset, isn't caught by the save. Its first turn fails to mount it and waits for login, and the next status read reports it missing for the version in use, which the readiness strip shows (decision 9).
- The answer is sent once the transaction commits. The after-commit work runs in the background; its failure or a slow agent VM never changes or delays the answer.
- When the outcome can't be proven (`save_outcome_unknown`), the bar says so and offers Reload, which shows the current settings; it never resends the save.
- Validation reads the in-use rows in the same transaction that writes them, so a save never validates against a credential another save has already replaced.
- Two saves that change the same kind serialise on the VM credential lock; the later one wins, as with today's shared guest credential.
- A lost answer is today's receipt replay: "Couldn't confirm" sends the same `save_id`, and the receipt answers it. A different payload under the same `save_id` is refused, as today.
- Turns started after the commit use the new version: the manifest is built at dispatch from the in-use row (decision 6). Running turns keep the version they mounted.

**Clean-up deletes only what this database owns and no longer uses.** It runs after a save or release commits, on the settings and readiness reads, and in the session worker: on its start, whenever the paired guest's command connection comes back, and every ten minutes while it is connected. Each run is skipped if another ran in the last minute. So a removal made while the agent VM was offline is cleaned up when it returns, without anyone opening the app. Because multiple intake databases may share one VM, clean-up never deletes another database's versions, unowned/imported versions, or the shared guest default based on age alone. It:

1. Reads this database's immutable `owner_id` from `agent_credential_owner`, then lists the guest's versions per kind, with each one's age by the guest's clock, its `owner_id` and whether it is the default. This guest call holds no lock, so a save never waits on it.
2. Chooses, in a short transaction under the VM credential lock, from the hold records and in-use rows read there, the versions that are neither in use, nor the guest default, nor an unexpired `held` or an `adopted` record, nor retired less than ten minutes ago. Moving off the guest default never synthesises a retirement row for it: the shared default stays protected for any other database still using it.
3. Marks the chosen hold records `deleting` in that transaction, so no save can choose them. Also selects any listed version whose `owner_id` equals this database's `owner_id`, is over an hour old, is not the guest default, and has no row in `agent_credential_hold` (a check or Codex sign-in whose answer was lost or came after its deadline, which this database discarded) without inserting a hold row for it. Versions with `owner_id: null` or another database's `owner_id` are never selected.
4. Applies the same rule of step 2 to records whose version the guest didn't list: a `released`, expired `held`, or `retired` record retired at least ten minutes ago, is chosen whether or not it was listed, since a reset may already have removed its version. Records already `deleting` were chosen by an earlier run under that rule, and are retried as they are.

It then sends `delete(version_id, owner_id)` for each, after the transaction commits. Delete is idempotent, so an absent version answers `deleted`. On the guest's answer, one transaction marks a claimed hold record `deleted` and deletes its version's model list row if a later version of that provider and method has a list (decision 6). With the agent VM offline, records simply wait. The guest refuses a version the turn keeper still holds for a turn (`in_use`, decision 7), the shared guest default (`is_default`), and any present version whose recorded `owner_id` does not equal the caller's `owner_id` (`not_owned`, including `owner_id: null` imported/legacy versions and versions owned by another database). For API keys, the `checks/<version_id>/owner` marker preserves ownership across an interrupted delete retry until keeper release finishes. A refused or lost delete stays `deleting` (or stays listed for an owned orphan) and is sent again at the next clean-up. Deleting a ChatGPT sign-in logs it out first.

**Rejected alternative:** *delete a hold on the guest's clock after an hour.* A save that chose the hold just before the hour would then name a version the guest had already deleted.

### 5. How each credential is checked

| Credential | Check (in the guest) | Accepted as | Refused as |
| --- | --- | --- | --- |
| Claude API key (`sk-ant-api03-…`) | `GET https://api.anthropic.com/v1/models` with `x-api-key` | 200 with a model list (its count is shown) | 401/403 → "Anthropic refused this key" |
| OpenAI API key (`sk-proj-…`, `sk-…`) | `GET https://api.openai.com/v1/models` with a bearer key | 200 | 401/403 → "OpenAI refused this key" |
| ChatGPT sign-in | Device flow completes and `account/read` returns `type: chatgpt` in the staged home | Completed login, now held, not promoted | Denied or expired |
| Claude subscription token (`sk-ant-oat01-…`) | `GET https://api.anthropic.com/v1/models` with `Authorization: Bearer`, an `anthropic-version` header and no beta header | 200 with a model list (its count is shown) | 401/403 → "Anthropic refused this token", unless the answer is the OAuth refusal below |

Timeouts, DNS failures, 429 and 5xx responses answer unavailable, not refused. They hold nothing.

**Claude subscription tokens**

- Mitch decided on 2026-12-10 to use the models endpoint with a subscription token, and confirmed that it answers a `claude setup-token` token. The proposal's open decisions record the terms question he accepted.
- The Claude management process makes the check through the Anthropic-only egress socket, as the catalogue container does. `personal-claude.sh` mounts the egress directory into `bench-claude-management`, which starts a loopback `providerProxy('claude')`. A check never uses the container's default network.
- The request reuses the host reader's request shape with a Bearer header in place of `x-api-key`. Node's `fetch` doesn't use a proxy by itself, so the management and catalogue containers set `NODE_USE_ENV_PROXY=1` with `HTTPS_PROXY` at the loopback `providerProxy`. Node 24.22.2 then sends `CONNECT api.anthropic.com:443`, and a refused tunnel reaches `fetch` as an error, which reads as unavailable. Task 2.1 chose this over a CONNECT tunnel through `node:https`, which would add a second transport beside the injectable `fetch` the request helper and its tests use. Neither adds a package. Both management containers also run with `--network=none`, so a missing proxy can never fall back to a direct connection; the relay reaches their sockets through `docker exec`.
- **The OAuth refusal.** Anthropic answers an endpoint that takes no OAuth tokens with 401 and an `authentication_error` saying OAuth isn't supported. That type is shared with invalid and revoked credentials, so the type alone never selects the fallback.
  - One named classifier reads at most 4 KiB of a 401 or 403 body and matches one exact, attributable discriminator: the status, the error type and the message.
  - The discriminator must come from a recorded, sanitized live answer. A documented example or the error envelope isn't enough.
  - If task 1 can't record such an answer, the fallback ships disabled: every 401 or 403 is a refusal, and the gap is recorded as a deferred limit.
  - No other Anthropic endpoint is called with the token to provoke the answer.
- **The fallback**, used only on the pinned OAuth refusal: the token is held with a shape check only, the hold records `checked: 'shape_only'`, and the dialog says "Checked when a session first uses it". A refused token then shows at its first session, through the existing `last_sign_in_failure`. The server logs the fallback by kind, never with the token.

**Rejected alternatives**

- *The CLI `initialize` read as the check:* it can answer without contacting Anthropic and can't tell a revoked token from a good one.
- *A one-token model turn as the check:* it costs usage and sends a message, which this decision forbids.

### 6. API keys are kept in the guest, apart from the subscription credentials

**Store**

- API keys are versions of the `claude-versions/key` and `codex-versions/key` kinds (decision 3), apart from the subscription credentials. No subscription credential and no key share a directory a turn mounts.
- A key version records its check time and the last check's outcome. The status read reports, for the version it is asked about: saved, not saved, or refused at the last check.

**Turns get only the version their manifest names**

- On shared-VM profiles, `environment.ts` stops reading `host.env` for API keys.
- The worker reads the in-use row when it dispatches an attempt (the guest default if there is none) and resolves the `version_id`. The manifest stays the retained, sealed queue input that guests validate against exact `/6` and `/7` schemas (`session-manifest.ts`, `worker-turn.ts:44-46`), so the version never goes into it. With `none` in use, it settles the attempt `waiting_for_login` and starts no lane.
- **A lane is started for one attempt.** Today the coordinator starts a lane for a route and lets any waiting attempt of that route claim it (`coordinator.ts:785-818,896-930`). Instead, it starts a lane for one waiting attempt with one of three selectors in its start line (`lane-offers.ts:12`): `go <version_id>`, `go default` or `go probe`. The turn keeper resolves `default` once, when it journals the run, to a concrete version. The guest greets with the offer it was started for and the version it mounted, and only that attempt can claim it. **The dispatch envelope is the turn command.** The coordinator already sends each turn a command that wraps the manifest with per-turn fields, and records that exact command durably before sending it (`coordinator.ts:1003-1031`, `recordChild`). The command's protocol gains a `credential` field: the route, the concrete version the guest greeted with, and the keeper's `run_id`. The guest worker refuses a command whose credential doesn't match its mount. A probe reuses the recorded command byte for byte, so its journal digest never changes when the version in use moves on. A peer whose mount failed greets with `credential_missing`, and its attempt settles `waiting_for_login` and retries with the in-use row read again.
- The relay's start-line reader caps a line at 16 bytes today (`relay.mjs:6,403-438`); it grows to fit `go <version_id>`, and a start line split across reads is tested.
- **Probes need no credential.** The exact-journal and reap probes (`coordinator.ts:1202-1231`) start their lanes with `go probe`, which mounts no credential, and a probe peer serves any version of its route. So a reap still works after a sign-out or a deleted version.
- **Probe retries share one deadline.** A lost terminal reply gives the live coordinator 45 seconds to check the exact journal. If a probe disconnects before greeting, the relay may still be removing its containers. The existing 30-second pause on new guest starts across all routes counts against the same deadline. A failure 20 seconds into the check leaves 25 seconds, so the worker follows the pending-reap path without starting another guest. A disconnect after greeting does not trigger this cleanup pause.
- Both turn launchers, `tool-turn.sh` and the relay's plain-turn arguments, have the turn keeper (decision 7) mount that one version into the provider's turn container only:
  - a Claude subscription turn mounts its token version read-only;
  - a Claude API-key turn mounts its key version read-only;
  - a Codex subscription turn mounts its sign-in version read-write (decision 7);
  - a Codex API-key turn mounts its key version read-only and the durable `codex-api` home, which holds no credential (decision 7).
- The worker inside the turn reads the token from its mount, in place of today's `claude-store` read, and injects `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from a key mount.
- A version deleted between dispatch and mount fails the turn as `credential_missing`, as above. Clean-up leaves a retired version for ten minutes, so this needs a dispatch delayed that long.

**The VM API-key route, end to end.** Today a VM API-key attempt can't reach a guest at all:

- the coordinator routes only subscription attempts to a provider lane (`coordinator.ts:1315-1321`);
- lane offers name only a subscription or `none` (`lane-offers.ts:17-27`);
- the relay starts the container before the guest reads the manifest (`relay.mjs:282-299`);
- the tool worker refuses non-subscription manifests (`worker-turn.ts:44-54`).

Task 3 therefore owns the whole route contract:

- `guestRoute` gives a VM API-key attempt its provider's route with the method;
- every lane offers `bench-lane/2 <provider> <method> <tools|plain>` (decision 10). API-key lanes come from their own relays, which the managed launcher starts beside the subscription relays (`tooling/dev/vm.cjs:300-323`);
- a plain API-key turn gets its own per-turn egress proxy and policy file, as `tool-turn.sh` builds for tool turns (`tool-turn.sh:32-46`), allowing `api.openai.com`. A plain subscription turn keeps the shared Codex egress socket (`relay.mjs:301-330`), which refuses it;
- the relay passes the route to both launchers before the container starts: `tool-turn.sh` for tool profiles, and its own plain-turn arguments (`relay.mjs:282-349`) for plain ones. The mounts and egress are chosen before any guest code runs;
- only the provider's turn container gets the credential; a tool profile's tool peer gets none;
- the worker accepts an API-key manifest only on an API-key lane and checks that the sealed manifest's route equals the lane's;
- the guest's own route check, which today refuses any non-subscription manifest before the worker sees it (`shared-vm/guest-turn.ts:111-128`), takes the lane's route instead. `guest-main.ts` reads the route from the container's environment and starts the provider's loopback egress proxy for API-key turns too (`guest-main.ts:21-35`). The API-key child gets that proxy in its environment, which the key branch of `environment.ts:84-91` doesn't set today. The tool supervisor and terminal probes take the same route;
- both routes are verified through real guest admission and a provider request, on plain and tool profiles.

Plain and tool profiles are both covered.

**Check again.** Today Check again calls the status GET with `refresh=true`, which only Codex acts on (`routes.ts:76-84`, `coordinator.ts:655-666`), and the list refresh names only the provider (`useModelCatalog.ts:108-115`). Instead, one intake route, `POST /api/v1/agents/providers/{provider}/check`, takes the method and the `version_id` the card shows. The server compares them with the version in use, or the resolved default, and answers 409 `credential_changed` when they differ, so a save from another tab between the card's read and the click can't check the wrong credential; the card then re-reads. Otherwise it sends `recheck(version_id)` on the credential command endpoint:

- for a key or a Claude token, the guest checks that version against its models endpoint within the command's deadline;
- for a Codex sign-in, it starts that version's background account check, under the main spec's one-at-a-time and interval rules.

The result is stored with that version, so a late refusal of an old key can never mark a replacement as refused. PR-C retains the current GET and list refresh for existing clients. PR-D2 removes `refresh` with the client switch. The status GET then stays read-only (main spec "Status reads never change the guest"). The POST also schedules a catalogue read for the same method and version. A second selection check after the guest reply prevents a late answer from scheduling a refresh for a replacement.

**Credential uses outside turns.** Each credential has exactly these uses besides its own route's turns:

- its check;
- its own provider's model-list read: the Claude token and key from the catalogue container, Codex's key from the Codex management process.

The specs name these uses, so "supplied only to …" stays true.

**Egress**

- Codex's egress allows `api.openai.com` only for:
  - a Codex API-key turn, through the per-turn policy file, which gains the turn's route;
  - the Codex management process's key checks and API-key list reads, through its own egress socket.
- Codex subscription turns never get it, even with public pages on: the policy names `api.openai.com` as a protected host for them, so the public branch (`guest-egress.py:575-595`) refuses it too. If the policy file can't carry the route, the spec must change first: stop and ask Mitch, rather than allowing the host for every Codex turn.
- Claude's set already includes `api.anthropic.com`.

**Isolation**

- The plain guest runs the provider on plain profiles. The tool worker runs it on tool profiles. Only that container mounts the selected version read-only. Its paired supervisor on tool profiles, the egress sidecar, subscription turns and the other provider receive no key. CLI output and transcripts can persist in the working tree. Under the installation directory each key route mounts a separate `<route>-<role>-sessions` directory per role (plain, worker, peer), stable across version changes. The peer’s journal and keeper receipt share its directory. No subscription or other provider mounts these trees. Key turns with a mounted version wait for the provider socket before the paired guest starts. A probe or missing-key greeting needs only local state and starts without the provider sidecar. Task 3 checks the mount layout separately from the provider child environment (compare #447).

**Model lists**

- API-key model lists are read in the guest from the models endpoint with the key in place (`model-catalog/readers.ts` already has the request shape).
- `catalogRoute` gains a guest route for `api_key` on VM profiles.
- **A list belongs to a credential version, not a scope.** Today lists are stored per settings scope (`model-catalog/model-catalog.service.ts`), and a dialog's confirmation marks one as from an earlier sign-in (`AgentsSection.tsx:171-192`). On VM profiles, each list row is instead keyed by paired VM, provider, method and `version_id`. Every outcome of a read, a list, `not_listed` or a failure, is written only to the row of the version it was read with, under the store's existing per-row request rules. A late read can therefore only update its own version's row, and needs no fence.
  - **The default's identity is observed apart from lists.** The guest's `list` and status answers, and today's commands' answers until PR-D2, name each kind's default version, or `none`, with the guest's `epoch` and `generation`. The guest keeps both in its versions store: `generation` increases by one, under the store's lock, on every change of default, and `epoch` is a random ID made when the store is created, so a reset VM starts a new one. The worker keeps an observation only if it is newer: within one epoch, a higher generation; from a different epoch, an answer to a request the worker sent after the one it holds. A late answer sampled before a legacy command therefore never brings back an older default. Catalogue `/2` has one request shape, always naming a concrete version: a reader without an in-use row asks `list` for the default first. A scope with no in-use row shows the row of the observed default; if it is `none`, the provider reads as signed out. A list read is always bound to a concrete version: a kind with no in-use row is read with the observed default's ID. A read that fails before naming a version stays on the worker's request record and changes no version's row.
  - A read is due for each kind's version in use, or its observed default with no in-use row, when that version has no fresh row. The catalogue worker works the set out from the in-use rows on its existing schedule (`model-catalog/worker.service.ts,120-137`), not from its configured scope, so a save in any scope, or a server stopped before scheduling, still gets its read. A save also requests the read at once, as a speed-up only. Held versions are never read, as the shared-VM spec requires.
  - **What a scope shows,** for its version V:
    - V's row has a list: show that list and its time, including when a newer attempt failed. Show the failure beside the list until a successful read.
    - V's row is `not_listed`: the built-in list with the provider's reason (app-settings "A provider that lists no models for its sign-in").
    - V has no row yet, or its read failed or answered signed out with no list: the newest list of that provider and method read with an earlier version, marked as from an earlier sign-in with its time, and "Reading …" or the failure note beside it; with no earlier list, the built-in list.
  - Rows hold no secret. A deleted version's row is kept while it is the newest list of its provider and method, so it can still stand in as the earlier list, and is removed once a later version's list lands. Host profiles keep today's scope-keyed rows.
  - Before the page shows the save as confirmed, it cancels its own catalogue queries for the changed kinds and marks them stale locally.
  - The dialog-owned marking, and the store's `stale_sign_in` write (`model-catalog/model-catalog.service.ts`), are removed in task 9.
  - A refresh asked for while no version is known still writes the scope's request, as it does today, and so does a refresh that invalidates (today's dialogs send one when a sign-in change may have landed). The VM worker reads lists only by version, so it answers a scope request by asking the guest for the kind's default: the answer records the observed default, and a failure, an outdated guest included, is kept on the scope's row. A scope row's unfinished read from before the worker started is cleared at startup. One discovery runs at a time. It answers only the request it started from, so a refresh made meanwhile is asked again, and a guest busy with a credential command leaves the request for the next round. Rounds that arrive during a discovery share one follow-up. In the catalogue's answer, an outstanding discovery shows as a read in progress and leaves a stored list marked as from an earlier sign-in; a failed discovery later than the version's own attempt shows as the failure. Lists are kept by version only on the VM agent profiles, in the API as in the worker; the synthetic guest profile keeps them by scope. An invalidation is kept on the scope's row until a discovery succeeds: until then the stored list stays marked, a refresh with a version known asks for a discovery instead of a list read, and the worker asks for the list of the version the discovery names. A discovery that fails, or a list read of the earlier version, does not clear it. While it stands the worker asks again at the generation poll's pace with no further request, showing the last failure between attempts. The pace is counted from the last discovery the worker started, whatever its outcome, so a busy guest is not asked every round. A failed discovery shows until a successful one clears it or a list read of the chosen version is attempted after it; observing the default again does not hide it, and what the host route left on the scope's row is not shown.
- Codex with an API key lists the pinned Codex's built-in catalogue, marked by the IDs OpenAI's `/v1/models` gives for the key, as `hostCodexApiReader` does on the host. Without a key, the read answers `signed_out`. An outdated guest reads as unavailable, and Settings shows the built-in list.
- Guest models-endpoint answers are cut down before framing to the fields the normaliser reads:
  - Anthropic: `id`, `display_name`, `capabilities.effort`;
  - OpenAI: `id`.

  They then fit `CATALOG_FRAME_BYTES` (64 KiB, `shared-vm/model-catalog.ts:22`). An answer still over the limit fails as an oversized read.

**Claude's subscription list from the models endpoint**

- The catalogue container reads `GET /v1/models` with the saved subscription token as a Bearer credential, through its egress proxy. It pages as `hostClaudeApiReader` does. A token version never changes, so a read can't straddle two tokens.
- One request-shape helper serves the host key reader, the guest checks and the guest list reads; only the credential header differs.
- On the pinned OAuth refusal, the reader falls back to today's CLI `initialize` read. A setup token's aliases are then recorded `not_listed`, and Settings shows the built-in list as it does now. Any other 401 or 403 answers `signed_out`.

**The reply's version.** The guest's catalogue request and answer are decoded with exact key sets (`shared-vm/model-catalog.ts:74-110`). This change renames the protocol `bench-model-catalog/2` (decision 10), and a version 2 request names the operation, the provider, the authentication method (`subscription` or `api_key`) **and the concrete version** to read with. Today's call names only provider and kind (`coordinator.ts:547-551`), and its `generation` operation goes: the version is the identity. Answers carry `source: 'api' | 'cli'` and the version read.

- `CatalogRead` gains an optional `source`. The publisher stores `read.source ?? reader.source` instead of overwriting it (`model-catalog/worker.service.ts`). The stored row's source is tested.

*Rejected: keep the CLI read for subscription lists.* It lists only aliases for a setup token, the only token kind the guest stores, so the pickers would keep showing the built-in list.

**Host profile `native-agent/2`**

- Unchanged: keys come from the worker environment, and the API key dialogs say so and store nothing.

**Rejected alternatives**

- *Send the key from the worker with each turn* (worker env or app storage). It needs the key outside the VM and repeats it on every turn.
- *An `api_key` column in the Claude store.* Every Claude turn mounts that store, so subscription turns could read the key.

### 7. Codex sign-ins are versions

**Sign-in**

- A device sign-in runs in a new home under `codex-versions/signin`, which no turn mounts. Once `account/read` confirms a ChatGPT account, the home is a version and the server records its hold.
- Starting a sign-in is allowed while an account is in use.
- **A completed login keeps its answer.** When a poll completes a login into a version, the guest records `login_id → version_id` until the login's own deadline, with no device code. A later poll for that login, under any dispatch key, answers the same version. The server records the hold idempotently by version ID, so a lost completion reply never strands an approved sign-in.
- Sign-out is a save that sets the Codex sign-in row to `none`.

**Turns**

- Both launchers mount the version the manifest names at `/run/codex-state/account`, read-write, since Codex refreshes its tokens there. A running turn keeps its home, and no turn sees another version.
- **Threads are not part of a version.** Codex keeps its conversation threads under `CODEX_HOME`, and later turns resume them with `thread/resume` (`session/session-adapters.ts:578-592`; [the pinned Codex's rollout store](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/rollout/src/recorder.rs#L1686-L1705)). Today they sit in `codex-state/account`, beside the sign-in. So each Codex route gets a durable thread store, `codex-threads/subscription` and `codex-threads/api_key`, which no version contains. The launcher bind-mounts it over the thread paths inside the turn's `CODEX_HOME`, so a thread outlives any sign-in or key replacement and any clean-up. Task 2.1 confirmed the thread paths of the pinned Codex 0.166.0 by running it:
  - the rollout files under `sessions/` and `archived_sessions/`;
  - the state databases (`state_5.sqlite`, `thread_history_1.sqlite` and their WAL files), which 0.166.0 moves wherever `CODEX_SQLITE_HOME` names.

  The state database stores each rollout's **absolute** path, and a row whose path no longer exists fails `thread/resume`. So `CODEX_HOME` stays at one fixed in-container path, `/run/codex-state/account`, for every version. The thread store holds `sessions/`, `archived_sessions/`, `thread-writer-locks/` and a `sqlite/` directory that `CODEX_SQLITE_HOME` names. The launcher bind-mounts the directories over the same names in the turn's `CODEX_HOME`, and no single SQLite file is bind-mounted, since its WAL files come and go. Each version home has the mount-point directories, owned by the guest user, because turn containers are read-only.
- The first-start import moves today's threads out of `codex-state/account` into `codex-threads/subscription` before that home becomes a version. A Codex API-key turn uses the durable `codex-api` home, which holds threads only; its key comes from the environment.
- **One turn keeper owns every turn container.** Today each launcher calls Docker itself, through `limactl shell` (`relay.mjs:478-513`, `tool-turn.sh`), and each Codex subscription turn holds a `flock` on `/run/codex-state/use.lock` (`session/session-adapters.ts:457-463`). A launcher killed mid-create or mid-remove can leave a container nothing tracks, which no lock or label covers. Instead, one long-lived guest service, `bench-turn-keeper`, makes every turn container create and remove call, for all containers of a launch: the turn, and the tool peer and egress sidecar.
  - It listens on a root-only Unix socket that launchers reach through `limactl shell` and no container mounts.
  - A launcher asks it to `start(run_id, route, selector)`. The keeper resolves the selector (decision 6), checks that the version exists, journals the run, its containers and its version to disk with `fsync`, and only then calls Docker. It answers once Docker has answered.
  - `stop(run_id)` journals the removal and calls Docker; the entry is cleared only when Docker reports every container of the run gone. The relay's overdue path asks for `stop` and no longer calls Docker; the keeper keeps retrying the removal after the launcher has gone.
  - **The launcher's death is a stop.** A launcher keeps its keeper connection open for the whole run. If it closes without `stop`, the keeper stops the run itself, so a launcher killed after `start` never leaves a run behind.
  - **Removal records for every run.** Once Docker reports every container of a run gone, the keeper writes `runs/<run_id>.removed`, kept for seven days, before clearing the run's journal entry. The coordinator learns the `run_id` from the guest's greeting and records it in the command before sending it (decision 6), so a removal record is bound to that exact command, for plain and tool launches alike, even if the guest never read the command.
  - **The reap proof moves with the removal.** Today the tool launcher writes the digest-bound `.reaped` receipt the coordinator needs to release a slot, only after its own `docker rm` succeeds (`tool-turn.sh:13-25`). The launcher passes that receipt's path in `start`, and the keeper writes it, with the same digest check, only once Docker reports the tool worker gone. A run removed after its launcher died still gets its receipt.
  - The keeper holds a version while any journal entry names it. A credential `delete` asks it to `retire(version_id)`, which refuses while an entry names the version and, once granted, is journaled too, so any later `start` for it fails as `credential_missing`, across a keeper restart, until the delete completes. So a version being deleted is never mounted, and a version is never deleted while its container, or a create of it, exists.
  - **The retire socket.** Mitch chose on 2026-12-11 how a `delete` reaches the keeper. Besides its root-only socket, the keeper listens on a second socket that accepts only `retire(version_id)` and `release(version_id)`. Only the Claude and Codex management containers mount it, by its directory. No container can start, stop, close or drain turns. A management process's `delete` asks `retire`, removes the version once granted, then asks `release`, which clears the journaled retirement. A delete interrupted after `retire` leaves the retirement journaled, so the version is never mounted; the server's next `delete` of it completes and releases it.
  - **If the keeper restarts with any run journaled,** in any phase, it can't tell whether Docker will still finish a create or a remove, and every launcher connection is gone. Before answering anything, it restarts the guest's Docker service, which ends every container, then confirms each journaled run's containers are gone by name, writes their reap receipts, and clears those entries; retirements stay journaled. A surviving intake coordinator sends the recorded command unchanged over a credential-free probe lane. The guest checks the run's removal record before reading the exact journal. A terminal record settles the turn as recorded. A removed run with no terminal outcome settles as interrupted and releases the slot. If a probe disconnects, the live coordinator tries another within the same 45-second budget. A failed read can hide a terminal result. After the deadline, keep the existing interruption and pending-reap path. Never replay the provider call. When the intake worker itself restarts, the startup reap check confirms removal and the session follows the worker-restart rule in `processing-agent-sessions`, including its inbox, outbox and Match continuation.
- The adapter drops its `flock` wrapper in PR-A, and the management process drops `use.lock` too. Today a pending sign-in holds that lock exclusively for up to 15 minutes, and status and catalogue reads hold it shared (`shared-vm/credentials/codex-login.ts`). With versions, a sign-in runs in its own new home and a sign-out deletes a version, which the keeper refuses while a turn holds it. Reads only ever shared the lock with turns, so nothing left needs it.

**Rollback to an older image.** The old image expects Codex's sign-in at `codex-state/account` and Claude's token in `claude-store`. The refresh helper (decision 10) runs a conversion while admission is closed:

1. It first runs the start each management process runs (sweep, finish a recorded change, import), without the keeper: a recorded removal stays for the next start, and a recorded sign-out is converted as signed out. So an import a stop interrupted is finished before anything is chosen, and the older release gets the newest credential. The thread store is mounted read-write for it.
2. The server passes the resolution for each kind.
3. Codex's in-use sign-in version is copied to `codex-state/account`, or none is left if signed out, and `codex-threads/subscription` is copied back into it, so the old image's turns can still resume their threads.
4. Claude's in-use token is written to `claude-store` in its current format, or the token is removed if none.
5. Any `signed-out-*` home already in `codex-state` is renamed `kept-signed-out-*`, so a re-upgrade takes threads only from homes signed out after this rollback.
6. API keys have nowhere to go in the old image, which reads keys from the worker environment again.

The conversion is tested against the old image's promotion and disconnect.

**Rejected alternative:** *swap an `account` link between generations.* The link swap needed its own crash recovery and locking, which versions named by the manifest avoid.

### 8. Settings changed elsewhere ask for a reload

Mitch chose this on 2026-12-17, replacing the first design, which kept the draft on top of the newer settings and marked fields changed in both places.

The page keeps the settings revision its draft was opened on. It works out one fact, `changedElsewhere`: no save of this page is unsettled, and the settings read shows a later revision than the draft's base. A save of this page accounts for exactly one revision, the one its answer or its receipt names, and settling it moves the base there and no further.

- **Nothing unsaved:** the page shows the newer settings at once, with no message.
- **Unsaved changes:** a banner says "These settings were changed in another tab or window. Reload to continue." Save is disabled with that reason. The operator's values stay on screen, so they can be read and copied. Reload discards the draft, releases its held credentials and opens the form on the newer settings.
- **A save refused as a conflict (412)** reads the settings again and reaches the same state. Nothing is resent.
- **A save whose answer was lost** is settled first, by Try again with the same save ID, as before. `changedElsewhere` is worked out only once no save is unsettled, so the page's own save never reads as a change elsewhere. Settling moves the base to the revision the receipt names. If the read then shows a later one, another save followed this page's: with nothing edited since, the page shows the newer settings; with an edit made while the save was unsettled, that edit stays on screen, Save is disabled and the banner offers Reload. The read's revision is never taken as the base while the draft has unsaved changes.

The page hears of a change from the live socket (decision 11), usually within a second. The revision check stays the rule that keeps a stale draft from saving: a notice can be late or lost, and a Save pressed in that gap is refused and lands on the same banner.

Credential changes are part of the page save, so one revision covers them too. The draft keeps no per-credential record of what the agent VM's status showed, and the card has no "changed in both places" mark.

**Rejected alternative:** *keep the draft on top of the newer settings and mark fields changed in both places* (the first design, delivered for the settings fields in PR-D1). Thirteen review rounds of PR-D2b2 kept finding cases in it once credentials joined the draft: Save enabled before a mark could show, no baseline for a first credential, a false mark for a credential not yet on record, and the page's own unread saves read as a change elsewhere. A single operator with two tabs loses little by reloading the second one.

**Rejected alternative:** *rely on the live notice alone.* A tab whose socket is reconnecting would save over the other tab's change.

### 9. Readiness is one server read, shown by the app shell

`GET /api/v1/agents/readiness` combines three inputs:

- the saved settings;
- the cached provider status;
- the latest sign-in failure.

It answers:

- `no_provider_can_run` with the reasons;
- `default_cannot_run` with the provider and its reason;
- `ready`.

**Inputs and polling**

- Only known facts count: missing, signed out, refused at a check, or a turn refused sign-in **with the version in use now**. Unknown statuses don't count.
- **Every fact names its version.** The guest's status answer (`bench-provider-status/2`) is asked about the version in use and names it in each of missing, signed out and the last check; the worker's projection to the intake API keeps it (`provider-status-channel.ts:186-201`). Each VM attempt records the route and the `version_id` the guest mounted for it.
- Readiness keeps its own projection of outcomes keyed by route and version. A fact or refusal counts only when its version is the one in use. Attempts without a version, from before this change, never count. A saved replacement therefore clears the strip as soon as the save commits, and an older valid key is never blamed for a subscription refusal.
- Validation (decision 2) and readiness read the same in-use rows, so they can't disagree about which credential is in use.
- The card's "Last session couldn't sign in" warning keeps its historical read (`sign-in-failures.service.ts`).
- The app shell reads readiness every 60 seconds and after a confirmed agent settings save. A confirmed save invalidates the server's 5-second provider-status cache (`provider-status.service.ts`), so the next read is fresh.

**Display**

- It renders a strip in the existing alert block, which sits directly under the masthead.
- The strip links to `#settings/agents/providers`.

**Rejected alternative:** *compute readiness in the browser from three reads on every page.* That triples the polling and duplicates the rules the server already uses for validation.

### 10. The app and the agent VM move to this change together

Decided with Mitch on 2026-12-10: this change does not support mixing app and guest versions. Every protocol it adds or changes gets a new version name, and a pair that doesn't match refuses the new behaviour rather than half working:

| Boundary | Today | This change | A mismatched pair |
| --- | --- | --- | --- |
| Credential commands | `bench-credential-command/1` | `/3`: `check`, `recheck`, `list`, `delete` and the Codex hold flow, each naming the database's owner ID, with the default in every answer that reports one. `/2` was this change's greeting before the owner ID and is refused as outdated too | The worker admits no command connection, so no command is sent; Settings says "Agent VM needs an update" |
| Model catalogue | `bench-model-catalog/1` | `/2`: requests name the method and a concrete version; answers carry `source` and the version read | No catalogue connection; lists read as from an outdated guest |
| Provider status | today's status greeting | `bench-provider-status/2`: asked about a version; each fact names it | Status unknown, which never warns and never blocks a save |
| Lane offers | `bench-lane/1` | `bench-lane/2 <provider> <subscription\|api_key\|none> <tools\|plain>` for every lane, started for one attempt with `go <version_id>`, or `go probe` for a credential-free probe | No lane is admitted, so turns wait as for a VM that isn't ready |

- Support is decided by the connection that carries the operation, never by another peer's greeting, so an idle VM with no turn running is detected correctly. Today the worker reads command, catalogue and status support from the turn peer's greeting flags (`coordinator.ts:318-329`), and a version 1 greeting on a version 2 worker would fall into turn admission as a protocol mismatch. PR-A recognises a version 1 greeting on each connection and answers it as outdated.
- The protocol names change; the key-derivation labels don't. The API-to-worker credential channel uses `bench-credential-command/1` as its header protocol and HMAC label (`credential-command-channel.ts`), and the host API-key catalogue uses `bench-model-catalog/1` to derive generations (`model-catalog/readers.ts`). Those strings stay, so host-profile keys and generations don't change.
- The Codex hold flow uses `start_sign_in_hold`, `poll_sign_in_hold`, which completes an approved login into a version, never into use, and `cancel_sign_in_hold`, which abandons a pending login when its dialog closes.

**Within the trunk.** PR-A to PR-D2 merge one at a time, and each merge deploys the app and guest from the same commit. So PR-A's guest still answers the commands today's app sends: the old `save`, `remove`, `start`, `cancel`, `disconnect` and status promotion stay, creating versions and moving the guest default (decision 3), until PR-D2 removes them. Their callers go in two steps: PR-D2b removes the browser's calls to the intake's immediate credential routes, and PR-D2c removes those routes, which are the only callers of the guest commands, together with the guest commands, in one commit, so the intake and guest from one commit always agree. No in-use row exists before PR-D2's client sends a page save, so turns follow the default and today's app keeps working. PR-C's page rules apply only to requests marked `page_save: 1`, so PR-C works under today's autosave client. In PR-C the server refuses the `credentials` field and writes no in-use row, even for a marked request, so today's commands stay the only credential writers; PR-D2 is delivered in three parts. PR-D2a makes the marker required. PR-D2b turns credential changes on in a page save, in the commit that stops the app calling those commands. PR-D2c removes the commands and their routes. Between PR-D2b and PR-D2c the commands exist with no caller in the app: a request made by hand to one would move the guest default, which a method with no in-use row still follows.

**Refreshing the agent VM.** Both paths that refresh the guest image go through one helper: `vm:setup`, and `pnpm dev`'s automatic refresh of a stale image (`tooling/dev/vm-setup.cjs:225-279,360-388`). When the image or launchers change, the helper:

Both entry points are serialised per VM. `pnpm dev`'s managed launcher holds a host lock for the VM from before its refresh until it exits. `vm:setup` takes the same lock, and refuses to refresh while any relay for the VM runs on the host, found by its command line (`relay.mjs <vm>`, `vm.cjs:301-324`), so a `pnpm dev` from an older release is caught too. Its message says to stop `pnpm dev` first, or to let `pnpm dev`'s next start refresh the VM. The host lock is a kernel file lock, freed when its holder exits. The relay check runs again just before the keeper step changes the VM, since images can take minutes to prepare. In the VM, the installer holds its own file lock for the whole install, so two installs never overlap even if the host process that started one was force-quit. A relay from an older checkout started after that last check is not caught: that is a mixed-version case, which this change does not support.

0. **First install of the keeper.** On a VM upgraded from an image without the keeper, there is no keeper to close, and the old relays call Docker directly. An old launcher may also have asked Docker to create a container and exited before Docker finished. With no relay running on the host (above), nothing can start a legacy launch. The helper then stops the guest's Docker service, which settles every create in flight, starts it again with nothing launching, removes every `bench-turn-*` and `bench-tool-*` container in any state, confirms none remains, and installs the keeper started closed; it then skips to step 3. Both entry points are tested from the current release's image.
1. Closes admission VM-wide by asking the turn keeper to `close`. From then on the keeper refuses every `start`, and the coordinator treats a refused start for an outstanding lane offer as a VM that isn't ready. Pause all isn't enough, since it pauses only one scope's live batches (`pause.ts:74-96`).
2. Asks the keeper to `drain`: it waits for its journaled runs to end, stops any left after a bounded wait, and answers drained only when its journal is empty, so a create in flight is always counted.
3. Installs the new launchers and image, and starts the new relays.
4. Reopens the keeper when the refresh finishes. The keeper is closed only while a refresh runs. `vm:setup` calls `open` with the loaded image's digest as its last step, after the guest services. `pnpm dev`'s refresh leaves it closed until `confirmChildren` sees its relays running (`vm-setup.cjs:395-412`), then calls `open` with the digest those relays expect. The keeper opens only for the digest it was installed with. So relays started by hand, with `INTAKE_VM_MANAGED=false`, and qualification runs launch after `vm:setup` with no further step.

So no turn from the older launcher, which mounts `codex-state` whole, runs beside the new layout. An auto-refresh with an outstanding lane offer is tested.

**Rollback.** Rolling back across this change means rolling back the app and the guest together:

1. Close admission with the refresh helper.
2. Run decision 7's conversion in the guest.
3. Restore the database from the backup taken before PR-C's migration, since startup requires the exact migration ledger (`operations/compatibility.service.ts:22-31`). Settings saved since then are lost, and PR-C's body says so.
4. Install both older builds.

This applies only to rolling back across this change. Once both sides include it, later changes can be rolled back on one side under their own compatibility rules; nothing here changes the existing optional greeting flags or outdated-guest refusals.

### 11. The live socket says when the agent settings change

The live socket is the app's one WebSocket, `/api/v1/live`, which `LiveUpdates` already keeps open on every page. It gains one frame.

- **A new `agent_settings` frame** carries the agent settings revision alone. A socket's pass sends it when it reads a revision different from the one that socket's last pass read and the pass sends no `ready`. It carries no settings, no credential fact and no command. The revision is read in the same repeatable-read transaction as the heads.
- **The socket's first pass and each replacement `ready` set the baseline without a frame.** The browser already refreshes every retained read on a `ready`, so a save that lands before the first pass is read then.
- **The browser treats the frame as it treats a `changed` frame:** a hint that saved state changed. It refreshes its retained reads through their normal reconciliation, and commands without a revision wait for a read started after it. Reads other than the settings can depend on them, such as which provider a step runs on. It never changes a draft. The page then applies decision 8 to what the settings read shows.
- **The server finds the change by reading, not by being told.** Each socket's pass already runs once a second; reading one revision in it works across processes and restarts and needs no channel of its own.
- **The protocol stays `bench-intake-live/3`.** The change adds a frame the server sends and changes nothing a client sends, so the server has no old request shape to refuse. A tab from before this change that receives the frame fails its frame check and asks for a reload, which is what a protocol refusal would have done. Leaving the version also leaves the "Live authorized channel" requirement alone, which the active change `push-agent-activity-live` modifies.

**Who gets the frame.** Every subscribed socket gets it. Mitch asked on 2026-12-17 whether a tab should subscribe only while Settings is open. The socket takes exactly one `subscribe` message when it connects and is closed on a second, so a subscription that follows the open page needs either a reconnect on entering and leaving Settings, which drops live coverage of the open batch for that moment, or a new message for changing a subscription. The frame is under a hundred bytes and is sent only when the settings change, and pages other than Settings hold reads that depend on the settings; the readiness strip (decision 9, task 10) is on every page. So every socket gets the frame, and each page refreshes only the reads it holds.

**Rejected alternative:** *a `BroadcastChannel` between tabs.* It needs no server change, but reaches only tabs of one browser profile and gives the readiness strip nothing.

### 12. One view of each credential for the whole page

Rounds 5, 8, 10 and 13 of PR-D2b2's review each found a part of the page that combined the draft, the sent save and the status read differently from the rest. One pure function, `credentialView`, now answers for each provider and sign-in method, and every part of the page only renders its answer.

| Input | From |
| --- | --- |
| The draft's change for this credential, if any | The page form |
| The save in flight or unsettled, and what it changes | `useAgentsPage` |
| The agent VM's status for this credential, or that it is unread or failed | `useProviderStatus` |
| Whether a status read newer than the page's last applied save has landed | `useProviderStatus` |

| Answer | Values | Read by |
| --- | --- | --- |
| `inPlace` | yes, no, unknown | Status pill, credential button, both dialogs' Remove and Sign out offers |
| `pending` | add, replace, remove, none | Unsaved note, help text, Save bar count, leave prompt |
| `reading` | yes, no | Status pill ("Checking…"), credential button (waits, with the reason), Save bar |

The components keep no second copy of any of these. A seeded sequence test drives the page through draft changes, saves answered, refused and lost, Try again, status reads that land, fail or arrive late, a change elsewhere, Reload, and leaving and returning, and checks after every step that:

- the button never offers Sign out or Remove for a credential a confirmed save removed, nor Add or Sign in for one a confirmed save put in place, before a status read newer than that save;
- every drafted credential change can be taken back without discarding the page's other edits;
- the leave prompt and the Save bar count name exactly the draft's credential changes;
- every hold dropped from the draft is released exactly once, and a hold a save may have applied is never released.

### 13. A new ChatGPT sign-in replaces this database's pending one

The guest allows one pending device login and refused a start while one was pending. Only the dialog that started a login knew its ID, so a cancel the browser failed to deliver (a lost answer, a reload, a closed tab) left a login that blocked every start until its code expired, 15 minutes later. Rounds 4 to 7, 11 and 12 of PR-D2b2's review each found one more such path, and each added recovery code to the browser.

- **`start_sign_in_hold` while a held sign-in login that this database started is pending** asks the provider to cancel that login, abandons it and its staging home whether or not the provider answers, and starts the new one. The guest is the one place that always knows the pending login.
- **A pending login of another database, or of today's dialog,** still refuses the start, so one database never ends another's sign-in.
- **A login already completed into a version** is not pending and is never replaced or abandoned. A poll that names it still answers the same version, as decision 7 requires for a lost answer, whether or not another login is pending. Its hold is released by the browser, or expires after an hour, as before.
- **The replaced login's dialog,** if it is still open in another tab, reads its next poll as expired and offers to start again. A poll or cancel that names a login this database abandoned or replaced, and that never completed, answers expired and leaves the pending one alone, so a cancel that arrives late never ends the new sign-in.

The browser then carries no clean-up duty:

- Closing the dialog sends one cancel, when it knows of a login still pending, and waits for nothing. Closed before its start answered, it has no login to cancel and sends nothing. It makes no final poll: a login approved but never added to the draft is abandoned by the cancel, or by the next start, or by its own deadline.
- **Holds have one owner each.** A hold the dialog has when it closes is released at the close. A poll already in flight at the close can still complete the login into a hold; when its answer reaches the browser, the browser releases that hold, once, whether or not a dialog has been opened since. Such a late answer changes no dialog and never the draft. If that answer never arrives, the browser does not know the hold exists and sends nothing: the hold expires after an hour and clean-up deletes its version (decision 3). No release is retried after the dialog closes.
- A start whose answer was lost is offered again in the open dialog, as a new start under a new key. A start answered only after the dialog closed is sent nothing: the browser never showed its login, and the next start or its deadline ends it.
- The dialog keeps no record of unanswered starts or unended logins after it closes, and resends nothing.

**Rejected alternative:** *keep making the browser's clean-up more thorough.* Each path it covers leaves the next one, and a closed tab can never clean up.

### 14. The model list can be read again by hand

Mitch asked for this on 2026-12-17 (board S9). The only retry was Try again inside an open list, shown only when the last read failed and an earlier list existed. The built-in list and a slow first read had none, and a list could not be refreshed when nothing had failed.

- **One action in three places:** the info popover on the card's model row, the note of a failed or built-in list, and a footer in a current open list. It is named Read again when the list is fine and Try again after a failure, and starts the same read for that provider and its sign-in method.
- **Not part of Save.** A read changes no setting. It works with unsaved changes and adds nothing to the Save bar.
- **A choice is never changed.** A model the new list no longer holds is marked as "Models listed from each provider" already requires.
- **One read at a time for a provider.** The action is disabled and says Reading… wherever it shows.
- **The card keeps its four rows.** The action is in the popover and the list.

Task 19.1 confirms what today's Try again calls before anything is built; a server change found there is planned in that task first.

## State, authority and failure behavior

### State table

| State | Where | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- | --- |
| Credential version | Guest, `<provider>-versions/<kind>/<version_id>` | One checked credential, or a ChatGPT home, with its `owner_id` (owning database UUID, or `null` for imported/legacy) | `check` (with `owner_id`), a Codex sign-in completing (with `owner_id`), today's commands until PR-D2 (`null`), and the first-start import (`null`) | `delete` from the owning database's clean-up only | The launcher mounting it for a turn whose manifest names it; management and catalogue reads naming it; `list` | Never renamed, moved or overwritten; never deleted while the turn keeper's journal names it, while it is the shared guest default, when the caller's `owner_id` does not match, or on the guest's own clock; secret never leaves the guest |
| Database credential owner | Intake server, `agent_credential_owner`, one immutable singleton row per database | Random UUID identifying this intake database to a shared agent VM | Migration `0077` (regenerated when cloning isolated test databases) | Never (immutability trigger) | Check, Codex hold start/poll/cancel, and clean-up | Distinct per intake database; binds every checked version and lost-reply orphan to the database that created it |
| Guest default | Guest, one per kind | The shared fallback version used by any database whose kind has no in-use row | The first-start import; today's commands until PR-D2 | Never after PR-D2 (protected from database clean-up) | Dispatch (`go default`), status, catalogue and validation while no in-use row exists | Protected from deletion by any database's clean-up so other databases sharing the VM keep their fallback; every change bumps the store's `generation` within its `epoch` |
| Store intent | Guest, each kind's `store.json`: `pending`, `rolled_back`, `completed` | A change under way; a kind handed to an older release; completed logins' answers (with `owner_id`) | `pending` by a change before its first effect (`remove_replaced` in the write that moves the default; `remove_replaced` again by `finishLogin` for today's sign-in; `complete_login` carrying `owner_id`); `rolled_back` by the rollback conversion; `completed` by a login's completion (carrying `owner_id`) | `pending` by the step that finishes its change, or the next start (a removal only after the keeper's release); `rolled_back` in the write that sets the import's default, or one that records an older-release removal; `completed` entries past their deadline | The management process's start, before it serves; the rollback conversion's start; the import; the sweep (a `complete_login`'s version); the changing commands of both providers; Codex status reads (`sign_out`); `poll_sign_in_hold` (matching `owner_id`) | At most one `pending`; every start finishes it before serving, apart from a `sign_out` a turn holds; a start that can't reach the keeper never writes the ready file; `rolled_back` is never cleared apart from setting the default it decided; `owner_id` survives crash recovery and repeat polls; no device code is stored |
| Observed default | Intake server, one row per paired VM and kind | The guest's default version, or `none`, as last reported, with its time | Each guest `list` or status answer; today's commands' answers until PR-D2; kept only if newer by `(epoch, generation)`, or across epochs by request order | Never; replaced by the next newer observation | The catalogue's due set and a scope's list when no in-use row exists | A projection of guest state, never a choice; a list read is bound to the concrete ID it names |
| Keeper install claim | Guest, `install.claim` beside `install.lock` | The start that may change the installed keeper or admission | Each managed start or standalone install under the guest lock | Replaced atomically only if the host observed the current owner | The installer, managed commands and keeper admission handlers | Claim replacement takes the install lock then the admission lock. Each handler checks the claim under the admission lock and holds it through completion, even after a client timeout. |
| Turn keeper journal | Guest, the keeper's journal on disk | A run's containers, its version, and whether they are being created, running or removed; then a `runs/<run_id>.removed` record for seven days | The keeper, before it calls Docker to create | The keeper, once Docker reports every container of the run gone and it has written the run's reap receipt; a keeper restart clears runs after restarting Docker; a retirement, when its delete completes | `retire` for a delete; `drain` for a refresh; the keeper's restart; the launcher connection closing | A journaled version is never deleted; a retired version is never mounted, across restarts; nothing is created after `close`; a removed tool worker always has its reap receipt; every removed run has a removal record bound to its recorded command |
| Hold record | Intake server, `agent_credential_hold` (no secret) | A version the server knows of: ID, provider, method, check time, model count, check kind, state (`held`, `released`, `adopted`, `retired`, `deleting`, `deleted`), and expiry | The check's confirmed answer (`held`); release; a save (`adopted`, and `retired` for the one it replaces); clean-up (`deleting`, then `deleted` once the guest confirms) | Pruned seven days after `deleted`, with the receipts | Save validation, which tells an expired hold apart; clean-up; the dialogs' replay | A save chooses only a `held`, unexpired record; clean-up never chooses a `held` or `adopted` record, or one retired less than ten minutes ago |
| In use | Intake server, `agent_credential_in_use`, one row per credential kind in each database | The version in use for this database's scopes, or `none` | A page save, in its settings transaction | Never; replaced by the next save | Dispatch (the manifest), validation, readiness, status requests, the catalogue's current-list rule, clean-up | Written only in a settings transaction under the VM credential lock; validation reads it in the same transaction; moving off the guest default never retires the shared default |
| Draft hold reference | Browser form state | Which hold the draft will choose | "Use this …" in a dialog, which releases the reference it replaces | Save, Discard, Reload after a change elsewhere, expiry shown on Save, leaving the page | Save request, card display | Holds no secret; a dialog's unadopted check never changes it |
| Draft base revision | Browser form state | The settings revision the draft was opened on | Opening the form on a verified settings read; a save of this page settling, to the revision its answer or receipt names | Discard and Reload, which open the form on the newer read | Save's `expected_revision`; `changedElsewhere` (decision 8) | Never advanced by a read while the draft has unsaved changes |
| A socket's last agent settings revision | Intake server, in memory, one per live socket | The revision that socket's last pass read | Every pass | The socket closing | That socket's next pass | A frame is sent only when a pass reads a different revision and sends no `ready`; nothing is kept across sockets |
| Pending device login | Guest, in memory in the Codex management process | The one device login under way: its ID, staging home, deadline and owning database | A start | Completion, cancel, its deadline, and, for a held sign-in's login, a `start_sign_in_hold` from the database that started it (decision 13) | Polls, cancels and starts | At most one; a start ends only a held sign-in's login that its own database started, never today's dialog's |
| Claude subscription check | Intake server, one row in `agent_token_check` | The current token ID, request order and last completed explicit check result | Check again reserves an order before the guest call and records the result only if the version is still selected and the answer is newer | A later check replaces the result. A different selected ID makes it inapplicable | Readiness | An old refusal cannot block a replacement |
| Key check result | Management creates `checks/<version_id>/`. Claude’s catalogue can write only the checks subtree. Each reader exclusively creates the next numbered `.seq` file before HTTP. The highest reservation survives restarts. A stopped reader can leave a gap. Each completed request atomically publishes a marker named by sequence, result and completion time in milliseconds. Management and catalogue lock that version’s checks directory across marker publication, sync, withdrawal on failure and pruning. Status takes the same lock to read the highest completed sequence regardless of clock changes. Provider requests run outside the lock. Writers prune older markers and reservations. | Last check's time and outcome for that version | The check, Check again, each catalogue read | Removed after the keeper releases the deleted version. Until then the directory identifies a retry. Every deletion, including startup cleanup of a placed key with missing metadata, requires keeper retirement before removal. The store syncs the directory after removing the record and version, including on retries, before releasing retirement. An ID absent from both this store and its checks never goes to the keeper. | Status read → card pill and readiness | Names its version; a refused result never turns the provider off |
| Attempt credential version | Intake server, `agent_attempt_credential`, keyed by attempt and turn count | Scope, start time, provider, method, mounted version and the turn's credential `outcome`: `refused` when the provider refused the sign-in, `accepted` when the turn ran to its end, and empty while the turn is starting or when it failed for another reason. `outcome_at` is when that was stored; of a version's outcomes the latest by it decides, since turns overlap | The worker records the mount with the slot command before dispatch. The runner sets `outcome` and `outcome_at` together in the turn's settlement transaction; a turn put back unsent or requeued after a startup timeout sets none | With the attempt | The readiness projection | Attempts without one never count toward readiness |
| Stored model list | Intake server, `agent_model_catalog` for host profiles and `agent_vm_model_catalog` for VM profiles, keyed by paired VM, provider, method and version | One version's list, `not_listed` or last failure | The publisher, only for the version the read used | Once its version is deleted and a later version of that provider and method has a list | Settings' pickers and list states, through the scope's version in use | A read writes only its own version's row; an earlier-sign-in mark is worked out, never stored |
| Agent settings and receipt | Postgres (existing) | Saved settings at a revision | The settings transaction | Pruning (receipts only) | Everything, as today | Revision increases by one per save; settings, in-use rows and hold states change in one transaction |

### Authority

Only the Settings page, through the intake API, can start a check, release, or a save that commits. Only the intake server sends guest credential commands, and only the paired worker carries them, as today. The guest refuses any command that is not from the paired worker. Save validation is enforced on the server; the page's validation is for display.

### Failures at each boundary

| Where it fails | What the operator sees | What is true |
| --- | --- | --- |
| Check: guest unreachable, outdated, provider unreachable | Dialog stays open with the reason | Nothing held; a version made before a lost answer is cleaned up after an hour |
| Check: provider refused | Dialog: "… refused this key/token" | Nothing held |
| Save: invalid page | "Can't save: N problems", each marked | Nothing changed |
| Save: revision conflict | "These settings were changed in another tab or window. Reload to continue." with Save disabled | Nothing changed; Reload discards the draft and releases its holds |
| Live notice late or lost | Nothing until Save, which is then refused as a conflict | The revision check alone keeps a stale draft from saving |
| ChatGPT sign-in: cancel never delivered | Nothing; the next Sign in works | The next held sign-in start from this database replaces its pending held login; otherwise it ends at its own deadline |
| Save: hold expired or released | "… wasn't saved in time" with Save the rest | Nothing changed; Save the rest, offered only if the page is still valid without that change, drops it from the draft |
| Save: `COMMIT` answer lost | "Couldn't confirm this save" with Try again | Try again sends the same `save_id`: its receipt answers saved, or, with no receipt, the save runs again |
| Clean-up: delete refused or lost | Nothing | The version stays `deleting` and is deleted at a later clean-up |
| A version deleted before its turn mounted it | The attempt waits for login, then retries | The guest greets `credential_missing`; the retry reads the in-use row again |
| Save with the agent VM offline | Saved | A save makes no guest call; turns wait for the VM |
| A chosen version the guest lost after its check (VM reset) | Saved; its first turn waits for login, and the strip shows the credential missing | The status read names the version in use and the guest reports it missing |
| Turn keeper restarted with any run journaled | Turns on the VM end and settle through the exact-journal probe, never retried blindly | The keeper restarts Docker, confirms removal, writes reap receipts and clears runs before answering |
| A Docker create's answer lost at its deadline (a stalled Docker) | As for a keeper restart: turns on the VM end and settle through the exact-journal probe | The keeper refuses starts, restarts Docker at once so the create can't register later, then removes and records every run |
| A launcher killed after `start` | Its turn ends | The keeper sees its connection close and stops the run |

### Compatibility

**Contract**

- `PUT /agent-settings` keeps its shape, and `credentials` is optional. A save without it behaves as today, plus the new validation rules.
- The removed credential mutate routes go in the same release as the frontend that stops calling them.

**Existing data**

- Rows with every provider off, or the default provider off, still load.
- The page shows them as problems, and Save refuses until they are fixed.
- Runtime (`resolveSelection`) is unchanged for such rows.

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| Page validation rules | Unit tests of one shared `checkAgentSettingsPage` (contracts or server), run by the server and imported by the page | Same rules both sides |
| One-transaction save | Server tests and PG-tier tests: settings, receipt, in-use rows and hold states written together; validation reading the in-use rows in the same transaction; two scopes changing one kind serialising on the VM credential lock; a lost `COMMIT` answer replayed from the receipt; a save succeeding with the agent VM offline and while clean-up's guest `list` hangs | Nothing outside one transaction decides a save |
| Event-order safety | A seeded randomized sequence test over saves, checks and clean-up. Events: check (ok, refused, answer lost), release, expiry, a save choosing holds or removing, a save from another scope or tab, clean-up (list, mark, delete ok, refused as held by the keeper, lost), a turn dispatched, started by the keeper and stopped, a launcher killed mid-start or mid-stop, a keeper restart, and a worker restart. Events are injected between the clean-up's list, mark and delete, and between a turn's dispatch and its mount. After every step it checks: the in-use version of each kind exists on the guest; no `held` or `adopted` version is deleted; a version the keeper's journal names is never deleted; no turn mounts a version other than its manifest's; validation and readiness name the same version; no secret in any row. | The class of interleavings, not chosen cases |
| Guest versions, turn keeper and delete | `intake-server/src/agents/environment.test.ts` extensions, with a fake provider HTTP server for key checks: a check creating a version; `list` and an idempotent `delete`; delete refused while the keeper journals the version and for the default while it is the resolution; a retired version never started; bridge tests of the keeper with a fake Docker: a launcher killed between `start` and Docker's answer, an overdue `stop` after the launcher died, and a keeper restart with a create in flight restarting Docker before answering; the 32-version limit; the first-start import; today's commands moving the default | Guest-side rules, including a running turn keeping its version |
| VM API-key route | Coordinator, lane-offer, relay and worker tests for API-key attempts on plain and tool profiles, a plain API-key turn reaching `api.openai.com` through its own proxy while a plain subscription turn can't, and egress tests that a Codex subscription turn with public pages on can't reach `api.openai.com` | An API-key turn starts with only its key, and subscription turns stay off OpenAI's API |
| Turn mounts per route | Bridge tests of both launchers for each provider and method, listing what the turn container can read: only its manifest's version, no versions directory, no other kind's version; coordinator tests that two waiting attempts of one route across a save each claim a peer of their own version, and that a reap after a sign-out runs on a `go probe` lane | Holds and other credentials never reach a turn |
| Current list | Store tests: after a save changes the in-use row, the scope shows the old version's list as from an earlier sign-in until the new version's row has a list; a late success, `not_listed` or failure from a read with the old version changes only that version's row; a save in scope A makes a read due for scope B's view with no B scheduling; the page's own query marked before the bar confirms | An old list never shows as current after Save |
| Catalogue protocol | Tests that a version 2 worker admits no version 1 catalogue connection and reads it as an outdated guest, and that a stored row keeps the read's own source and version | A mismatched pair never reads wrong data |
| Holds stay independent | Server and frontend tests: check A and Use, check B and close, then save chooses A; the fifth check is refused; clean-up deletes B's version and never A's | A dialog never drops the draft's hold |
| Rollback conversion | The conversion, then the old image's promotion, disconnect and Claude store read, run against a versions layout, signed in and signed out | Rollback leaves a working sign-in and token, or a clean signed-out state |
| API keys only on their route | Turn environment tests for each provider and method on the shared-VM profile; egress tests in `tooling/deployment/tests/test_guest_egress.py` | No key reaches the wrong child or host |
| Page behaviour | Frontend tests by role and label covering:<br>• Save bar and count<br>• Discard<br>• refusal marks<br>• a change elsewhere: silent with nothing unsaved, banner with Save disabled and Reload otherwise<br>• expired hold<br>• leave prompt<br>• dialogs' check and Use<br>• sign out then sign in<br>• default provider greyed but kept<br>• fixed card height (layout assertion on row structure) | jsdom only; visual height checked in the demo recording |
| Readiness strip | Server unit tests of the readiness rules: a refused token replaced by a saved one clearing as the save commits, status facts about another version ignored, a late outcome for an old version not counting, plus a frontend test of the shell strip on two routes | Known facts only; unknown never warns; old refusals don't outlive their version |
| Claude token check and list | Task 1 confirmation probe against the real API with a real setup token, a revoked token and a malformed one, recorded on PR-A. Unit tests with a fake Anthropic server for accept, refuse, unreachable, the OAuth refusal falling back, and paging. | Live behaviour, which mocks can't prove; the fallback classifier against a pinned answer |
| Claude subscription list | Catalogue tests: the guest reads the models endpoint with the Bearer token through the proxy; `guestReader` stores an `api` list for a setup token; the OAuth refusal falls back to the CLI read and `not_listed` | The list's source and fallback, and #405's stored row |
| Real VM | Smoke on `bench-agent-m1-local`: hold and save a key, a token and a sign-in; run a turn on each route; sign out while a turn runs | Live guest image, egress and provider answers |
| Change elsewhere reaches the page | Live route tests: a committed save sends one `agent_settings` frame, an unchanged revision sends none, and a revision is never announced before it commits; `LiveUpdates` tests: the frame refreshes the retained reads as a `changed` frame does | The hint is sent once a change |
| One view of each credential | Unit tests of `credentialView`, and the seeded sequence test of decision 12 | Pill, button, notes, Save bar and leave prompt can't disagree |
| A sign-in never blocks the next | Guest tests: `start_sign_in_hold` replaces the same database's pending held login, asking the provider to cancel it and abandoning it even when that fails; another database's pending login, and today's dialog's, still refuse | No browser clean-up is needed for the next sign-in to start |

The full intake PG and process tiers run in CI after review is clean; locally only the files covering the change run.

## Migration, rollout and recovery

**Database**

- One migration adds `agent_credential_owner`, `agent_credential_hold`, `agent_credential_in_use`, `agent_credential_observed_default`, and `agent_attempt_credential`, which records each VM attempt's route, version and whether sign-in was refused, keyed by attempt.
- It moves VM catalogue storage to `agent_vm_model_catalog` keyed by paired VM, provider, method and version; existing VM rows are dropped and read again, since none records a version. Host-profile rows and the receipt table are unchanged.

**Guest image**

- The image must be rebuilt and the agent VM refreshed before the new Settings can change credentials. The refresh also switches Claude's subscription list to the models endpoint; its next scheduled read replaces a `not_listed` record.
- On its first start, the image imports Claude's stored token and Codex's `account` home as versions and makes them the defaults (decision 3). **The legacy material is the import's only trigger; there is no import marker.** On every start, if `claude-store` holds a token or `codex-state/account` holds a sign-in, the guest moves Codex's threads out (a move that skips what is already moved), finds a version whose recorded content hash matches the legacy material (released by the keeper first) or creates one, makes it the default, and only then removes the legacy secret. An import interrupted at any step finds the same version on its next start, when the keeper answers its release. After a paired rollback and a credential changed on the older release, the next upgrade sees the rebuilt legacy material and imports it as the new default; the restored database has no in-use rows, so turns follow it. So once a replaced or removed credential's version is deleted, no copy of it is left. Rollback rebuilds both from the versions in use (below).
- **Order:** deploy the app (worker) and refresh the guest from the same commit; the refresh helper closes admission and drains turns first (decision 10). Until the guest is refreshed, credential changes say "Agent VM needs an update".

**API keys**

- On VM profiles, keys in the worker environment never reached the guest, so nothing moves.
- The Settings help text that pointed at environment variables is removed (#402).

**Rollback**

- Rolling back across this change rolls back the app and guest together, with decision 10's steps and decision 7's conversion.
- The old image ignores the versions directories.

**Operations**

- Server logs record save IDs, hold and version IDs, and clean-up deletes, never secrets.

## Risks and open decisions

**Reloading after a change elsewhere (decisions 8, 11 and 13)**

- A tab with unsaved changes loses them when another tab saves first, and a key or token it had checked must be pasted again. Mitch accepted this on 2026-12-17.
- Two tabs signing in to ChatGPT at once: the second start ends the first tab's login, and that dialog offers to start again.
- A pending login another database started on a shared agent VM still blocks a start until it ends or its code expires. Databases share a VM only in tests.
- The guest change needs a rebuilt image. Until `bench-agent-m1-local` is refreshed (task 11.1), a login the browser failed to cancel there blocks the next start for up to 15 minutes, as it did before this change.

**Claude subscription token against the models endpoint**

- Anthropic's terms limit subscription OAuth to "ordinary use of Claude Code and other native Anthropic applications". Mitch accepted that grey area on 2026-12-10 for his personal use. No other Anthropic endpoint is called with the token.
- Anthropic may stop accepting OAuth on the endpoint. Its known refusal triggers the fallbacks in decisions 5 and 6.
- If the refusal changes shape, every token would read as refused. Save would then refuse new tokens, but tokens already in place keep working, and the list read fails and keeps its last good list. The server log records the refusal's error type, never the token, so the cause can be found. Updating the classifier fixes it.

**API keys in the guest**

- This widens what a compromised guest could use. The keys sit in their own directories, which are mounted only into their route's turns and the provider's management and catalogue processes.
- #447 (Codex tool workers can read kept Claude transcripts) shows the isolation must be tested, not assumed. Task 3 tests it.

**A restored database and the versions its source created**

- A restore gives the database a new credential owner ID, so a restored copy sharing its source's VM can never delete the source's versions.
- The restored database's own holds then name versions it no longer owns. Versions in use keep working. A clean-up delete for one is refused as not owned, stays `deleting` and is sent again each pass, and the version stays in the guest. Handing ownership to a database that replaces its source is not built: it needs an operator step in the guest, which is out of proportion to this change while every database holds test data.

**A sign-in changed by today's dialogs, before the guest reports it**

- Until task 9 removes them, today's dialogs send an invalidating refresh when a change may have landed and its answer was lost. The earlier list is marked as from an earlier sign-in at once, and the worker asks the guest for its default, again at the poll's pace until it answers. A change whose answer was lost and for which no dialog sent an invalidation is not marked: the earlier list reads as current until the next guest answer (a status read or a command) reports the new default.

**Old credentials stay on the guest a little longer**

- A replaced version is deleted at the next clean-up at least ten minutes after it was replaced, and later if a turn still uses it or the guest is unreachable. A removed key or sign-out therefore stops being used by new turns at once, but its version stays on disk until then.
- Accepted: it is reachable only by the management and catalogue processes and turns that already had it.

**OpenAI egress**

- `api.openai.com` is allowed for Codex API-key turns, key checks and API-key list reads only, so the per-turn policy file must carry the route.
- If it can't, the spec's egress clause must change first. Task 3 stops and asks Mitch rather than widening egress for every Codex turn.

**Fallback classifier without live evidence**

- The OAuth refusal may never be observable while Anthropic accepts subscription tokens. In that case the fallback ships disabled (decision 5), and every 401 or 403 is a refusal. This is a deferred limit, recorded in the plan PR's body and in `notes.md`.

**A key that lists models but can't run**

- A key with no credit or model access passes the check and fails its first turn, as a known refusal.
- Accepted: spend checks are out of scope.

**Multiple intake databases sharing one VM**

- Multiple intake databases (for example separate dev checkouts) may pair with the same agent VM. Each database owns its own `agent_credential_owner` UUID, its own `agent_credential_in_use` selections, and its own clean-up.
- The 32-version-per-kind cap (`MAX_VERSIONS_PER_KIND`) is shared across all databases using that VM, plus any unowned imported or legacy default version.
- Versions owned by a database that is dropped or stops running permanently are never deleted by another database based on age alone; they remain on the guest until removed manually or by a VM reset.
- Cloning a database without regenerating `agent_credential_owner` (as `isolatedDatabase()` does for tests, matching `media_store_identity`) would cause both copies to share an `owner_id`. Backup-and-restore into a second live database alongside the original requires regenerating `agent_credential_owner`.

**BI-036 (prepared VM guests)**

- BI-036 plans to start a guest per route before a turn is known. A turn's credential version is only known at its start line, so BI-036 must mount the version after `go`, or keep a prepared guest bound to the version in use when it started and discard it when the in-use row changes. This is recorded on BI-036's plan as a limit it must meet.

**#519 (replay after a worker restart)**

- A replayed check makes another version, which clean-up deletes after an hour. It can fill a provider's four holds for up to an hour; the fifth check is refused, never evicting. `list` and `delete` change nothing when replayed.
- The issue stays open for the remaining commands.


**Refreshes across two checkouts (deferred from PR-A0 review round 7)**

- A force-quit `pnpm vm:setup` can leave its guest installer running after the host lock is freed. If another checkout's `pnpm dev`, whose keeper and image are already installed, then starts relays and opens admission without a refresh, the old installer can still close, drain or replace the keeper under them.
- Task 14.2.5 resolves #569. Every start takes the guest install lock. A claim replaces only the owner that its host observed. If another owner appeared, only a live host can ask again. The installer and managed commands check ownership under the install lock.
- Both managed and standalone claim writers take `admission.lock` after `install.lock` before replacing the claim. The keeper takes only `admission.lock` for open, close and drain, so a caller holding the install lock can wait for it. The keeper checks the managed request's original claim after acquiring the lock and holds it through the last write or drain. A client timeout cannot release the keeper's lock. A late request either finishes before takeover or sees the new claim and fails. Manual operator commands serialize on the same lock without an installer claim.
- Before moving from a checkout whose installer predates claims, let all prior setup and guest install commands finish. An already-running installer from that release cannot check a successor's claim. This is a one-time upgrade requirement.

**Limits found by the post-merge review (deferred to their delivery PRs)**

The post-merge review of `caeb6839` found these after Mitch chose, on 2026-12-11, to merge the plan and register what it found. Each one blocks the PR that owns it: that PR fixes the design and the delivery together, or stops and asks Mitch. None is a defect in merged code.

| ID | Limit | Owner | Priority or resolution |
| --- | --- | --- | --- |
| PM-1 | **The refresh fence has no owner across both entry points.** `vm:setup` provisions and exits, while `pnpm dev` starts its relays only after the refresh returns (`tooling/dev/vm-setup.cjs:165-217,395-412`), so step 4's reopen has no owner and admission can stay closed after setup then dev. Stopping the relays once also doesn't stop a new legacy launch during the first install's Docker restart. Split drain-and-install from the managed launcher's verified reopen, and serialise both entry points and relay start per VM. | PR-A, task 2.2.16 | Resolved 2026-12-11 in decision 10, "Refreshing the agent VM" |
| PM-2 | **Not every interrupted turn has a reap receipt.** Plain guests never write one, and a tool guest writes its input only after reading the command, while the coordinator records the command before sending it (`guest-main.ts:29-35`, `guest-turn.ts:167-181`, `coordinator.ts:1023-1031`). Persist a command-to-run binding before sending, and have the keeper give command-bound removal evidence for both launchers, kept apart from the outcome. | PR-A, task 2.2.17 | Resolved 2026-12-11 in decision 7, the turn keeper's removal records |
| PM-3 | **Observed defaults can go backwards, and catalogue v2 has two request shapes.** A late reply sampled before a legacy command changed the default can make the old default current again. Task 2's catalogue line still sends `default`, while decision 6 requires a concrete ID. Order observations by a guest-issued generation, including `none` and an import or reset epoch, and give PR-A a concrete-ID discovery path with one v2 decoder. | PR-A and PR-C, tasks 2 and 5.2.7 | Resolved 2026-12-11 in decision 6, "The default's identity" (both parts) |
| PM-4 | **A later edit can release the hold an unsettled save names.** Replacing or discarding a credential releases its hold at once (decision 3, the app-settings "Credential changes held until the page saves" requirement), so Try again of a frozen save can fail. Protect an unsettled save's hold references from release until it settles, without extending their expiry, and define navigation and Reload. **Resolved for the page in PR-D1** (`useAgentsPage`): while a save is unsettled, releasing a hold its request names is deferred; it is released once the save is proven not to have applied, and dropped once it applied. Leaving is asked through the leave prompt, and its Discard releases the draft's holds under the same rule. Reload after `save_outcome_unknown` neither releases nor keeps the frozen save's holds, since whether they were taken is unknown; an unused hold runs out within the hour. The dialogs' own release on close is PR-D2's. **Resolved for the dialogs in PR-D2b2**: a dialog releases a hold it made and did not hand to the page (on an edit of the text, on closing, and when a check's answer arrives after either), and never the hold the draft already uses for that credential. The ChatGPT dialog makes one final poll on closing, releases a sign-in that poll finds held, and otherwise cancels the login. A check whose answer is lost leaves its hold until it runs out within the hour, unless the same text is checked again, which finds it under the same check key (#974). | PR-D1 (page), PR-D2 (dialogs), tasks 7 and 8 | High |
| PM-5 | **The import marker has no lifecycle across rollback and re-upgrade.** After paired rollback, a credential changed on the older release and a second upgrade, the marker can skip the import, keep an obsolete default and leave a legacy copy. Make rollback re-arm the import, or make the import generation-based. | PR-A, task 2.2.5 | Resolved 2026-12-11 in "Migration, rollout and recovery", the import |
| PM-6 | Resolved with Mitch. The plain guest or tool worker running the provider mounts only its named key version read-only. Verify mounts separately from the provider child environment. | PR-B, task 3 | Resolved |
| PM-7 | **PR-C breaks today's Check again before PR-D2 switches the client.** Today's client sends `refresh=true` and a provider-only list refresh (`useProviderStatus.ts:120-128`, `useModelCatalog.ts:108-115`). Keep the old HTTP shapes through PR-C, switch client and server together in PR-D2, and have the new POST own the version-bound list request too. | PR-C and PR-D2, tasks 5.2.11 and 8 | PR-C resolved by decision 6. Task 8.6 removes both legacy request shapes at the client switch, in PR-D2c, with the routes that serve them: Check again sends the new POST with the method and version the card shows. PR-D2b2 removes the dialogs' use of them: a dialog changes nothing in use, so it asks for no fresh read and no list mark; after a save that changed a credential the page asks once for a fresh status read of that provider, and the server marks the list with the save. PR-D2b1 leaves both shapes in use. The server's support for them goes with the old routes in PR-D2c. The new client path must hold these rules, found in PR-D2b1's review before the path was moved here: the POST alone schedules the list read; the status read that follows a check starts after the POST answers and is never dropped for a read already out; a check in flight is guarded in the server scope by provider, method and version, so leaving and returning cannot send it twice; and a failed check is shown only for the provider, method and version it named. |
| PM-8 | **Dispatch needs its own envelope.** Guests validate the retained manifest against exact `/6` or `/7` schemas (`coordinator.ts:1004-1013`, `session-manifest.ts:3-7`, `worker-turn.ts:44-46`), so adding the version to it fails every turn. Re-resolving it for a probe would also change the journal digest. Define a validated per-turn dispatch envelope outside the retained input, bind it to the offer and mount, and keep the exact sent command for probes. | PR-A and PR-C, tasks 2 and 5 | Resolved 2026-12-11 in decision 6, "The dispatch envelope is the turn command" (both parts) |
| PM-9 | **A failed refresh of the current version can hide its own list.** The store keeps a version's last good list and its latest failure on one row (`model-catalog/model-catalog.service.ts`). Show the version's own list with the failure note, and use an earlier version's list only when the version has none. | PR-C, task 5.2.7 | Resolved in decision 6, model lists. |
