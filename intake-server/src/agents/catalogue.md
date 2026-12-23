# Provider models

**Purpose** — Resolve selectable models without treating availability as authentication.

**Include** — Rules for catalogue sources, freshness, bounds and refresh behaviour for configured providers.

**Exclude** — Read [runtime authority](ARCHITECTURE.md) for supervisor recovery and [Processing](../processing/ARCHITECTURE.md) for input and job ownership.

## Model catalogue

`GET /api/v1/agents/models` (`model-catalog/api.service.ts`) answers each provider's model list for its current authentication: `current`, `reading` (a read is requested or running), `failed` (with the last good list), `stale_sign_in` (the list is from an earlier sign-in), `not_listed` (the provider lists no models for this sign-in, as Claude doesn't for a setup token) or `never_read`, with the built-in list (`BUILT_IN_MODEL_CATALOG`, marked `builtin`) whenever none is stored or the last attempt was `not_listed` (migration `0047`); `not_listed` stands over a stored list, earlier sign-in's included, and a reread after it reads as `reading` with the built-in list.
Whether the last attempt failed is its recorded `failure`, which a publish clears. `read_underway` says a read is requested or running whatever the state: a list from an earlier sign-in keeps `stale_sign_in` through its reread, so the state alone cannot say.
It is a read level 3 field (`api/read-level.ts`), left out for a build that asks at a lower level. Each answer carries where it was read (`read_in`), its source (`cli` or `api`), CLI version, read and attempt times and a fixed failure code.
`POST /api/v1/agents/models/refresh {provider}` requests a read of the list for the provider's saved authentication. It marks no list: only the worker sets or clears the mark.
Only a list read on the route the configured profile reads that mode on is served (`catalogRoute`): a list an earlier profile stored on another route, or for a mode with no route, gives way to the built-in list, while the route's own reads still show as `reading` or with their failure (`attempt_in` and `reading_in` record where the last attempt ran and where a running read runs).
The catalogue is display data: it never changes a saved setting or decides what a session may run.

- **VM storage** (`model-catalog/vm-catalog.repository.ts`, migration `0077`) keeps lists by provider, method and concrete version.
  The worker reads each resolved version independently of its own settings scope. Failed refreshes retain that version's last good list.
  Where there is no such list, the most recent earlier list stays marked stale. A provider's explicit `not_listed` answer selects the built-in list.
- **Host storage** (`model-catalog/model-catalog.service.ts`, migration `0043`): one `agent_model_catalog` row per scope, provider and authentication.
  The session worker's role writes it; the API role reads it and may only execute `request_model_catalog_refresh` (migration `0078`), which sets the request, sends `NOTIFY bench_model_catalog` and answers whether the list is marked `stale_sign_in`.
  Only the worker sets or clears that mark. A failed read updates only the attempt fields, so the last list and its time stay.
- **Readers** (`model-catalog/readers.ts`): shared-VM profiles read both authentication methods in the guest. The catalogue request names the method and concrete version.
  Models API bodies are byte-bounded and require valid UTF-8 before strict JSON parsing. Claude reads Anthropic’s models endpoint and Codex marks its pinned built-in list with IDs from OpenAI when using a key.
  Only the provider container mounts that key version read-only. Codex key turns share a fixed thread home across rotations.
  Its management socket and per-turn key policy permit the OpenAI API host. Subscription turns cannot reach it through public pages.
  Host profiles (`native-agent/2`, `native-agent/3`) read subscriptions with the host CLI, never a models API, and API keys with Anthropic's `GET /v1/models` (names and effort levels) or with Codex's built-in `model/list` marked from OpenAI's `GET /v1/models`.
  The synthetic profile reads nothing. The CLI reads (`cli-readers.ts`) write only Claude's `initialize` control request, or Codex's `initialize`, `initialized` and `model/list` pages, then close the CLI and reap it; Claude starts with no tools, MCP servers, slash commands or setting sources.
  Every answer is normalised and checked against the contract before it is stored (`normalise.ts`): aliases fold into the exact model they resolve to, IDs the model ID check refuses are left out, hidden Codex models are left out, Claude models of major version 4 or lower, or below the list's newest major, are `older`, and a list is at most 200 models and 64 KiB.
- **Guest** (`shared-vm/model-catalog.ts`, `credentials/credential-catalog.ts`): a catalogue endpoint on its own Unix socket and connection (`bench-model-catalog/2`), with the guest pairing identity: Codex's in its credential process beside the status one, and Claude's in a container of its own with no network but the Anthropic-only egress socket (`catalog-main.ts`), which mounts the token and key versions read-only, with a writable directory for key check results.
  Every request names the method (`subscription` or `api_key`) and the concrete version to read with, and every list answer names that version and its source (`api` or `cli`).
  It answers one request at a time within the coordinator's 20 s (`CATALOG_READ_MS`) in frames of at most 64 KiB (`CATALOG_FRAME_BYTES`), keeping 2.5 s to stop and reap an abandoned reader and answering `timeout` only once it has; an answer too large for the frame is sent as `malformed`.
  Claude's reader reads every page of Anthropic's `GET /v1/models` with the named token version as a Bearer credential or the named key in `x-api-key` (`anthropicModelPages`), through the egress socket its `fetch` reaches by `NODE_USE_ENV_PROXY`, and cuts each entry down to `id`, `display_name` and supported effort-level names and flags before framing; a missing version, and every 401 or 403, is `signed_out`, since the CLI fallback for an OAuth refusal ships disabled.
  Pages that repeat the credential they were read with, whole or in pieces, are refused as `malformed` in the guest (`guestClaudePages`).
  A version never changes, so a read can't straddle two tokens. A `cli` reply naming no model by its exact ID is the CLI's alias list; the session worker records such a reply from the guest, when every alias passes the contract, as `not_listed` (a guest failure frame naming that code is refused), through the same sign-in fence as a list but storing none; the host's subscription read, under the host CLI's own login, records it as `unavailable`.
  Either way nothing is stored. For API keys, Codex sends only the visible built-ins' consumed model, effort and default fields plus availability IDs.
  Key-based CLI failures retain fixed failure codes and an operation marker, never arbitrary CLI diagnostics or nested causes.
  An unconfirmed reap remains unconfirmed. For subscriptions, Codex reads `model/list` with the named sign-in version under the shared account lock turns take; a sign-in change stops it and waits for its reap.
  A reader failure that is not a catalogue code answers `unavailable`, and the endpoint logs `guest_catalog_read_retrying` with the error once per run of failures, and `guest_catalog_read_recovered` at the next good read.
- **Sign-in generations:** a guest reader binds the read to the selected version or, when there is no selection, the observed guest default.
  Without a concrete version there is no catalogue request. A host API key's is an HMAC of the key under a key derived from the Processing channel secret, and `no-api-key` while none is configured, so removing a key marks its list stale.
  A host subscription has none, so its list is stored with no generation and no fence, and only the schedule and Check again refresh it.
- **Host publication:** before storing a reply, the worker takes the source's current generation and, in one transaction, stores the list only while no poll observed a different sign-in meanwhile (`generation_seq`, advanced by any new generation, the first included, on the locked row), and the reply's generation equals the current one; otherwise it records the new generation, marks the list stale, and reads again (three times at most, then a failed attempt).
  Only a list published under the current generation clears `stale_sign_in`. A row stores its read's own source where the read gives one, so a guest list from the models endpoint is stored as `api`.
- **Schedule** (`model-catalog/worker.service.ts`): the session worker reads each enabled provider on start, then whenever a row is requested, never read, 12 hours old (`CATALOG_MAX_AGE_MS`), 5 minutes past a failed attempt (`CATALOG_RETRY_MS`) or 12 hours past a `not_listed` one on the same route, one read at a time per provider.
  It polls each fenced reader's generation every 60 s (`CATALOG_GENERATION_POLL_MS`), beside any read of that provider, for an enabled provider or a disabled one whose list the API may still serve.
  So a sign-in changed outside the app can go unnoticed for up to a minute, and for as long as the guest is unreachable, because a failed poll marks nothing.
  A turn whose admission reports a CLI version other than the stored list's requests a read, once per version, with overlapping reports sharing one request; a list from a models API has no CLI version and is never requested this way.
  It checks every supervisor pass and listens for `bench_model_catalog` on the provider status listener's connection, since its role's connection limit leaves none for another.
  A failed read keeps only its code in the row; the worker logs `model_catalog_read_retrying` with the error once per provider and sign-in method, and `model_catalog_read_recovered` after that key's next published read.
- **Coordinator and relay:** each subscription relay carries two catalogue connections beside its status connection, from `bench-claude-catalog` or the Codex management container, so one read needn't wait for another.
  The coordinator admits two per provider apart from turns and status and gives a read 20 s. A catalogue connection that greets with an earlier `bench-model-catalog/` version is refused and marks its provider outdated until a version 2 one is admitted; with no catalogue connection a read is `guest_outdated` while that mark stands, then `vm_unreachable` when nothing paired is connected, and otherwise `unavailable`.
