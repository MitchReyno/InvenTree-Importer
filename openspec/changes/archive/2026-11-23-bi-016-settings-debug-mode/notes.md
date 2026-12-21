# Implementation notes

Delivered: PR-A (debug mode and the Dev mode popover) in #225, PR-B (the Settings structure) in #226, PR-C (server storage, sealing, batch defaults and the connection check) in #227, PR-D (the Settings forms) in #228 and PR-E (Replace token) in #232.

## Changes to the plan

- **2026-11-19T14:29+11:00, task 2 (PR-A):** `masthead-appearance-options` (#222) merged after this plan and added a shared device-preference helper (`frontend/src/theme/device-preference.ts`). Debug mode uses that helper instead of copying the theme controller. design.md's debug-mode decision is updated to match.

- **2026-11-19T14:29+11:00, specs (PR-A):** #222's change also modifies app-settings › "InvenTree and appearance sections" to add the Masthead choice. This change's MODIFIED block now includes that text and its three scenarios, so it is a superset and syncs correctly after `masthead-appearance-options` is archived. Until then `pnpm openspec:overlap` reports the shared requirement as an error; archive `masthead-appearance-options` first. (Superseded on 2026-11-21: see Open items › Archive order, which follows the masthead change's own notes.)

- **2026-11-19T14:48+11:00, task 3 (PR-A):** The plan put a Debug panel in each screen, built from that screen's own `useQuery` results. One page-level panel in `App`, listing the reads mounted on the current screen through a query-cache subscription, covers every screen without threading rows through each one, and still starts no request. design.md is updated.

- **2026-11-19T15:59+11:00, task 5 (PR-B):** The sessions-at-once stepper stays inside the current `AgentSettingsForm`, under Providers, because it shares that form's one Save with provider, sign-in and model. Sessions holds Pause all for now; the stepper moves to Sessions when task 9 rebuilds the forms in PR-D.

- **2026-11-19, task 6 (PR-C):** Until task 9 adds the provider cards, the current form still edits one provider. Saving it turns the chosen provider on as the default and keeps the other provider's saved values, so switching from Claude to Codex leaves Claude on.

- **2026-11-19, task 7 (PR-C):** design.md listed an `UPDATE` grant on `capture_batch.creation_notices`; it isn't needed, and design.md is updated: the notices are known before the creation transaction and written with the batch row, which the batch identity trigger then keeps unchanged. Dismissing Capture's banner is held in the Capture tab, so it shows again when Capture is opened again.

- **2026-11-19, task 8 (PR-C):** The import reference shown read-only in Settings › InvenTree is `bi1:‹batch source›:‹lot›`, built by `contributionBarcode()` in `intake-server/src/execution/plan.ts`. It isn't configurable, so the row is text, not a field.

- **2026-11-19, review round 1 (PR-C):** design.md said rolling back the code was enough. Startup requires the exact migration list, so older code refuses a database with `0032`; rollback is restoring the pre-upgrade archive, and design.md now says so.

- **2026-11-19, review round 1 (PR-C):** Settings › Batch defaults refuses a newly chosen record that InvenTree doesn't have (`batch_default_not_found`, 422) or that can't be checked (`catalogue_unavailable`, 503). A saved record deleted later can still be kept or cleared.

- **2026-11-19, review round 2 (PR-C):** Batch defaults and batch creation check the current target context before and after their catalogue lookups and again inside the write transaction, like the existing Capture catalogue routes. They don't lock `target`: a rotation committing between that last check and the write's commit can still land the write in the retired context. Closing that window would need the Capture role to hold `UPDATE` on `target` (as the executor does for its `FOR UPDATE`), which widens its authority, so it is accepted as for every other Capture write.

- **2026-11-19, review round 3 (PR-C):** Turning both providers off is now a valid save, so a stable identity published by a running Examine lead could no longer queue its Research and Images successors. Queuing them threw and rolled back the proposal with it. `onLeadIdentity` now keeps the proposal and queues only the stages a provider resolves for (`waiting` when none). Successors left unqueued that way aren't queued automatically once a provider is turned back on.

- **2026-11-19, task 9 (PR-D):** Providers and "Provider and model per step" are one form with one Save, but Sessions sits between them on the page. `ProvidersAndSteps` renders both subsections around the Sessions subsection it is given, and shows the same Save under the default provider and under the steps. The sessions stepper moved from the provider form to Sessions, with its own Save.

- **2026-11-19, task 9 (PR-D):** The provider On control, "Suggest tags for new batches" and the step choices are a checkbox and selects, not a `Switch`: the design system keeps `Switch` for settings that apply at once, and these wait for Save. A step's model is a text field with the provider's presets as suggestions, so a model outside them can be typed.

- **2026-11-19, task 11 (PR-E):** Connection status reports the token in use as `target.credential_source` and `target.credential_saved_at`, not a bare `saved_at`, so the name says what was saved. The commands answer with the same two fields.

- **2026-11-19, task 11 (PR-E):** The plan asked for request-log redaction. Fastify's request logging is off and no handler logs a body, so there is nothing to redact. The tests plant a token and check the command responses and errors, bootstrap, readiness, connection status and its check, a not-found response, the server's output after a restart (a Postgres process test) and a refused startup for it instead. Copy debug info is built only from data already in the browser, which never holds the token after a save.

- **2026-11-19, task 11 (PR-E):** Startup loads the saved token before the database and media setup, so a file other users can read stops the server with `secret_file_permissions` whether or not a database is configured.

## Unexpected challenges

- **2026-11-19, task 9 (PR-D):** React Hook Form 7.91's `reset()` drops its field refs, so an uncontrolled textarea kept showing the old text after Reload until it re-registered. `useSubsectionForm` sets each field after the reset.

- **2026-11-19T14:40+11:00, task 2:** pnpm refuses nested workspace scripts (`pnpm typecheck`) when `node_modules` is a symlink to the main checkout (`ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH`). The worktree uses its own `pnpm install --frozen-lockfile` instead; the lockfile is unchanged.

- **2026-11-19, task 11 (PR-E):** `inventoryTransport` deep-copies its profile with `structuredClone`, which can't copy a function, so the `CredentialHolder` can't sit in the profile. The transport takes an optional third argument that supplies the token per request.

## Decisions made during implementation

- **2026-11-19, task 9 (PR-D):** Every agent subsection's form goes through `useSubsectionForm`: it follows a newer load while untouched, keeps an edit through another subsection's save, and sends the loaded value for every field it doesn't own. An edit remembers the settings it started from, and a change to its own fields from elsewhere is a conflict found before sending, since the revision is shared across subsections. `useDirtyForms` holds the one navigation guard while any form is edited.

- **2026-11-19, task 6 (PR-C):** The model suggestion lists moved to contracts (`AGENT_MODEL_SUGGESTIONS`), because the server needs each provider's first suggestion for unsaved settings and the migration backfill.

- **2026-11-19, task 6 (PR-C):** An over-long description style or instruction text is refused by the contract (400) before the settings checks run. `invalid_agent_settings` (422) covers the provider and step rules, any model over 128 characters, and text PostgreSQL can't store unchanged (NUL or an unpaired surrogate).

- **2026-11-19, task 6 (PR-C):** The style is sealed as an optional `part_description_style` on the session input, so inputs sealed before it still decode; it is left out when no style is saved.

- **2026-11-19, task 8 (PR-C):** The connection reader stays callable and gains `check()`, so existing reads and tests are unchanged. The check mutation lives in the shared header observations, so the server menu and Settings share one pending state.

- **2026-11-19, task 11 (PR-E):** `saved_at` is the saved file's modification time, which the rename keeps. The file holds the token as JSON with the InvenTree origin and target context it was checked against, and a load for another origin or context ignores it, so a token is never sent to a different InvenTree. The secrets directory must be a real, owner-only directory owned by the server's user, and must not overlap the served `frontend/dist`.

- **2026-11-21, review round 16 (PR-E):** The check now needs exactly HTTP 200, not any 2xx, and every listed entry must be a part with a positive integer `pk`.

- **2026-11-21, review round 15 (PR-E):** Check and save classified the candidate's probe as the status pill does, from the status and content type alone, so a 200 whose body failed part-way could replace a working token. It now sends one probe and saves only after reading the whole part list answer (bounded in size and time) and finding `{results: [...]}` or a plain list.

- **2026-11-20, review round 14 (PR-E):** macOS gives one directory two real paths (`/Users/…` and `/System/Volumes/Data/Users/…`), so the published-directory checks at startup and per static request now compare device and inode along the ancestor chain as well as path strings. A link target containing `..` is refused, since `path.resolve` would collapse it lexically rather than as the filesystem does.

- **2026-11-20, review round 13 (PR-E):** Checking the path as written and then resolving it separately left a gap between the two, and a trusted link could lead through an unchecked one. Startup now opens the secrets directory from the root one component at a time, checking every directory before entering it and every link before following it, and making missing components with an exclusive mkdir. The write-bit rule now applies to directories only, since Linux reports every link as 0777 and would have refused a user's own link on the Ubuntu CI job. The Linux path is reasoned through and left to that CI job; it wasn't run locally.

- **2026-11-20, review round 12 (PR-E):** The configured secrets path is now checked as written before any link in it is followed, so a link another user planted at or above it is refused rather than followed to a store they chose. The launcher no longer creates the directory; the API creates and checks it. A test can't create a link owned by another user without root, so the tests plant one under a directory others can write instead.

- **2026-11-20, review round 11 (PR-E):** Only a lock with a verified dead owner is recovered; an absent lock is claimed again and an unreadable one fails closed. Missing components of the secrets directory are created top-down and every ancestor is rechecked once all exist. A concurrent-claim test then failed intermittently: deleting a lock in place briefly leaves an empty directory, which macOS lets another starter's rename replace, so locks are now renamed aside before deletion; 20 repeated runs then passed.

- **2026-11-20, review round 10 (PR-E):** The ancestor check refused every macOS access list, including the `deny delete` on home folders, so the API couldn't start with the launcher's default directory; the tests had only used the temporary directory. It now refuses only entries that grant access, and skips ancestors not yet created, and all seven development state roots on this machine pass. The recovery lock no longer expires, so a paused recovery can't be overtaken; one left by a crash needs removing by hand with no server running. The browser's unobserved state also clears the old version.

- **2026-11-20, review round 9 (PR-E):** Stale-lock recovery goes through a recovery lock taken with an exclusive mkdir; its holder removes the lock only if it still names the dead owner it saw, and a starter that can't take the recovery lock is refused. The concurrent-recovery test can't force the exact interleaving in one process, so that is covered by inspection. The API token row now says approvals use the approval runner's own credential.

- **2026-11-20, review round 8 (PR-E):** The secrets directory is resolved once at startup and that path is used for every check, the lock and each file operation. The lock is a directory holding the owner's PID, placed by one rename so it is never seen empty; a stale lock is moved aside by a rename only one starter can win, and the release runs once and removes only its own lock. Node has no portable advisory file lock, so this is a PID lock rather than an OS lock.

- **2026-11-19, review round 7 (PR-E):** Startup refuses a secrets directory whose ancestors another user could change, and each server claims its store with a lock file for its lifetime, so two API processes can't hold different tokens over one directory. The scoped connection reader drops an answer that a token change overtook during its final context check.

- **2026-11-19, review round 6 (PR-E):** On macOS the store also refuses a secrets directory or token file with an access list, which mode bits don't show, and checks a new temporary file before writing. The Vite guard checks every candidate its static handler tries. A token command advances the browser's check counter as soon as its receipt arrives, and a check is compared again just before it publishes; the same-moment test can't force a receipt to land during that final cancel, so that interleaving is covered by inspection. Every remaining Vite path needs a link planted in the checkout by the same OS user, who can already read the owner-only file, so the guard is defence in depth rather than a boundary against that user.

- **2026-11-19, review round 5 (PR-E):** The echo check is an explicit transport option for the app's reads and the candidate probe only, so the approval runner's create and verification outcomes are unchanged. The Vite guard also checks the `index.html` a directory request would be answered with.

- **2026-11-19, review round 4 (PR-E):** The read transport ends any response body that contains the token its request sent (raw or JSON-escaped, across chunks) with `target_echoed_token`, which covers catalogue, record and probe reads alike. A target that spells the token with `\u` escapes is not caught; that is a hostile InvenTree, which already holds the token it issued. The Vite guard runs again after the HTML fallback. The masthead's refused-token line names the token's source.

- **2026-11-19, review round 3 (PR-E):** A secrets directory inside the repository checkout is refused too, since the Vite dev server can serve any workspace file. Vite has no public directory and refuses any request whose real file is the token, whatever name the request used. A `version` string from InvenTree that contains the token the probe sent is dropped, so a hostile target can't echo it into connection status. A confirmed command's source stays shown until a read made after it reports one.

- **2026-11-19, review round 2 (PR-E):** The static-file handler checks each request's real path against the secrets directory, and the Vite dev server denies the token file names, since an `INTAKE_SECRETS_DIR` inside the workspace could otherwise be served through `/@fs`. A confirmed command shows its token source at once, before the next read arrives. A status request retries once after a reset and then answers unobserved.

- **2026-11-19, review round 1 (PR-E):** A rename or unlink is the commit point, and the directory flush after it is best effort, so the file and the holder can't disagree after a late failure. A second command while one runs is refused with `credential_change_in_progress` rather than queued past its caller's deadline. Both commands check the current target context. The browser sends token commands as plain calls instead of TanStack mutations, which would keep the token as mutation variables in the shared cache.

- **2026-11-19, task 11 (PR-E):** Replacing the token needs a configured read target. Without `INTAKE_DEV_API_KEY` the app is in setup mode, bootstrap keeps depending only on that key, and the commands answer `setup_required`.

- **2026-11-19, task 11 (PR-E):** A reset of the connection reader counts generations, so a probe still running with the old token can't become the observation after a replace or revert; a read or check waiting on it probes again.

## Open items

- **Archive order (resolved 2026-11-23T17:10+11:00, #246).** Archived second: after `masthead-appearance-options`, whose app-settings block this change's block already contained, and before `bi-017-simplify-vm-agent-web-and-setup` and `bi-018-bound-agent-evidence-images`. Simplify's two app-settings blocks already kept this change's rows. Bound's "Categorized failures with diagnostic disclosure" block predated this change's, so it was merged with this change's version before syncing. The overlap check reported these pairs; the order kept every change's requirements.

- **Process tier for task 6.9.** PR-C's probe image build failed, so its process tier didn't run before merge. It ran on 2026-11-21 against the merged `interactive-app` (all five PRs), one file at a time: 114 passed, 0 failed, 11 skipped. The skips are opt-in and unrelated: four need a test-only `INTAKE_MEDIA_PROBE_IMAGE`, and seven are live shared-VM sessions that need a paired VM and real provider sign-ins. The command and trimmed output are in #233.

- **PR-E review at the merged head.** Review rounds 1–17 covered `0e7e71823f2854375237c1d209fe29500d64c0f6`. #232 then merged `interactive-app` (#229–#231) as `0a37fd42128715adef572d3455f71170ada9c363`; a separate review of that merge and its conflict resolutions found nothing material, and that is the head that merged.

- Successors a stable identity couldn't queue while no provider was on stay unqueued after a provider is turned on, until the lot's identity is published again or the operator starts the stages.

- The import reference is sent as the stock item's `barcode`, which `intake-server/src/execution/ARCHITECTURE.md` says InvenTree 1.5.0 doesn't store. The Settings row describes the reference as the server sets it, not whether a given InvenTree keeps it.

- The canvas's "Settings › Appearance" artboard predates the Masthead choice from #222 and doesn't show it.
