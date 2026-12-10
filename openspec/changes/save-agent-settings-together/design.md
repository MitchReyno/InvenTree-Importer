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
- The server serializes saves per scope with an advisory lock. It refuses a stale revision with 412, and keeps a receipt per `save_id` (payload digest, base revision, new revision) written in the save's own transaction (`intake-server/src/agents/settings.ts:233-459`, `schema.ts:65-74`).
- Receipts are pruned to 200 per scope and 7 days. A resend older than the pruning watermark answers `save_outcome_unknown`.

**Validation**

- `checkAgentSettings` refuses an enabled provider without a valid model, an off default provider, and steps on an off provider. It accepts every provider off (`settings.ts:180-199`).
- The frontend refuses more at the controls and silently normalizes on dispatch (`ProvidersAndSteps.tsx:84-107`, `settings-fields.ts:153-172`).

**Frontend save stack**

- `useSubsectionForm` gives one React Hook Form per subsection, with `auto` and `text` channels (`frontend/src/components/settings/agents/useSubsectionForm.ts`).
- `createSaveQueue` serializes and debounces saves per page (`save-queue.ts`).
- `useSettingsSave` maps server codes to `conflict`, `unresolved` and `invalid`.
- `useDirtyForms` feeds the app navigation guard and flushes the queue before leaving.

**Credential path (BI-035)**

1. `credential-commands.ts` takes an advisory lock and keeps a receipt keyed by idempotency key.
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

- `GET /api/v1/agents/provider-status` reads the guest status socket with a 5-second cache (`provider-status.ts`).
- Claude reports only whether a token is stored. Codex reports its last `account/read`.
- Refusals are seen only as `last_sign_in_failure` from the latest subscription session (`sign-in-failures.ts`).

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
- An older guest image refuses the new commands as outdated, rather than half working.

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

**Trade-off:** a lost answer is no longer resent automatically. The operator sees "Couldn't confirm" and chooses Try again, which resends the same `save_id`.

### 2. One save request carries the settings and the credential changes

`AgentSettingsUpdate` gains `credentials`: for each provider and sign-in method, either nothing, `{ hold_id }` or `{ remove: true }`. Codex subscription's removal is a sign-out. The server validates the page as it would be after the save. For that check:

- a provider "has a credential" for its method if the current status says one is in place and it isn't being removed, or if a hold is named;
- the hold must be known to the server, unexpired, and of that provider and method.

**Rejected alternative:** *a separate "commit credentials" call before the settings save.* Two requests from the browser can't be all or nothing, and the second can be lost after the first applied.

### 3. Holds live on the guest; the browser and server keep only references

A check request carries the secret once, sealed through the existing channel, to the guest. The guest checks it with the provider and keeps it in a private hold store with a random 128-bit `hold_id`, the check time and an expiry of one hour. The intake server records only the hold's ID, provider, method, check time and expiry, for validation and display, never the secret. The browser keeps only the `hold_id` and the display facts.

**Holds are independent.** A new check never removes another hold, because one may already be in a draft (another dialog, or another tab).

- A hold is removed only by its own release, its expiry, or a commit that names it.
- Each provider and method keeps at most four holds. A fifth check is refused with "Too many unsaved checks"; it never evicts a hold.
- Closing a dialog releases only that dialog's own unadopted hold. "Use this …" moves a hold into the draft and releases the hold it replaces there.

**Turns never see a hold.** Hold stores, restore points and the save journal sit in directories mounted only into their provider's management container:

- `claude-holds` beside `claude-store`;
- `codex-holds` beside `codex-state`.

No turn, tool worker or catalogue container mounts them. Today's turns mount `claude-store` read-only and `codex-state` read-write (`tooling/deployment/bridge/tool-turn.sh:36-41`). Decisions 6 and 7 narrow those mounts to the credential the turn's route uses.

**Rejected alternatives**

- *Browser keeps the secret until Save.* The secret would sit in page memory for up to an hour and be sent twice. A reload would lose it silently.
- *Server keeps the sealed secret in Postgres until Save.* That puts secrets in the app database and its backups, which the spec forbids.
- *One hold per kind, newest wins.* Checking a second key would silently drop a hold the draft already uses.

### 4. Ordered save with restore points

**Ownership.** The existing scope lock is `pg_advisory_xact_lock` (`settings.ts:233-237`), so it ends with its transaction and can't span guest calls. The save intent row is the ownership fence instead:

- There is one intent per scope (a unique key).
- It holds an `owner` token and a `lease_until` set to the request deadline plus 30 seconds.
- Every intent write takes the advisory lock and checks the owner token in the same transaction. This covers recording a step outcome, choosing a direction and the final settings write.
- A writer that finds another owner stops without writing.

```text
txn(lock): replay?        same save_id with a finished receipt          -> answer it
txn(lock): resume?        same save_id, intent unfinished, lease expired -> take ownership, continue below
txn(lock): busy?          another intent with a live lease              -> 409 save_in_progress
txn(lock): check revision expected_revision == current                  else 412 conflict
txn(lock): validate page  as it would be after the save                 else 422 with every problem
txn(lock): write intent   save_id, owner, lease, digest, base revision, ordered steps, direction=forward
for each step:            txn(lock, owner): mark step sent
                          guest commit(save_id, step_no, hold or removal)
                          txn(lock, owner): record outcome
txn(lock, owner):         settings rows + receipt, delete intent
guest finish(save_id)     best effort; an unfinished finish is retried by the next read
```

**The guest journal.** Each credential process keeps a per-save journal in its hold directory. For each step it records the hold it consumed, the revision it produced and the restore point.

- Commit and undo are idempotent by save ID and step number.
- A commit for a save the journal marks undone is refused.
- Restore points and the journal entry are kept until `finish` or `undo` for that save is confirmed, with no time expiry. There is at most one unfinished save per scope, so this stays bounded.

**Direction is decided once.** The intent records `direction`: `forward` or `undo`.

- It changes from `forward` to `undo` in its own transaction, before any undo is sent.
- It never changes back.

**Failures**

- **A step is refused** (expired hold, stale revision, outdated guest), or the settings write fails:
  1. The server sets `direction=undo`.
  2. It sends undo for that save ID; the guest reverses every journalled step in reverse order.
  3. It deletes the intent and answers "couldn't save" with the reason.

  The guest restores each restore point under a new revision. Nothing was changed, so the bar says so.
- **A step's answer is lost, or an undo can't be confirmed:** the intent stays, and the server answers `save_outcome_unknown` with the save ID. Try again resends the same request. A retry reads the guest journal for the save ID, not hold existence:
  - **`direction=forward`:** steps the journal shows committed count as done. If every remaining step's hold is still valid, the save continues forward; otherwise it sets `direction=undo`.
  - **`direction=undo`:** it sends undo again until confirmed.
  - The page never sends a different save while an intent is unfinished.
- **The browser goes away** with an intent unfinished: once the lease expires, the next settings read or save for that scope takes ownership, sets `direction=undo`, and undoes. If the guest can't be reached, the read reports `unfinished_save`. The page then shows "A save didn't finish" with Try again, and Save stays blocked until it's resolved. The restore points survive however long the guest is down.
- **Two owners:** a request whose lease expired mid-save loses ownership. Its next intent write fails the owner check, and the guest refuses its late commits once the new owner's undo is journalled.

**Rejected alternatives**

- *Forward-only completion* (credentials first, settings retried until done): an abandoned save leaves credentials changed under the old settings. For a removal, that leaves a provider on with no credential, and the drawn "Nothing was changed" would be false.
- *Two-phase prepare and commit on the guest:* a guest-side prepare adds no guarantee over a restore point. Both processes still commit separately, and the database is a third party either way.
- *A session-level advisory lock held across the guest calls:* the lock dies silently with its connection, and a pooled connection can't be held across awaits safely. A lease on a row survives a crash and can be checked.

**Trade-off:** during an undo, a turn that starts between commit and undo runs with the new credential. That credential was checked and the operator chose it, so this is accepted and stated in the risks.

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
- The request reuses the host reader's request shape with a Bearer header in place of `x-api-key`. Node's `fetch` doesn't use a proxy by itself, so the request goes through the proxy by Node 24's `NODE_USE_ENV_PROXY` or a CONNECT tunnel through `node:https`. Task 2.1 picks one; neither adds a package.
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

- Each provider keeps its API key in a directory of its own: `claude-key` and `codex-key`, beside the subscription stores. The Claude subscription store is unchanged.
- The key has a revision, a save time and the last check's time and outcome.
- Keys are written only by commit, through the hold and journal rules of decisions 3 and 4. The status read reports saved, not saved, or refused at the last check.

**Turns get only their route's credential**

- On shared-VM profiles, `environment.ts` stops reading `host.env` for API keys.
- `tool-turn.sh` mounts credentials by the sealed route:
  - a Claude subscription turn mounts `claude-store` only;
  - a Claude API-key turn mounts `claude-key` only;
  - a Codex subscription turn mounts its active generation only (decision 7);
  - a Codex API-key turn mounts `codex-key` read-only and a fresh `codex-api` home.
- The worker inside the turn injects `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from its mount, as it already reads the token.

**Credential uses outside turns.** Each credential has exactly these uses besides its own route's turns:

- its check;
- its own provider's model-list read: the Claude token and key from the catalogue container, Codex's key from the Codex management process.

The specs name these uses, so "supplied only to …" stays true.

**Egress**

- Codex's egress allows `api.openai.com` only for:
  - a Codex API-key turn, through the per-turn policy file, which gains the turn's route;
  - the Codex management process's key checks and API-key list reads, through its own egress socket.
- Codex subscription turns never get it. If the policy file can't carry the route, the spec must change first: stop and ask Mitch, rather than allowing the host for every Codex turn.
- Claude's set already includes `api.anthropic.com`.

**Isolation**

- Tool workers and turns of the other route mount no key or store they don't use (compare #447). Task 3 tests, per route, what a turn can read.

**Model lists**

- API-key model lists are read in the guest from the models endpoint with the key in place (`model-catalog/readers.ts` already has the request shape).
- `catalogRoute` gains a guest route for `api_key` on VM profiles.
- Codex with an API key lists the pinned Codex's built-in catalogue, marked by the IDs OpenAI's `/v1/models` gives for the key, as `hostCodexApiReader` does on the host. Without a key, the read answers `signed_out`. An outdated guest reads as unavailable, and Settings shows the built-in list.
- Guest models-endpoint answers are cut down before framing to the fields the normaliser reads:
  - Anthropic: `id`, `display_name`, `capabilities.effort`;
  - OpenAI: `id`.

  They then fit `CATALOG_FRAME_BYTES` (64 KiB, `shared-vm/model-catalog.ts:22`). An answer still over the limit fails as an oversized read.

**Claude's subscription list from the models endpoint**

- The catalogue container reads `GET /v1/models` with the saved subscription token as a Bearer credential, through its egress proxy. It pages as `hostClaudeApiReader` does, and a read across a token revision change is discarded as today.
- One request-shape helper serves the host key reader, the guest checks and the guest list reads; only the credential header differs.
- On the pinned OAuth refusal, the reader falls back to today's CLI `initialize` read. A setup token's aliases are then recorded `not_listed`, and Settings shows the built-in list as it does now. Any other 401 or 403 answers `signed_out`.

**The reply's version.** The guest's catalogue request and answer are decoded with exact key sets (`shared-vm/model-catalog.ts:74-110`), so neither side can add a field unannounced.

- A new guest advertises `catalogReply: 2` in the greeting that already sets `catalogCapable` (`coordinator.ts:305-311`).
- The coordinator sends a version 2 request (`reply: 2`) only to a guest that advertises it.
- The guest uses the models endpoint and answers with `source: 'api' | 'cli'` only for a version 2 request. For any other request it does today's CLI read in today's shape.
- An old worker with a new guest, or a new worker with an old guest, therefore keeps today's behaviour; both directions are tested.
- `CatalogRead` gains an optional `source`. The publisher stores `read.source ?? reader.source` instead of overwriting it (`model-catalog/worker.ts:84-95`). The stored row's source is tested.

*Rejected: keep the CLI read for subscription lists.* It lists only aliases for a setup token, the only token kind the guest stores, so the pickers would keep showing the built-in list.

**Host profile `native-agent/2`**

- Unchanged: keys come from the worker environment, and the API key dialogs say so and store nothing.

**Rejected alternatives**

- *Send the key from the worker with each turn* (worker env or app storage). It needs the key outside the VM and repeats it on every turn.
- *An `api_key` column in the Claude store.* Every Claude turn mounts that store, so subscription turns could read the key. The old image's positional insert would also stop matching the table.

### 7. Codex sign-ins swap by generation

**Holds**

- A device sign-in runs in a staged home under `codex-holds`, not `codex-state`. It is recorded as the Codex hold once `account/read` confirms a ChatGPT account.
- Starting a sign-in is allowed while an account is in place.

**Commit**

- Commit moves the held home into `codex-state` as a new generation directory `account-<n>`, and atomically replaces the `account` symlink. The management container mounts the parent of both directories, so the move is a same-mount rename.
- `tool-turn.sh` resolves `account` when a turn starts and mounts only that generation's real path at `/run/codex-state/account`. A running turn keeps its home, and no turn sees another generation or a held home.

**Sign-out and old generations**

- A held sign-out commits by pointing `account` at nothing.
- An old generation is logged out with `account/logout` and deleted only after both:
  - its save's `finish` is confirmed;
  - no running turn mounts it.
- Until then it is the save's restore point.

**Rollback to an older image.** The old code renames `account` on promotion and disconnect (`codex-login.ts:575-610`), which would break a symlink layout. Rollback therefore runs a conversion before the old image starts:

1. Pause all agents and wait for Codex turns to drain.
2. Replace the `account` link with its generation directory, renamed to `account`.
3. Delete the other generations, logging each out first.

The script ships with this change and is tested against the old image's promotion and disconnect.

**Rejected alternative:** *rename over `account` as today.* A running turn's home would change under it, and a non-empty directory can't be renamed over.

### 8. A conflict keeps the draft on top of the newer settings

On a 412, the page reads the newer settings and rebuilds the form:

- the new values become the defaults;
- the operator's edited fields are reapplied as dirty values;
- each field whose saved value also changed is marked "changed in both places".

Held credentials stay in the draft. The operator saves again. Nothing is resent automatically, so the frontend guideline against silently rebasing a conflict is kept.

**Rejected alternative:** *discard the draft with Reload only.* This throws away every edit, including checked credentials, for an unrelated change elsewhere.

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

- Only known facts count: missing, signed out, refused at a check, or a session refused sign-in **with the credential in place now**. Unknown statuses don't count.
- A session's sign-in refusal counts only when that session started after the credential in place was saved: the token's or key's save time, or the Codex generation's commit time. If the save time isn't known, the refusal doesn't count. A saved replacement therefore clears the strip at once, before another turn runs. The card's "Last session couldn't sign in" line stays historical and separate.
- The app shell reads it every 60 seconds and after a confirmed agent settings save.

**Display**

- It renders a strip in the existing alert block, which sits directly under the masthead.
- The strip links to `#settings/agents/providers`.

**Rejected alternative:** *compute readiness in the browser from three reads on every page.* That triples the polling and duplicates the rules the server already uses for validation.

### 10. Guest support is detected per command

The new guest commands are `check`, `release`, `commit`, `finish`, `undo` and `start_sign_in_hold`.

- A guest without them answers its existing unknown-action refusal. The server maps it to `credential_guest_outdated`, which Settings shows as "Agent VM needs an update".
- If `catch-version-skew-early` has merged, the credential process also advertises a `held_credentials` capability revision through its map, and the server refuses early.

The old `save`, `remove` and `disconnect` commands are removed from both sides in the same image.

## State, authority and failure behavior

### State table

| State | Where | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- | --- |
| Held credential | Guest hold store in `claude-holds` or `codex-holds`, mounted only into the provider's management container | A checked credential not yet in place | `check`, or a Codex sign-in completing in a staged home | Its own `release`, expiry (one hour after check), or a commit naming it | Guest `commit`; never turns, catalogue or status | At most four per provider and method; a check never removes another hold; never used for a turn; secret never leaves the guest |
| Hold record | Intake server, `agent_credential_hold` (no secret) | That a hold exists, its ID, provider, method, check time, expiry, model count, and whether it was checked with the provider or by shape only | The check command's confirmed answer | Release, expiry sweep on read, commit | Save validation; the dialogs' replay | Mirrors a guest hold; a hold the guest has lost is refused at commit, not trusted |
| Save journal and restore points | Guest hold directory, per save ID | Each committed step's consumed hold, produced revision and replaced credential | `commit` for a save ID and step | Confirmed `finish` or confirmed `undo` for that save; no time expiry | `commit` and `undo` replays; retries reading step outcomes | Commit and undo are idempotent by save ID and step; a save journalled undone refuses later commits; a restore point outlives any outage until its save is settled |
| Save intent | Intake server, `agent_settings_save_intent` | A save whose credential steps have started, with its owner, lease and direction | Save, in its own transaction, before the first guest commit | The settings transaction that writes the receipt; a confirmed undo | Save retries; the next settings read or save | At most one per scope; every write checks the owner under the scope lock; `direction` goes forward → undo once and never back |
| Step outcome | Inside the save intent | Each step's result: `pending`, `sent`, `committed` with revision, `refused`, `unknown`, `undone` | `sent` before the guest call; then the guest's answer, or its deadline passing | With the intent | Resume and undo, reconciled with the guest journal | `unknown` is never treated as `committed` or `refused` |
| API key in place | Guest `claude-key` or `codex-key` | The key API-key turns use | `commit` of a key hold | `commit` of a removal; undo | That provider's API-key turns (mounted read-only), its check and list read, status | No subscription turn, other provider or tool worker mounts it |
| Key check result | Beside the key | Last check's time and outcome for the key in place | Check on commit, on Check again, on each catalogue read | Replaced by the next check; removed with the key | Status read → card pill and readiness | A refused result never turns the provider off |
| Codex generation | Guest, `codex-state/account-<n>` and the `account` symlink | The sign-in in place, and old ones still used by running turns or kept as a restore point | Commit, sign-out, undo | Logout and delete once its save's finish is confirmed and no turn mounts it | `tool-turn.sh` (resolved and mounted at start), status, catalogue | Running turns keep the generation they started with; a turn mounts only its own generation |
| Draft hold reference | Browser form state | Which hold the draft will commit | "Use this …" in a dialog, which releases the reference it replaces | Save, Discard, expiry shown on Save, leaving the page | Save request, card display | Holds no secret; a dialog's unadopted check never changes it |
| Agent settings and receipt | Postgres (existing) | Saved settings at a revision | The settings transaction | Pruning (receipts only) | Everything, as today | Revision increases by one per save; a save that changed a credential always has a receipt |

### Authority

Only the Settings page, through the intake API, can start a check, release, or a save that commits. Only the intake server sends guest credential commands, and only the paired worker carries them, as today. The guest refuses any command that is not from the paired worker. Save validation is enforced on the server; the page's validation is for display.

### Failures at each boundary

| Where it fails | What the operator sees | What is true |
| --- | --- | --- |
| Check: guest unreachable, outdated, provider unreachable | Dialog stays open with the reason | Nothing held |
| Check: provider refused | Dialog: "… refused this key/token" | Nothing held |
| Save: invalid page | "Can't save: N problems", each marked | Nothing changed |
| Save: revision conflict | Draft on top of newer settings, both-changed fields marked | Nothing changed |
| Save: hold expired or lost | "… wasn't saved in time" with Save the rest | Nothing changed; Save the rest drops that change from the draft |
| Save: commit refused, or settings write failed, undo confirmed | "Couldn't save. Nothing was changed." with Try again | Nothing changed |
| Save: commit or undo answer lost | "Couldn't confirm this save" with Try again | Intent kept; retry finishes or undoes it |
| Save: another save holds the scope | "Another save is in progress" with Try again | Nothing changed by this request |
| Browser gone mid-save | Next visit: either nothing to see, or "A save didn't finish" with Try again | Intent undone on next read, or kept until the guest answers |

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
| Save ordering, undo and resume | Server tests with a scripted guest that follows `credential-command.ts`'s answers (each behaviour cited), plus PG-tier tests for the intent and receipt transactions | Intent/receipt invariants against real Postgres |
| Event-order safety | A seeded randomized sequence test over the save state machine: check, release, expiry, commit ok/refused/lost, undo ok/lost, settings write fail, another tab's save, worker restart and retry with the same save ID, lease expiry with another request taking ownership, a late commit from the old owner, and a guest outage longer than an hour. Events are injected between each guest call and each intent write within one save. After every step it checks the state-table invariants: one intent per scope; only the owner writes; direction never returns to forward; settings and credentials both old or both new once settled; a restore point exists while its save is unsettled; unknown never reported as success; no secret in any row. | The class of interleavings, not chosen cases |
| Guest holds, commit, undo, generations | `intake-server/tests/shared-vm-credential.test.ts` extensions, with a fake provider HTTP server for key checks | Guest-side rules, including a running turn keeping its Codex generation |
| Ownership across guest calls | PG-tier tests: two requests saving the same scope, a recovery read during a live lease, and takeover after lease expiry, with the old owner's late writes refused | The lease fence against real Postgres |
| Turn mounts per route | Bridge tests of `tool-turn.sh` for each provider and method, listing what the turn container can read: no hold directory, no other route's key or store, no other Codex generation | Holds and keys never reach a turn |
| Catalogue reply versions | Tests for an old worker with a new guest and a new worker with an old guest, and a stored row keeping the read's own source | Mixed versions during rollout and rollback |
| Holds stay independent | Guest and frontend tests: check A and Use, check B and close, then save commits A; the fifth check is refused | A dialog never drops the draft's hold |
| Codex rollback | The conversion script, then the old image's promotion and disconnect, run against a generation layout | Rollback leaves a working sign-in |
| API keys only on their route | Turn environment tests for each provider and method on the shared-VM profile; egress tests in `tooling/deployment/tests/test_guest_egress.py` | No key reaches the wrong child or host |
| Page behaviour | Frontend tests by role and label covering:<br>• Save bar and count<br>• Discard<br>• refusal marks<br>• conflict rebase<br>• expired hold<br>• leave prompt<br>• dialogs' check and Use<br>• sign out then sign in<br>• default provider greyed but kept<br>• fixed card height (layout assertion on row structure) | jsdom only; visual height checked in the demo recording |
| Readiness strip | Server unit tests of the readiness rules, including a refused token replaced by a saved one clearing at once, plus a frontend test of the shell strip on two routes | Known facts only; unknown never warns; old refusals don't outlive the credential |
| Claude token check and list | Task 1 confirmation probe against the real API with a real setup token, a revoked token and a malformed one, recorded on PR-A. Unit tests with a fake Anthropic server for accept, refuse, unreachable, the OAuth refusal falling back, and paging. | Live behaviour, which mocks can't prove; the fallback classifier against a pinned answer |
| Claude subscription list | Catalogue tests: the guest reads the models endpoint with the Bearer token through the proxy; `guestReader` stores an `api` list for a setup token; the OAuth refusal falls back to the CLI read and `not_listed` | The list's source and fallback, and #405's stored row |
| Real VM | Smoke on `bench-agent-m1-local`: hold and save a key, a token and a sign-in; run a turn on each route; sign out while a turn runs | Live guest image, egress and provider answers |

The full intake PG and process tiers run in CI after review is clean; locally only the files covering the change run.

## Migration, rollout and recovery

**Database**

- One migration adds `agent_credential_hold` and `agent_settings_save_intent`.
- It changes no existing table. The existing receipt table is reused unchanged.

**Guest image**

- The image must be rebuilt and the agent VM refreshed (`vm:setup`) before the new Settings can change credentials. The refresh also switches Claude's subscription list to the models endpoint; its next scheduled read replaces a `not_listed` record.
- Until then, checks answer "Agent VM needs an update", and saves without credential changes still work.
- Credentials already in place are kept. The Claude store is unchanged; holds, journals and keys go in new directories. The current `account` directory becomes generation 0.
- **Order:** deploy the app (worker) first, then refresh the guest. Either order still works, because catalogue replies are versioned (decision 6) and old guests refuse hold commands as outdated (decision 10).

**API keys**

- On VM profiles, keys in the worker environment never reached the guest, so nothing moves.
- The Settings help text that pointed at environment variables is removed (#402).

**Rollback**

- Reverting the app restores autosave.
- Keys and holds in the guest sit in directories the old image never mounts, so they are ignored.
- The Claude store is unchanged, so the old image opens it as today.
- Restoring the old guest image first runs the Codex conversion in decision 7, which turns generation `n` back into a plain `account` directory.

**Operations**

- Server logs record save IDs, step outcomes and hold IDs, never secrets.

## Risks and open decisions

**Claude subscription token against the models endpoint**

- Anthropic's terms limit subscription OAuth to "ordinary use of Claude Code and other native Anthropic applications". Mitch accepted that grey area on 2026-12-10 for his personal use. No other Anthropic endpoint is called with the token.
- Anthropic may stop accepting OAuth on the endpoint. Its known refusal triggers the fallbacks in decisions 5 and 6.
- If the refusal changes shape, every token would read as refused. Save would then refuse new tokens, but tokens already in place keep working, and the list read fails and keeps its last good list. The server log records the refusal's error type, never the token, so the cause can be found. Updating the classifier fixes it.

**API keys in the guest**

- This widens what a compromised guest could use. The keys sit in their own directories, which are mounted only into their route's turns and the provider's management and catalogue processes.
- #447 (Codex tool workers can read kept Claude transcripts) shows the isolation must be tested, not assumed. Task 3 tests it.

**Window between commit and undo**

- A turn may start with a credential a failing save then undoes. Accepted (decision 4).

**OpenAI egress**

- `api.openai.com` is allowed for Codex API-key turns, key checks and API-key list reads only, so the per-turn policy file must carry the route.
- If it can't, the spec's egress clause must change first. Task 3 stops and asks Mitch rather than widening egress for every Codex turn.

**Fallback classifier without live evidence**

- The OAuth refusal may never be observable while Anthropic accepts subscription tokens. In that case the fallback ships disabled (decision 5), and every 401 or 403 is a refusal. This is a deferred limit, recorded in the plan PR's body and in `notes.md`.

**A key that lists models but can't run**

- A key with no credit or model access passes the check and fails its first turn, as a known refusal.
- Accepted: spend checks are out of scope.

**#519 (replay after a worker restart)**

- Commit and undo are idempotent by save ID and step, so a replayed commit changes nothing new, and a replayed check only makes a hold that expires. A replayed check can fill a provider's four holds for up to an hour; the fifth check is refused, never evicting.
- The issue stays open for the remaining commands.
