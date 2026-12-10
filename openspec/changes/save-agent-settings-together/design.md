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

**Rejected alternatives**

- *Browser keeps the secret until Save.* The secret would sit in page memory for up to an hour and be sent twice. A reload would lose it silently.
- *Server keeps the sealed secret in Postgres until Save.* That puts secrets in the app database and its backups, which the spec forbids.

### 4. Ordered save with restore points

The save runs under the existing per-scope advisory lock, so no other save interleaves:

```text
lock scope
  replay?            same save_id with a finished receipt   -> answer it
  resume?            same save_id with an unfinished intent -> continue at its phase
  check revision     expected_revision == current           else 412 conflict
  validate page      as it would be after the save          else 422 with every problem
  write intent       save_id, digest, base revision, ordered credential steps   (own transaction)
  for each step:     commit(hold or removal, save_id) on the guest; record its outcome in the intent
  write settings     settings rows + receipt, delete intent                     (one transaction)
unlock
```

**Failures**

- **A step is refused** (expired hold, stale revision, outdated guest), or the settings write fails: the server undoes the steps already committed, in reverse order, by sending undo for that save ID. It then deletes the intent and answers "couldn't save" with the reason. The guest restores each restore point under a new revision. Nothing was changed, so the bar says so.
- **A step's answer is lost, or an undo can't be confirmed:** the intent stays with that step marked unknown, and the server answers `save_outcome_unknown` with the save ID. Try again resends the same request.
  - If every hold in the intent is still valid on the guest, the server resumes forward. Commit is idempotent by save ID and hold ID, so a step that did apply answers with its revision.
  - Otherwise it undoes.
  - The page never sends a different save while an intent is unfinished.
- **The browser goes away** with an intent unfinished: the next settings read or save for that scope finds the intent older than the request deadline and undoes it before answering. If the guest can't be reached, the read reports `unfinished_save`. The page then shows "A save didn't finish" with Try again, and Save stays blocked until it's resolved.

**Rejected alternatives**

- *Forward-only completion* (credentials first, settings retried until done): an abandoned save leaves credentials changed under the old settings. For a removal, that leaves a provider on with no credential, and the drawn "Nothing was changed" would be false.
- *Two-phase prepare and commit on the guest:* a guest-side prepare adds no guarantee over a restore point. Both processes still commit separately, and the database is a third party either way.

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
- **The OAuth refusal.** Anthropic answers an endpoint that takes no OAuth tokens with 401 and an `authentication_error` saying OAuth isn't supported. One named classifier reads at most 4 KiB of a 401 or 403 body and matches that one known answer, pinned by task 1's recorded answers and a fixture. Any other 401 or 403 is a refusal; the classifier never turns an unknown answer into the fallback.
- **The fallback**, used only on the OAuth refusal: the token is held with a shape check only, the hold records `checked: 'shape_only'`, and the dialog says "Checked when a session first uses it". A refused token then shows at its first session, through the existing `last_sign_in_failure`. The server logs the fallback by kind, never with the token.

**Rejected alternatives**

- *The CLI `initialize` read as the check:* it can answer without contacting Anthropic and can't tell a revoked token from a good one.
- *A one-token model turn as the check:* it costs usage and sends a message, which this decision forbids.

### 6. API keys are kept in the guest, beside the subscription credentials

**Store**

- Each provider's credential process keeps its API key in a private store under `/run`: the Claude SQLite store gains an `api_key` slot, and the Codex process keeps its own.
- The key has a revision, a save time and the last check's time and outcome.
- Keys are written only by commit. The status read reports saved, not saved, or refused at the last check.

**Turns**

- On shared-VM profiles, `environment.ts` stops reading `host.env` for API keys.
- The guest's turn launcher injects `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from its store only for that provider's API-key route, as it already does for the token.
- Codex API-key turns use a separate `CODEX_HOME` (`codex-api`), as on the host.

**Egress**

- The Codex egress proxy allows `api.openai.com` for API-key turns and checks.
- The provider hosts stay fixed per process, and Claude's set already includes `api.anthropic.com`.

**Isolation**

- Tool workers must not be able to read the key store, so it lives in the credential process's private mount, not the turn's shared directories (compare #447).

**Model lists**

- API-key model lists are read in the guest from the models endpoint with the key in place (`model-catalog/readers.ts` already has the request shape).
- `catalogRoute` gains a guest route for `api_key` on VM profiles.

**Claude's subscription list from the models endpoint**

- `claudeCatalogReader` reads `GET /v1/models` with the saved subscription token as a Bearer credential, through the catalogue container's egress proxy. It pages as `hostClaudeApiReader` does, and a read across a token revision change is discarded as today.
- The guest's catalogue answer gains `source: 'api' | 'cli'`. `guestReader` normalises an `api` read with `claudeApiModels` and reports that source, so the card says "read from Anthropic's models API in the agent VM". A setup token therefore lists Claude's models by exact ID, with effort levels, and is no longer `not_listed`.
- One request-shape helper serves the host key reader and both guest Bearer routes; only the credential header differs.
- On the OAuth refusal, the reader falls back to today's CLI `initialize` read and answers `source: 'cli'`. A setup token's aliases are then recorded `not_listed`, and Settings shows the built-in list as it does now. Any other 401 or 403 answers `signed_out`.
- A worker from before this change reads an answer without `source` as `cli`. A guest from before this change answers as today.
- *Rejected: keep the CLI read for subscription lists.* It lists only aliases for a setup token, the only token kind the guest stores, so the pickers would keep showing the built-in list.

**Host profile `native-agent/2`**

- Unchanged: keys come from the worker environment, and the API key dialogs say so and store nothing.

**Rejected alternative:** *send the key from the worker with each turn* (worker env or app storage). It needs the key outside the VM and repeats it on every turn.

### 7. Codex sign-ins swap by generation

**Holds**

- A held ChatGPT sign-in stays in its staged home (`login-*`) after completion instead of being renamed in, and is recorded as the Codex hold.
- Starting a sign-in is allowed while an account is in place.

**Commit**

- Commit moves the held home to a new generation directory `account-<n>` and atomically replaces the `account` symlink.
- Each turn resolves `account` to its generation's real path at start and sets `CODEX_HOME` to that path, so a running turn keeps its home.

**Sign-out and old generations**

- A held sign-out commits by pointing `account` at nothing.
- An old generation is logged out with `account/logout` and deleted once no running turn names it. The undo restore point is the previous generation, kept until the save finishes.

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

- Only known facts count: missing, signed out, refused at a check, or last session couldn't sign in. Unknown statuses don't count.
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
| Held credential | Guest hold store (private `/run` mount per credential process) | A checked credential not yet in place | `check`, or a Codex sign-in completing in a staged home | `release`, expiry (one hour after check), a newer hold of the same kind, a successful commit | Guest `commit`; never turns, catalogue or status | At most one per provider and method; never used for a turn; secret never leaves the guest |
| Hold record | Intake server, `agent_credential_hold` (no secret) | That a hold exists, its ID, provider, method, check time, expiry, model count, and whether it was checked with the provider or by shape only | The check command's confirmed answer | Release, expiry sweep on read, commit, a newer hold | Save validation; the dialogs' replay | Mirrors a guest hold; a hold the guest has lost is refused at commit, not trusted |
| Restore point | Guest, beside the credential in place | The credential replaced by a save's commit | `commit` for a save ID | The save's settings write finishing (`finish` sent after the settings commit), `undo`, or one-hour expiry | `undo` | Exists only while that save is unfinished; undo puts it back under a new revision |
| Save intent | Intake server, `agent_settings_save_intent` | A save whose credential steps have started | Save, in its own transaction, before the first guest commit | The settings transaction that writes the receipt; a completed undo | Save retries; the next settings read or save | At most one per scope, held under the scope lock; while it exists no other save starts |
| Step outcome | Inside the save intent | Each credential step's result: `pending`, `committed` with revision, `refused`, `unknown`, `undone` | The guest's answer, or its deadline passing | With the intent | Resume and undo | `unknown` is never treated as `committed` or `refused` |
| API key in place | Guest credential store | The key API-key turns use | `commit` of a key hold | `commit` of a removal; undo | Turn launcher, catalogue read, status | Only that provider's API-key route receives it |
| Key check result | Guest credential store | Last check's time and outcome for the key in place | Check on commit, on Check again, on each catalogue read | Replaced by the next check; removed with the key | Status read → card pill and readiness | A refused result never turns the provider off |
| Codex generation | Guest, `account-<n>` and the `account` symlink | The sign-in in place, and old ones still used by running turns | Commit, sign-out, undo | Logout and delete once no turn names it | Turn launcher (resolved at start), status, catalogue | Running turns keep the generation they started with |
| Draft hold reference | Browser form state | Which hold the draft will commit | "Use this …" in a dialog | Save, Discard, expiry shown on Save, leaving the page | Save request, card display | Holds no secret |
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
| Event-order safety | A seeded randomized sequence test over the save state machine: check, release, expiry, commit ok/refused/lost, undo ok/lost, settings write fail, another tab's save, worker restart and retry with the same save ID. Events are injected between each guest call within one save. After every step it checks the state-table invariants: one intent per scope; settings and credentials both old or both new once settled; unknown never reported as success; no secret in any row. | The class of interleavings, not chosen cases |
| Guest holds, commit, undo, generations | `intake-server/tests/shared-vm-credential.test.ts` extensions, with a fake provider HTTP server for key checks | Guest-side rules, including a running turn keeping its Codex generation |
| API keys only on their route | Turn environment tests for each provider and method on the shared-VM profile; egress tests in `tooling/deployment/tests/test_guest_egress.py` | No key reaches the wrong child or host |
| Page behaviour | Frontend tests by role and label covering:<br>• Save bar and count<br>• Discard<br>• refusal marks<br>• conflict rebase<br>• expired hold<br>• leave prompt<br>• dialogs' check and Use<br>• sign out then sign in<br>• default provider greyed but kept<br>• fixed card height (layout assertion on row structure) | jsdom only; visual height checked in the demo recording |
| Readiness strip | Server unit tests of the readiness rules, plus a frontend test of the shell strip on two routes | Known facts only; unknown never warns |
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
- Credentials already in place are kept: the Claude store gains columns, and the current `account` directory becomes generation 0.

**API keys**

- On VM profiles, keys in the worker environment never reached the guest, so nothing moves.
- The Settings help text that pointed at environment variables is removed (#402).

**Rollback**

- Reverting the app restores autosave.
- Keys and holds in the guest are ignored by the old image's turn launcher.
- A Codex `account` symlink is followed by the old code's path reads. If the old image is restored too, the guest store opens as it does today, because the new columns are additive.

**Operations**

- Server logs record save IDs, step outcomes and hold IDs, never secrets.

## Risks and open decisions

**Claude subscription token against the models endpoint**

- Anthropic's terms limit subscription OAuth to "ordinary use of Claude Code and other native Anthropic applications". Mitch accepted that grey area on 2026-12-10 for his personal use. No other Anthropic endpoint is called with the token.
- Anthropic may stop accepting OAuth on the endpoint. Its known refusal triggers the fallbacks in decisions 5 and 6.
- If the refusal changes shape, every token would read as refused. Save would then refuse new tokens, but tokens already in place keep working, and the list read fails and keeps its last good list. The server log records the refusal's error type, never the token, so the cause can be found. Updating the classifier fixes it.

**API keys in the guest**

- This widens what a compromised guest could use. The keys sit in each credential process's private mount, are injected only into their own route, and never reach tool workers.
- #447 (Codex tool workers can read kept Claude transcripts) shows the isolation must be tested, not assumed. Task 3 tests it.

**Window between commit and undo**

- A turn may start with a credential a failing save then undoes. Accepted (decision 4).

**OpenAI egress**

- Adding `api.openai.com` to Codex's provider hosts applies to every Codex turn.
- Limiting it to API-key turns needs the policy file to carry the route. Task 3 does this, or records why not.

**A key that lists models but can't run**

- A key with no credit or model access passes the check and fails its first turn, as a known refusal.
- Accepted: spend checks are out of scope.

**#519 (replay after a worker restart)**

- Commit and undo are idempotent by save ID, so a replayed commit changes nothing new, and a replayed check only makes a hold that expires.
- The issue stays open for the remaining commands.
