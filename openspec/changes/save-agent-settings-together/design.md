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

**Trade-off:** a lost answer is no longer resent automatically. The operator sees "Couldn't confirm" and chooses Try again, which resends the same `save_id`. After a confirmed outcome, Try again is a new save with a new `save_id` (decision 4).

### 2. One save request carries the settings and the credential changes

`AgentSettingsUpdate` gains `credentials`: for each provider and sign-in method, either nothing, `{ hold_id }` or `{ remove: true }`. Codex subscription's removal is a sign-out. The server validates the page as it would be after the save. For that check:

- a provider "has a credential" for its method if a hold is named, or if the current status for the scope's profile says one is in place and it isn't being removed. On a VM profile that's the guest status; on the host profile, `native-agent/2`, it's the presence of the key in the worker environment, read as a boolean that never carries the key;
- an unknown status doesn't block the save: only a credential known to be missing does, as today's server check does;
- the hold must be known to the server, unexpired, and of that provider and method.

**Rejected alternative:** *a separate "commit credentials" call before the settings save.* Two requests from the browser can't be all or nothing, and the second can be lost after the first applied.

### 3. Holds live on the guest; the browser and server keep only references

A check request carries the secret once, sealed through the existing channel, to the guest. The guest checks it with the provider and keeps it in a private hold store with a random 128-bit `hold_id`, the check time and an expiry of one hour. The intake server records only the hold's ID, provider, method, check time and expiry, for validation and display, never the secret. The browser keeps only the `hold_id` and the display facts.

**Holds are independent.** A new check never removes another hold, because one may already be in a draft (another dialog, or another tab).

- A hold is removed only by its own release, its expiry, or the apply of the save that prepared it. A prepared hold doesn't expire until its save is applied or aborted, and releasing it is refused as busy.
- Each provider and method keeps at most four holds. A fifth check is refused with "Too many unsaved checks"; it never evicts a hold.
- Closing a dialog releases only that dialog's own unadopted hold. "Use this …" moves a hold into the draft and releases the hold it replaces there.

**Turns never see a hold.** Hold stores, prepared records and outcomes sit where only their own provider's management container can reach them:

- Claude's in `claude-holds`, a new directory mounted only into `bench-claude-management`;
- Codex's in `codex-holds`, a new directory mounted only into `bench-codex-management`, beside its `codex-state` mount.

No turn, tool worker, catalogue container or other provider's container mounts either, and each management container mounts its own directories by name, never their common parent. Holds stay out of `codex-state` so that only the generation a turn uses is ever beside it. Turns mount only their own generation (decision 7), and the refresh drains turns from the older launcher, which mounted `codex-state` whole (decision 10). Today's turns mount `claude-store` read-only and `codex-state` read-write (`tooling/deployment/bridge/tool-turn.sh:36-41`). Decisions 6 and 7 narrow those mounts to the credential the turn's route uses.

**Rejected alternatives**

- *Browser keeps the secret until Save.* The secret would sit in page memory for up to an hour and be sent twice. A reload would lose it silently.
- *Server keeps the sealed secret in Postgres until Save.* That puts secrets in the app database and its backups, which the spec forbids.
- *One hold per kind, newest wins.* Checking a second key would silently drop a hold the draft already uses.

### 4. A save is a two-phase commit, with the settings transaction as the decision

A save changes a Postgres row and secrets on another machine, so no single transaction covers both. Mitch chose a two-phase commit on 2026-12-10. The settings transaction is the commit point, and a durable decision record drives the guest afterwards. Missing records are read as abort, so no crash or lost reply leaves the outcome undecidable.

**The protocol**

```text
txn(lock): replay?        same save_id with a receipt                     -> answer it, driving any pending apply
txn(lock): busy?          another intent with a live lease                -> 409 save_in_progress
txn(lock): check revision expected_revision == current                    else 412 conflict
txn(lock): validate page  as it would be after the save                   else 422 with every problem
txn(lock): write intent   save_id, server operation ID, owner, lease, digest, base revision, steps (each unsent)
                          refuse before any dispatch if a step's guest has no version 2 command connection
phase 1, for each step:   txn: mark step sent; guest prepare(save_id, step, hold or removal, expected revision)
                            -> prepared: target identity chosen, current identity recorded, resource locked, nothing live changed
                            -> refused (expired hold, stale revision, busy, outdated guest): go to abort
abort:                    guest abort(save_id, every sent step); txn(lock, owner): abort outcome marked forget-pending, delete intent;
                          guest forget(save_id); txn: clear forget-pending
txn(lock, owner):         settings rows + receipt + decision(save_id, commit, steps) + catalogue marks, delete intent
                            -- the commit point
phase 2, for each step:   guest apply(save_id, step) -> applied; record it on the decision
guest forget(save_id)     once every step is applied; each provider drops its step outcomes, keeping a tombstone
txn:                      delete the decision once forget is confirmed
```

**Every credential resource has an epoch.** Identities such as a Claude token revision are opaque UUIDs, so they can't say which write came later. The guest therefore keeps, for each credential resource, an epoch that rises by one on every write to it: apply, removal, sign-out, and the old commands while they remain. Each identity is the pair of epoch and revision, and anything that asks "is this the target or later?" compares epochs.

**Prepare changes nothing live.** The guest checks the hold and records it in a prepared record in its hold directory, together with:

- the identity in place now, which apply checks before writing;
- the identity it will write: the next epoch, with a new Claude revision UUID, a key revision, or Codex generation `n`.

It then locks that credential resource: one of Claude token, Claude key, Codex sign-in or Codex key. While a resource is prepared, every other writer to it is refused as `credential_busy`. That includes another scope's save, the old immediate commands while they remain (decision 10) and Codex status promotion. This fences the shared guest credential across settings scopes, which the scope's lease can't do. A prepared hold doesn't expire, and it isn't consumed until apply.

**Apply is forward-only and idempotent.** Apply writes the identity chosen at prepare, then marks the step applied. A crash between the two is reconciled on the next apply: if the live identity equals the prepared target, the step is applied. The resource unlocks after apply, and the hold is consumed. Nothing ever undoes a decided save, so no restore point is kept.

**Abort is presumed.** Without a decision row, the save is aborted. Abort drops the prepared records and unlocks the resources. The holds return to held with their original expiry, so the draft's references stay valid and Try again can succeed (round 2 finding 5). A hold whose expiry passed while it was prepared is released at abort, and the page shows the expired-hold state.

**Each step's outcome outlives its effect.** The guest records a step's terminal outcome in its own provider's store: `applied` with the identity written, or `aborted`.

- Recording the outcome, unlocking the resource and consuming or returning the hold happen in one store transaction where the store allows it (Claude's SQLite store).
- Where it doesn't (Codex's directories), cleanup is replayable: the outcome is written first with `cleanup: pending`, and every later command for that resource, including a replay of the same step, finishes the cleanup before it answers. `forget` is refused while any cleanup is pending.
- Crashes before, between and after these writes are tested for both providers.

- The outcome is kept until the server sends `forget(save_id)`. The server sends it only after it has durably settled the save: every step applied, or the abort recorded. Until `forget` is confirmed, the decision row stays (all steps applied), or the abort outcome stays marked forget-pending. Recovery resends `forget` like any other step.
- After `forget`, a tombstone of the outcome stays for 7 days, longer than any command's delivery deadline, to fence late deliveries.
- A lost apply reply is therefore always answerable from the recorded outcome, even if another save has since replaced the credential.
- `abort(save_id, steps)` names every step marked sent, including one whose prepare reply was lost or never arrived, and each provider process records `aborted` for its steps, so a late prepare is refused. A step never marked sent can't have reached the guest and needs no abort.
- Against a recorded outcome or tombstone, a late prepare is refused, and a late apply or abort answers the outcome and changes nothing.

**The rule every recovery case follows.** Rounds 2 to 4 kept finding crash and lost-reply cases. They all break one of these four invariants, which the sequence test in task 5 and the guest crash tests in task 2 check after every step rather than case by case:

1. Every write that spans a crash is atomic in one store, or is split into steps that each leave a durable marker and replay to completion.
2. Every durable record that still needs work (intent, decision, sent step, forget-pending outcome, pending cleanup) is reached by a recovery selector.
3. A participant forgets an outcome only after the coordinator has durably recorded that the save is settled, and the coordinator settles only after the participant's cleanup is complete.
4. A step needs a fence only if it may have been delivered, and every step that may have been delivered gets one.

**Guest operations are named by what they do, not by their delivery.** The server gives each intent an operation ID of its own when it writes it, bound to the scope, base revision and payload digest. The browser's `save_id` only finds the receipt or outcome for a retry, looked up by scope and `save_id`. A retry whose digest differs is refused before any guest command. The guest deduplicates by operation ID, step and phase, so two scopes reusing one `save_id` can never share a guest operation.

- Every delivery the server makes, first or recovery, gets a fresh dispatch key. The channel's per-key guard (`credential-command-channel.ts:263-281`) therefore never suppresses a deliberate recovery after a lost reply.
- Lost replies are tested with the worker still running.

**Every settled save leaves a server outcome.** Phase 1's abort records a payload-bound outcome, in the transaction that deletes the intent: the save ID, operation ID, payload digest, `aborted`, the reason, and the providers it sent steps to, each with its `forget` acknowledgement. When no step was sent, nothing needs forgetting and the outcome is settled at once. Recovery resends `forget` only to providers not yet acknowledged. A commit's receipt is its outcome.

- A request with that save ID and digest is answered from the outcome: "nothing was changed" with the reason, or saved.
- A receipt alone, after the decision has been driven and deleted, means saved.
- Outcomes and receipts are pruned as receipts are today (200 per scope, 7 days), but never while that save's decision, intent or guest `forget` is still pending.
- "Try again" after a confirmed outcome, such as "Couldn't save. Nothing was changed.", sends a **new** save ID, because it is a new attempt. Only "Couldn't confirm" resends the same save ID.

**Who drives phase 2 and recovery.** The request that wrote the decision drives phase 2. If it can't finish, any of these is driven: a pending decision, an expired intent, or an abort outcome still marked forget-pending. Each is selected from its own table by the drivers below:

- the next settings read or save for that scope;
- the next readiness read (decision 9, every 60 seconds);
- a retry with the same `save_id`.

Each takes a single-flight claim under the scope lock first.

- A decision row is driven forward with apply until confirmed. It never turns back.
- An intent with no decision whose lease has expired is aborted: take ownership under the lock, send abort, then delete the intent.
- While the guest is unreachable, both stay. The page shows "A save didn't finish", and a save touching a locked resource is refused as busy.

**Lost replies**

- **Prepare reply lost:** the step is unknown, so the save aborts. Abort is idempotent and also drops a prepare that did land.
- **Settings `COMMIT` reply lost:** the request reconciles on a fresh connection under the scope lock. A receipt for its `save_id`, with or without a decision still pending, means committed: continue any pending phase 2. An intent still present means aborted: abort. If neither can be read, the outcome is unknown: answer `save_outcome_unknown`, and later recovery settles it from what Postgres holds (round 2 finding 1).
- **Apply reply lost:** the decision stays and is driven again. The settings answer can already say saved, since the decision is durable. The page shows "Saved. Applying the new sign-in…" until the apply is confirmed.

**Ownership of the request.** The scope lock is `pg_advisory_xact_lock` (`settings.ts:233-237`), so the intent row carries an `owner` token and `lease_until` (the request deadline plus 30 seconds). Every intent and decision write checks the owner under the lock. A request whose lease expired can't write the decision, so a recovery abort and a late commit can't both win.

**Trade-off:** between the decision and the apply, the settings are new and the credential is still the old one. A turn starting in that window, normally under a second, uses the old credential. It was valid until the save, so this is accepted.

**Rejected alternatives**

- *Apply on the guest first, undo on failure (the first draft of this plan).* Review rounds 1 and 2 found eight crash and lost-reply cases in it: a lost `COMMIT` undoing a saved page, a crash between the live write and the journal, and a lost finish or undo fence. It had no durable decision, so each boundary needed its own patch.
- *Forward-only completion* (credentials first, settings retried until done): an abandoned save leaves credentials changed under the old settings, and the drawn "Nothing was changed" would be false.
- *A session-level advisory lock held across the guest calls:* the lock dies silently with its connection. A lease on a row survives a crash and can be checked.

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
- Keys are written only by a save's apply, through the hold and prepare rules of decisions 3 and 4. The status read reports saved, not saved, or refused at the last check.

**Turns get only their route's credential**

- On shared-VM profiles, `environment.ts` stops reading `host.env` for API keys.
- Both turn launchers, `tool-turn.sh` and the relay's plain-turn arguments, mount credentials by the sealed route, into the provider's turn container only:
  - a Claude subscription turn mounts `claude-store` only;
  - a Claude API-key turn mounts `claude-key` only;
  - a Codex subscription turn mounts its active generation only (decision 7);
  - a Codex API-key turn mounts `codex-key` read-only and a fresh `codex-api` home.
- The worker inside the turn injects `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from its mount, as it already reads the token.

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

**Check again for a key.** Today Check again only re-reads stored status, and only Codex can be asked to refresh (`coordinator.ts:655-666`). A status request gains the method, and `refresh: true` with `method: 'api_key'` makes the guest check the key in place against its models endpoint, within the status request's deadline. The result is stored with the key's epoch, and a result for an older epoch is discarded, so a late refusal can't mark a replacement key as refused. The page's Check again sends the method it shows (`useModelCatalog.ts:108-115` names only the provider today).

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

- Tool workers and turns of the other route mount no key or store they don't use (compare #447). Task 3 tests, per route, what a turn can read.

**Model lists**

- API-key model lists are read in the guest from the models endpoint with the key in place (`model-catalog/readers.ts` already has the request shape).
- `catalogRoute` gains a guest route for `api_key` on VM profiles.
- **Catalogue marks move to the save.** Today a dialog's confirmation marks a provider's list as from an earlier sign-in (`AgentsSection.tsx:171-192`). Instead, the settings transaction that writes a save's decision marks every changed sign-in's list, and records the **target generation**: the identity chosen at prepare.
  - Until apply is confirmed, publication (`model-catalog/store.ts:239-280`) keeps the list marked, whatever generation a read was under, even a read that started after the mark.
  - After apply, a read clears the mark only if its epoch is the target's or later. So another scope's later replacement supersedes the target instead of leaving the mark waiting forever.
  - A read under the old generation can't clear the mark.
  - Before the page shows the save as confirmed, it cancels its own catalogue queries for the changed sign-ins and marks them stale locally.
  - The dialog-owned marking is removed in task 9.
- Codex with an API key lists the pinned Codex's built-in catalogue, marked by the IDs OpenAI's `/v1/models` gives for the key, as `hostCodexApiReader` does on the host. Without a key, the read answers `signed_out`. An outdated guest reads as unavailable, and Settings shows the built-in list.
- Guest models-endpoint answers are cut down before framing to the fields the normaliser reads:
  - Anthropic: `id`, `display_name`, `capabilities.effort`;
  - OpenAI: `id`.

  They then fit `CATALOG_FRAME_BYTES` (64 KiB, `shared-vm/model-catalog.ts:22`). An answer still over the limit fails as an oversized read.

**Claude's subscription list from the models endpoint**

- The catalogue container reads `GET /v1/models` with the saved subscription token as a Bearer credential, through its egress proxy. It pages as `hostClaudeApiReader` does, and a read across a token revision change is discarded as today.
- One request-shape helper serves the host key reader, the guest checks and the guest list reads; only the credential header differs.
- On the pinned OAuth refusal, the reader falls back to today's CLI `initialize` read. A setup token's aliases are then recorded `not_listed`, and Settings shows the built-in list as it does now. Any other 401 or 403 answers `signed_out`.

**The reply's version.** The guest's catalogue request and answer are decoded with exact key sets (`shared-vm/model-catalog.ts:74-110`). This change renames the protocol `bench-model-catalog/2` (decision 10), and a version 2 request names the operation, the provider **and the authentication method** (`subscription` or `api_key`), for both `read` and `generation`. Each method has its own generation: the token revision, the key revision or the Codex generation. Today's call names only provider and kind (`coordinator.ts:547-551`). Answers carry `source: 'api' | 'cli'`.

- `CatalogRead` gains an optional `source`. The publisher stores `read.source ?? reader.source` instead of overwriting it (`model-catalog/worker.ts:84-95`). The stored row's source is tested.

*Rejected: keep the CLI read for subscription lists.* It lists only aliases for a setup token, the only token kind the guest stores, so the pickers would keep showing the built-in list.

**Host profile `native-agent/2`**

- Unchanged: keys come from the worker environment, and the API key dialogs say so and store nothing.

**Rejected alternatives**

- *Send the key from the worker with each turn* (worker env or app storage). It needs the key outside the VM and repeats it on every turn.
- *An `api_key` column in the Claude store.* Every Claude turn mounts that store, so subscription turns could read the key. The old image's positional insert would also stop matching the table.

### 7. Codex sign-ins swap by generation

**Holds**

- A device sign-in runs in a staged home under `codex-holds`, which no turn mounts. It is recorded as the Codex hold once `account/read` confirms a ChatGPT account.
- Starting a sign-in is allowed while an account is in place.

**Prepare and apply**

- Prepare chooses generation `n`, writes a marker naming the save ID and step into the held home, and locks the Codex sign-in resource.
- Apply has two separately replayable steps:
  1. Copy the held home from `codex-holds` into `codex-state/account-<n>.partial`, then rename it to `account-<n>` within `codex-state`. The two are separate mounts, so a rename between them would fail.
  2. Atomically replace the `account` symlink with one naming `account-<n>`.
- On replay, a leftover `account-<n>.partial` is deleted and copied again; an existing `account-<n>` whose marker names this save and step means step 1 is done; a link naming `account-<n>` means step 2 is done. The held home is removed only in the step's cleanup. Any other `account-<n>` is refused as corrupt, never overwritten. Crashes between and after the steps are tested.
- Both turn launchers resolve `account` when a turn starts and mount only that generation's real path at `/run/codex-state/account`. A running turn keeps its home, and no turn sees another generation or a held home.
- **A generation is pinned while a turn uses it.** Today each Codex subscription turn holds a shared `flock` on `/run/codex-state/use.lock` inside the container (`session/session-adapters.ts:457-463`), which a generation-only mount no longer provides. Instead, the launcher takes a shared lock on `codex-state/pins/<n>.lock` before it mounts generation `n`, and holds it until the container's teardown is confirmed. It resolves `account` and takes the pin under `codex-state/link.lock`, which apply also takes to swap the link, so a swap can't retire a generation between resolution and mount. Deleting a replaced generation needs an exclusive, non-blocking lock on its pin. The adapter drops its `flock` wrapper in PR-A, and both launchers are tested on PR-A.

**Sign-out and old generations**

- A held sign-out applies by pointing `account` at nothing.
- A replaced generation is logged out with `account/logout` and deleted once no running turn mounts it. Nothing else needs it: a decided save never undoes.

**Rollback to an older image.** The old code renames `account` on promotion and disconnect (`codex-login.ts:575-610`), which would break a symlink layout. Rollback therefore runs a conversion before the old image starts:

1. Pause all agents and refuse new saves.
2. Settle every save: drive each decision to applied and abort each intent with no decision. The conversion refuses to run while any prepared record or decision remains.
3. Wait for Codex turns to drain.
4. If `account` names a generation, replace the link with that directory, renamed to `account`. If it names nothing (signed out), remove the link and leave no `account`.
5. Delete the other generations, logging each out first.

The script ships with this change. It is tested against the old image's promotion and disconnect, after an interrupted save and after a completed sign-out.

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

- Only known facts count: missing, signed out, refused at a check, or a turn refused sign-in **with the credential in place now**. Unknown statuses don't count.
- **Every credential fact carries the identity it describes.** The guest's status answer (`bench-provider-status/2`) includes the identity and epoch with each of missing, signed out and the last check, and the worker's projection to the intake API keeps them (`provider-status-channel.ts:186-201`). While a decided save is applying, readiness uses the save's prepared target state instead of any fact about an older identity: a target credential counts as present and unrefused, and a target sign-out or removal counts as missing.
- **A refusal is tied to the credential, not to time.** Each VM turn's start record carries the route it ran on and the credential identity it used: the token revision, key revision or Codex generation. The guest reports these as it starts the turn, and they are stored with the attempt.
- Readiness keeps its own projection of outcomes keyed by route **and** credential identity. A late outcome for an older identity never replaces a newer identity's outcome. Both subscription and API-key refusals are classified.
- The identity that counts is the one in place, or, while a decided save is applying, its target identity. A refusal or status fact counts only when its identity equals that one. Attempts without an identity, from before this change, never count. A saved replacement therefore clears the strip at once, and an older valid key is never blamed for a subscription refusal.
- The card's "Last session couldn't sign in" line keeps its historical read (`sign-in-failures.ts`), unchanged.
- The app shell reads readiness every 60 seconds and after a confirmed agent settings save. A confirmed save, and again each apply's completion, invalidates the server's 5-second provider-status cache (`provider-status.ts:74-108`) for that scope, so the next read is fresh.

**Display**

- It renders a strip in the existing alert block, which sits directly under the masthead.
- The strip links to `#settings/agents/providers`.

**Rejected alternative:** *compute readiness in the browser from three reads on every page.* That triples the polling and duplicates the rules the server already uses for validation.

### 10. The app and the agent VM move to this change together

Decided with Mitch on 2026-12-10: this change does not support mixing app and guest versions. Every protocol it adds or changes gets a new version name, and a pair that doesn't match refuses the new behaviour rather than half working:

| Boundary | Today | This change | A mismatched pair |
| --- | --- | --- | --- |
| Credential commands | `bench-credential-command/1` | `/2`: `check`, `release`, `prepare`, `apply`, `abort`, `forget` and the Codex hold flow | The worker admits no command connection, so no command is sent; Settings says "Agent VM needs an update" |
| Model catalogue | `bench-model-catalog/1` | `/2`: requests name the method; answers carry `source` | No catalogue connection; lists read as from an outdated guest |
| Provider status | today's status greeting | `bench-provider-status/2`: each fact carries its credential identity and epoch | Status unknown, which never warns and never blocks a save |
| Lane offers | `bench-lane/1` | `bench-lane/2 <provider> <subscription\|api_key\|none> <tools\|plain>` for every lane | No lane is admitted, so turns wait as for a VM that isn't ready |

- Support is decided by the connection that carries the operation, never by another peer's greeting, so an idle VM with no turn running is detected correctly.
- The Codex hold flow uses `start_sign_in_hold`, `poll_sign_in_hold`, which completes an approved login into a hold, never into place, and `cancel_sign_in_hold`, which abandons a pending login when its dialog closes.

**Within the trunk.** PR-A to PR-D merge one at a time, and each merge deploys the app and guest from the same commit. So PR-A's guest still answers the commands today's app sends: the old `save`, `remove`, `start`, `cancel`, `disconnect` and status promotion stay, over the hold and generation layout and refused as busy while their resource is prepared, until PR-D removes their last caller and the commands in the same commit. PR-C's page rules and `credentials` field apply only to requests marked `page_save: 1`, so PR-C works under today's autosave client; PR-D's client sends the marker and makes it required.

**Refreshing the agent VM.** Both paths that refresh the guest image go through one helper: `vm:setup`, and `pnpm dev`'s automatic refresh of a stale image (`tooling/dev/vm-setup.cjs:225-279,360-388`). When the image or launchers change, the helper:

1. Closes admission VM-wide: it writes a fence file that every relay checks before it starts a turn container, so a start arriving for an outstanding lane offer is refused, and the coordinator treats it as a VM that isn't ready. Pause all isn't enough, since it pauses only one scope's live batches (`pause.ts:74-96`).
2. Waits for running turn containers to end, stops any left after a bounded wait, and confirms by listing containers that none remain.
3. Installs the new launchers and image, and starts the new relays.
4. Opens admission once the matching relays are active.

So no turn from the older launcher, which mounts `codex-state` whole, runs beside the new layout. An auto-refresh with an outstanding lane offer is tested.

**Rollback.** Rolling back across this change means rolling back the app and the guest together:

1. Settle every save while this change's build is running: no intent, decision or forget-pending abort outcome left.
2. Run decision 7's Codex conversion in the guest.
3. Restore the database from the backup taken before PR-C's migration, since startup requires the exact migration ledger (`operations/compatibility.ts:21-32`). Settings saved since then are lost, and PR-C's body says so.
4. Install both older builds.

This applies only to rolling back across this change. Once both sides include it, later changes can be rolled back on one side under their own compatibility rules; nothing here changes the existing optional greeting flags or outdated-guest refusals.

## State, authority and failure behavior

### State table

| State | Where | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- | --- |
| Held credential | Guest hold store: `claude-holds` or `codex-holds`, each reachable only from its provider's management container | A checked credential not yet in place | `check`, or a Codex sign-in completing in a staged home | Its own `release` (refused while prepared); expiry one hour after check, unless prepared; the apply of its save | Guest `prepare` and `apply`; never turns, catalogue or status | At most four per provider and method; a check never removes another hold; never used for a turn; secret never leaves the guest; not consumed until apply |
| Hold record | Intake server, `agent_credential_hold` (no secret) | That a hold exists, its ID, provider, method, check time, expiry, model count, and whether it was checked with the provider or by shape only | The check command's confirmed answer | Release, expiry sweep on read, commit | Save validation; the dialogs' replay | Mirrors a guest hold; a hold the guest has lost is refused at commit, not trusted |
| Prepared step | Guest hold store, per save ID and step | A step ready to apply: the hold or removal, the identity in place, the target identity and the resource lock | `prepare` | Its recorded outcome, `applied` or `aborted` | `apply`, `abort` and their replays; every other writer of that resource, which is refused as busy | At most one per credential resource; nothing live changes until apply; apply reconciles each sub-step by its marker and the live identity |
| Step outcome on the guest | The provider's own store, per save ID and step | `applied` with the identity written, or `aborted` | Recorded with the unlock and hold cleanup in one store transaction, or first with cleanup pending that every later command finishes; `abort` records every sent step it names, prepared or not | `forget` from the server, then kept as a tombstone for 7 days | Replays of `prepare`, `apply` and `abort` | A lost reply is always answerable; a late prepare for a settled save is refused; nothing is forgotten before the server has settled the save; `forget` is refused while cleanup is pending |
| Save intent | Intake server, `agent_settings_save_intent` | A save in phase 1, with its owner and lease | Save, in its own transaction, before the first prepare | The decision transaction; abort after the lease expires | Save retries; the next settings, save or readiness read | At most one per scope; every write checks the owner under the scope lock; an intent with no decision is only ever aborted |
| Save decision | Intake server, `agent_settings_save_decision`, written with the settings and receipt | That a save committed, its steps' target identities, and which are applied | The settings transaction (the commit point) | Deleted once every step is applied and `forget` is confirmed | Phase 2 and recovery; the next settings, save or readiness read; a retry of the save; catalogue publication and readiness (target identity) | Never turns back: a decision is only driven forward with apply; its existence means the settings saved |
| Save outcome | Intake server: the receipt for a commit, or an abort outcome written as the intent is deleted | How a save ended, bound to its operation ID and payload digest, with the providers an abort sent steps to and their `forget` acknowledgements; an abort outcome is marked forget-pending until the guest confirms `forget` | The decision transaction, or the abort | Pruning as receipts (200 per scope, 7 days), never while the save's decision, intent or `forget` is pending | Retries of the same save ID; reconciliation after a lost reply | A retry is answered from it; a confirmed-aborted save is retried only under a new save ID |
| Step outcome | Inside the intent, then the decision | Each step's state: `unsent`, `sent`, `prepared`, `refused` or `unknown` in phase 1; `applying` or `applied` in phase 2 | `sent` in its own transaction before the prepare is dispatched; the guest's answers, or a deadline passing | With the intent or decision | The decision transaction, recovery | Any phase 1 step not `prepared` aborts the save; `unknown` is never treated as `prepared`; every step past `unsent` is fenced by abort |
| API key in place | Guest `claude-key` or `codex-key` | The key API-key turns use | `apply` of a key hold | `apply` of a removal | That provider's API-key turns (mounted read-only), its check and list read, status | No subscription turn, other provider or tool worker mounts it |
| Key check result | Beside the key | Last check's time and outcome for the key in place | Check on commit, on Check again, on each catalogue read | Replaced by the next check; removed with the key | Status read → card pill and readiness | A refused result never turns the provider off |
| Codex generation | Guest, `codex-state/account-<n>` and the `account` symlink | The sign-in in place, and replaced ones still used by running turns | `apply` of a sign-in or sign-out | Logout and delete once replaced and no turn mounts it | Both turn launchers (resolved and mounted at start), status, catalogue | Running turns keep the generation they started with; a turn mounts only its own generation |
| Draft hold reference | Browser form state | Which hold the draft will commit | "Use this …" in a dialog, which releases the reference it replaces | Save, Discard, expiry shown on Save, leaving the page | Save request, card display | Holds no secret; a dialog's unadopted check never changes it; still valid after an aborted save |
| Credential epoch | Guest, per credential resource in its provider's store | How many writes the resource has had | Every write: apply, removal, sign-out, and the old commands while they remain | Never | Prepare (target is the next epoch), status, turn start records, the catalogue fence, readiness | Rises by one on every write; identities are compared by epoch, never by revision |
| Turn credential identity | Intake server, with each VM attempt | The route and credential identity a turn ran with, and whether sign-in was refused | The guest's turn start and end | With the attempt | The readiness projection | Attempts without one never count toward readiness |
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
| Save: hold expired or lost | "… wasn't saved in time" with Save the rest | Nothing changed; Save the rest, offered only if the page is still valid without that change, drops it from the draft |
| Save: a prepare refused, or the decision write failed | "Couldn't save. Nothing was changed." with Try again | Aborted; holds back to held, so Try again can succeed |
| Save: a prepare answer lost | "Couldn't save. Nothing was changed." with Try again | Aborted; the abort also drops a prepare that landed |
| Save: decision `COMMIT` answer lost | "Couldn't confirm this save" with Try again | Reconciled from Postgres: saved and applying, or aborted |
| Save: decided, apply unconfirmed | "Saved. Applying the new sign-in…" | Settings saved; the apply is driven until confirmed, and a save touching that credential is busy until then |
| Save: a credential prepared by another scope's save | "Another save is in progress" with Try again | Nothing changed |
| Save: another save holds the scope | "Another save is in progress" with Try again | Nothing changed by this request |
| Browser gone mid-save | Next visit: either nothing to see, or "A save didn't finish" with Try again | A decision is applied, or an intent past its lease is aborted, on the next read; both are kept until the guest answers |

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
| Recovery deliveries | Channel and guest tests: a lost apply or abort reply with the worker still up, resent with a fresh dispatch key and answered from the recorded outcome; a lost apply reply after another save replaced the credential; `forget` only after settling and cleanup; a guest crash before, between and after the outcome, unlock and hold cleanup; a forget-pending abort outcome driven after a crash | The transport never suppresses recovery, and the four invariants of decision 4 hold |
| Save phases, abort and recovery | Server tests with a scripted guest that follows the guest command answers (each behaviour cited), plus PG-tier tests for the intent, decision and receipt transactions, including a lost `COMMIT` reply reconciled on a fresh connection | Decision and receipt invariants against real Postgres |
| Event-order safety | A seeded randomized sequence test over the save state machine. Events: check, release, expiry, prepare ok/refused/busy/lost, decision write ok/failed/reply lost, apply ok/lost, abort ok/lost, a guest crash between apply's live write and its mark, another scope's save, another tab's save, worker restart, a same-save-ID retry, lease expiry with another request taking ownership, a late command from the old owner, and a guest outage longer than an hour. Events are injected between each guest call and each Postgres write within one save. After every step it checks the invariants: one intent per scope; only the owner writes the decision; a decision is never reversed; once settled, settings and credentials are both old or both new; holds of an aborted save are still usable; a settled save's late command changes nothing; unknown is never reported as success; no secret in any row. | The class of interleavings, not chosen cases |
| Guest holds, prepare, apply, abort, generations | `intake-server/tests/shared-vm-credential.test.ts` extensions, with a fake provider HTTP server for key checks, including a crash between the live write and the applied mark, the resource lock refusing other writers, and tombstones | Guest-side rules, including a running turn keeping its Codex generation |
| Ownership across guest calls | PG-tier tests: two requests saving the same scope, a recovery read during a live lease, and takeover after lease expiry, with the old owner's late writes refused | The lease fence against real Postgres |
| VM API-key route | Coordinator, lane-offer, relay and worker tests for API-key attempts on plain and tool profiles, a plain API-key turn reaching `api.openai.com` through its own proxy while a plain subscription turn can't, and egress tests that a Codex subscription turn with public pages on can't reach `api.openai.com` | An API-key turn starts with only its key, and subscription turns stay off OpenAI's API |
| Turn mounts per route | Bridge tests of `tool-turn.sh` for each provider and method, listing what the turn container can read: no hold directory, no other route's key or store, no other Codex generation | Holds and keys never reach a turn |
| Catalogue fence | Store tests: reads started before and after the decision, under the old and the target generation, during a slow apply; the page's own query marked before the bar confirms | An old list never becomes current again after Save |
| Catalogue reply versions | Tests for an old worker with a new guest and a new worker with an old guest, using today's greeting and request decoders, and a stored row keeping the read's own source; the catalogue fence with two scopes replacing one credential and no read between | Mixed versions during rollout and rollback; the mark never waits forever |
| Holds stay independent | Guest and frontend tests: check A and Use, check B and close, then save commits A; the fifth check is refused | A dialog never drops the draft's hold |
| Codex rollback | The conversion script, then the old image's promotion and disconnect, run against a generation layout, after an interrupted save and after a completed sign-out; the script refusing while a prepared record or decision remains | Rollback leaves a working sign-in or a clean signed-out state |
| API keys only on their route | Turn environment tests for each provider and method on the shared-VM profile; egress tests in `tooling/deployment/tests/test_guest_egress.py` | No key reaches the wrong child or host |
| Page behaviour | Frontend tests by role and label covering:<br>• Save bar and count<br>• Discard<br>• refusal marks<br>• conflict rebase<br>• expired hold<br>• leave prompt<br>• dialogs' check and Use<br>• sign out then sign in<br>• default provider greyed but kept<br>• fixed card height (layout assertion on row structure) | jsdom only; visual height checked in the demo recording |
| Readiness strip | Server unit tests of the readiness rules, including a refused token replaced by a saved one clearing at once, during a delayed apply, with status facts about the old identity ignored, plus a frontend test of the shell strip on two routes | Known facts only; unknown never warns; old refusals don't outlive the credential |
| Claude token check and list | Task 1 confirmation probe against the real API with a real setup token, a revoked token and a malformed one, recorded on PR-A. Unit tests with a fake Anthropic server for accept, refuse, unreachable, the OAuth refusal falling back, and paging. | Live behaviour, which mocks can't prove; the fallback classifier against a pinned answer |
| Claude subscription list | Catalogue tests: the guest reads the models endpoint with the Bearer token through the proxy; `guestReader` stores an `api` list for a setup token; the OAuth refusal falls back to the CLI read and `not_listed` | The list's source and fallback, and #405's stored row |
| Real VM | Smoke on `bench-agent-m1-local`: hold and save a key, a token and a sign-in; run a turn on each route; sign out while a turn runs | Live guest image, egress and provider answers |

The full intake PG and process tiers run in CI after review is clean; locally only the files covering the change run.

## Migration, rollout and recovery

**Database**

- One migration adds `agent_credential_hold`, `agent_settings_save_intent`, `agent_settings_save_decision`, and the turn credential identity on VM attempts.
- It changes no existing table. The existing receipt table is reused unchanged.

**Guest image**

- The image must be rebuilt and the agent VM refreshed (`vm:setup`) before the new Settings can change credentials. The refresh also switches Claude's subscription list to the models endpoint; its next scheduled read replaces a `not_listed` record.
- Until then, checks answer "Agent VM needs an update", and saves without credential changes still work.
- Credentials already in place are kept. The Claude store is unchanged; holds, prepared records, tombstones and keys go in new directories. The current `account` directory becomes generation 0.
- **Order:** deploy the app (worker) and refresh the guest from the same commit; `vm:setup` drains turns first (decision 10). Until the guest is refreshed, credential changes say "Agent VM needs an update".

**API keys**

- On VM profiles, keys in the worker environment never reached the guest, so nothing moves.
- The Settings help text that pointed at environment variables is removed (#402).

**Rollback**

- Rolling back across this change rolls back the app and guest together, with decision 10's settle, convert, restore and install steps.
- Keys and holds in the guest sit in directories the old image never mounts, so they are ignored.
- The Claude store is unchanged, so the old image opens it as today.
- Restoring the old guest image first runs the Codex conversion in decision 7, which turns generation `n` back into a plain `account` directory.

**Operations**

- Server logs record save IDs, step outcomes, decisions and hold IDs, never secrets.

## Risks and open decisions

**Claude subscription token against the models endpoint**

- Anthropic's terms limit subscription OAuth to "ordinary use of Claude Code and other native Anthropic applications". Mitch accepted that grey area on 2026-12-10 for his personal use. No other Anthropic endpoint is called with the token.
- Anthropic may stop accepting OAuth on the endpoint. Its known refusal triggers the fallbacks in decisions 5 and 6.
- If the refusal changes shape, every token would read as refused. Save would then refuse new tokens, but tokens already in place keep working, and the list read fails and keeps its last good list. The server log records the refusal's error type, never the token, so the cause can be found. Updating the classifier fixes it.

**API keys in the guest**

- This widens what a compromised guest could use. The keys sit in their own directories, which are mounted only into their route's turns and the provider's management and catalogue processes.
- #447 (Codex tool workers can read kept Claude transcripts) shows the isolation must be tested, not assumed. Task 3 tests it.

**Window between decision and apply**

- A turn starting after the decision, but before its apply, uses the previous credential under the new settings. Normally this is under a second; while the guest is unreachable it lasts until recovery. Accepted (decision 4).
- While a decision is unapplied, a save that changes the same credential is refused as busy, and the page shows "A save didn't finish".

**OpenAI egress**

- `api.openai.com` is allowed for Codex API-key turns, key checks and API-key list reads only, so the per-turn policy file must carry the route.
- If it can't, the spec's egress clause must change first. Task 3 stops and asks Mitch rather than widening egress for every Codex turn.

**Fallback classifier without live evidence**

- The OAuth refusal may never be observable while Anthropic accepts subscription tokens. In that case the fallback ships disabled (decision 5), and every 401 or 403 is a refusal. This is a deferred limit, recorded in the plan PR's body and in `notes.md`.

**A key that lists models but can't run**

- A key with no credit or model access passes the check and fails its first turn, as a known refusal.
- Accepted: spend checks are out of scope.

**#519 (replay after a worker restart)**

- Prepare, apply and abort are idempotent by save ID and step, and tombstones fence settled saves, so a replayed command changes nothing new, and a replayed check only makes a hold that expires. A replayed check can fill a provider's four holds for up to an hour; the fifth check is refused, never evicting.
- The issue stays open for the remaining commands.
