# Implementation notes

Task 1 (PR-A, #596) recorded InvenTree 1.5.0's write behaviour on the local stack as fixtures. Tasks 2 and 3 (PR-B, #608) add the designated profile, capability gates, designation command and writer identity check. Task 4 (PR-C, #613) makes the owned fake answer as InvenTree 1.5.0 for `/4`. Task 5 (PR-D, #649) adds `bench-effects-plan/4` and its executor. Task 7 (PR-F) makes the local stack writable from `pnpm dev`, adds its media proxy and says where approvals write. Task 6 (PR-E, #1145) runs the mock on `/4`. Task 8 (PR-G) qualified writes on the local stack on 2026-12-22 ("Local qualification run" below). Task 9 remains.

## Changes to the plan

- **2026-12-11T04:38+11:00, task 1 (PR-A):** A 1.5.0 barcode link to an item that already has a barcode replaces it and returns 200. Design D4 now reads the item before every link and resend: an empty `barcode_hash` allows the link, the MD5 of the run's own key goes straight to the read-back, and any other hash is a conflict. The `apply-execution` delta adds "Apply links only to unkeyed items".

- **2026-12-11T05:10+11:00, task 1 (PR-A):** The planned miss criterion ("no `plugin`") was wrong: every recorded miss carries `plugin` "None", and a hit comes from `InvenTreeBarcode`. D4 and the "Scan answer that proves nothing" scenario now state the recorded shapes.

- **2026-12-11T04:38+11:00, task 1 (PR-A):** 1.5.0 refuses uploads over 10 MiB, while the app bounds attachments at 20 MiB. Design D6 and a new `approval-preparation` requirement, "Attachments within the server's upload limit", block larger files at preparation. BI-043's archive bound moved to 10 MiB to match.

- **2026-12-11T05:10+11:00, task 1 (PR-A):** A stock create echoes `tags` but never stores them, with or without `?tags=true`; a `PATCH` stores them. An earlier reading of the create reply alone had suggested the opposite. BI-043 design D3 now states the recorded reason for its separate tags step. A Part create does store tags, so `/4`'s new-Part tags are unaffected. The sequence also records BI-043's planned `PATCH /api/stock/<pk>/?tags=true` storing tags on a fresh untagged item.

- **2026-12-11T05:17+11:00, task 3 (PR-B):** Designation takes a `--reader-token-file` as well as the writer's, because the separate-writer check needs the read token's user. Design D2 now lists it.

- **2026-12-11T05:17+11:00, task 3 (PR-B):** The designation transaction also binds the gate's location (`executor_target_claim`), so a second activation can't appear in another gate. Review round 1 moved gate creation after the commit (see "Review rounds"); design D2 gives the final order.

- **2026-12-11T05:17+11:00, task 3 (PR-B):** PR-B's migration admits only `inventree-effects/1` with build `bench-effects/4`. `owned-fake-effects/4` is added by task 4, which provisions the `/4` fake; task 4's scope now says so.

- **2026-12-11T06:08+11:00, plan (PR-C):** A read-only probe of the local stack found that nothing serves `/media/`: gunicorn runs with no media proxy, so an attachment download returns 302 to `/web` with the writer token (which InvenTree's middleware accepts) and 401 with none. D6's byte confirmation of attachments therefore can't succeed or be qualified locally. The design's risks now record the limit; task 7 adds a media proxy to `tooling/inventree-dev` that authenticates first, with a recorded token-download test; task 8 qualifies attachment confirmation through it. Whether a token download works through an upstream deployment's proxy is still unverified.

- **2026-12-11T05:17+11:00, task 3 (PR-B):** The activation field is `targetClass`, matching the file's existing camelCase fields; the state table now says so.

- **2026-12-11T06:22+11:00, task 4 (PR-C):** The `/4` behaviour lives in one new module, `tests/fixtures/inventree-1.5.0-fake.ts`, rather than spread across the three fake files the task names. `inventory-fake.ts` takes a `behaviour` argument and routes to it first; `effects-fake.ts` only gains the dotted parameter label, and `part-attachment-fake.ts` shares its multipart parser.

- **2026-12-11T06:22+11:00, task 4 (PR-C):** The migration is `0070_owned_fake_fourth_effects.sql`. Migration names may not contain digits (`MIGRATION_FILE_NAME`), so `..._effects_4` would have been skipped silently. PR-B's `CAPABILITY_GATES` already held `owned-fake-effects/4`, so no gate or manifest changed; D3 and D7 need nothing more for provisioning.

- **2026-12-11T08:01+11:00, task 5 (PR-D):** `/4` manifests are keyed by capability (`owned-fake-effects/4`, `inventree-effects/1`), since one version has two; `/1`–`/3` keep their version keys so their digests and tests are unchanged.

- **2026-12-11T08:01+11:00, task 5 (PR-D):** The derived links and stock attachments don't count against `MAX_PLAN_EFFECTS` (100): they have their own bound of ten lines with eight photos each, so the task's risk about the budget doesn't arise. `MAX_SUPPORTED_EFFECTS` in the contracts is 200 for previews and results.

- **2026-12-11T08:01+11:00, task 5 (PR-D):** A stock attachment depends on its line's link as well as its create, so no file is uploaded to an item the run can't attribute. The executor runs each stock line's link and attachments right after its create.

- **2026-12-11T08:01+11:00, task 5 (PR-D):** The run result names a `/4` link's or stock attachment's confirmed item (`stock_item`), so the Added view can say which stock item to inspect after a lost upload.

- **2026-12-11T13:51+11:00, task 7 (PR-F):** The branch is `feat/bi-042-write-to-real-inventree-local-profile`, as Mitch named it, not the task's `feat/bi-042-write-to-real-inventree-local-target`.

- **2026-12-11T13:51+11:00, task 7 (PR-F):** Connection status carries `write_label` and `writer_username` beside `writes`: the server menu names a designated target by its label and Settings names the writer user, and neither can be derived in the browser.

- **2026-12-11T13:51+11:00, task 7 (PR-F):** `recordGone` takes the model it read (`StockItem` or `Part`) and accepts only that model's recorded body, `{"detail": "No <model> matches the given query."}` with no other key. A proxy page, DRF's generic "Not found." or another model's 404 now leaves the record's state unknown.

- **2026-12-11T14:22+11:00, task 7 (PR-F):** What the Added view says about an uncertain stock line follows the run's own plan, never the current connection: the run now carries its preparation's `capability`, and each stock line its `part_label` and `location_label` (`review/runs.service.ts`, from the approved preview). A plan before `/4` keeps "checked by its import reference"; a `/4` line, or a run that doesn't name its plan, never claims it. The workspace's `preparations` lists only unapproved ones, so it could never supply the labels. `writesTo` now only names the destination.

- **2026-12-21T23:28+11:00, task 6 (PR-E):** Task 6 is rescoped by Mitch's decision of 2026-12-21: "We don't need to build in backward compatibility or cater for safe cutover — we can wipe databases freely." The generalised cutover (an ordered build list in `cutover-policy.service.ts` and `cutover.service.ts`, `review/cutover.service.ts`'s changes), the migration generalising `0065`'s partial indexes and the retained-`/3`-namespace cutover test are dropped. `pnpm dev`'s mock is provisioned directly on `/4` in a new namespace, and a retained `/1` or `/3` mock is refused (`development_state_earlier_effects_build`) with the reset that wipes it, changing nothing. BI-022 is archived, so it left task 6's prerequisites. Design D8, the state table, Migrations, Rollout and the Verification table, the proposal, the `apply-execution` scenario "Owned fake moves to the fourth version" and a new `inventory-target-protection` scenario, "Retained mock namespace on an earlier build", now say so. Task 8's precondition now wipes the local InvenTree and the intake dev databases with `pnpm inventree:dev reset --yes --database-server`, which Mitch approved.

- **2026-12-21T23:28+11:00, task 6 (PR-E):** The existing `/2`→`/3` cutover and the packaged `effects-activation` command stay, since moving the mock to `/4` doesn't need them gone. What moving the mock removed: the dev `/1`→`/3` migration (`src/dev/effects-migration.ts`, its process test and `setup.stage-cutover.functional.test.ts`), the launcher's `apply-verify` child and `INTAKE_DEV_STAGE_CUTOVER` gate, the dev retained-runner bind (`bindRetainedRunner` and its test in `tests/execution/effects-cutover.functional.test.ts`), and the two exports only they used (`ownership.service.ts`'s `replaceDurably`, `deployments`' `selectRetainedRunnerTarget`). The dev migration's known issue #680 sat only in the removed file, so PR-E fixes it.

- **2026-12-22T02:29+11:00, task 8 (PR-G):** The gaps fill exercised is the existing Part's image and datasheet, not a parameter fill: Match reported the seeded Part `SEED-IC-0001` missing only a datasheet and a Part image (`parameters_known`), so no `confirm_fill` was possible. Parameter fills stay unqualified on a real server.

- **2026-12-22T02:29+11:00, task 8 (PR-G):** The crash killed the apply worker, the runner's physical child, not the runner process. A killed supervisor keeps its host claim with no recovery command (`execution/ARCHITECTURE.md`, physical ownership), so it would have blocked the recovery the task checks. The supervisor saw its child exit (`apply_interrupted_inspect_original_run`) and the run became recovery-required; `pnpm dev` was then stopped with SIGTERM and started again before the recovery. No product code or test hook was added.

## Local qualification run

- **2026-12-22T02:29+11:00, task 8.1:** No supervisor lock was held and the stack had been stopped for about nine days. `pnpm inventree:dev reset --yes --database-server` at 02:05 wiped InvenTree and every intake dev database and ran `up`, which adopted the proxy: `inventree-proxy` publishes `127.0.0.1:4320`, `inventree-server` nothing. Through the proxy, `GET /api/` answered 1.5.0 / API 530 (`Via: 1.1 Caddy`), and `/media/` answered 401 without a token and Caddy's 404 for a missing file with the reader token. Token downloads of real files were checked in 8.2, by the runner with the writer token and by the read-back with the reader token. `pnpm dev` then started writable (`INTAKE_USE_LOCAL_INVENTREE=true`, `INTAKE_INVENTREE_READ_ONLY=false`) and designated the stack (`manual runner ready (designated-inventree)`).

- **2026-12-22T02:29+11:00, task 8.2:** Batch 1 (two lots) was approved and applied at 02:19–02:20 in one run: new Part 5 (`QUAL555N timer`) with stock item 5 (qty 3) and its image; stock item 6 (qty 5) on seeded Part 1 by Match's "fill what's missing", with Part 1's image and datasheet (attachment 1); stock photos as attachments 2 and 3; both items keyed and in Drawer A1 (location 2). The run settled complete with every effect confirmed. The reader-token read-back of the Parts, stock, attachments, images, key scans and location matched, and all five downloaded files matched their approved digests.

- **2026-12-22T02:29+11:00, task 8.3:** Batch 2 (one lot, add stock to Part 1, qty 4, one photo). A read-only watcher on the run's journal stopped and killed the worker once `create_stock`'s result committed (journal #41, stock item 7) and before any link intent. After the restart the run offered `verify_effect` on the stock line and `resume_effect` on the never-sent link (a link never sent resumes; `resend_link` was not offered). The operator inspected the stock line (matches), resumed the link (sent once, confirmed by scan), then resumed the photo (attachment 4, digest matched). InvenTree held exactly one new stock item, 7, whose `barcode_hash` is the key's MD5 and which the key's scan names; the app's run settled complete with `confirmed_stock_ids` `["7"]`.

- **Staged steps** (the app or scripted agents can't produce them): photos were rendered JPEGs of drawn packets, and the datasheet a one-page PDF; photo notes scripted the identities (`MPN=… MAKER=… ×N`); the operator API set the new Part's spec (`start_part`, category 49), the batch location, the lot quantities and the image selections. The Part image had to go through the API, because the scripted Images session proposes only a stock image and the Images page offers a Part image only for a proposed one. Match was answered through its API (`fill_gaps_1`, `add_stock_1`). Ready to add, approval, queueing and the three recoveries used the UI in headless Chromium.

- **Evidence** (outcome views at 1920 wide, JSON read-backs, digest list and trimmed journals) is kept outside the repository for the PR.

- **Observations, not defects:** the header said "No provider can run agents" while scripted sessions ran; the uploaded datasheet PDF became a lot of its own, which was left out of the selection; a resume continues only the selected effect, so the stock photo needed its own resume after the link.

- **Stack ownership:** the reset and `up` ran from this change's worktree, so the stack's Compose working directory is that checkout. `up` from another checkout refuses with `inventree_dev_owned_by_other_checkout` until `pnpm inventree:dev down` runs here.

- **2026-12-22T23:57+11:00, changed writer (old code):** with Mitch's approval, a throwaway writer user and token were made in the local InvenTree, the credential file was backed up, and the runner was given the throwaway token through a source reload (a full `pnpm dev` restart runs `inventree:dev up`, which reissues `intake-writer`'s token). Run `71b816d9` (one lot of Part 1, with a photo) was queued: the runner refused with `writer_identity_changed`, nothing was sent and the dispatch stayed `queued`. With the token restored byte for byte and `pnpm dev` restarted, the run never started: the DBOS workflow had ended in `ERROR` and its outbox row was acknowledged. Filed as #1152 (see "Unexpected challenges"). The throwaway user and token were deleted afterwards.

- **2026-12-23T00:47+11:00, #1152 fix, no wipe:** Evidence is kept outside the repository for the PR.
  - Run `71b816d9`, stranded by the old code, is not rescued. "Request cancellation" was accepted, but the run stays `queued` with its source guard held. Its lot can't be prepared again: `source_history_unsettled`, and the contribution already has an approval.
  - Changed writer: a new run (`1ded8254`) was queued while the runner held a throwaway user's token. It waited with nothing sent, logged one `manual_dispatch_waiting` and its round named the reason. Once the token was restored and the runner restarted, DBOS recovered the waiting workflow and the run completed with one stock item (8) carrying one key, and its photo.
  - Server stopped: only `inventree-server` was stopped before a new run (`229b5bdb`) was queued. It waited on `writer_identity_unreadable`. Once the server was healthy again it started within the one-minute backoff and completed with one stock item (9) carrying one key. The stack was healthy afterwards.
  - Reload while waiting: a third run (`4f2224f1`) waited through two source reloads with the server stopped, then completed with one stock item (10) carrying one key.
  - Cleanup: the throwaway user and token are deleted, and the credential file is identical to its backup. `intake-writer` has one token, and `pnpm dev` is stopped.

## Unexpected challenges

- **2026-12-22T02:29+11:00, task 8.1:** The `up` after the reset, and one `pnpm inventree:dev seed` after it, both failed with `inventree_dev_seed_import_failed`. Run by hand, `invimport parameters --write` then succeeded, creating the last 40 of 158 templates, and the next `seed` finished cleanly (22 fixtures created). The seed discards the importer's output, so the cause of the first failures is unknown. Not fixed here; filed as #1149 (see "Open items").

- **2026-12-11T04:38+11:00, task 1:** The shared local stack was already running for other work, so it was not reset to a fresh seed as task 1.1 says. The recording created its own category, location and Part, named `bi042-recording-<run>`, and wrote nothing else. The fixtures pin the PKs it got.

- **2026-12-11T05:10+11:00, task 1:** Task 1.2's scan "plugin match" case can't be produced locally: the stack has only the built-in barcode plugin, which answers both InvenTree's own barcodes and `bi1:` keys. D4 treats any other plugin as unreadable without a recorded example.

- **2026-12-11T06:22+11:00, task 4:** A barcode reply's item is not the detail read. `barcode_scan_hit.json` and `barcode_link_taken.json` serialise it without the counts a `GET /api/stock/<pk>/` annotates: `allocated`, `child_items`, `installed_items` and `tracking_items` are null and `expired` and `stale` null, where the read has numbers and booleans. The fake builds each from its own recording, and the replay test caught the first version that reused the read.

- **2026-12-11T08:01+11:00, task 5:** Seed 14 of an 80-seed search failed: a foreign barcode applied after the item read and before the link was overwritten. It can't be prevented without a conditional link (see design "Risks and open decisions"); the invariant now checks that no link follows a read that showed another barcode.

- **2026-12-11T08:01+11:00, task 5:** The effects plan module and the stage scope import each other, so a derived bound computed at load time hit an uninitialised constant; it is now a function.

- **2026-12-11T08:01+11:00, task 5:** `requireRunProfile` now takes the plan's capability, so `intake-server/tests/execution/effects-cutover.functional.test.ts`'s direct call passes it.

- **2026-12-11T13:51+11:00, task 7:** The proxy must answer at `127.0.0.1:4320`, the designated origin fixed in migration 0069 and the transport, because downloads go to the designated origin. The running stack publishes that port from `inventree-server`, which the hard rules for this session forbid recreating. The compose change (`inventree-proxy` publishes 4320; `inventree-server` publishes nothing) is committed but not applied; it takes effect at the next `pnpm inventree:dev up`, which recreates `inventree-server`. The recordings ran the same Caddyfile in a separate container beside the stack (on the stack's network, the data volume mounted read-only, loopback port 4329), removed afterwards; the stack's containers were not touched.

- **2026-12-11T13:51+11:00, task 7:** The recording created only `bi04x-recording-51d508` records on the shared stack: category 126, location 11, Part 14 with an image, stock item 40 with attachment 15, and then created and deleted its own stock item 41, Part 15 and attachment 16 to record the deleted reads.

- **2026-12-21T23:28+11:00, task 6 (PR-E):** BI-043 (`bi-043-import-parity-with-cli`) relies on "BI-042's generalised cutover" for `/4`→`/5` (its design "Cutover from /4 to /5", rollback, proposal prerequisites and task 8). Task 6 no longer builds it. BI-043's task 8 now carries a replan note; its design and proposal still describe the cutover and need reworking before that task starts.

- **2026-12-22T23:57+11:00, closeout:** a writer check that failed before the claim stranded the run (#1152). The runner acknowledged the outbox row on delivery, then the workflow threw `writer_identity_changed`, or `writer_identity_unreadable` whenever InvenTree didn't answer. That left the workflow in `ERROR` and nothing ever delivered the dispatch again. Fixed in this change (see "Decisions made during implementation").

- **2026-12-23T00:36+11:00, #1152 fix:** a source reload while a dispatch waited stopped all of `pnpm dev`. The runner drained for 30 s, then stayed alive on the waiting workflow's DBOS sleep timer past the supervisor's 45 s grace. The runner now exits once its main loop has stopped (`exitOnceStopped`). `dispatch-wait.dbos.functional.test.ts` stops a worker during a wait and expects it to exit; without the exit the test fails. The fix was also verified live through two reloads.

## Decisions made during implementation

- **2026-12-11T05:17+11:00, task 2 (PR-B):** The per-kind capability gates (D7) live in a table beside the effects manifests, not inside them, because each manifest's digest is sealed in retained approvals and must stay byte-for-byte.

- **2026-12-11T04:38+11:00, task 1:** The fixture test reads the API yaml by indentation instead of adding a YAML parser dependency for one test. It checks that each request is a schema operation with a declared success status or a listed deviation. It does not validate reply bodies against the schema; it pins the reply facts later tasks rely on case by case.

- **2026-12-11T05:17+11:00, task 3 (PR-B):** Deployment checks now also require the target's profile to match the deployment's capability, so a designated capability can't run against an owned profile or the reverse.

- **2026-12-11T05:17+11:00, task 3 (PR-B):** The new refusal codes are internal to the operator command and the runner, so no contracts change was needed. A missing argument or parse error prints only `designation_failed`.

- **2026-12-11T05:17+11:00, task 3 (PR-B):** The writer's roles are read from `GET /api/user/me/roles/`, as D2 says; 1.5.0 also serves `/api/user/roles/`.

- **2026-12-11T06:22+11:00, task 4:** Under the 1.5.0 behaviour, a route outside both the recorded routes and the `/3` scope's other routes gets 501 `{"fake_unmodelled": "<reason>"}`, as does a request on a recorded route that the recordings don't cover (review round 1 narrowed an earlier wording that claimed every request). The latter includes a missing or non-`Token` header, any write with the reader token except a scan, stock create fields other than `part`, `quantity`, `location`, `barcode` and `tags`, a read or link of a missing item, an unlink of an unkeyed item, InvenTree's own JSON barcode, attachment model types other than `part` and `stockitem`, and a parameter create whose `model_type` isn't `part`.

- **2026-12-11T06:22+11:00, task 4:** Stock replies leave out `part_detail`, `location_detail`, `location_path` and `supplier_part_detail`: the fake holds no Part or location records to fill them. Every other recorded key is present, and the replay test compares every value except PKs and what a fresh record changes: its key hash, upload date, file name and size.

- **2026-12-11T06:22+11:00, task 4:** An unknown token gets the recorded 401 on every modelled `/api/` route, not only the three recorded ones (round 1 replaced the citation; see "Review rounds"). The fake knows a writer and a reader token, answering `/api/user/me/` and `/me/roles/` with the recorded `intake-writer` and `intake-reader` bodies. `manualFixture({ fourth: true })` gives the runner the writer token and the web the reader's.

- **2026-12-11T06:22+11:00, task 4:** Attachment downloads under `/media/attachments/` are served with the uploaded bytes although no recording covers them (see the plan change above): D6's confirmation needs them, and the fake can't record what the local stack doesn't serve. Task 7's recorded token download replaces this assumption. `is_image`, `thumbnail` and the uploader keep their recorded values; the fake doesn't model image detection.

- **2026-12-11T06:22+11:00, task 4:** New faults, all on the existing `fake_control` row: `link_lost` (the link is stored, its reply lost), `scan_unreadable` (503), `key_taken` (before a scan or link of a free key, a new item on Part 29 takes it), `stock_two_rows` (two items stored and listed) and `attachment_drop` (upload stored, reply lost). `drop_response` and `read_unavailable` keep their meanings for the `/4` routes.

- **2026-12-11T08:01+11:00, task 5:** `attribution_unreadable` is derived from the line's latest pre-create scan, not stored, and `key_owner` from the conflict's own read; the state table says so. A lost scan reply counts as unreadable.

- **2026-12-11T08:01+11:00, task 5:** A link with no result after a crash is closed as lost and attributed to its line's item when a recovery next runs the step, so its read-back can settle it.

- **2026-12-11T08:01+11:00, task 5:** The run's own key already on the item with no link of this run is treated as another writer's (`attribution_conflict`): only this run's link can put it there.

- **2026-12-11T08:01+11:00, task 5:** Reservation refuses an earlier plan version on a designated deployment with `unsupported_capability` before the deployment binding check, which would otherwise report `deployment_binding_mismatch`.

- **2026-12-11T08:01+11:00, task 5:** Apply's profile check (`requireRunProfile`) and the effects source binding now accept a designated profile for a designated capability; both had required an owned profile.

- **2026-12-11T08:01+11:00, task 5:** RED was confirmed per file before the code: the plan, transport and runner-config unit tests failed on the missing module and refusals, and `intake-server/tests/execution/fourth-effects.integration.test.ts` on the missing module. The two preparation tests were written after the preparation change; the over-limit test was confirmed failing with the check disabled.

- **2026-12-11T13:51+11:00, task 7 (PR-F):** A writable local start designates the existing local target in place (the same retained namespace the read-only local profile uses), with the label "Local development InvenTree" and the gate `retained/gate`. Setup reads the writer token (`readLocalWriter`, the only reader of it) and writes it into `retained/runner.json` whole, mode 0600, on every writable start; a read-only start removes that file. `app.json` keeps a token-free `writer` block (state table). Once designated, a read-only start gives the API no deployment, so readiness reports `apply_target: none`.

- **2026-12-11T13:51+11:00, task 7 (PR-F):** One function, `operations/apply-target.service.ts`'s `applyTarget`, derives where approvals write from the API's deployment: readiness per request, connection status once per process.

- **2026-12-11T13:51+11:00, task 7 (PR-F):** Token confinement (7.4) is shown by `pg/dev-local-writer.test.ts` (app state has no token; only `runner.json`, mode 0600, holds the writer's and not the reader's), `dev-local-inventree.test.ts` (the read path never returns the writer token; app state with a token in its writer block is refused), and `dev-stack.test.cjs` (the API's target environment gains only the deployment ID). The browser bundle takes no environment value but `__APP_BUILD__` (`frontend/vite.config.ts`'s `define`; nothing reads a `VITE_` variable), and `runner.json` sits in the private development state directory, outside the workspace the Vite dev server serves. Setup prints no token, and designation refusals carry none (PR-B's tests).

- **2026-12-11T13:51+11:00, task 7 (PR-F):** The fake now replays task 7's proxy recordings for attachment and Part image downloads: any known token gets the bytes, no token or an unknown one the recorded 401, a missing file Caddy's empty 404. Its deleted-record reads replay `stock_read_deleted.json`, `part_read_deleted.json` and `attachment_read_deleted.json`.

- **2026-12-11T13:51+11:00, task 7 (PR-F):** RED was confirmed before the code for the recorded downloads (`pg/inventree-1.5.0-fake.test.ts`, 2 failing on the missing `Content-Disposition`), `recordGone` (2 failing), the proxy compose and CLI (2), the contracts (2), the apply target (missing module), connection status (2), the four UI labels (6), the launcher settings (2), the runner start (2) and the writer block in app state (1). `readLocalWriter`, `ensureLocalWriter` and the readiness assertions were written before their tests ran, so their tests passed on first run.

- **2026-12-21T23:28+11:00, task 6 (PR-E):** The mock's state now stores `readKey`, the fake's reader token, and the launcher gives the API that token, since InvenTree 1.5.0's fake refuses unknown tokens and the writer token stays with the runner. The simplest honest behaviour for a retained earlier build is to refuse it in `parseDevState`, before setup touches the database, with a remedy line from `setup-refusal.ts`: wiping is the supported path and nothing in setup can half-migrate.

- **2026-12-22, task 8:** Mitch accepted both of task 8's recommendations (see "Open items"): the held stock photo is captured as `bi-082-release-held-stock-photos`, and #632 is raised to Medium. Design "Risks and open decisions" now says so.
  - **Search:** `git grep -n -iE "attach anyway|operator release|#632|issues/632"` over `openspec/` and every `ARCHITECTURE.md`, and a search for held-photo wording (`missing_or_changed`, "photo … held", "never sent") over the Markdown outside the archive. The matches that concern this decision:
    - BI-042 `design.md:363` (the held photo, "owned by task 8") and `design.md:364` (#632 "Priority Low"): now wrong; updated.
    - BI-042 `notes.md`, the open items on the held photo and #632: marked decided.
    - BI-042 `design.md:204` ("left to #632"), `specs/apply-execution/spec.md:282–286` ("Stock line found changed before its photo") and `intake-server/src/execution/effects.md:135` ("Nothing releases an attachment held by a lot found changed"): describe behaviour, still correct; unchanged.
    - BI-042 `tasks.md:354–355`: task 8's scope, which asked for the two decisions; still correct as scope; unchanged.
    - BI-042 `notes.md`'s PR-D rounds 4 and 6 ("revisits #632's priority", "operator release"): dated review history; unchanged.
  - No `ARCHITECTURE.md` mentions either.

- **2026-12-23T00:47+11:00, #1152:** a pre-claim failure that can pass makes the workflow wait durably; it does not fail the dispatch.
  - **The attempt:** `attemptManualDispatch` returns `waiting` and leaves the dispatch queued with its reason in `safe_code`, which the run reports as `dispatch_waiting`. Each attempt is a recorded DBOS step (`manualDispatchAttempt`). Between attempts, a `DBOS.sleep` runs from 2 s, doubling to 1 min. A restart replays the recorded attempts and resumes the pause.
  - **Rejected:** a check that gates delivery would still need a second check before the claim, and that check could strand the run in the same way. Making the outbox row deliverable again doesn't work, because DBOS won't run a workflow ID it has already finished.
  - **Pre-claim failures that wait:**
    - `writer_identity_changed`;
    - `writer_identity_unreadable`, which includes 5xx, timeout, 401 and an echoed token;
    - a lost or refused intake database: socket errors, class 08 and 28, 57P01–57P03, 53300, 40001 and 40P01, and node-postgres's lost-connection messages. It is waited on but never recorded or shown.
  - **Permanent pre-claim failures, which fail the dispatch as before:**

    - `apply_runner_profile_refused`;
    - `manual_dispatch_authority_missing`;
    - `manual_dispatch_binding_mismatch` and a digest mismatch;
    - `verification_only_runner_not_switched`;
    - any other database error.

    None leaves a reachable run stuck: the runner binds its profile to the designation at start, the designation is immutable, a verify-only runner starts only after the switch, and the rest mean tampering.
  - **Cancel while waiting:** a cancelled start settles `finished` without the writer, as apply would find it: no intents, the source guard released with apply's own role (`settleRun` through `applyDatabaseUrl`, as `verifyInProcess` already connects).
  - **Logging:** one `manual_dispatch_waiting` and one `manual_dispatch_resumed` per workflow per runner process (`keyedFailureRun`). A recovered workflow logs its replayed wait once more.

- **2026-12-23T01:55+11:00, #1152, after the coordinator's pre-review pass:**
  - **Only writer waits are stored and shown.** `database_unavailable` is no longer written to `safe_code` or offered by the contract: a lost database can't be reported through that same database. A check that lost the database before a claim that reaches it waits without recording anything.
  - **The unconfirmed-writer banner now holds in every case.** `writer_identity_unreadable` also covers a refused token's 401 and an unreadable reply, so the banner names both causes. Both banners say a replaced token takes effect only when the runner restarts.

- **2026-12-23T00:07+11:00, #632 (fixed after task 8, before any external server is designated):** the parent read that settles an unknown `/4` attachment on a deleted record now covers `/3` Part attachments and `/3` and `/4` stage effects through one rule, `execution/effects/deleted-parent.service.ts` (design D6). This closes the open item Mitch raised to Medium on 2026-12-22. Decisions:
  - **A second outcome, `part_missing`.** A Part image and a parameter fill aren't attachments, and the reason is stored for good and shown in the Added view, so they don't reuse `attachment_parent_missing`. A datasheet fill is an attachment and does. This cost migration 0081, a contract literal and one sentence.
  - **A verification keeps to the Part its write was sent to.** A Part image on a Part this run created did nothing on `verify_effect` once the Part's own create had been inspected as missing, so it could not have settled.
  - **Rejected:** settling on the effect's own 404 alone. A missing attachment or parameter on a Part that still exists says someone removed it, not that nothing can be left.
  - **What the 404 can't rule out.** 1.5.0 looks up no Part when it stores an attachment or parameter (`AttachmentSerializer.save`, `ParameterSerializer.save`), so an upload that arrives after the Part's deletion leaves a row on no record. It confirms if its check reads it back, and otherwise stays unknown (corrected in review round 1; design "Risks and open decisions").
  - **Impact check, by `git grep` for `supportedStates(`, `.conflict`, `selectSupportedConflicts` and `source_history_unsettled`.** A settled effect leaves no unknown, so `snapshot`, reservation, recovery selection (`effect_conflict_recorded`), the cutover check and Review's offers need only `supportedStates` to accept the new reason. `confirmedTransfer` (`part-attachment-index.service.ts`) still refuses a later upload of the same file to the deleted Part with `part_transfer_history_unconfirmed`, as it already did for `/4`; a lot matched to another Part is unaffected.

## Open items

Final at archive, 2026-12-23. Every open defect or limit in merged code below has an issue, or says why it needs none. [BI-082](../../bi-082-release-held-stock-photos/README.md) owns the held stock photo, [BI-011](../../bi-011-remove-unused-legacy-code/proposal.md) PR-K the cutover and activation code, and [BI-043](../../bi-043-import-parity-with-cli/tasks.md) task 8 the `resend_link` count if a target ever switches from `/4`. No decision, blocker or prerequisite is left open.

- \#592: CLI evidence uploads send a dotted `model_type` that 1.5.0 refuses. It is outside this change and marked with `TODO(#592)`.
- \#607: the apply gate's witness and writer-claim files are written in place, so a crash can leave a partial file that blocks apply until repaired by hand. It is merged behaviour outside this change, marked with `TODO(#607)`.
- For task 5 (PR-D), from task 4 (all resolved in PR-D):
  - The `/3` executor sends a parameter create with `model_type` "part.part" (`effects-body.service.ts`). 1.5.0 recorded only "part" being accepted, and refuses a dotted attachment model type, so the `/4` fake refuses "part.part" as unmodelled. `/4` must send "part", or record that 1.5.0 accepts "part.part".
  - The fake's Part image `PATCH` and parameter create replies keep the `/3` subset of fields (`pk`, `name`, `image`; `pk`, `template`, `model_type`, `model_id`, `data`); the recordings return the full records. A `/4` decoder that reads more must extend the fake from `part_image_patch.json` and `parameter_create.json` first.
  - `review/runner/runner-config.ts` refuses an owned profile holding `owned-fake-effects/4` (`effectsCapable`), so the `/4` fixture writes a runner config no runner can load yet.
  - Under the 1.5.0 behaviour the fake's `/api/attachment/` handler answers Part attachments, so the `/3` Part-attachment faults (`part_attachment_wrong_content`, `_redirect`, `_oversized`, `_wrong_parent`, `_malformed`, `_drop`) don't apply; task 5 restores wrong-bytes and redirect coverage for `/4`.
  - All four are in task 5's scope and 5.3.1/5.3.6 since review round 1.
- The "run stays queued" scenario for a changed writer was qualified on the local stack on 2026-12-23, after the #1152 fix, together with a stopped server (see "Local qualification run"). Tests cover the wait with scripted checks: `review/runner/runner.service.integration.test.ts`, `runner.service.functional.test.ts` (including a seeded sequence) and `dispatch-wait.dbos.functional.test.ts`.
- \#1152 limits, deferred because fixing them is out of proportion to this change:
  - A run the old code stranded (its workflow in `ERROR`, its outbox row acknowledged), such as `71b816d9` on the local stack, stays queued. A cancel is recorded but doesn't settle it, and its source stays held. Dev data can be wiped; no deployed server has run `/4`.
  - The queue runs one dispatch at a time, so a waiting dispatch holds back the dispatches behind it. They all need the same writer. A cancelled one doesn't wait: the runner's loop settles it (review round 1).
  - \#1159 (Medium, filed by the coordinator; `TODO(#1159)` at the throw): a cancellation that lands after a `/4` recovery's claim makes apply fail with `recovery_authority_changed` (`effects-journal.service.ts`), which skips its guard release (`effects-apply.service.ts`), so the source stays held until inspected. A cancellation before the claim is now settled by the runner (review round 1). The fix sits in the effects code another change owns. A cancel sent while a check is queued can still land just after its claim; the round offers none once the check runs. Since the #1172 fix the runner also claims a barcode link's `resend_link` and `settle_without_link`, so a cancel just after either claim reaches it too: the link stays unknown and its source held.
  - \#1211 (Low, filed by the coordinator; `TODO(#1211)` at `STATES.running` in `RoundOutcome.tsx`): an inspection of an unfinished round is reported `running`, so the round says "Adding to InvenTree" and the strip "Adding now" though it only reads. It predates this change (review round 5).
  - \#1173 (Low, filed by the coordinator; `TODO(#1173)` at the cancel's early return in `run-commands.service.ts`): a waiting inspection of a completed run can't be cancelled, since the run reports `settled_complete` and a cancel returns early. It predates this change (review round 3).
  - A claim already under way when the runner's stop arrives may still commit and launch; the runner waits for that attempt before it exits (review round 2, finding 3, docs only).
  - Stopping the runner while a dispatch waits takes its whole 30 s drain. A claimed apply is then waited for without a limit, since its child must be reaped first (review round 1).
  - While the database is down, the round keeps any earlier writer reason, or shows none.
  - A wait timer that fires between DBOS's shutdown and the runner's exit runs one attempt against a closing pool. That attempt fails, and the workflow stays `PENDING` because DBOS has stopped.
  - If the database is lost while the claim commits, the attempt may wait after the claim landed. The next attempt then finds the dispatch claimed and settles it `interrupted` for inspection, though nothing was sent.
  - Out of scope, after the claim: if the database is lost while apply runs or settles, the dispatch can stay `running` with its workflow in `ERROR`. That is the existing behaviour for a claimed dispatch, and it is not changed here. Filed as #1154 (Medium) and marked `TODO(#1154)` in `runner.service.ts`.
- The shared local stack adopted the media proxy in task 8.1 (2026-12-22): `inventree-proxy` holds `127.0.0.1:4320` and attachment downloads were confirmed through it. Done; kept here because review round 1 asked for the record.
- A stock photo held by a lot found changed is sent only if a later check finds the lot as created; otherwise the line settles `settled_incomplete` (deferred limit, design "Risks and open decisions"). Task 8 was to decide whether an operator release is needed.
  - **Decided by Mitch on 2026-12-22:** "Agree with both, add the backlog item and raise #632". No release is built before external writes; it is captured as [`bi-082-release-held-stock-photos`](../../bi-082-release-held-stock-photos/README.md) (BI-082, Low), which owns this limit.
  - **Recommendation (2026-12-22T02:29+11:00, task 8):** don't build an "attach anyway" release before external writes. In the qualification, each photo was sent about a second after its link when nothing interrupted the run, so the hold arises only after an interruption. `dependencyReady` (`effects-state.service.ts`) holds the photo while the latest inspection of its stock line or link is `missing_or_changed` (the lot was used or changed) or `unavailable` (the reply was unreadable). An unavailable inspection holds it only until a later one matches; a used lot holds it for good. The stock item and its key are still right in that case, the run shows `settled_incomplete`, and the fix is one manual attach in InvenTree. Record it as a backlog item, to build if operators report it. Neither hold was exercised on the real server.
- \#1153 (merged code): an effect left unknown with its PK, whose own record is then deleted, never settles. It covers a create, since `inspectKnownEffect` records only that it is missing (found by reading the code during the #632 fix; not reproduced), and an attachment, datasheet or parameter fill whose Part or stock item still exists, since `settleDeletedParent` needs both gone (`deleted-part-effects.integration.test.ts` shows it staying unknown). Marked with a TODO in `effects-apply.service.ts` and `deleted-parent.service.ts`.
- \#1157 (merged code): an update of an existing Part (an image or a parameter value) interrupted after it was sent and before its result was kept, as by a crash, stays unknown with no PK, so no check is offered and its source stays blocked. It needs no deletion. Marked `TODO(#1157)` in `effects-state.service.ts`; `deleted-part-effects-sequence.integration.test.ts` exempts it by name.
- \#1160 (merged code): a new Part's parameter create re-reads its template but not its Part, so one sent after the Part was deleted, and before any read has said so, is stored on no Part and confirmed. Its manufacturer and supplier creates re-read only the company (design "Risks and open decisions", "A Part deleted before InvenTree has said so"). Reproduced for the parameter against the fake, with the round 2 rule disabled; the other two are read from the code. Marked with a TODO in `effects-preconditions.service.ts`.
- \#1149: the local stack's seed failed twice with `inventree_dev_seed_import_failed` on a freshly reset server and then succeeded (see "Unexpected challenges"). The tooling discards the importer's output, so the cause is unknown. Filed as #1149 (Low); a reproduction with the output kept is the next step. Marked `TODO(#1149)` in `tooling/inventree-dev/seed.cjs`.
- \#1245 (Low, `TODO(#1245)` in `stock-attribution.service.ts`): a barcode applied between the item read and the link, or after a lost link's read-back and before it lands, is overwritten (deferred limit; design "Risks and open decisions"). The same late landing can follow the scan an operator's `settle_without_link` runs before it records the settle, which the Added view tells the operator to check.
- The cutover's earlier-run check does not count a `/4` `resend_link` as a pending write. It stays unreachable: no cutover from `/4` exists or is planned in this change (D8). BI-043's task 8 carries it if it switches targets from `/4`.
- Owned by BI-011 PR-K: removing the cutover and activation machinery now that development data is wiped rather than migrated (overlaps BI-011's "effects cutover and activation" candidate). Estimate, on `main` after PR-E:
  - delete about 1,800 lines of source: `execution/cutover-policy.service.ts` (198), `cutover.service.ts` (228), `cutover-bind.service.ts` (110), `cutover.repository.ts` (162), `review/cutover.service.ts` (87), `operations/effects-activation.service.ts` (850) and its `-main.ts` (70), `operations/retained-apply*.ts` (69), `activation-lock.repository.ts` (27) and `dev/retained-grants.ts`;
  - delete about 4,100 lines of tests: `tests/execution/effects-cutover*.functional.test.ts` (2,344), `tests/support/effects-cutover.ts` (231), `operations/effects-activation*.functional.test.ts` (1,504) and `dev/retained-grants.integration.test.ts`;
  - edit about 15 readers: verify-only runner support (`runner-config.ts`, `runner-main.ts`, `runner.service.ts`), `authority.service.ts`, `verification-entry.service.ts`, `selection.service.ts`, the effects and attachment recovery services, `deployments.repository.ts`, `ownership.service.ts`, `execution/grants.ts`, `designate.service.ts`, `tooling/dev/wipe-batches.cjs`, the `apply-verify` and `apply-upgrade` Compose profiles and `tooling/deployment/release.md`;
  - one forward migration dropping `executor_retained_deployment` and the fence state, and replacing `0065`'s partial unique indexes with one deployment per target (checking `0069`'s references), plus `execution/cutover.md` and the architecture sections that cite it.
  - About a medium change: roughly 6,000 lines removed, mostly tests. A retained `/2` or `/3` target would then need wiping, which the decision allows.
- \#1246 (Low): cross-tool duplicates between `invimport:` and `bi1:` keys (deferred limit; design "Risks and open decisions").
- \#1248 (Medium, marked in `approval-target.ts`): the approve button reads "InvenTree" and can be pressed before the page knows which server it writes to.
- \#1244 (Medium): a create or upload left unknown with no record ID can only be inspected by hand, and the operator can't settle it afterwards, so its source stays blocked (design "Risks and open decisions", "An effect with no PK whose Part was deleted"). Marked `TODO(#1244)` in `supported-effect-result.ts`.
- \#1249 (Low, `TODO(#1249)` in `designate.service.ts`): a designation can report a refusal although its activation was published.
- \#1250 (Low, `TODO(#1250)` in `cutover.service.ts`): two kinds of `/2` run block the switch to `/3` for good. BI-011's PR-K removes the switch, and its task 11 names the issue.
- \#1251 (Low, `TODO(#1251)` in `supported-effect-result.ts`): a lost create other than stock doesn't name the record to look for in InvenTree.
- \#1252 (Low, `TODO(#1252)` in `RoundOutcome.tsx`): a refused gaps fill or Part image links to Capture instead of the Part record.
- \#1253 (Medium, marked in `DevTools.tsx`): Dev mode always says approvals write only to the test InvenTree.
- \#1254 (Low, `TODO(#1254)` in `InvenTreeSection.tsx` and `ConnectionDetails.tsx`): a configured server reads as not configured until the connection is read.
- \#1140 (merged code): the mock refuses Capture's location and supplier list searches, so both pickers show `catalogue_unavailable`; the earlier fake refused them too, and no 1.5.0 recording covers them. Fixed since: the mock serves both from recordings.
- \#1141 (merged code): Match on the mock lists only seeded stock, not stock the import created. Fixed since: Match's stock list holds created stock.

## Review rounds

### Round 1 (PR-B, reviewed head `015d5930`), 2026-12-11T05:36+11:00

Findings and fixes:

- **B1 (blocking): a reused gate left a designation that could never finish.** An existing gate holding another deployment's `activation.json` let the transaction commit and then refused the activation, so every rerun said `designation_exists`. Fix: a first designation checks the gate without writing (absent under an existing parent, or a private directory of ours holding at most an empty `witnesses/`, else `designation_gate_refused`) and refuses a claim path another target holds (`designation_gate_in_use`). The gate is created only after the commit. Migration 0069 adds a trigger, `claim_root_bound_to_another_target`, keeping a claim path to one target. It is a trigger with an advisory lock, not a unique index, so a database that already shares a path still migrates.
- **B2 (blocking): a partly written `activation.json` read as a finished designation.** Fix: `publishExclusive` in `ownership.service.ts` syncs a temporary file, hard-links it into place (failing if the path exists), removes the temporary name and syncs the directory, so the activation is whole or absent. Witnesses and the writer claim still use `durableExclusive` (see the impact check).
- **M1: some checks ran after the gate existed.** A missing context, an origin another target uses and hosts `isDesignatedOrigin` accepted but the 0069 trigger refused (`https://[::1]`, `a_b.example`) ended as `designation_failed` with the gate left behind. Fix: those checks now run before any write, with codes `designation_target_refused` and `designation_origin_in_use`. A concurrent claim that slips past them maps the trigger errors to the same codes. `isDesignatedOrigin` now uses the trigger's host pattern.
- **M2: capabilities were still compared directly.** `approve-preparation.ts` uses `stageEffectsAdmitted`. `review/effects-plan.service.ts` takes stage and record content from the gate table and the plan version from `effectsVersionFor(capability)`.
- **M3: the README designation steps were incomplete.** They now say the runner's user must own the gate and activation, the runner must name the exact recorded claim path, and how to run under Compose (no designation service yet).
- **M4: the identity reads didn't refuse a token echo.** Designation and the runner identity check now read with `refuseEcho`. An echo is `designation_token_echoed` for designation and `writer_identity_unreadable` for the runner.
- **M5: the ready line named owned fakes.** The runner now prints `Bench Intake manual runner ready (<profile kind>).`. Readers match on "manual runner ready".
- **M6: test gaps.** Refusal tests now assert the gate directory is absent. The read-only-gate crash stand-in is skipped as root. The scripted server returns 401 to an unknown token on every path, `GET /api/` included.

Pre-review impact check:

- **Readers of changed state.**
  - `executor_target_claim` (search `executor_target_claim` in `intake-server/src` and `migrations`). Readers: `boundClaimRoot` (writer check, effects switch, designation rerun). Writers: `requireWriterClaimLocation` (first owned writer), `cutover-bind.service.ts` (trusted bind for retained deployments) and designation. The new trigger applies to all three writers: a writer or trusted bind whose gate path another target already claims is now refused rather than sharing it. No existing test binds one path for two targets.
  - `activation.json`. Readers: `ExternalGate.activation`/`check` and the designation rerun's existence check. The publish leaves only a dot-named temporary file in the gate root after a crash. The gate reads only `activation.json`, `witnesses/` and `writer/`, so the leftover is ignored. The rerun test covers it.
- **Sibling call sites.**
  - `durableExclusive(` matches `ownership.service.ts` witness (184) and writer owner (202). They keep exclusive in-place writes: a partial witness or owner file fails closed (the gate refuses to parse it), and changing them is outside PR-B. This is reported to the coordinator for a known-issue decision.
  - `refuseEcho: true` matches `read-target.ts` (2) plus the two new identity transports.
  - `isDesignatedOrigin` matches `designate.service.ts`, `runner-config.ts` and `transport.ts`'s `designatedTargetWritable`. All three now admit only what the trigger admits.
  - Direct capability comparisons (search `=== STAGE_EFFECTS_CAPABILITY`, `capability === '`, `!== STAGE_EFFECTS_CAPABILITY`). Matches:
    - `approve-preparation.ts` ×2 and `review/effects-plan.service.ts`: fixed.
    - `cutover-policy.service.ts:53`: kept; it is a cutover identity check, not a kind gate.
    - `effects-plan.ts` `effectsCapable`: kept; it tests for a plan version.
    - `apply.service.ts:83`: kept; it checks the media capability.
  - "manual runner ready" readers: `tests/support/manual-process.ts` and `tooling/dev.cjs` still match.
- **Moved steps.**
  - The gate is now created after the commit instead of before. A crash between them leaves the designation with no gate directory. The rerun computes the claim location from the parent's real path, so it still matches and creates the gate.
  - The context, origin and gate checks moved before the transaction. The transaction rechecks the target under `FOR UPDATE`, and the DB triggers recheck origin and claim.
  - Token-echo refusal runs inside each identity read, before its body is parsed.

### Round 2 (PR-B, reviewed head `e21bb431`), 2026-12-11T05:46+11:00

All round 1 findings were confirmed fixed. Findings and fixes:

- **R2-B1 (blocking): the README's Compose step pointed designation at `/var/lib/intake/apply`.** That is the owned Apply service's gate, which designation refuses, or which a later Apply would collide with. Fix: the README names a volume of its own (`designated-gates` at `/var/lib/intake/designated/<target id>`) that the target's runner must mount at the same path, and says never to use the Apply gate.
- **N1: the claim trigger fired on the owned writer's every gate check.** `requireWriterClaimLocation` re-inserts with `ON CONFLICT (target_id) DO NOTHING`, and a `BEFORE INSERT` trigger runs before the conflict is resolved, so two targets that already shared a path would fail every write. Fix: the trigger returns early when the target already has a row. Regression test: "targets that already shared a claim location before 0069 keep re-binding their own rows" (RED before the fix, GREEN after).
- **N2: the scripted 401 was credited to recordings that lacked it.** Fix: `inventree-1.5.0/sequence_invalid_token.json` records `401 {"detail":"Invalid token."}` from the local 1.5.0 stack on `GET /api/`, `/api/user/me/` and `/api/user/me/roles/`. The recordings test pins it, and the scripted server's comment cites it.
- **Known issue:** the in-place `durableExclusive` writes for witnesses and the writer claim are filed as #607 (Low), with `TODO(#607)` at `durableExclusive`.

Pre-review impact check:

- **Readers of changed state.** The trigger change only skips its check for a target that already has a row, which `ON CONFLICT` then leaves untouched. A first insert for a new target still takes the lock and the check. The three writers (`requireWriterClaimLocation`, `cutover-bind.service.ts`, designation) were rerun in the designation, effects-cutover and dev-retained-grants PG files.
- **Sibling call sites.** Search `/var/lib/intake/apply` in `tooling/deployment` and `intake-server/src`: the Apply service compose file, the Apply and `apply-upgrade` README steps (unchanged, correct for owned Apply), and the designation step (fixed). No code names the designated path.
- **Moved steps.** None.

### Round 1 (PR-C, reviewed head `96ace70d`), 2026-12-11T06:37+11:00

Rebased onto `origin/main` first (#611 moved the recordings loader to `tests/support/inventree-recordings.ts`; no conflicts). The replay test now loads recordings through it.

Findings and fixes:

- **B1 (blocking): the 501 rule did not match the code.** Only routes the 1.5.0 module owned answered 501; anything else fell through to the owned fake (an unlisted GET got 404, an unlisted write 500) and a Part create dropped `tags` without `?tags=true`, unlike `sequence_part_tag_writes.json`. Fix: `inventree-1.5.0-fake.ts` lists `RECORDED_ROUTES` and `OWNED_FAKE_ROUTES` (the `/3` scope's other routes, each with a one-line note of what is unrecorded or differs) and answers 501 `route` for anything else, before authentication; a request on a recorded route that no handler takes gets 501 `recorded_route_request`. `effects-fake.ts` stores and echoes a Part create's tags under 1.5.0 regardless of the query; `/1`–`/3` unchanged. Tests: an unlisted GET, an unlisted POST, a recorded-but-unmodelled stock `PATCH`, an unlisted route with an unknown token, and the Part tag sequence. `TESTING.md`, the decision above and the test title now state the three groups.
- **B2 (blocking): task 5 missed the limits task 4 found.** `tasks.md` task 5 scope gains "Limits found by task 4" (the parameter model type with both sent-body sites and `/3`'s bytes kept, reply subsets, runner configuration, the `/3` Part-attachment faults not applying under `/4`); 5.3.1 names the parameter model type and the new 5.3.6 the rest.
- **B3: 3.6 not ticked.** Ticked; PR-B merged as #608.
- **M1: `stock_two_rows` listed a row it did not store.** It now stores both items and lists both; the test checks the listed pks are the stored ones.
- **M2: the 401 generalisation was uncited.** The comment cites DRF `APIView.initial` (authentication before permissions and the handler), `handle_exception` (401 needs the first authenticator's header, else 403), InvenTree 1.5.0's `settings.py` (`ApiTokenAuthentication` first) and `users/authentication.py` (a `TokenAuthentication` subclass that adds revoked and expired refusals only). The fake now sends `WWW-Authenticate: Token`, and a test checks it. The 401 covers only modelled routes, since unlisted ones get 501 first.
- **M3: task 7 scope.** It now says the fake's `attachmentFile` (and Part image) download is replaced by a replay of the recorded proxy download, and that the reader token gets files only if the recording shows it.
- **M4: untested faults.** A test covers `drop_response` (the create is stored, the reply lost), `attachment_drop` (the upload is stored) and `read_unavailable` (503) under `/4`.
- **M5: unrecorded values.** `upload_date` is marked as unrecorded beyond its format. The exactly-10-MiB acceptance is dropped from the test; `MAX_UPLOAD_BYTES` notes that it is design D6's "over 10 MiB" assumption. The test now also replays `part_attachment_upload_provenance.json` (#611) for a Part upload.

Pre-review impact check:

- **Readers of changed behaviour.** `inventreeFakeRequest` has one caller, `inventory-fake.ts`, gated by `inventree`; `/1`–`/3` (`owned-fake`) never reach the route lists. The Part tags change is gated by `behaviour === 'inventree-1.5.0'`. `stock_two_rows` has no other reader (search `stock_two_rows` in `src` and `tests`: the fake and its test only). `drop_response`, `attachment_drop` and `read_unavailable` keep their owned-fake handlers; only their 1.5.0 paths gained tests.
- **Sibling routes.** Searched `request.method`, `'/api` and `/^\/api|/^\/media` in `effects-fake.ts`, `inventory-fake.ts`, `part-attachment-fake.ts` and `attachment-fake.ts`. Every route the `/3` fakes answer is in `OWNED_FAKE_ROUTES` (Match lists and the probe; Part, category, template, category-template, company, location, parameter, manufacturer and supplier detail reads; Part images; the five create families plus location and company; Part and parameter `PATCH`) or is a recorded route, except `attachment-fake.ts`'s `/api/stock/attachment/<pk>/` and artifact reads, which 1.5.0 lacks (`legacy_stock_attachment_route.json`) and now get 501, and `part-attachment-fake.ts`'s attachment read with a query, which gets 501 `recorded_route_request`.
- **Moved steps.** The route check now runs before token checks, so an unlisted route with an unknown token gets 501, not 401.
- **Set and cleared state.** No new stored state; `fake_stock` rows from `stock_two_rows` are ordinary items.

Checks after the fixes: the replay test failed 4 of 16 on the pre-fix fake (route 501, 401 header, two stored rows, Part tags) and passes 16 of 16 after. The replay test with the 10 PG files run before passed 184/184, `src/review/manual-runner.functional.test.ts` passed 4/4, and the fast suite passed 1353/1353. Typecheck, `lint:readability`, `format:check`, `test:known-issues` (19/19), remark and `openspec validate --strict` are clean.

### Round 2 (PR-C, reviewed head `4977e09d`), 2026-12-11T06:49+11:00

No blocking findings. Two minor points, both fixed:

- **N1: the fake had its own recordings loader.** `inventree-1.5.0-fake.ts` read fixtures by file name. `recorded` now goes through `caseNamed` and `sequenceNamed` in `tests/support/inventree-recordings.ts`, which look up by each fixture's `name` field. Every fixture the fake reads has a `name` equal to its file name, so the replies are unchanged.
- **N2: 5.3.6 sat between 5.3.1 and 5.3.2 in `tasks.md`.** Moved to the end of 5.3.

Impact check: `recorded` is the fake's only fixture reader; the shared loader is the one the replay and recordings tests already use. Checks: the replay test with `stage-effects` and `record-effects` 49/49, the recordings test 15/15; typecheck, `lint:readability` and `format:check` clean.

### Round 1 (PR-D, reviewed head `15178766`), 2026-12-11T09:15+11:00

Blocking findings and fixes:

- **E-B1: a label found by a resend's item read settled a sent link as unwritten.** A late commit of the first link then replaced the label while the journal said nothing was written. Fix: `stock-attribution.service.ts` records `attribution_conflict` from the item read only when this run has sent no link for the step; with a link sent, a foreign barcode stops the step with the link unknown, offering `verify_effect`. `effects-state.service.ts` settles a link conflict only when it came from the read-back or no link was sent. Regression: "a label found by the resend read leaves the sent link unknown, and its late commit confirms it".
- **E-B2: `resend_link` could be selected without limit, and a lost read-back after a resend offered another resend.** Fix: one predicate in `effects/link-resend.ts`, used by Review's offer, recovery selection and the journal's authorisation. A link may be resent only when unknown, `missing_or_changed`, without a conflict, never resent before (no earlier link intent carries a `resend_link` recovery), with nothing else unknown; it is offered only while its latest receipt is newer than every resend request. `SupportedState.linkResend` carries the facts. Regression: "a link is resent once; a resend whose read-back was lost offers verification".
- **E-B3: sequence test gaps.** Added the `response_received` checkpoint after a supported send and before its result is retained; idle events between attempts; the invariants "while the run's key names the line's item, its link is unknown or confirmed" and "a link is sent once and resent at most once"; a check that a run needing recovery offers something unless each unknown has no single attributed record; and a final commit of every deferred link. The generator was reweighted (fewer crashes and cancels, a deferred link and a label often land while idle, unsettled steps chosen more often), since 150 seeds at the old weights never selected a resend. `FOURTH_SEQUENCE_FIRST_SEED` lets a search run as several processes. Regression: "a link that committed but crashed before its result is closed as lost and confirmed by verification".
- **P-B1: a company logo over 10 MiB still planned.** `uploadsOverServerLimit` includes new suppliers' logos; spec, D6 and a preparation test ("a /4 new supplier with a 12 MiB logo is blocked naming it").
- **P-B2: verification's transport spread the writable transport.** `readOnlyTransport` now keeps an allow-list of reads and refuses every other method; a unit test checks every `send*` key refuses without a request. ARCHITECTURE updated.
- **P-B3: nested ternary in `EffectOutcome.tsx`.** Replaced by `createdRecord`, `inspectionTarget` and `conflictReason`.

Minor findings, all fixed:

- **E-M1:** the spec now says the own key with no link sent settles as `attribution_conflict`, with a scenario, plus scenarios for a label after a lost link and the one-resend rule.
- **E-M2:** ARCHITECTURE no longer claims each line is attributed before the next starts.
- **E-M3:** a `/4` link or stock attachment whose line or link is not confirmed (`dependencyUnconfirmed`, derived) offers no resume; selection refuses it and the cutover check doesn't count it as a pending write. This covers the conflict cases named and a dependency that is merely unrun, which the sequence trace showed offering resumes that sent nothing. Test: "a key-taken line offers nothing for its link and stock photo".
- **E-M4 and P-M1:** the shared predicate above.
- **P-M2:** the final return keeps `...unreadable`.
- **P-M3:** a preparation test reads `stock_item` for a lost stock photo and `key_owner` for a taken key through `GET /runs/<id>`; `lineItem`'s check is named.
- **P-M4:** `/1`–`/3` manifest digests and one `/3` plan digest are pinned as literals, taken from `447ec315` (before `/4`), where they equal HEAD's.
- **P-M5:** `PoolClient`, `ManualRunDto` and `requireResumableAction` replace the indirect types and the non-null assertion.
- **P-M6:** the conflict sentence tells an item carrying another barcode from a key on another item; the oversize label lookup no longer filters by batch; a test checks a 12 MiB photo still plans under `/3`; ARCHITECTURE's send gate names `/3` or a `/4` capability.

Pre-review impact check:

- **Readers of the link state, offer and guard.** Searched `supportedStates(` (21 call sites) and `.conflict` in `src`. The link conflict rule changes only `link_stock_barcode` states; `effects-apply.service.ts`, `stock-attribution.service.ts`, `effects-recovery.service.ts`, `supported-effect-result.ts` and `execution/cutover.service.ts` read `conflict` and see the same settled conflicts as before, since an item-read conflict after a sent link is no longer recorded. `linkResend` is read only through `link-resend.ts` (offer, selection, journal). `dependencyUnconfirmed` is read by the offer, selection and cutover; `/1`–`/3` states always have it false.
- **Sibling sends.** Searched `send[A-Z]` methods in `transport.ts`: `sendStock`, `sendPartAttachment`, `sendStockLink`, `sendStockAttachment`, `sendCompanyWithImage`, `sendPartImage`, `sendDatasheet`, `sendParameterFill`, `sendSupported`, `sendAttachment`. All refuse in `readOnlyTransport` because it allow-lists reads. The scope check's uploads are stock attachments, Part attachments, Part images, datasheets and now logos; `sendCompanyWithImage` was the one upload missing.
- **The new checkpoint.** `response_received` runs after `send()` returns or throws and before `retain` commits the result; nothing else moved. Only tests pass a checkpoint hook.
- **Set and cleared state.** No new stored state; `linkResend` and `dependencyUnconfirmed` are derived on every read.

Seed searches: with the E-B1 fix reverted, the reshaped generator fails at seeds 2, 56 and 104 of 150 ("a link that keyed the line item is never unwritten"). With only the once-only rule reverted, 90 seeds pass: the generator rarely defers two links in one run, so the two E-B2 regressions carry that case (both fail with it reverted). With every fix in place, 150 seeds (1–150, three processes of 50) pass.

Checks after the fixes: the E-B1 and E-B2 regressions failed with their fixes disabled, and the logo test without the logo rule. The ten PG files run before passed 182/182 (the logo test after a fix to its edit revision), the fast suite 1365/1365 and the frontend 2878/2878. Typecheck, `lint:readability`, `format:check`, `test:known-issues` (19/19), remark and `openspec validate --strict` are clean.

### Round 2 (PR-D, reviewed head `9513fb67`), 2026-12-11T10:27+11:00

The class repeated: round 1 found a link resent without limit, and round 2 found links left with only a verification that could never succeed (R2-B1) or a resend that always stopped (R2-B2). Both are link-recovery liveness bugs, so the design changed instead of another patch.

The rule: every unsettled `/4` link always offers a recovery that makes progress (it sends something new or reaches a settled state), and every settle is safe or carries a recorded residual risk while an earlier link of the run may still land. Design D4's new "Link recovery" paragraph, its offer table, the state table, the spec delta ("Every unsettled link can make progress") and ARCHITECTURE say this.

Decision: one function, `effects/link-recovery.ts`'s `linkRecovery`, decides the one recovery an unknown link offers from `linkFacts` (`effects/link-facts.service.ts`), derived in journal order from a new insert-ordered `executor_supported_intent.sequence` (0073). Review's offer, recovery selection, the journal's resend check and apply's settle all call it on a fresh read. A new operator recovery, `settle_without_link`, sends nothing and records `link_not_attributed` against the read-back that found no owner: the stock stays confirmed with its PK, its attachments are settled as not sent, and the run settles incomplete. Its late landing is recorded in Risks with its consequence, and the sequence invariant allows a key on the item only after that settle.

Blocking findings and fixes:

- **R2-B1: a lost resend left the link on `verify_effect` forever, also when the resend was proven not sent.** `resent` counts only resend link intents whose certainty is not `none`, so a `proven_not_sent` resend leaves the resend unused. Once the resend is spent and a newer read-back finds no owner, `settle_without_link` is offered. Regressions: "a resent link lost again offers settle_without_link, which keeps the stock unlinked" and "a resend proven not sent leaves the one resend unused".
- **R2-B2: a label after a lost link made the resend stop forever.** An item read after the latest sent link that shows another barcode (`labelSeen`) withdraws the resend; a newer read-back that finds no owner offers `settle_without_link`. Regression: "a label that stopped the resend offers settle_without_link after a read-back, not another resend".

Also fixed:

- A stock line confirmed but inspected as missing, changed or unreadable offered a link resume that sent nothing, and the cutover counted it as pending. `dependencyUnconfirmed` now covers it, and apply's link and stock attachment gates share the same rule (`dependencyReady`). Before this, the attachment gate would still upload behind a stock line inspected as missing. Regression: "a link behind a stock line whose inspection was unreadable offers no resume".
- `latestLink`, `latestScans` and the link facts order by `sequence`, not `createdAt`.
- The run's own key on its item with no link sent records `attribution_key_unlinked`, with its own sentence in the Added view; `link_not_attributed` tells the operator the item was not linked and to check its barcode.

Sequence test: a drain phase clears faults, lands or drops every held-back link, and applies offered recoveries (never a verification of a confirmed step) until the run settles, asserting it does or that only unknowns InvenTree alone can settle remain. The drain stops some chosen resends after their intent commits, which must leave the resend offered. New events: a lost link that never arrives (`fake.dropDeferredLinks()`) and a supervisor stop that proves a committed intent unsent. A new invariant: a link is settled unlinked only once its resend went out or another label was put on the item. `FOURTH_SEQUENCE_PROFILE=lost_links` holds back every link send; `FOURTH_SEQUENCE_TRACE=1` prints what each seed reached.

The first RED runs passed with the fixes reverted, because the drain landed every held-back link, so a link that never lands could not occur. Dropping half the held-back links fixed that for R2-B1 and R2-B2. A reverted `proven_not_sent` rule now settles early instead of sticking on verification, so it needed the settle invariant and the drain's stopped resends.

Pre-review impact check:

- **Readers of the link state.** Searched `supportedStates(` (21 call sites), `.conflict`, `resend_link`, `linkResend`, `link-resend` and `dependencyUnconfirmed` in `src`, `frontend/src` and the docs. `linkResend` and `link-resend` have no matches left. The link conflict rule now also settles on `link_not_attributed`; `execution/authority.service.ts`'s snapshot then sees no unknown and settles the run incomplete; `stock-attachment-apply.service.ts` sees the link unconfirmed and sends nothing; `effects-output.service.ts`, `effects-body.service.ts`, `effects-index.service.ts`, `effects-sent-body.service.ts`, `stage-effects-apply.service.ts` and the part attachment readers read only non-link kinds.
- **Offers and selection.** `supported-effect-result.ts` returns `linkRecovery`'s answer before the generic verify; `effects-recovery.service.ts` refuses `resend_link` or `settle_without_link` unless `linkRecovery` offers it (`link_not_resendable`, `link_not_settleable`); `commands.ts` accepts `settle_without_link` as an `effect_keys` action and `RoundOutcome.tsx` sends it as one. The contract and generated API add the action and both conflict reasons.
- **Journal guard.** `effects-journal.service.ts` admits a resend create only while `linkRecovery` offers `resend_link`; the settle sends nothing, so it needs no journal admission.
- **Cutover.** `execution/cutover.service.ts` counts a pending write as `none`, no conflict and not `dependencyUnconfirmed`; a settled link has a conflict, and the attachments behind it are `dependencyUnconfirmed`, so neither counts.
- **Result UI.** `EffectOutcome.tsx` has entries for both conflicts and the action, with three tests.
- **Set and cleared state.** `sequence` is set by the database on insert and never changes; intents are immutable. Earlier rows are numbered in table order, which nothing reads since no `/4` run predates 0073. `linkFacts` and `dependencyUnconfirmed` are derived on every read. The `link_not_attributed` conflict is written once by apply under the run's claim, after `linkRecovery` is checked again on that apply's fresh read.
- **Gaps in the settle turn.** Between the selection's check and apply's, a late link may land or a label may be added; apply checks again from the journal but cannot see InvenTree without a read, so a landing after the last read-back is the recorded residual risk.

Seed searches (`FOURTH_SEQUENCE_SEEDS`, three or five processes): 150 seeds pass in each profile, `mixed` and `lost_links`. In `lost_links`, with the fixes reverted: the once-only settle rule (R2-B1) fails at seeds 32 and 64 of 90, the label rule (R2-B2) at seeds 1, 50 and 74 of 90, and counting a `proven_not_sent` resend alone at seed 69, through the settle invariant. Each failure is the drain's "recoveries settle the run" or the settle invariant. The three hand regressions and the dependency regression each fail with their fix reverted.

Checks after the fixes: the twelve PG files (the ten from round 1 plus `foundation` and `executor`, for the migration and intents) passed 205/205, the fast suite 1365/1365 and the frontend 2881/2881. Typecheck, `lint:readability`, `format:check`, `contracts:check`, `test:known-issues` (19/19), remark and `openspec validate --strict` are clean.

### Settle read-back (PR-D, before round 3, on `b5551179`), 2026-12-11T10:43+11:00

Decision (coordinator, from round 2's handback): `settle_without_link` runs one fresh read-back scan before it records anything, then works `linkRecovery` out again from the journal, following "Check the whole plan before a write". The decision table is in design D4 ("Link recovery"). A scan naming the line's item confirms the link. One naming another item records `attribution_conflict`. A scan finding no owner, with the settle still offered, records `link_not_attributed` against that scan. An unreadable or lost scan settles nothing, and the link offers `verify_effect`. The residual window narrows to a link landing after that scan; Risks, the spec delta and ARCHITECTURE say so.

Regressions:

- "a link that landed before the settle's scan is confirmed instead of settled";
- "an unreadable scan at settle leaves the link unknown with its offers";
- "a key on another item at settle records attribution_conflict".

All three fail when the settle uses the earlier receipt without scanning. The sequence generator lands a held-back link between a settle's scan result and its record (40% of settle attempts, at `result_committed`).

Impact check:

- `readBack` now returns its scan's intent ID; its other callers (verify recovery and the link step) ignore it.
- The settle's scan is a `verify` intent under the settle recovery. The journal's create guard does not apply to it, and `supportedVerificationOnly` still counts only `verify_effect`, so a read-only runner never runs a settle.
- The receipt check compares the fresh receipt's intent with this scan's, so a lost scan can't settle on an older receipt.

Seeds: 150 pass in each of the `mixed` and `lost_links` profiles. Checks: the twelve PG files 208/208, the fast suite 1365/1365 and the frontend 2881/2881. Typecheck, `lint:readability`, `format:check`, `contracts:check`, `test:known-issues` (19/19), remark and `openspec validate --strict` are clean.

Migration numbers: BI-043's #624 merged `0071_stock_details.sql` first, so this branch was rebased onto it and its migrations were renumbered in a final commit: `0071_fourth_effects_attribution.sql` became `0072_fourth_effects_attribution.sql`, and `0072_fourth_link_recovery.sql` became `0073_fourth_link_recovery.sql`. References in this change, ARCHITECTURE and `schema.ts` use the new numbers; commit messages before the rename keep the old ones. Nothing on `origin/main` uses 0072 or 0073.

### Round 3 (PR-D, reviewed head `719d1d4e`), 2026-12-11T11:38+11:00

The class repeated a third time, as an offer/apply mismatch: one rule kept in two places.

**R3-B1:** a stock line verified as `missing_or_changed` or `unavailable` left `resend_link` offered, while apply's resend path stopped at its dependency gate before sending or recording anything, so the same offer came back forever. The same loop followed a resend whose item read proved nothing (a deleted item): apply returned without a fact `linkRecovery` reads.

Decision (design D4, "Link recovery"):

- `linkRecovery` takes the stock line's readiness through `dependencyReady`, the predicate apply's link gate and Review's resume offer already share. Review offers a resend only when apply would send it.
- When the stock line is not ready (confirmed with one PK and not inspected as missing, changed or unreadable), the link settles after a no-owner read-back. I kept the inspection in the gate rather than gating only on a confirmed PK: a changed line stops further sends, and the settle's own scan still confirms a link that landed. Gating on the PK alone would leave a never-sent link behind a deleted item offering a resume that reads 404 forever.
- An item read with a retained reply that shows another barcode or proves nothing stops the resend (`resendBlocked`, which replaces `labelSeen`). A newer no-owner read-back then offers the settle.
- The `otherUnknown` branch is unreachable: the journal refuses every create while an unknown exists, except the link's own resend. It now settles instead of verifying, and the sequence test asserts at most one unknown per run.

Regressions:

- "a stock line inspected as missing_or_changed withdraws the resend and offers the settle";
- the same for `unavailable`;
- "a resend whose item is gone is stopped by its read, and the link then settles";
- "a stock line that reads as it was created again offers the resend".

The first three fail on `719d1d4e`'s executor code.

Sequence test:

- A direct progress invariant: every offered recovery that runs without an injected stop, crash or cancel must add an intent, a receipt or a conflict, in both the random phase and the drain.
- New events: someone takes stock from or deletes an item (`fake.takeFromItem`, `fake.deleteItem`), in the random phase, idle and the drain. In the drain, an operator verifies a confirmed step, as an extra round.
- The confirmed-link invariant skips an item someone deleted. The settle invariant also accepts a changed or deleted item, or an item read that proved nothing.
- The fake answers its 501 "unmodelled" for a deleted item, since no 404 was recorded; the app reads that as `unavailable`.
- With `719d1d4e`'s executor files restored, the progress invariant fails in `mixed` at seed 75 of 90 and in `lost_links` at seeds 15, 50 and 74 of 90.

New finding outside the link rule: an unknown stock attachment with one attributed PK whose item was deleted offers only `verify_effect`, which can never succeed. The drain accepts it only after a deletion. It is recorded in Risks and the open items and reported to the coordinator; Part attachments follow the same rule in merged code.

Also: design's barcode-window risk no longer says the window is one request long or that the run never records the link as unwritten.

Impact check:

- Readers of `linkRecovery`: Review's offer (`supported-effect-result.ts`), recovery selection (`effects-recovery.service.ts`), the journal's resend guard (`effects-journal.service.ts`), and apply's resend and settle (`stock-attribution.service.ts`). All now see the stock line's readiness, because `states` carries it.
- `dependencyReady` callers: `withUnconfirmedDependencies`, the link gate, the stock attachment gate and `linkRecovery`. All four apply the same rule.
- Readers of the renamed fact: searched `labelSeen` (none left) and `resendBlocked` (link-facts, link-recovery, one test).
- The cutover's pending count reads `dependencyUnconfirmed`, which is unchanged.
- The UI's settle text still holds: a settle after a changed stock line also leaves the item without its barcode.

Checks: PG 212/212 across the twelve files; fast suite 1380/1380; frontend 3044/3044; typecheck, lint:readability, format:check, contracts:check, check:generated, build, known-issues 19/19, remark and openspec validate --strict clean; 150/150 seeds in mixed and lost_links.

### Round 3 follow-up: attachments on deleted records, 2026-12-11T12:06+11:00

The coordinator ruled the stuck attachment found in round 3 a blocking liveness defect in new code, and asked for it to be fixed in this PR for `/4`.

The decision (design D6, "A deleted record settles its upload"):

- When a verification of a `/4` stock or Part attachment left unknown doesn't find it, apply reads the record it belongs to (`settleMissingParent`), journalled as a verification.
- A 404 records `attachment_parent_missing` (migration 0073, contracts, Added view sentence). `supportedStates` counts it as settled, so the run settles. Apply never sends the attachment again, and Review offers nothing for it.
- Any other answer leaves the attachment unknown, with `verify_effect` still offered.
- `/1`–`/3` are unchanged: the check is gated on `/4`, and no `/3` Part attachment can record a conflict.
- The drain's allowance for a stuck run after a deletion is removed, and the design's Risks entry and the open item are dropped.

The fake now answers 404 with DRF's "No <model> matches the given query." for a missing stock item, Part or attachment, instead of 501. This is unrecorded. It is cited from DRF's `get_object` and InvenTree 1.5.0's `exception_handler`. The deletion of a record's attachments with it is cited from 1.5.0's `InvenTreeAttachmentMixin.delete`. `fake.deletePart` is new.

Regressions:

- "an unknown stock attachment whose item was deleted settles as never attached";
- "an unknown stock attachment whose item can’t be read stays unknown and verifiable";
- "an unknown /4 Part attachment whose Part was deleted settles as never attached".

With the parent check disabled, all three fail, and the drain fails at `mixed` seed 13 and `lost_links` seed 28.

Impact check:

- Readers of the conflict: `supportedStates` (settled rule), recovery selection (refuses with `effect_conflict_recorded`), Review's projection (conflict, no action), the Added view, and both attachment applies, which now skip an effect with a conflict. Searched `current.conflict` and `state.conflict`; the stage effects and link applies already skip one.
- Siblings: searched `verifyPartAttachment(` (Part and stock attachment applies, both covered) and verify paths in `stage-effects-apply.service.ts`. `/4` datasheet fills, Part images and parameter fills run the merged `/3` stage-effects code and share the defect. Reported to the coordinator with the `/3` Part attachment site, not fixed here.
- An unknown attachment's normal apply now reads its record once after a failed verification. The existing wrong-bytes and redirect tests still pass, and no test pins that request sequence.

Checks: PG 216/216 across the twelve files (the 1.5.0 fake file reran after its missing-read case moved to the new 404 test); fast suite 1380/1380; frontend 3045/3045; typecheck, lint:readability, format:check, contracts:check, check:generated, build, known-issues 19/19, remark and openspec validate --strict clean; 150/150 seeds in mixed and lost_links.

### Round 4 (PR-D, reviewed head `3d2354e0`), 2026-12-11T12:37+11:00

Both areas were clean against the bar. The fixes below are should-fix items.

1. **The resend gate was too strict.** A stock check that found the quantity changed (someone using the lot) or answered `unavailable` withdrew the unused resend, so the link settled unattributed while the item still existed.
   - `linkRecovery` now gates the resend on `dependencyAttributed` (confirmed with one PK) alone. Apply's resend path passes only what `linkRecovery` offers, so Review, recovery selection, the journal guard and apply keep one predicate. The resend's own item read already stops it when the item is gone or the read proves nothing.
   - Decision (D4): a link's first send or resume, and a stock attachment's, keep the stricter `dependencyReady`. Nothing of those is in flight, so waiting costs only a fresh verification, and an item the operator found deleted stops offering a resume that would read 404 every time.
   - Review still offers the stock line's own `verify_effect` beside the resend.
   - Regressions: "a stock line inspected as missing_or_changed keeps the resend, which still links", and the same for `unavailable`. They replace round 3's "withdraws the resend" tests; the "reads as it was created again" test is dropped as redundant. Both new tests fail on `3d2354e0`'s link recovery, state and apply files.
   - The sequence test's settle invariant no longer accepts a changed or deleted item as a reason to settle unlinked: only another label, or an item read that proved nothing (which covers a deleted item). In 90 seeds per profile, the seed search did not reach a settle after a quantity change on `3d2354e0`'s code. The hand regressions cover it.
2. **A 404 for an unknown route counted as a deleted record.** `settleMissingParent` now settles only on a 404 whose JSON `detail` isn't the recorded unknown-route detail ("API endpoint not found", `legacy_stock_attachment_route.json`).
   - A new fake fault, `endpoint_not_found`, answers that body.
   - The regression "a 404 for a route InvenTree doesn’t know leaves the attachment unknown" fails when the check is bypassed.
   - Task 7 now records the deleted-record 404, after which `recordGone` is tightened to the recorded shape.
3. D4's table gains the lost item read: `resend_link` stays offered, and each try sends a new item read.
4. Task 8 now revisits #632's priority before any external designated write.
5. The Added view now says "Not attached: stock item #N was deleted in InvenTree, with any copy of this file."

Impact check:

- `dependencyReady(` callers: `withUnconfirmedDependencies`, the stock attachment gate and the link's first-send gate keep it. `linkRecovery` moved to `dependencyAttributed`.
- `linkRecovery(` callers (searched): Review's offer, recovery selection, the journal's resend guard, and apply's resend gate and settle. They now all share the attributed rule. Apply's first-send gate skips a resend, which `linkRecovery` has already passed.
- `settleMissingParent` has two callers, the stock and Part attachment verifies. Both get the route check.
- Round 3's spec scenario "Stock line found changed", the ARCHITECTURE offer sentence and the state table's dependency row are updated to the new gate.

Checks: PG 216/216 across the twelve files; fast suite 1380/1380; frontend 3045/3045; typecheck, lint:readability, format:check, contracts:check, check:generated, build, known-issues 19/19, remark and openspec validate --strict clean; 150/150 seeds in mixed and lost_links.

### Round 5 (PR-D, reviewed head `973cb0ee`), 2026-12-11T12:59+11:00

Clean against the bar, with one minor finding. It belongs to the same offer/apply class as rounds 2 to 4: a rule kept for one send of a link and not for another.

**Finding:** a link whose first send never ran could stay unlinked for good:

1. the run stops between the create and the link;
2. someone takes stock from the lot;
3. the stock line is verified as `missing_or_changed`.

`dependencyReady` then held the link's resume, and the changed quantity keeps returning `missing_or_changed`. Round 4's D4 claim that waiting "costs only an operator's fresh verification" was false.

**Fix:**

- `effects-state.service.ts` now has one rule per step kind, `dependencyMet`. A link needs only an attributed stock line for every send. A stock attachment keeps the stricter rule.
- `linkRecovery`, apply's link and attachment gates and `dependencyUnconfirmed` all call it. `dependencyReady` and `dependencyAttributed` are now private to it.
- The decision to keep attachments strict is recorded in D4: a file describes the item as approved, and a lot found changed waits for the operator's look rather than gaining a photo unseen.

**No first-send loop:**

- A link never sent whose item read says the item is gone records the new `link_item_missing` (migration 0073, contracts, the Added view), which settles it.
- "Gone" is `recordGone`, now shared from `response.ts`: a 404 whose `detail` isn't the unknown-route one. An unknown-route or unreadable read leaves the resume offered, and each try is a new read.
- A sent link whose item is gone already settles through `resendBlocked`, a read-back and `settle_without_link`.

**Regressions:**

- "a link never sent still links after the lot’s quantity changes and is verified";
- "a link never sent whose item was deleted settles instead of resuming forever";
- "a link never sent whose item read names an unknown route stays resumable".

The first two fail on `973cb0ee`'s executor files. The third guards the new check and passes on both. The earlier test "a link behind a stock line whose inspection was unreadable offers no resume" encoded the old rule. It is now "...still resumes and links".

**Impact check:**

- `dependencyReady(`, `dependencyAttributed(` and `dependencyMet(` (searched): the only callers are `withUnconfirmedDependencies`, `linkRecovery`, `applyStockLink` and `applyStockAttachmentEffect`, all now on `dependencyMet`.
- `recordGone(` callers: `settleMissingParent` and the link's first send.
- A conflict on a link with no link sent already counts as settled in `supportedStates` (`!sentLink`). Recovery selection refuses it, Review shows it with no action, and the run settles incomplete.
- The cutover reads `dependencyUnconfirmed`. A never-sent link on a changed lot now counts as a pending write, which it is.

Checks: PG 219/219 across the twelve files (fourth-effects reran 39/39 after its old-rule test was updated); fast suite 1380/1380; frontend 3046/3046; typecheck, lint:readability, format:check, contracts:check, check:generated, build, known-issues 19/19, remark and openspec validate --strict clean; 150/150 seeds in mixed and lost_links.

### Round 6 (PR-D, reviewed head `2640a9d8`), 2026-12-11T13:05+11:00

Clean, apart from one doc point. D4 said a stock attachment on a lot found `missing_or_changed` "waits for the operator's look", but nothing releases it: a lot that was used keeps verifying as changed, so the photo is never sent and the line settles `settled_incomplete`. D4, the state table's dependency row, ARCHITECTURE and a new spec scenario ("Stock line found changed before its photo") now say so plainly. It is recorded as a deferred limit in Risks ("A stock photo held by a changed lot") and in the open items, owned by task 8, whose scope now decides whether an operator release is needed. Doc-only. Searched for "operator's look", "waits for the operator", "stricter rule" and "neither inspected"; every match is updated.

Checks: remark on the changed Markdown, `openspec validate --strict` and `pnpm test:known-issues`.

### Round 1 (PR-F, reviewed head `d3f9250e`), 2026-12-11T14:22+11:00

Token confinement checked out end to end. Findings, all fixed on top of `c44c34a8`:

- **B1, docs contradicted the code.** `frontend/ARCHITECTURE.md` (server menu sentence, Ready to add footer, Added strip and uncertain stock wording), `intake-server/README.md` (local image: the proxy, and approvals writing to a writable local stack) and `intake-server/ARCHITECTURE.md` (v3 state can be writable) now match. Searched the Markdown outside archives for "only reads from", "no proxy", "reads only", "Approvals can't use", "approvals write to the", "4320", "apply runner" and "real servers are always read-only"; `tooling/deployment/README.md`'s "no plan version selects a designated deployment's writes" was also false since #649 and is fixed here, so it is off task 9's list. The others are historical (archives, the BI-042 item's background) or about other read-only paths.
- **B2, the lost-create wording followed the connection.** After a `/4` create was lost on the designated local namespace, a read-only restart (`writes: none`) or a header read not yet landed showed "checked by its import reference". Fixed as the decision above; my own finding (the Added view never had `prepared` for a run) is fixed by the same change. RED: 5 Added tests on `c44c34a8`'s components (designated naming, read-only restart, before the connection is read, `/4` on the owned fake, a run without a plan); `pg/manual.test.ts` failed on the missing `capability`; the contract test failed on the new fields.
- **B3, moving port 4320 was unordered.** `up` now starts `inventree-server` and `inventree-worker` with `--wait` first, then `inventree-proxy` in its own step (`inventree_proxy_unhealthy` on failure), and the proxy `depends_on` the server's health for any plain `docker compose up`. RED: the order and `depends_on` tests (2 failing). The compose file validates with `docker compose config` against empty env files; no container was started. The adoption was not rehearsed: the tooling fixes the project name (`bench-inventree-dev`), the database `container_name` and the volume names, so a second project would share them with the shared stack. Adoption is now task 8's precondition (8.1), and `docs/development.md` warns that it briefly interrupts other sessions.
- **Minor 1.** Every writable start and every read-only start now remove `runner.json.*.tmp`, which a write stopped before its rename leaves holding the token. RED on `c44c34a8`'s writer.
- **Minor 2.** The runner and apply roles are named by the namespace's database (`localRoleName`); a start that stopped before saving app.json takes the same roles again with a fresh password. RED on `c44c34a8`'s writer (a second pair of roles).
- **Minor 3.** `dev-stack.test.cjs` plants a writer token in the state's writer block and a mock-shaped runner config and checks the API environment holds neither. Setup's refusal line moved to `src/dev/setup-refusal.ts`; `pg/dev-local-writer.test.ts` feeds it real failures of `ensureLocalWriter` (a transport error quoting the token, a refused designation, an unwritable runner config) and checks no token is printed. These passed on first run: the line already printed only `[a-z_]` codes.
- **Minor 4.** The fake's missing Part image 404 is cited as extrapolated from `sequence_deleted_attachment_file` (the same Caddy `file_server` block), not recorded.
- **Minor 5.** As in B1.
- Out of scope, filed by the coordinator: same-user processes can read `inventree-dev.json` and `runner.json` through `INTAKE_DEV_STATE`.

**Impact check:**

- Readers of the run's new `capability`, `part_label` and `location_label` (searched `checksByImportReference`, `part_label`, `location_label` in `frontend/src`): only `RoundOutcome`. They are optional, so runs read from an older server still validate; such a run makes no import-reference claim. `prepared` had one reader (`RoundOutcome`) and one writer (`Added`); both are gone. Sibling wording: the recovery banner follows the same predicate (`recoveryNote`); Part outputs and supported effects have their own wording and make no import-reference claim.
- Readers of the writer roles (searched `runnerRole(`, `localRoleName(`, `DROP ROLE`): only `ensureLocalWriter`; nothing in setup or the tooling drops namespace roles, and the new names pass `developmentRuntimeUrl`'s `intake_[a-z0-9_]+` and Postgres's 63-character limit (52). A role re-taken by a stopped start gets a new password before the URL that names it is saved, and nothing saved the old URL.
- Sibling temporaries (searched `writePrivate(`): `saveDevState`'s `app.json.*.tmp` holds no token. The v1 fake's runner config holds only the fake's token.
- Order in `up`: seeding still follows the server, now after the proxy too, so seeding through `127.0.0.1:4320` needs the proxy up, which it is.

### Round 2 (PR-F, reviewed head `f39e7166`), 2026-12-11T14:38+11:00

Every round-1 fix held. Findings, all fixed:

- **R2-B1, the `changes-commit` delta contradicted the code.** The Added requirement offered "check by import reference" for any uncertain result, and "Lost create on a designated server" limited the lost-create wording to designated targets, while `RoundOutcome.uncertainStock` decides by the run's plan. The requirement bullet now says the check follows the run's plan; "Uncertain stock result" is limited to plans before `/4`; "Lost create under the `/4` plan" replaces the designated-only scenario and covers a read-only restart and an unread connection; "Matched stock under the `/4` plan" and "Run that names no plan" are new. Task 7's acceptance list names the new scenarios. Searched the change for "Lost create on a designated server" and "import reference": no other stale use.
- **Minor 1.** `ChangesProof`'s runs name `owned-fake-effects/2`, matching their `bench-effects-plan/2` preparation, so the proof page shows the import-reference wording for its `/2` rounds.
- **Minor 2, two setups of one namespace.** A supervisor-lock takeover can leave an earlier setup child running, and both could give the same role different passwords. Setup's writer step (`startLocalWriter`) now runs under a per-namespace advisory lock (`local-writer:<database>`) and reads app.json again inside it, so the later setup reuses the roles the earlier one saved; it refuses with `local_writer_setup_busy` after 30 seconds' wait. RED first against an unlocked version: both setups saved (two saves) and the held lock was ignored. State table row updated.

**Impact check:** `startLocalWriter` is setup's only writer path (searched `ensureLocalWriter(` in `src`: `startLocalWriter` only). The lock is taken on setup's own pool, so every setup of a namespace locks in the same database. The re-read refuses (`local_dev_state_changed`) if app.json no longer names the same v3 namespace. The lock is released before the pooled client is returned, and `lock_timeout` is reset. The lock covers only the writer step; the rest of setup is unchanged by this change.

### Round 3 (PR-F, reviewed head `a1c44128`), 2026-12-11T15:00+11:00

Clean. One optional minor, fixed in its own commit: if `pg_advisory_unlock` failed, `startLocalWriter` returned the connection to the pool still holding the namespace's lock. It now releases it with the error, so the pool closes it and the session's lock goes with it, and the start does not fail for it. RED on `a1c44128`'s writer: the new test ("a lock that could not be released leaves with its connection, not in the pool") hung until the run's time limit; it passes in under a second with the fix. Impact check: the unlock is the only query whose failure now changes what is released; `RESET lock_timeout` is skipped for a connection being closed.

### Rebase onto the moved test layout, 2026-12-11T15:28+11:00

Main moved the intake tests by kind (#652). Rebasing kept this branch's edits on their moved files, and its two new tests now sit where #652's rules put them: `tests/pg/dev-local-writer.test.ts` is `src/dev/dev-local-writer.integration.test.ts` (it calls the writer setup directly and starts no entry point, beside `dev-retained-grants`), and `tests/record-gone.test.ts` is `src/execution/response.test.ts` (it tests `src/execution/response.ts`). Paths in the entries above are as they were when written.

### Pre-review pass (task 6, `d987f070`), 2026-12-21

Made by the coordinator, on `d987f070`, before the first review round.

**What the change does:**

- The mock is provisioned on `owned-fake-effects/4`, with the 1.5.0 fake and the web reading with the reader token.
- A `/1` or `/3` mock state is refused with `development_state_earlier_effects_build`, with a remedy naming the reset.
- The launcher's cutover guard and `apply-verify` child are removed.

**Tried:**

- References to the removed names (`INTAKE_DEV_STAGE_CUTOVER`, `migrateDevEffects`, `bindRetainedRunner`, `selectRetainedRunnerTarget`, `development_cutover_restart_required`): none remain. `verifyRunnerConfigPath` and `effectsRunnerConfigNames` remain only in the real-deployment effects activation, which is out of scope. `replaceDurably` matches are a different function in shared-vm credentials. `apply-verify` remains only in `tooling/deployment/host-apply.compose.yaml`.
- Retained capabilities: dev mock states could only hold `/1` or `/3` before, because the old parse accepted no other. A `/2` mock state can't exist, so the generic `invalid_dev_profile` for unknown values is right.
- The remedy works:
  - `reset --yes --database-server` removes the database volume.
  - Default mock state lives under `app-<server id>`, so the next start makes a new namespace.
  - With `INTAKE_APP_STATE` set, the reset refuses, and the remedy and docs say to choose a new directory.
- A launcher started before the upgrade and reloading children: its old `stack.cjs` would give the API the fake's writer token rather than `readKey`. This is accepted under D8. It's a fake token on the owned mock, and the guard that stopped it was cutover machinery.

**Left for review:**

- `src/dev/state.ts` now imports `tests/fixtures/inventree-1.5.0-tokens.ts`. `setup.ts` already imports `tests/support/manual.ts`; check this against the guidelines.
- Does the 1.5.0 fake give the reader token every read the web makes on the mock, including media and Part images?

### Review round 1 (task 6, `6bb40391`), 2026-12-22T00:02+11:00

Codex reviewed `6bb40391`. The coordinator verified nine blocking findings and one non-blocking one. All are fixed in the next commit except finding 2, which is stopped for a decision.

**Findings and fixes:**

1. With `INTAKE_DEV_ADMIN_URL` set, the namespace's database is on that server (`pg-identity.ts`, `serverIdentity`), which the reset never reaches. `setupRefusal` now takes the environment setup runs with and names only a new `INTAKE_APP_STATE` in that case, never the URL. `docs/development.md`, BI-042's development-profiles requirement and its scenario, D8's fake-targets line and task 6's note name both remedies. Unit tests cover both cases, and the process test (which sets `INTAKE_DEV_ADMIN_URL`) expects the new-directory remedy and no reset.
2. Capture's location and supplier pickers (`GET /api/stock/location/?…` and `GET /api/company/?is_supplier=true…`) get 501 from the 1.5.0 fake. The earlier owned fake answered both with 404, so both behaviours already gave `catalogue_unavailable`; this is not a regression from task 6. No 1.5.0 recording covers either list (company lists are recorded only with exact `name=` filters), and the earlier fake models no list to carry over. Not built and no picker test added: recording them needs the local stack, which task 8 resets. Judged pre-existing and filed as #1140.
3. BI-043's apply-execution scenario now provisions a new mock on `bench-effects/5` with `owned-fake-effects/5`. BI-043's inventory-target delta adds a MODIFIED "Target development profiles": the mock on `/5`, local designation with `inventree-effects/2`, and retained `/1`, `/3` and `/4` mocks refused with the remedy.
4. `tests/support/earlier-mock-namespace.ts` writes the `/1` and `/3` layouts as `cac75cfa` left them: first setup's `initializing`, `app.json`, `agent-writer.json`, `retained/runner.json`, the gate with its activation and the blob store; for `/3`, `migrateDevEffects`'s `runner-effects-3-<stage>.json` and `runner-verify-<stage>.json` (`{...earlier, verifyOnly: true}`), the `/3` activation and `app.json` naming both. `namespaceSnapshot` compares every entry's kind, mode and bytes before and after the refusal, in `state.test.ts` and the process test. Overwriting a runner file in the refusal path fails both unit cases.
5. The process test's cleanup reads the databases and fixture roles setup logs through `INTAKE_TEST_DATABASE_LOG`, adds every role holding a privilege or object in a logged database (`pg_shdepend`) and its agent writer, drops them and asserts none is left. It no longer reads `app.json`. The fresh-namespace test asserts that cleanup finds every role the namespace names, and the refusal tests assert that setup logged no database.
6. `CONFIG_CREDENTIAL_KEY` now matches `readKey`, so `registerConfigSecrets` hides it. `state.credential-redaction.test.ts` asserts it (red before the matcher change).
7. `tests/fixtures/README.md` says downloads follow the recorded media proxy and deleted-record reads replay their recordings.
8. `setup.functional.test.ts` imports `./state.ts`.
9. BI-049's PM-9 paragraph, task 3, its tasks' prerequisite line and the proposal's PR-H description no longer assign cutover work; C5's refusal names both remedies. Re-grep of BI-049 for `cutover`, `migrat` and `compatib`: the remaining matches state that there is no cutover (design 18, C5, proposal 51) or concern pipeline and storage migrations.

**Non-blocking:** Match's `/api/stock/` list reads `fake_match_stock` (`tests/fixtures/inventory-fake.ts:602`) while a stock create inserts into `fake_stock` (`inventree-1.5.0-fake.ts:605`), so Match on the mock doesn't see stock the import created. Confirmed and filed as #1141; not fixed in this round.

**Impact check:**

- `setupRefusal` callers (`grep -rn setupRefusal intake-server tooling`): `src/dev/setup.ts:246` passes `process.env`; `src/dev/dev-local-writer.integration.test.ts:308` passes `{}` (a local-writer refusal, not an earlier build); `setup-refusal.test.ts`. The launcher passes `INTAKE_DEV_ADMIN_URL` to setup when it is set (`tooling/dev.cjs:410`), and setup and `pg-identity.ts` both treat an empty value as unset.
- `readKey` readers (`grep -rn readKey intake-server/src tooling`): `state.ts`, `setup.ts`, `tooling/dev/stack.cjs:36` and `tooling/dev.cjs:396` (the local stack's key, a separate variable). `model-catalog/worker.service.ts:91` is an unrelated function. `registerConfigSecrets` callers (`grep -rn registerConfigSecrets intake-server/src tooling`): `dev/state.ts:193`, `tooling/dev.cjs:422`, `review/runner/runner-config.ts:47` and `execution/worker-main.ts:38`; neither runner configuration nor worker input has a `readKey`, so only the dev state's reader token is newly hidden, and a wrongly matched key could only over-redact.
- Mentions of the reset remedy (`grep -rln 'inventree:dev reset --yes --database-server'`): `docs/development.md`, BI-042 spec, design, tasks and notes, BI-043 spec and design, `setup-refusal.ts` and its test name both remedies. `intake-server/README.md:75` is about the database container's lifetime and is unchanged.
- `INTAKE_TEST_DATABASE_LOG` users: `tests/support/database.ts:611,619` (writes) and the process test (reads). The log sits beside the namespace root in the temporary directory and is removed by cleanup.

**Adversarial pass:** tried an empty `INTAKE_DEV_ADMIN_URL` (treated as unset, as `pg-identity.ts` does); a refusal leaking the admin URL's password or port (asserted absent); a refusal that rewrites a retained file (the snapshot catches modes and bytes, checked by mutation); a setup that fails before `app.json` (cleanup reads only the log); and a role granted only `CONNECT` on the database (found through `pg_shdepend`'s database entry, checked by the every-role assertion).

### Review round 2 (task 6, `e9b71a72`), 2026-12-22T00:30+11:00

Codex reviewed `e9b71a72`: five blocking findings and two non-blocking ones. Three classes recurred from round 1, so this round changes the design so that none of them can recur, rather than patching each case.

**Class A, the refusal remedy (R1-1, R2-2).** Round 1 branched the advice on `INTAKE_DEV_ADMIN_URL`. Round 2 found the reset branch also fails with an explicit `INTAKE_APP_STATE`, because the reset refuses then (`reset_refused_explicit_app_state`), and setup can't tell the cases apart, since it always receives a resolved directory. The shared rule is that a remedy depending on the database server or the launcher's settings has a configuration it misses. Design change: one remedy that works everywhere. The refusal prints the namespace directory (`INTAKE_APP_STATE`, to the developer's terminal only) and says to delete or move it, then start again.

- Checked in `dev/setup.ts` that this works:
  - With no `app.json`, `main` calls `newState`.
  - `newState` creates `initializing` with `wx` and `retained/` without `recursive`, so leftover files block it (EEXIST). The remedy therefore says to remove the whole directory.
  - The launcher's `privateState` (`tooling/dev.cjs:183`) makes the directory again.
- The earlier `intake_dev_…` database stays on its server, unused, which D8 allows. `docs/development.md` says when the shared-server reset also clears it.
- `setupRefusal(error, root)` replaces the `env` parameter.
- The process test deletes the directory after the refusal and checks that setup then makes a new `/4` namespace with a new database.

**Class B, test fixtures and cleanup (R1-4, R1-5, R2-1, R2-3).** Hand-built historical layouts kept drifting from what the real code wrote; round 2 found an agent-writer login no reader accepts. Cleanup that discovered roles (`pg_shdepend`) could drop a role the test did not create.

- **Fixture change:** the earlier namespace is one today's setup made on `/4`, with only `runnerConfig.profile.effectsCapability` in `app.json` rewritten to `/1` or `/3`. The refusal reads that before any other field, path, file or database (`dev/state.ts`), so no other part of an earlier layout can change the outcome. The unit test does the same on its `/4` state.
- `tests/support/earlier-mock-namespace.ts` is removed. `tests/support/directory-snapshot.ts` keeps the every-entry kind, mode and bytes comparison.
- **Cleanup change:** setup's own roles (`dev/setup.ts`, `role`) and the agent writer (`ensureAgentWriter`'s new `beforeCreate`, passed `logTestRole` by setup) are logged by name before creation, as `manualFixture`'s roles and `isolatedDatabase` already were (`tests/support/database.ts`, `logTestRole` and `logDatabase`). Cleanup drops only logged names; the `pg_shdepend` discovery is gone.
- Regression: an independently created `intake_*` role granted `CONNECT` on the fixture database survives cleanup. It failed against the round-1 cleanup (RED), and passes now.
- The fresh-namespace test checks that the log names every role the namespace uses.
- `shard-durations.json` gives the process test its new 68.6 s.

**Class C, plan text drift (R1-3, R1-7, R1-9, R2-4, R2-5, non-blocking 1 and 2).** Each round found more stale sentences. Design change: one exhaustive sweep over the active changes under `openspec/changes/` (41, not `archive/`), `docs/`, `tooling/`, and `intake-server/README.md` and every `ARCHITECTURE.md`/`README.md` under `intake-server/src`.

Search 1: `grep -rniIn -E "cutover|generalis|bindRetainedRunner|retained bind|effects activation|stage writer|verify-only|apply-verify|writer token"` found 189 matches. `retained bind` had none.

- **Fixed:**
  - BI-042 `tasks.md:248` (task 6 "generalises the `0065` indexes").
  - BI-042 `.openspec.yaml:4` ("a generalised cutover").
  - BI-042 `design.md:227`, `274` and `tasks.md:274`, `292`: the remedy.
  - BI-042 `specs/apply-execution/spec.md:76` and BI-043 `specs/apply-execution/spec.md:77` (R2-4): these now state the actual guarantee. The API is given only the reader token, and only the apply runner writes with the writer token, which the private `app.json` and runner configuration hold.
  - BI-043 `design.md:310` (remedy) and `design.md:361`: the media proxy is now described as merged in BI-042 PR-F (#687).
  - BI-033 `design.md:398` and `tasks.md:182` (non-blocking 1): there is no dev bind left to keep.
  - `tooling/deployment/credentials.md:103` (non-blocking 2): the sentence is deleted.
  - `tooling/dev/stack.cjs:33` and `tooling/tests/dev-stack.test.cjs:105`: comments claimed the writer token stays in the runner's configuration. They now say the API never gets it.
- **Accurate, unchanged:**
  - Packaged `/2`→`/3` cutover, activation and verify-only code, which still exists (`execution/cutover*.ts`, `operations/effects-activation.service.ts`, `runner-config.ts` `verifyOnly`): `intake-server/src/execution/ARCHITECTURE.md:7,76,80,125`, `docs/tech-debt.md:128`, `tooling/deployment/credentials.md:101`, `host-apply.compose.yaml:27,28`, `release.md:155,156,181`, `tooling/test-obligations/gaps.txt:653–657,1016`, `tooling/tests/test-scripts.test.mjs:135`, `tooling/dev/wipe-batches.cjs:48`.
  - BI-033 `design.md:21,75,148,150,180`, `proposal.md:35`, `tasks.md:194`: the packaged apply-upgrade bind (`bindEarlierClaimLocation`).
  - BI-011 `README.md:15,20`. BI-042 `design.md:223,225,228,236,243,267,275,281,285,312`, `proposal.md:37,71`, `tasks.md:42,134,276–278,282,286,294,296,310,332`, `specs/apply-execution/spec.md:46`. BI-042 `specs/inventory-target-protection/spec.md:141,167,224,231,249,273,275,285`: the real designated writer token, which does reach only the runner's private configuration.
  - BI-043 `.openspec.yaml:11`, `design.md:64`, `proposal.md:101`, `tasks.md:10,333`, `specs/apply-execution/spec.md:47`, `specs/inventory-target-protection/spec.md:96,122`. BI-049 `design.md:18,116,119`, `proposal.md:51`, `tasks.md:11`.
  - `docs/development.md:118,179,185,188` and `intake-server/README.md:90,94`: writer-token statements, all accurate.
  - `tooling/inventree-dev/lib.cjs:639` and `tooling/tests/inventree-dev-contract.test.cjs:27`, `dev-stack.test.cjs:286`, `dev-settings.test.cjs:845`.
  - Other senses of "cutover", unrelated to effects: pack cutovers in BI-071 (`.openspec.yaml:4`, `design.md:217`, `proposal.md:63,99`, `tasks.md:21,35,92,108,120`), BI-072 (`.openspec.yaml:4`, `design.md:233`, `proposal.md:82,95,127`, `tasks.md:22,25,28,39`, `specs/processing-agent-sessions/spec.md:267`) and `revalidate-stale-lots-in-session` (`.openspec.yaml:4`, `design.md:33,305,352`, `proposal.md:66,80,113`, `tasks.md:24,28,38,76,86`); BI-028 `design.md:322,527`; BI-034 `design.md:224`, `proposal.md:50`, `tasks.md:292`; the OpenSpec store cutover in `tooling/openspec/allocation.cjs:102`, `create.cjs:25,82`, `verify.cjs:165,304`. `speed-up-intake-test-tiers` `design.md:52` and `tasks.md:181,189,196` name the packaged cutover tests, which still exist.
  - Dated history in `notes.md` files, which records what was true then: BI-042 `notes.md` (30 lines: 21, 45, 47, 61, 67, 85, 103, 107, 113, 130–135, 159, 167, 187, 201, 239, 249, 273, 286, 356, 455, 474, 511, 514, 520, 539), BI-049 `notes.md:15,31,35,47,48,58,79,81,101`, BI-043 `notes.md:27`, BI-033 `notes.md:37,44`, BI-034 `notes.md:43`, BI-029 `notes.md:262`, BI-040 `notes.md:245`, `revalidate-stale-lots-in-session/notes.md:265,296`.

Search 2: `grep -rniIn -E "(mock|fake|pnpm dev)[^.]{0,80}(/4|fourth)|(/4|fourth)[^.]{0,80}(mock|pnpm dev)"`, outside `notes.md`, found 56 matches.

- **Fixed:**
  - BI-042 `tasks.md:270`: the outcome named a reset.
  - BI-042 `design.md:334`: rollout step 2 said "wiped".
  - BI-042 `proposal.md:79`: "wiped" is now "refused and replaced".
  - BI-043 `design.md:345` and `tasks.md:334,352`, and both inventory-target specs (`143`/`173` and `98`/`128`): the remedy.
- **Accurate, unchanged:** the rest, which state where the mock runs and which capabilities apply: BI-042 `design.md:107,209,249,267,312,329,333`, `proposal.md:74,163`, `tasks.md:29,40,42,176,183,189,221,256,266,273,282,284`, `specs/apply-execution/spec.md:7,10,20,72`, `specs/inventory-target-protection/spec.md:51,56,58,76`; BI-043 `.openspec.yaml:11`, `tasks.md:10,344`, `specs/apply-execution/spec.md:7,11`, `specs/inventory-target-protection/spec.md:12,14,34`; `docs/development.md:118,238`; `execution/ARCHITECTURE.md:104,123`; BI-033 `design.md:398` (fixed above).

Search 3: `grep -rniIn -E "cut (it|them|.{0,20}) over|cuts? over"` found 3 matches. Fixed BI-049 `design.md:9` (R2-5): `/4` is on `main`, and BI-043 PR-H provisions `/5` fresh. BI-042 `proposal.md:79` and `176` already say there is no cutover; BI-029 `notes.md:31` is unrelated.

Search 4, for the remedy (`reset --yes --database-server`, `INTAKE_DEV_ADMIN_URL`, "names the reset" and "with the reset" in BI-042, BI-043 and BI-049, outside `notes.md`):

- Remaining matches: BI-042 `tasks.md:345` (task 8's precondition, a deliberate wipe of the shared server with no `INTAKE_APP_STATE`) and BI-043 `design.md:345` and `tasks.md:335` (wiping a designation on the local stack). All three are correct.

**Impact check:**

- `setupRefusal` callers: `dev/setup.ts:246` now passes `process.env.INTAKE_APP_STATE`. `dev/dev-local-writer.integration.test.ts:308` passes `undefined` (local-writer refusals, which print no directory). `setup-refusal.test.ts`.
- `ensureAgentWriter` callers: `dev/setup.ts:234` (passes `logTestRole`). `agent-writer.test.ts:70,89,92`, `agent-writer.credential-redaction.test.ts:24` and `agent-writer.integration.test.ts:17,20,31,42` rely on the no-op default.
- `logTestRole` callers: `tests/support/manual.ts:238` and now `dev/setup.ts` (its three roles). It appends only when `INTAKE_TEST_DATABASE_LOG` is set, which the launcher never sets, so `pnpm dev` is unchanged.
- Sibling role creators, searched with `grep -rln "CREATE ROLE" intake-server/src/dev` (`setup.ts`, `agent-writer.ts`, `readonly-setup.ts`) plus `local-writer.ts`, which builds the statement as `${verb} ROLE`:
  - `setup.ts` and `agent-writer.ts`: now logged.
  - `local-writer.ts` (`intake_local_*`): created only for the writable local target, which the process test does not run. Not logged.
  - `readonly-setup.ts`: real and read-only targets, not run by this test. Not logged.

**Adversarial pass:**

- Leftover `initializing` or `retained/` after a partial delete: blocks `newState`. The remedy says to remove the whole directory.
- A moved directory: the launcher recreates the path.
- An explicit `INTAKE_APP_STATE`, or an admin URL: the same remedy applies; the refusal reads only `INTAKE_APP_STATE`.
- A bystander role with `CONNECT`: it survives cleanup, checked by the regression above.
- A role created but never granted: logged before `CREATE ROLE`, so cleanup still drops it.
- A setup killed between logging and creation: `DROP ROLE IF EXISTS` and `DROP DATABASE IF EXISTS` tolerate it.

### Review round 3 (task 6, `0259a15f`), 2026-12-22T01:07+11:00

Codex reviewed `0259a15f`: six blocking findings and two non-blocking ones. Classes A, B and C each recurred for the third time:

- **R3-1:** deleting the namespace directory can remove `INTAKE_DEV_STATE`'s server credentials when the two directories overlap.
- **R3-2:** managed VM startup rewrites `running.json` before setup refuses.
- **R3-3:** the earlier-state fixture didn't use the earlier credentials.
- **R3-4:** cleanup treated an unreadable log as empty.
- **R3-5:** BI-043 left "Designation creates one bound deployment" on `inventree-effects/1`.
- **R3-6:** nested ternary.
- **Non-blocking:** BI-043 `tasks.md:335` said "the reset above", and a test detail.

**Decision (Mitch, 2026-12-22):** the loop wasn't converging, so the dedicated earlier-build refusal is dropped entirely. Retained mock state is neither migrated nor specially refused. Only a `/4` mock passes `parseDevState`, so an earlier one fails its normal validation with `invalid_dev_profile`, and the developer starts with a fresh `INTAKE_APP_STATE`.

**Removed:**

- `development_state_earlier_effects_build` and `EARLIER_MOCK_CAPABILITIES` (`dev/state.ts`).
- The refusal's remedy: `setupRefusal` is back to its plain one-argument form from before task 6, and `setup-refusal.test.ts` keeps only the plain-form case.
- The earlier-capability process tests, the two earlier-capability unit tests and `tests/support/directory-snapshot.ts`.
- The "Retained mock namespaces from before plan 4" section of `docs/development.md`. One line in "Choosing what the app runs" replaces it, naming the shared-server reset only where it applies.
- BI-042's "Retained mock namespace on an earlier build" scenario, and the same scenario and refusal text in BI-043's MODIFIED "Target development profiles".

One unit test now shows that a `/3`-capability mock state fails with `invalid_dev_profile`. This closes R3-1, R3-3, R3-6 and non-blocking 2.

**Kept and fixed:**

- **R3-4:** the ownership-logged cleanup and its independent-role regression stay. `readLog` now treats only ENOENT, which means nothing has been allocated yet, as empty, and propagates any other read error. The log is removed only after cleanup succeeds. New test: an unreadable (mode 000) log makes cleanup fail with EACCES and keeps the log. It was RED against the round-2 cleanup and is GREEN now.
- **R3-5:** BI-043 adds a MODIFIED "Designation creates one bound deployment" whose local designation creates `inventree-effects/2`, keeping the one-step activation and the `designation_exists` refusal.
- **Non-blocking 1:** BI-043 `tasks.md:335` names the reset command.
- **D8, the state table, task 6** (outcome, scope, acceptance, TDD, 6.2 and 6.3), the proposal, rollout step 2 and the task map now say an earlier mock fails normal validation. BI-043 (design 310 and 345, proposal 193, tasks 10, 334, 344, 8.1 and 8.2, and the spec requirement) now says plainly: a fresh namespace on `/5`; an older one fails normal validation. BI-049 C5 and BI-033 `design.md:398` follow.
- `intake-server/src/execution/ARCHITECTURE.md:125` and `cutover.md:97` link to "Choosing what the app runs" instead of the removed section.
- **R3-2 (VM start before setup):** not fixed. With no dedicated refusal, an earlier namespace failing setup after the VM children start is ordinary setup failure, and this change no longer claims the namespace's files stay unchanged.
- `shard-durations.json` records the process test's new 23.5 s.

**Searches for the removed code, error code, scenario and docs section** (repo-wide, excluding `node_modules`, `archive/`, `.git` and `notes.md` history):

- ``grep -rnI -E "development_state_earlier_effects_build|EARLIER_MOCK_CAPABILITIES|earlier-mock-namespace|directory-snapshot|directorySnapshot|Retained mock namespace on an earlier build|retained-mock-namespaces-from-before-plan-4|Retained mock namespaces from before plan 4|delete or move|earlier-build mock|refusing a mock namespace|refuse a \`/4\` mock|refuse an earlier build|earlier-mock refusal|refused unchanged|names the namespace directory"``. The first run found 27 matches, all fixed above. The final run left:
  - three BI-042 lines that now say "fails validation": `tasks.md:42`, `proposal.md:163` and `design.md:312`;
  - one unrelated test name: `settings.service.save-receipts.integration.test.ts:253`.
- Phrase searches: "builds refused", "namespace is refused", "mock is refused", "refused, not migrated", "refusing an earlier", "earlier build is refused", "refuses a mock namespace", "refuses an earlier", "refuses one on an earlier".
  - Fixed: BI-042 `.openspec.yaml:4` and BI-033 `design.md:398`.
  - Not about the mock: `effects-cutover.functional.test.ts:625`, `execution/cutover.md:20`, `execution/ARCHITECTURE.md:105` and `cutover-policy.service.ts:79` (packaged cutover and plan-version refusals).
- `setupRefusal(` callers: `dev/setup.ts` and `dev-local-writer.integration.test.ts:308`, both back to one argument.

### Review round 4 (task 6, `e3548877`), 2026-12-22T01:23+11:00

Codex found the code clean. Two plan findings and one non-blocking test finding are fixed in the next commit.

- **BI-043 lacked the migration `/5` needs.** On this branch the database names the `/4` capabilities literally:

  - `executor_deployment_capability_check` was last replaced in `0070_owned_fake_fourth_effects.sql`.
  - `0069_designated_inventree.sql` has `executor_deployment_designated_build`.
  - Three places in `0069` compare with `'inventree-effects/1'`: `deployment_designation_bound()`, the `WHEN` clause of the `executor_deployment_designated` constraint trigger, and the `designated` flag in `executor_deployment_origin_target()`.
  - `0070` binds `owned-fake-effects/4` to its build in `executor_deployment_owned_fourth_build`.
  - No later migration (`0071`–`0080`) names either capability. `target_profile_check` and `target_profile_bound()` name profiles only.

  BI-043's design "Migrations" and task 5 (scope, RED and verification) now plan a forward migration that:

  - widens the capability check for `owned-fake-effects/5` and `inventree-effects/2`;
  - binds both to `bench-effects/5`;
  - makes the three `0069` tests accept `inventree-effects/2`.

  Its PostgreSQL regressions cover commits, build mismatches, the three designation refusals by their codes, and unchanged `/4` behaviour.
- **BI-049 `proposal.md:10,32`** now say `/4` is delivered (BI-042 PR-D) and `/5` is planned. I grepped every active change's `proposal.md` and `tasks.md` for claims that `/4` is unmerged or planned:
  - **Contradicted main, fixed:** BI-049 `proposal.md:10` and `32`.
  - **Correct, unchanged:** BI-043 `tasks.md:33,211` (prerequisite "BI-042 PR-D merged", now met), BI-042 `tasks.md:222` (delivered task 5 text), and unrelated `PR-D`s in BI-040 `proposal.md:129` and `tasks.md:306,481` and `revalidate-stale-lots-in-session/tasks.md:180`.
  - **Searches:**
    - ``grep -niE "/1.{1,3}/3[^0-9]|/1\`?–\`?/3|plans? \`?/4|/4\`? (is|are|stays?) (planned|unmerged|not (yet )?merged)|(un|not yet |hasn't |has not )merged|bench-effects-plan/4|effects-plan/4|not merged"``;
    - ``grep -niE "plans \`?/4|…|neither has merged|has(n't| not) merged its apply"``;
    - `grep -niE "PR-D[^.]{0,40}(not|un)merged|PR-D, not yet|until PR-D|once PR-D|BI-042 PR-D merged"`.
  - The other matches are `/1`–`/3` byte-stability and compatibility statements in BI-042, and other changes' own merge conditions (BI-066, BI-072).
- **Non-blocking:** the unreadable-log test is skipped when running as root, as `tests/execution/designation.functional.test.ts:443` does.

### Merge of `origin/main` (#1139, `894db3ed`), 2026-12-22T01:27+11:00

I merged `main` rather than rebasing, so no force-push is needed. #1139 conflicted in `bi-011-remove-unused-legacy-code/README.md`.

- **Conflict:** I kept this branch's line about BI-042 task 6, using main's corrected path `review/runner/runner-config.ts`.
- **#1139's new section, "Every superseded contract, plan and protocol version":** I corrected its BI-042 statements and kept the rest of its text.
  - PR-E provisions `pnpm dev`'s mock on `/4` in a fresh namespace. Retained targets are not moved; an earlier mock fails validation with `invalid_dev_profile`.
  - Task 6 leaves the `/2`→`/3` cutover code as it is and keeps those scenarios passing.
  - The read-only verification of earlier runs is "Verifying an earlier run after the switch" (a `/2` run on a `/3` target), not "Owned fake moves to the fourth version".
  - `dev/effects-migration.ts` is noted as already deleted.
- **BI-011 `.openspec.yaml:11`:** this also said PR-E "moves `pnpm dev` and retained targets to `/4`". Fixed.
- **Sweep:** `grep -rniE "PR-E|task 6|effects-migration|retained targets"` over the active changes found 278 matches. I filtered them for BI-042, the mock or `pnpm dev`; that left 23 outside this change's `notes.md`.
  - **Contradictions:** only the BI-011 ones above.
  - **Correct, unchanged:** BI-042 `tasks.md:42,248,268,276`, `design.md:321` and `.openspec.yaml:10`; BI-043 `.openspec.yaml:10`, `tasks.md:36,47,50,341` and `proposal.md:193`; BI-049 `design.md:9` and `proposal.md:32`.
  - **Dated history, unchanged:** BI-029, BI-043 and BI-049 `notes.md`.
- **Pre-existing:** `openspec validate --strict bi-011-remove-unused-legacy-code` fails on `main` as well. It is a README-only backlog change with no spec deltas and no `skip_specs`.

### Pre-review pass (PR-G, head `7f81ac5a`), 2026-12-22

Made by the coordinator, on `7f81ac5a`, before the first review round.

**What the change does:**

- Records task 8's local qualification run and ticks 8.1–8.3 and 8.5.
- Adds "Qualification on a real server" to `intake-server/src/execution/ARCHITECTURE.md`, with short notes in the root and intake-server `ARCHITECTURE.md`.
- Adds `TODO(#1149)` in `tooling/inventree-dev/seed.cjs`.

**Tried:**

- Every operation and outcome name the new section cites (14) exists in `intake-server/src` or `contracts/src` (`git grep -w`).
- Each "qualified" bullet traces to an evidence file. All 5 digests matched: the Part 5 and Part 1 images, the datasheet, and stock photos 2 and 3. The crash read-backs show one stock item, 7.
- Nothing exercised is listed as unqualified: the datasheet fill on an existing Part is qualified, a new Part's `part_attachment` is not.
- 8.4 stays unticked until the evidence is on the PR.
- The evidence was scanned for tokens and passwords; none were found. Only words like "reader token" appear. Three lines hold local paths, all to be stripped before upload: `8.3-crash-watch.log:2` (the Node path) and `reset-up.log:26–27` (the handoff directory).

**Found:** no change needed. The seed failure is filed as #1149 (Low).

### Round 1 (PR-G, reviewed head `87bda68c`), 2026-12-22T02:38+11:00

Codex found two blocking findings and one non-blocking; all three are fixed in one commit.

1. **Blocking:** the open item said task 8 ran the "run stays queued" scenario by hand. Both runs dispatched writes, and the changed-writer refusal is tested only with `manual-no-dispatch`. The item now says task 8 exercised successful designated dispatch and crash recovery, and keeps the changed-writer queued run outstanding.
2. **Blocking:** both architecture documents said every unqualified case rests on the fake alone. Task 1's recordings cover some of the endpoint behaviour, and the changed-writer refusal has a designation test with an identity stub. Each item in "Qualification on a real server" now names what is recorded, checked against `tests/fixtures/inventree-1.5.0/` and `inventree-1.5.0-recordings.test.ts`; only the resend, settle, lost-reply, conflict and cancellation cases still say "fake alone". `intake-server/ARCHITECTURE.md` now says the rest is not yet qualified end to end and that recordings cover some of it.
3. **Non-blocking:** the pre-review pass named one local path in the evidence; there are three. The entry now names all three. The evidence files were left for the coordinator to strip.

**Impact check:** `git grep -iE` across `openspec/` and every `ARCHITECTURE.md` for "fake alone", "rests on the fake", "rests on the `/4` fake" and "stays queued". The matches that concern this change:

- `intake-server/ARCHITECTURE.md:22` and `intake-server/src/execution/ARCHITECTURE.md:139`: fixed (finding 2).
- BI-042 `notes.md:141`: fixed (finding 1).
- BI-042 `design.md:293` and `specs/inventory-target-protection/spec.md:273`: required behaviour, still correct; unchanged.

The remaining matches are about agent sessions and slots, in `intake-server/src/processing/ARCHITECTURE.md:80`, main specs, archived changes, BI-029, BI-072 and `revalidate-stale-lots-in-session`. They don't concern this change and are unchanged.

### Round 2 (PR-G, reviewed head `8678d6ec`), 2026-12-22

- Clean: Codex found nothing blocking or non-blocking. Both round 1 blocking findings are resolved, and the journals and digests support the claims.
- The coordinator's pre-review pass matched each behaviour named as recorded to its fixture under `intake-server/tests/fixtures/inventree-1.5.0/`: `sequence_part_tag_writes`, `parameter_create` and `sequence_parameter_update`, the manufacturer and supplier Part lists, `manufacturer_create`, `barcode_link_taken`, `stock_read_deleted`, `part_read_deleted`, `attachment_read_deleted`, `attachment_over_upload_limit`, `user_me_*` and `sequence_invalid_token`.
- Following the reviewer's note, recommendation (a) now says the photo is also held when its dependency's latest inspection is `unavailable`, as `dependencyReady` reads it. The recommendation itself is unchanged.

### Pre-review pass (#1152 fix), 2026-12-23T01:20+11:00

**Tried:**

- **A restart at every point:**
  - mid-wait: the DBOS process test and the live runs;
  - between the check and the claim, where the claim is row-locked and a repeat only inspects;
  - after the claim, where a changed or passing check only inspects.
- **A token changed after the check:** the token is read once at runner start, so a change needs a restart, and a claimed dispatch is then only inspected.
- **A cancel:** before the check, during it and between attempts, in the seeded sequence; the run settles, releases the guard and sends nothing.
- **Duplicate deliveries after a decision:** they only inspect.
- **A binding mismatch:** it refuses before any wait is noted.
- **A lost database:** the attempt waits and notes nothing.
- **Log noise:** one warning per wait over 75 s live.
- **Request rate:** the backoff is capped at 1 min. Live, the run resumed 59 s after the server was healthy.
- **A reload while waiting:** this found the `pnpm dev` stop, now fixed and tested.
- **The run the old code stranded:** it is not rescued; see "Open items".

**Found:** the `pnpm dev` stop and a refused database login (class 28), both folded in. Also, a literal `'running'` written in the repository broke the written-values rule; the service now passes it.

**Seed search:** `runner.service.functional.test.ts` passed at `ci` and at `deep` (97 s).

### Coordinator's pre-review pass (#1152 fix, `d450cad6`), 2026-12-23T01:55+11:00

**Checked:**

- The writer check runs before the claim.
- A resumed claim is only inspected.
- If a claim commits but its acknowledgement is lost, the dispatch settles as interrupted and is never relaunched.
- `releaseCancelledStart` takes no lock that the outer transaction holds.
- Every reader of `safe_code` (`git grep -nE "safeCode|safe_code"`).

**Found:**

- The unconfirmed-writer banner said "can't reach … once it answers", which is false for a refused token or an unreadable reply. It is reworded for every case. The spec scenario, now "Writer identity unconfirmed", and the design say the same. `designation.functional.test.ts` now covers a 401.
- `database_unavailable` should not be stored or shown. It is now an internal wait only. `runner.service.integration.test.ts` covers a check that lost the database followed by a claim that reaches it; when the wait was recorded, the test failed.

**Filed:** #1154, for a database lost after the claim.

### Review round 1 (#1152 fix, reviewed head `b0d32a5b`), 2026-12-23T02:25+11:00

Codex found ten blocking findings and one non-blocking. Findings 2–5 are one class: the durable wait holds the queue's only worker, so cancelling and stopping depended on it. They are fixed by three rules, each in one place, not case by case.

**Rule A: cancellation is independent of the queue and the writer (findings 2, 3, 4).**

- `selectionRevoked` (`execution/cancellation.service.ts`) decides whether a dispatch is revoked: any cancellation for a start; for a recovery, a cancellation version other than the one each of its selections recorded (`selectRecoverySelectionVersions` reads all three recovery tables).
- `settleIfRevoked` (`review/runner/runner.service.ts`) applies it under the dispatch row's lock and the run's decision lock (`lockRunDispatchDecision`). A revoked dispatch is settled `finished` with `dispatch_cancelled`, and the source is released through apply's `settleRun`, which releases it only where the journal is safely settled and keeps it for unknown effects.
- The runner loop calls it for every queued dispatch each pass (`settleRevokedDispatches`), whatever the queue is doing; one dispatch's failure is reported under its ID and the pass goes on. The claim calls it too, before the writer wait or the claim, so a revoked dispatch is never claimed, whether the check passed or not. The workflow that wakes later finds the dispatch settled and ends quietly.
- The web's start, cancel and recover take the same advisory lock before the run's lock, so a cancellation lands wholly before the runner's decision or after its claim. The old `isCancelledStart` path is gone.
- The run shows a revoked queued dispatch as `stopping`, with no writer reason (finding 7's server half).

**Rule B: a stopping runner claims nothing and never abandons an apply child (finding 5).** `runnerLifecycle` (`review/runner/runner-lifecycle.ts`) tracks every attempt. Once signalled, an attempt returns `runner_stopping` without claiming. `drainRunner` stops new claims, runs DBOS's 30 s drain and then waits, without a limit, for every attempt still running, so an apply child is reaped and its host claim released before the runner exits. `exitOnceStopped` and the reload fix are unchanged.

**Rule C: failure sorting (finding 1).** Before the claim, `57014` (statement timeout; `db/database.ts` sets `statement_timeout: 5000`), `25P03` (`idle_in_transaction_session_timeout: 10000`, also there) and `55P03` (lock not available; no `lock_timeout` or `NOWAIT` is set on this path, so it is unreachable but harmless) now wait. Still permanent, after checking: `57P04` (database dropped), `40003` (commit outcome unknown), class `58` (system or I/O error) and class `XX` (internal error); none comes from a setting in `db/database.ts`.

**The rest:**

- 6: the changed-writer banner says the token "didn't identify as" the writer, which is all the check knows (`designation.service.ts` compares the user ID and the username). The unconfirmed banner gives the server not answering, a refused token or an unreadable reply as possible causes. The spec scenarios say the same.
- 7: a revoked queued round's heading is "Cancelling; nothing more is sent", with no banner and no "Waiting for the supervised runner" line. A queued round is titled "Queued for the supervised runner", or "Queued, waiting for the writer check", never "waiting to be queued". The Added strip says "Adding now" only while a round runs, and otherwise "Stopping", "Waiting for the writer check" or "Queued".
- 8: the design's failure behaviour now separates a writer refusal, which shows its reason, from a lost or timed-out database, which shows none.
- 9: `tests/support/workers/dispatch-wait-worker.ts` is in `clock-rule.json`'s `testEntryPoints`; `pnpm test:tooling` is now part of the checks.
- 10: the DBOS process tests own the database, scheduler, claim directory and each worker through `ownedResources` and `stoppable`; every wait is bounded (`until`, `settlesWithin`).
- Non-blocking: `maxRecoveryAttempts` is a one-line workflow option in DBOS 5.4.0 (`WorkflowConfig`), so `intakeCommand` sets it to 1,000,000; a dispatch may wait across many restarts.

**Tests, each shown failing against its regression first:** a held row lock past `statement_timeout` waits, then the run applies once (57014 removed: fails); a cancelled run behind a waiting one is settled by the loop pass (pass emptied: fails); a cancelled start with a passing check is never claimed, and a cancelled waiting recovery is settled with its source released (claim-side check removed: four fail); a fresh recovery after the cancellation applies once (release removed: fails); a cancellation waits for the runner's decision lock (web lock removed: fails); a stopping attempt claims nothing (stop check removed: fails); `settled` covers an apply in flight (drain skipped: fails); the DBOS worker exits only after a claimed attempt ends and its claim is released, and a writer returning during shutdown is not claimed (drain or stop flag removed: fail); one unreadable dispatch doesn't block the pass (rethrow: fails); the round components (previous UI: three fail).

**Sequence test:** `seeded sequences of two runs` generates two runs, each a start or a recovery, with attempts whose check passes or fails, cancels before an attempt, during its writer check or racing it, loop passes, stops before an attempt, during its check or once it claimed, and restarts. After every step: a dispatch cancelled before its decision is settled as cancelled and never launched; at most one stock create per run; no claim outlives its attempt; the source is held exactly while the run's dispatch is queued; no host claim is left. The first searches found three counterexamples, all in the model: a racing cancel the attempt didn't decide revokes the dispatch, and a runner stopped before an attempt claims nothing. The model was fixed and each replays clean.

**Impact check:**

- Readers of dispatch state (`git grep -nE "manualDispatches\.state|dispatchState|dispatch_state|lockWorkflowDispatch|selectUndeliveredDispatches|selectQueuedDispatches"`, and `git grep -lnE "manualDispatches|manual_dispatch"` for other modules): `runs.service.ts` (state, recovery offers, `/4` inactivity: a revoked dispatch is still `queued`, so no recovery is offered until it settles; fine), `header/imports.service.ts` (shows `stopping`; fine), `review/cutover.service.ts` (counts a queued non-verification dispatch as a possible writer until the loop settles it; conservative, fine), the runner's own paths (all now go through `readDispatch`), `RoundOutcome.tsx` and `Added.tsx` (updated).
- Readers of `safe_code` (`git grep -nE "safeCode|safe_code"`): `runs.service.ts` (`queuedWaitReason`, now null for a revoked dispatch), the repository writers, and `grants.ts` (the runner's column grant already covers it). `dispatch_cancelled` is read nowhere as a wait reason, since `isWriterWait` accepts only the two writer codes.
- Readers of the cancellation version (`git grep -nE "cancellationVersion|selectCancelVersion|cancelVersion|cancel_version|selectCancels\b|selectionRevoked"`): apply's `/3` stock path, the attachment and effects journals, the recovery selections and `authority.service.ts` all compare a selection's version with the current one, the same rule as `selectionRevoked`. They are left as they are: the effects files belong to another change, and the rule matches.
- Where the touched state is set and cleared: `dispatch_cancelled` is set once, under the row lock and the run's decision lock, and never cleared. A runner transaction that fails after `settleRun` committed leaves the dispatch queued with its source released; the next pass settles it, `settleRun` finds nothing to release (`source_reserved` is taken as that), and the dispatch can't launch meanwhile because it is revoked.

### Adversarial pass on rules A, B and C (round 1 fixes), 2026-12-23T03:05+11:00

**Tried against A:**

- A cancellation landing in each gap of the decision: before the row lock, between the row lock and the decision lock (the revocation check runs after the decision lock, on a fresh read, so it sees it), and while the runner holds the decision lock (the web waits on it and lands after the claim, where apply sees it). Tested by `a cancellation waits while the runner decides a dispatch of its run`.
- A recovery selected after the cancellation: not revoked, applies once. A recovery whose journal holds an unknown effect: settled as cancelled, the source kept by `settleRun`.
- Two runners at once (a reload): both may pass the same queued dispatch; the second finds it settled under the row lock and skips it.
- One dispatch that can't be read: it used to stop the whole pass, so every dispatch behind it would wait. Found here and fixed: failures are reported per dispatch and the pass goes on (`one dispatch that cannot be read does not hold back settling the others`).
- The runner's transaction failing after `settleRun` committed (an idle-transaction timeout while `settleRun` waits on the target row): the dispatch stays queued with its source released; it can't launch, being revoked, and the next pass settles it.
- Lock order: the runner takes the dispatch row, then the decision lock, then `settleRun`'s run locks on a second connection; the web takes the decision lock before the run's locks and never locks a dispatch row. No cycle.
- A verify-only runner: its config always carries the apply URL, so it can settle a revoked dispatch of the deployment it serves.

**Tried against B:**

- A stop before an attempt, during its writer check and once it claimed, in the seeded sequence; a writer that returns during shutdown, in the DBOS process test.
- An attempt that settles a revoked dispatch while stopping: allowed, since it sends nothing; it is tracked, so the runner waits for it.
- DBOS's drain giving up while an apply runs: `drainRunner` still waits for it, and the worker exits 0 only after its claim directory is gone.

**Tried against C:** each SQLSTATE now waited on was matched with the setting or statement that raises it (`statement_timeout` and `idle_in_transaction_session_timeout` in `db/database.ts`; `55P03` needs `lock_timeout` or `NOWAIT`, neither used on this path), and each still permanent with the reason it can't pass by waiting.

**Found and folded in:** the per-dispatch isolation above. The seeded search's three counterexamples were all in the test's model, not the code: a racing cancel the attempt didn't decide revokes the dispatch, and a runner already stopped before an attempt claims nothing, even when the step stops it again after the claim.

### Live repeats after review round 1 (`2ae2e616`), 2026-12-23T02:55+11:00

On the local stack, without a wipe or a throwaway user; evidence on the PR.

- **Cancelling a waiting run, and one behind it.** With only `inventree-server` stopped, run A waited for the writer and run B queued behind it, never attempted. Cancelling B in the UI settled it through the runner's loop: `dispatch_cancelled`, source released, nothing sent, A unchanged. Cancelling A showed `stopping` with no wait reason for 0.6 s, then `settled_incomplete` at 0.8 s with its source released.
- **Stopping while waiting, the writer back during the shutdown.** Run C waited; `pnpm dev` was stopped and the server started a second later. The runner drained for 30 s and exited with C still queued and unclaimed. After a restart C resumed and applied once (one stock item with its photo).
- **Observed, not a defect:** a cancelled dispatch's workflow keeps the queue's worker until its pause ends (up to 1 min), so the next dispatch starts that much later; and when it wakes, it logs `manual_dispatch_resumed` though it only found the dispatch settled.

### Coordinator's second pre-review pass (`8c6fd75e`), 2026-12-23T03:30+11:00

**Checked:** the runner's lock order (dispatch row, then the advisory lock, then the run's locks) against the web's (advisory lock, then the run's) and `settleRun`'s separate connection; the claim against a stop; the drain with a live child; a revoked start and a revoked recovery; the UI's state precedence.

**Found:**

- The loop's pass took the ten oldest queued dispatches, cancelled or not, so with more than ten waiting a later cancellation was settled only once earlier ones moved: rule A still depended on the queue. Fixed: the pass reads only queued dispatches of runs with a cancellation (`selectCancelledQueuedDispatches`) and pages through all of them, so a recovery chosen after the cancellation (queued, not revoked) or a dispatch that keeps failing never hides the rest. Tests: twelve queued with the newest cancelled (failed before the fix), and a full page of such recoveries ahead of a cancelled start (failed with a single page).
- `Added.tsx`'s component comment had moved onto `roundsActivity`; moved back.
- \#1159 filed for a cancellation after a `/4` recovery's claim; named in the design's Risks, the open items and a `TODO(#1159)` at the throw.

### Review round 2 (#1152 fix, reviewed head `475c7a32`), 2026-12-23T13:20+11:00

Codex found three blocking findings. The owner approved a narrow finish: fix the first two, correct the docs for the third, one narrow review, then merge. `origin/main` (`250897ec`, with the #632 fix) was merged first; only `notes.md` conflicted, and both sides were kept.

**1. Lock order (fixed).** The web took the target and source locks (`lockedCapture`) before the dispatch-decision lock, while the runner held the decision lock and then waited, on apply's separate connection, for the same target in `settleRun`. A repeated cancel that reached the target first while the runner settled a revoked dispatch blocked both until the 5 s statement timeout. PostgreSQL can't see the cycle, since one side waits in the application.

- **Searched**, by `git grep` for `lockRunDispatchDecision`, `lockWorkflowDispatch`, `shareTargetDispatches`, `lockRun(`, `lockedCapture(`, `lockStockSource(`, `lockTarget(`, `lockTargetRevision(`, `lockCaptureForInputs(`, `settleRun(`, `publishManualRun(` and every `.for(` in `src/execution`, `src/review` and `src/db`. Each path that takes two of the six locks:
  - the web's start, cancel and recover (`run-commands.service.ts`): decision lock, then target, source guard, capture and batch (`lockedCapture`), run row (`lockRun`), then the stream head (`publishManualRun`). The decision lock was third; now it is first.
  - preparation, selection and approval (`prepare-selection.service.ts`, `selection.service.ts`, `approve-preparation.service.ts`): target, source guard, capture and batch, then the stream head. No decision lock: an approval creates its run, which has no dispatch yet.
  - apply, the effects and attachment journals, verification and `settleRun` (`lockRun`): target, source guard, run row. None takes the decision lock or a dispatch row.
  - the runner's attempt and its revocation pass (`readDispatch`): the decision lock, then the dispatch row, then the stream head. It used to lock the dispatch row first. A revoked dispatch's source is now released, on apply's connection, while the runner holds only the decision lock, before it locks the dispatch row.
  - `settleRunningDispatch`, after apply: dispatch row, then the stream head.
  - the target switch (`switchEffectsDeployment` with `activeManualDispatches`): target, then every dispatch row of the target's runs. This was a second cycle: the runner held a dispatch row while apply's connection waited for the target the switch held, and the switch waited for that row. Fixed by the same reordering.
  - processing's `lockCaptureForInputs`: capture and batch only.
- **The order**, now in `execution/ARCHITECTURE.md` and design D9: the dispatch-decision lock, the target, the source guard, the capture and batch, the run row, the dispatch row, then the stream head.
- **Under the decision lock** a queued dispatch stays queued and its revocation can't change: every change to a queued dispatch (`claimDispatch`, `settleDispatch`, `noteDispatchWait`) runs in `retainDispatch` or `settleIfRevoked`, after `readDispatch` takes it, and every cancellation and selection takes it too. So the revocation read before the row lock still holds once the row is locked. The release before the settle is safe because revocation is permanent and the run offers no new dispatch while this one is queued.
- **Tests, red first:** a repeated cancel and the runner's settle, each reaching the target first behind a held target lock, both finish well inside the statement timeout, and whichever came second waits for the advisory lock (red on the old web order: the settle hit the statement timeout). The runner's settle and the switch's lock order both finish (red on the old runner order). Faults: the web's lock moved back, the runner's release moved after the row lock, the runner's decision lock removed, and the release removed each fail at least one test.

**2. Cancel on a waiting check (fixed).** A run that needs checking keeps `recovery_required` while its chosen check is queued, so the round offered no Cancel and called it "Needs checking".

- **Server, in `manualRunSnapshot`:** a revoked queued dispatch shows `stopping` whatever the journal waits for, a check included. A queued or running check keeps `recovery_required`, so the UI can tell a revoked check from one chosen after an earlier cancellation. Once the runner settles a revoked check, the dispatch is finished and the check is offered again; chosen again, it records the current cancellation version, isn't revoked, and runs.
- **UI (`RoundOutcome.tsx`, `Added.tsx`):** `activeCheck` is a run that needs checking whose dispatch is queued or running, which counts as activity. Only a queued check is cancellable (the coordinator's third pass). The heading says "Check queued, waiting for the writer check", "Check queued for the supervised runner" or "Checking results in InvenTree", the strip says "Checking now" for a running check, the waiting banner says the check starts, and the warning about unknown effects stays, on a revoked check too.
- **Tests, red first:** four component tests (waiting, queued, running and revoked checks) and a control for a settled check offered again; a server test in `supported-effects.functional.test.ts` waits a check on the writer, cancels it, sees `stopping`, settles it, sees the check offered again, chooses it and runs it once (red on the old snapshot). Each of seven UI faults fails a component test.
- **Decision:** a running check offers no Cancel: it is read-only and short, and nothing says a cancellation would stop it. A cancel sent while the check is queued can still land just after its claim, which is #1159's path.

**3. A claim as the stop arrives (docs only).** The stop check runs inside the claim's transaction, just before the claim, so a stop that arrives after it lets the claim commit and launch. The comments in `runner-lifecycle.ts`, `dispatch-wait.ts` and `attemptManualDispatch`, design D9 and its failure behaviour, and `execution/ARCHITECTURE.md` now say so: a stop seen before the claim's transaction writes the claim means nothing is claimed; a claim already under way may commit, and the runner waits for that attempt to end before it exits. Round 1's notes above ("a stopping runner claims nothing") are dated history and are left as written.

**Sequence test:** the sweep event now sends a cancel of one run while the sweep settles, so a repeated cancel races the settlement, and a cancel of an undecided run lands before or after the sweep reads it. The model takes which from the dispatch. A cancelled check isn't in the model: its runs are stock starts and resumes on the plain fixture, and a check needs the effects fixture and a faulted apply. The scenario test covers it. The `ci` and `deep` profiles passed.

**Impact check of the fixes:**

- Readers of the reordered locks: every path listed above; none now takes them out of order.
- Readers of the `stopping` state: `run-commands.service.ts` reads only `settled_complete` and `queued`, and recovery offers read the journal, not the reported state. `historyIssues` and the workspace read the execution snapshot, not this one. The UI's `needsAttention` and `roundSummary` still count a revoked check by its unknown effects.
- `readDispatch` now throws `manual_dispatch_binding_mismatch` before reading the row when the payload names no run; a missing dispatch with a good payload still throws `manual_dispatch_authority_missing`.
- `selectWorkflowDispatch` is a new joined read, listed in `table-ownership.json`.

**Written lines.** Measured as the #632 notes describe (`pnpm coverage frontend intake-server`, then `node tooling/test-obligations/written-lines.cjs --coverage coverage`). Before: 83 of 105 (79.0%). The run's reported state and wait reason moved out of `manualRunSnapshot` into `review/run-state.ts` (`reportedRunState`, `dispatchWaiting`), with a unit test of each case, and a component control covers a round being added beside a queued check. After: 100 of 118 (84.7%). Still run only by database tests: `selectionRevoked` (`cancellation.service.ts`), `revokedDispatch` in `runs.service.ts`, and `exitOnceStopped`'s default `process.exit`; `runner.service.ts` and `run-commands.service.ts` have SQL triggers, so the rule leaves them out.

### Coordinator's third pre-review pass (`b08676d1`), 2026-12-23T14:41+11:00

**Checked:**

- Every path's lock order against the documented one.
- The dispatch re-read after the source release: only the runner changes a dispatch's state, and the switch only shares the rows.
- A release that commits before a failed settle: the next pass repeats it safely.
- `reportedRunState` against the rule it replaced.
- The heading, strip and banner in each state.

**Found:** Cancel was offered on a running check, which opened a UI path to #1159 on a check that is read-only, short and shows no sign of stopping when cancelled. Fixed: Cancel is offered on a check only while its dispatch is queued. A running check keeps "Checking results in InvenTree" and "Checking now", without the button. The component test was changed first and failed on the previous UI. D9, the #1159 risk, the spec scenario and the round 2 notes above now say so.

### Merge of `origin/main` (`a968b202`: #1155, #1158, #1162), 2026-12-23T15:18+11:00

One conflict: `runs.service.ts`'s imports. This branch added `selectionRevoked`, and #1155 added `usesLocationDraft`; both were kept. Nothing on the branch, tests and fixtures included, uses what #1155 and #1158 removed or renamed. The search: every exported name and every identifier of six or more characters that their diff removes from `intake-server`, `contracts/src`, `media-decoder`, `frontend` and `test-kit` and that no longer appears on `main`, matched against this branch's own diff. There were 63 such identifiers, including `LegacyMediaRecipe`, and none appears. Comparing the branch's diff before and after the merge, every added and removed line is the same.

### Review round 3 (#1152 fix, reviewed `5eb42f8b..fc6d97e7`), 2026-12-23T15:18+11:00

The review model changed for this round: reviews still run through Codex, and the owner changed its model from GPT-6.2 Sol to GPT-6.3 Astra. The lock order and the shutdown text were found sound. There were three blocking findings and two older ones.

**1. Untrue labels (fixed).** `recovery_required` with a queued or running dispatch isn't always a check. An ordinary apply reads that way while a create's reply is outstanding (`effects-state.service.ts`, `authority.service.ts`), and a barcode resend or settle is queued the same way. "Checking results in InvenTree" and "Checking now" could therefore show during a real write.

- **Decision:** no new server field. The wording is true for all of them: "Request queued for the supervised runner", "Request queued, waiting for the writer check", "The runner is working on this round", the strip's "Working in InvenTree", and the banner's "The request starts once…". `activeCheck` is renamed `activeRequest`, and `Starts` takes `round` or `request`. The cancel comment no longer calls a running request read-only. Cancel stays on queued requests only.
- **Tests first:** a request waiting for the writer, a queued check, a queued barcode resend, a running check, and an apply with a create reply outstanding. Each fails on the earlier wording and asserts that no "Check queued" or "Checking" text appears.
- **Searched:** `git grep` for `activeCheck`, `Check queued`, `Checking results`, `Checking now`, `'check'` and `Starts` in `frontend/src`. All matches are in `RoundOutcome.tsx`, `Added.tsx` and their test, and all were changed. Round 2's entry above keeps its wording as history.

**2. Unscoped lock count (fixed).** The race test's `pg_locks` count now counts only a waiting advisory lock in the fixture's database with the run's dispatch-decision key, read as `readSupervisorHolder` reads its key.

**3. Positional type (fixed).** `run-state.test.ts` uses `ManualRunDto['state']`.

**4. and 5. Older defects (filed, not fixed).** #1172 (High): a barcode link's resend or settle chosen in the app is never claimed or settled. #1173 (Low): a waiting inspection of a completed run can't be cancelled. Both are in the design's Risks and the open items, with a TODO at the claim gate for the first and `TODO(#1173)` at the cancel's early return.

**Impact check:**

- Readers of the renamed predicate: `RoundOutcome.tsx` (heading, cancel, waiting paragraph, banner) and `Added.tsx` (strip); nothing else imports it.
- The server is unchanged, apart from the two TODO comments.
- The test query changes only what counts as a second waiter.
- Docs: design D9, the spec's check scenario plus a new scenario for a request under way, and the Risks now say "request". `ARCHITECTURE.md` speaks only of a revoked check being offered again, which is still true.

### Coordinator's pre-review pass (`8b0a6ac2`), 2026-12-23T15:29+11:00

The coordinator read three things:

- For every run state: the round's heading, the strip, the waiting banner and whether Cancel is offered.
- The race test's lock query: how it splits the advisory key into `classid`, `objid` and `objsubid`, and that it counts only the fixture's database.
- The merge's resolution of the `runs.service.ts` imports.

The pass found one thing: round 3's entry said the owner chose GPT-6.3 Astra in place of Codex. Only the model changed, and that entry now says so.

### Owner's decisions, 2026-12-23

- \#1172 is fixed in its own PR, after this one merges and before BI-042 is archived.
- Functional tests run only in CI, not locally. These were left to CI for this round:
  - `tests/execution/supported-effects.functional.test.ts` was stopped mid-run on the merge, so it has no local result.
  - `src/review/manual-runner.functional.test.ts` was not run.
  - `src/review/runner/runner.service.functional.test.ts` and `src/review/runner/dispatch-wait.dbos.functional.test.ts` ran on the merge `a27806f7` (6/6 and 4/4), before the rule arrived. Neither ran on `8b0a6ac2`.

### Review round 4 (#1152 fix, reviewed `8b0a6ac2`), 2026-12-23T15:42+11:00

Codex, on GPT-6.3 Astra, re-checked `8b0a6ac2` and found three blocking findings, all in Changes › Added and its tests. This is the second round to find untrue wording, so the class is now fixed by one rule rather than case by case.

**Rule (design D9):** the page says a result isn't known. It never says something is being checked, because an unknown result doesn't mean a check is under way. Naming how a result can be checked is fine.

**1. Affirmative claims (fixed).** Four places said a check was under way whatever the run was doing:

- the strip's "N being checked" pill, now "N uncertain";
- a stock line under a plan before `/4`, now "Packet B’s result isn’t known yet; it is checked by its import reference. It is never created again.";
- a matched `/4` stock line, now "Packet D’s result isn’t known yet. It is never created again.";
- a Part line, now "Its result isn’t known yet; it is never created again."

`checking()` is renamed `uncertain()`, and `beingChecked` is renamed `uncertainCount`. Their comments and the comments above `Added` and `RoundOutcome` follow.

**2. Whole-page test (added first, seen failing).** For each active snapshot, the rendered page, strip included, has no `/being checked|Checking|Check queued/i`; "needs checking" and "writer check" are allowed. The snapshots are a queued check, a check waiting for the writer, a queued resend, a running check, an apply with a reply outstanding, and a cancelled request. All six failed on `8b0a6ac2`.

**3. Real snapshots (fixed).** The shared fixture is replaced by `SNAPSHOTS`, built as `review/runs.service.ts` reports a `/4` run, with the server code cited beside the builder:

- The journal holds one unknown effect at most (`execution/authority.service.ts` `snapshot`, `execution/effects/link-recovery.ts`), and stock operations derive from the `create_stock` effects.
- A check has one unknown stock create with its PK.
- A resend has a confirmed stock create and its dependent unknown link, which names the item.
- An outstanding Part create has its stock create unsent, with no PK.
- While the dispatch is active, no effect offers a recovery (`review/supported-effect-result.ts`).

**4. Types (fixed).** The effect helper takes `SupportedEffectResultDto['kind']` and returns `SupportedEffectResultDto`, with no cast.

**5. Docs.** The `changes-commit` delta's requirement and its three scenarios now say the result isn't known yet. The main spec's "being checked by its import reference" (`openspec/specs/changes-commit/spec.md:62`) is left for the archive. The notes' timestamps for the third pass, the merge, round 3 and the round 3 pass were corrected to their commit times.

**Searches.**

`git grep -niE "being checked|beingChecked"` over the repository, archive excluded:

| Match                                                                                                        | Applied?                                                                |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `frontend/src/components/changes/Added.tsx:71`, `:113`                                                       | Yes                                                                     |
| `frontend/src/components/changes/RoundOutcome.tsx:66`, `:69`, `:164`, `:259`, `:262`                         | Yes                                                                     |
| `frontend/src/components/changes/Added.test.tsx:232`, `:505`, `:512`, `:531`, `:571`, `:601`, `:645`, `:693` | Yes                                                                     |
| `frontend/src/ManualWorkflow.test.tsx:263`                                                                   | Yes                                                                     |
| `openspec/changes/bi-042-write-to-real-inventree/specs/changes-commit/spec.md:25`, `:36`, `:48`, `:54`       | Yes                                                                     |
| `openspec/specs/changes-commit/spec.md:62`                                                                   | No: main spec, left for the archive                                     |
| `frontend/src/components/agents/useCredentialCheck.ts:75`                                                    | No: a credential check that is under way                                |
| `intake-server/src/agents/worker.md:97`                                                                      | No: a token being checked by the credential process                     |
| `docs/InvenTree API.yaml:38695`                                                                              | No: InvenTree's own API text                                            |
| `openspec/changes/bi-077-move-agent-profiles-to-stage-inputs/notes.md:209`                                   | No: another change's notes, about journals checked in its own flow test |

`git grep -niE "checking|check queued"` in `frontend/src`:

- In `components/changes`, the matches are "Needs checking" and "needs checking" (`RoundOutcome.tsx:74`, `:87`, `:107`, `:114`–`115`, `:193`, `:203`; `Added.test.tsx:359`, `:545`, `:876`), which the rule allows, and the test's own patterns.
- `RoundOutcome.tsx:97` says "The runner keeps checking and starts the request once the check passes". That is the writer check, which the runner does repeat, so it is not applied.
- The other 49 files are credential, connection and agent-status checks that are under way, or agents' own status text. None concerns a result in Added, so none is applied.
- No functional, feature or fixture file holds an Added expectation with this wording.

**Impact check:**

- `uncertain()` is read by the strip's count (`Added.tsx`), `needsAttention`, `heldByRefusal` and the warning for a cancelled request (`RoundOutcome.tsx`). Its counting is unchanged, so only the words differ.
- The renamed strip pill is asserted only in `Added.test.tsx`.
- The Part line text is also asserted in `ManualWorkflow.test.tsx`, and it was updated there.
- Server code is unchanged.

**6. The round's warning (fixed, after the coordinator read `4c5448ee`).** The warning said "Stock may have been created" on every round that needs checking. That says more than the run knows: an apply whose Part create is outstanding, and a resend whose stock is confirmed, need checking too. It now reads "InvenTree may have made a change this round hasn’t confirmed, or the original physical owner may still be active. Nothing is created again; …", which is true for a stock create, a Part create and a barcode link. The whole-page test now also checks that no active snapshot says "Stock may have been created"; it failed on `4c5448ee`.

`git grep -ni "may have been created"`, archive excluded:

| Match                                                                                | Applied?                                                                                         |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `frontend/src/components/changes/RoundOutcome.tsx:82`                                | Yes                                                                                              |
| `frontend/src/components/changes/Added.test.tsx:430` (`UNKNOWN_WARNING`), `:706`     | Yes                                                                                              |
| `frontend/src/ManualWorkflow.test.tsx:480`                                           | Yes                                                                                              |
| `frontend/src/components/changes/EffectOutcome.tsx:132`, `EffectOutcome.test.tsx:31` | No: "The new location may have been created" names the one effect that is unknown, which is true |

**7. An unsent Part (fixed).** `partStatus` fell back to "Its result isn’t known yet" for every Part output that isn't refused, deleted, usable or still waiting for an unstarted round. These outputs reach that fallback:

- `unknown`, in any state. The fallback is true here.
- `none` once the round has started. This covers a queued or running dispatch before the Part create is sent, `stopping`, and `settled_incomplete`. Nothing is unknown, so it now says "Not created yet", with a test of a running apply before its Part is sent.
- `confirmed` whose inspection found it `missing_or_changed` or `unavailable` (`recordUsable` in `execution/effects/state-rules.ts`). Its effect row says "Historical effect confirmed" (`EffectOutcome.tsx`, which names a record only for a new location or supplier), while the Part line said its result wasn't known, so the page contradicted itself. It is fixed too. It now says "Part 77 was created, but its latest inspection found it missing or changed." or "… couldn’t read it.", each followed by "It is never created again."

`partStatus` now branches on certainty, so "isn’t known yet" is reached only by `unknown`. The unstarted branch no longer also needs no PK and no verification, since an unsent Part has neither. A test table covers every Part output the server can report, with the exact line for each:

- `none`, before and after the round starts;
- `unknown`, never inspected, inspected missing or changed, and inspection unreadable;
- `confirmed`, never inspected, matching, missing or changed, and unreadable;
- deleted;
- refused.

Two rows failed first: the two `confirmed` rows whose inspection failed.

### Review round 5 (#1152 fix, reviewed `8b0a6ac2..415bf3cd`), 2026-12-23T16:30+11:00

Codex, on GPT-6.3 Astra, closed the count and the effect helper findings and left three blocking findings and one non-blocking.

**1. Impossible fixtures, for the second time (fixed by changing how they are built).** The Part tests set fields the server would not set together:

- a running apply reported `queued`;
- unknown and refused Part creates reported `settled_incomplete`;
- Part PKs and verifications were missing from their effects;
- a stock operation had no stock create or link effect.

`SNAPSHOTS`, `pending`, `waiting` and the Part table's hand-set fields are replaced by one builder, `fourthRound`, in `Added.test.tsx`. It takes the effects' journal states (a new Part's create or a reused Part, the stock create and the `/4` link), the dispatch state, the cancellation and any wait reason. It derives the rest as the server does, citing each source:

- the journal state (`execution/authority.service.ts` `snapshot`) and the reported state (`review/run-state.ts` `reportedRunState`, `dispatchWaiting`);
- `effect_certainty`, the stock operation and the stock ids;
- the Part output, with its PK and verification taken from the same effect (`recordUsable`);
- the link's item;
- the recovery actions: none while the dispatch is active, a verification for one attributed record, a resend for a link whose read-back found no owner, and a resume only off a run that needs checking.

The builder throws on a second unknown effect, on an effect sent after an unknown one or before its dependency was confirmed, on a refused create that is not unknown or has a record, and on an inspection or deletion with no record. At `6eb7f31a` a test checked three of these refusals (round 6 tests them all). No test overrides a derived field.

Every `ManualRunDto` fixture this branch added to `Added.test.tsx` now uses the builder: the waiting rounds, the requests, the Part lines, the settled check and the round being added. Fixtures already on `main` are left alone, since none shares a helper this changes: `confirmed`, `uncertain`, `lostFourth` and the refusal, deletion and attention rounds.

Run on derived states, the headings change in one place only. An apply under way before its Part is sent now reports `running` and says "Adding to InvenTree"; that test asserts it. No other line changed. On reading every active snapshot's page, no line was untrue, so no wording changed for this finding. One wording is left for the coordinator to decide. While a resend is queued, the unknown link's effect row says "Effect is unknown; no create retry is allowed". That is true, since a link is not a create, but it doesn't mention the queued resend.

**2. The warning promised more than the page gives (fixed).** "Each line below says how its result is checked" didn't hold: a matched stock line and an unknown Part line say only that the result isn't known. Under earlier plans, "each record is checked by its import reference first" held only for stock creates (`IMPORT_REFERENCE_PLANS`): a Part, parameter or attachment create is not found by import reference. Both clauses are dropped, and the warning now ends at "Nothing is created again." The whole-page test asserts that no active snapshot promises how results are checked, and all six snapshots failed on `415bf3cd`. `Added.test.tsx` expects the new ending. No spec or design text quoted the old clause (`git grep "says how its result is checked\|checked by its import reference first"`: only `RoundOutcome.tsx:80`–`81` and `Added.test.tsx:234`, both changed).

**3. A wrong quote in these notes (fixed).** Round 4 item 7 said the Part's effect row reads "Created new Part #77". It reads "Historical effect confirmed": `EffectOutcome.tsx` names a record only for a new location or supplier. The quote came from the coordinator's brief. Item 7 now quotes the real row and gives the contradiction in its terms.

**4. An inspection of an unfinished round shows as adding (filed as #1211, Low; not fixed).** An apply that confirms its Part and stops before its stock create is `settled_incomplete`. When the operator inspects that Part, the running dispatch is reported `running`, so the round says "Adding to InvenTree" and the strip "Adding now". It predates this change. `TODO(#1211)` sits at `STATES.running` in `RoundOutcome.tsx`, the one entry both labels read from that state, and the issue is in the design's Risks and the open items.

**Impact check:**

- The builder replaces fixtures only. The warning is the only page text that changed, and only its last clause.
- `checksByImportReference` is still read by the stock line, which does name the import reference.
- The notes' round 4 timestamp is corrected to its commit time (15:42).

### Review round 6 (#1152 fix, reviewed `415bf3cd..6eb7f31a`), 2026-12-23T16:50+11:00

Codex, on GPT-6.3 Astra, found no product problem and three blocking findings, all in the test builder and these notes. All three are fixed in tests and notes only.

**1. A Part deleted before its stock is created (fixed).** `withDeletedTargets` (`state-rules.ts`) marks a stock create that was never sent, and whose Part is proven deleted, as `target_deleted`. `supportedEffectResultState` then offers nothing. The builder offered a resume instead. It now sets `target_deleted` and no recovery on that stock create. A new test asserts that the round offers no resume and says "Not added: its Part was deleted in InvenTree." That test failed with the earlier builder.

**2. Labels, dependencies and inputs (fixed).** The builder now projects each effect as `runs.service.ts` `supportedEffects` does. The Part and the link come from the plan's effects, with labels from `effects-preview.ts` ("Create one shared Part", "Link the stock item to its intake barcode"). Their inputs and dependencies come from `partEffects` (`effects-plan.ts`) and `fourthEffects` (`fourth-effects-scope.ts`):

- Part: `name`, `category`, `tags`, and no dependencies.
- Link: `barcode` in the `bi1:` form, depending on the stock line.

The stock create is a plan operation, not a plan effect. It takes its lot's label ("Packet D"), with no dependencies or inputs. The builder's own ordering rule (`after`) is now kept apart from the DTO's `dependencies`.

**3. Refusals (fixed).** A table now tests every refusal the builder has:

- a second unknown effect;
- an effect sent before what it depends on is confirmed;
- a deletion of anything but the Part;
- a refused create that is confirmed;
- a refused create with a record;
- an inspection with no record;
- a deletion with no record.

Round 5's claim is narrowed to the three refusals tested at `6eb7f31a`.

**Field-by-field check of `fourthRound` against the server.** "Fixed" marks a field that differed and now matches.

The run (`review/runs.service.ts` result):

- `run_id`, `batch_id`, `approval_id`, `preparation_id`, `round_number`, `revision`, `cursor`: from the run's row and stream, so they are not derived from the journal. The `run` helper sets valid values.
- `approved_at`: from the row. Fixed: it was absent.
- `capability`: the preview's capability, `inventree-effects/1`.
- `state`: the journal state (`authority.service.ts` `snapshot`) put through `reportedRunState`, with `revoked` as a cancellation while queued.
- `effect_certainty`: over the stock operations and attachments. With no attachments it is the stock create's certainty.
- `confirmed_stock_ids` and `attributed_stock_ids`: from the stock create's certainty and PKs (`snapshot`).
- `cancellation_requested`: the journal's cancellation.
- `dispatch_state`, and `dispatch_waiting`, which is set only while the dispatch is queued and not revoked (`dispatchWaiting`).
- `operations`: one per stock create (`snapshot`), with the lot's label, quantity, Part label and location label from the preview. `recovery_allowed` is false for an effects plan.
- `part_attachments`: the preview's, none here. Fixed: it was absent.
- `attachments`: present for every plan but `bench-stock-plan/1`, and none here. Fixed: it was absent.
- `part_outputs`: one per plan Part, as follows.
  - `label`, `operation_key`, `part_subject_id` and `spec_sha256` come from the binding.
  - `certainty` and `remote_pks` come from the Part create, or are confirmed with the prior PK when the Part is reused.
  - `usable` comes from `recordUsable`, or is true for a reused Part.
  - `deleted` comes from the record's deletion.
  - `verification` comes from the Part create.

Each supported effect (`supportedEffects`):

- `operation_key`: the state's key. The builder uses fixed ids where the server uses `logicalEffectKey` and `linkEffectKey`. The page reads them only as keys, and the contract accepts any id.
- `part_subject_id`, `label`, `dependencies` and `inputs`: as in finding 2. Fixed.
- `kind`, `certainty`, `remote_pks`, `verification` and `rejected`: from the same state.
- `stock_item`: on the link, once its line has created one item (`lineItem`).
- `target_deleted`: as in finding 1. Fixed.
- `recovery_action`, following `supportedEffectResultState`:
  - nothing while the dispatch is active, or on a deleted target;
  - an unknown link with one PK gets a verification, or a resend once its read-back found no owner (`linkRecovery`);
  - any other effect sent with one PK gets a verification;
  - an unsent effect gets a resume when the run doesn't need checking. Only a link waits on its line for that (`withUnconfirmedDependencies`); a stock create has no such gate. Fixed: the builder used to gate the stock create's resume on its Part.
- Not modelled, since none arises in these rounds:
  - `conflict` and `key_owner`, which need a recorded conflict;
  - `manual_inspection`, which applies only to stage kinds and stock attachments;
  - `attribution_unreadable`.

Every round the builder returns now passes the `ManualRun` contract (`validate`), as `runs.service.ts` validates its own.

**Seen on the corrected fixtures, product code unchanged:**

- **Resume offered on a failed Part.** A Part confirmed and then inspected missing, changed or unreadable still has its stock create offered for resume ("Resume selected original effect: Packet D"). `stockCreateBody` (`effects-body.service.ts`) would send that stock to the Part, since it needs only a confirmed Part with one PK, not `recordUsable`. That is a server behaviour, and it is reported to the coordinator. **Decided by the coordinator, 2026-12-23:** not a defect. The stock create reads the Part again before it sends and stops if it is gone or no longer has its approved name, category and tags (`catalogueReads` and `mappingAllowsCreate`, `effects-preconditions.service.ts`), so that fresh read decides, not an older inspection. Only the comment above `recordUsable` was wrong: it said every use of a created Part asks it. The comment, `effects.md` and the design's state table now leave the stock create out.
- **Inspect offered on a deleted Part.** A deleted Part's own create still offers "Inspect known original effect", since `supportedEffectResultState` offers a verification for any create sent with one PK.

No line on the page changed.

### Pre-review pass (#632 fix, head `90bd1f8b`), 2026-12-23

The coordinator read the full diff.

**Checked:**

- `settleDeletedParent` reads the parent only for an unknown effect whose own verification isn't `matches`.
- Only `recordGone`'s deleted-record 404 settles an effect, and a settled effect is never resent.
- The Part image verification keeps to the Part the image was sent to.
- `part_missing` reaches the database CHECK, the contract, `supportedStates` and the Added view.

**Found:** nothing to change. #1153 is filed (Medium) for creates, which have the same defect.

**Tried in order to break it, by the implementer:**

- Seven Part read answers that prove nothing: 401, 403, 503, a dropped connection, the proxy's 404, another model's 404 and the unknown-route 404. Each leaves the effect unknown with its verification offered.
- The Part deleted before a write, between its calls and after it; a crash after the Part's read and before the settle is recorded; a second recovery after the settle; and unsent siblings on the same Part.
- 480 seeded sequences over `/3` and `/4` (`deleted-part-effects-sequence.integration.test.ts`), and Part deletions in the stock-line sequence (60 `mixed` and 40 `lost_links` seeds).
- These found no defect in the fix. Tracing the callers before it had found the Part image on a created Part, recorded in the #632 entry above.

### Round 1 (#632 fix, reviewed head `fcc05cc2`), 2026-12-23T01:31+11:00

Codex found one blocking finding; it is fixed.

1. **Blocking:** `settleDeletedParent` settled on any stored verification but `matches`, so a failed read of the attachment or a changed one, with its Part deleted, settled an effect InvenTree could still hold. The operator text said any copy was gone. An effect now settles only when InvenTree's deleted-record 404 answers both the check's own read of it and the read of its Part or stock item; a Part image, a field of the Part, needs the Part's alone. Each verifier returns that read, so a stored `missing_or_changed` is never taken as proof.
   - Accepting `unavailable` was not deliberate. It came with the `/4` attachment rule this fix extended, and no recording supports it.
   - A deleted parameter's 404 is not recorded. Its text is read from 1.5.0's source: `ParameterDetail` is the same view class as `AttachmentDetail`, whose 404 is recorded. If the real text differs, the fill stays unknown rather than settling wrongly.

**What stays unknown, and why:** a record of the effect's own that InvenTree still holds, or whose read proves nothing. An orphan that reads back as sent still confirms. The rest is a deferred limit in the design's "Risks and open decisions", as is an effect whose own record is deleted while its Part stays, which #1153 covers.

**Operator text:** "Not attached" and "Not written" became "No longer in InvenTree", since the write may have landed first. The rest is true in each case that settles, now that both records are proven gone.

**Impact check**, by `git grep` for `settleDeletedParent(`, `recordGone(`, `verifyPartAttachment(`, `verifyDatasheet(` and `recordPartAttachmentAssessment(` in `intake-server/src`, and for both reasons across the repository:

- Callers of the rule: the Part attachment, the stock attachment and the stage effects (datasheet, parameter, image) all pass this check's own read. A send with no check after it (a parameter) passes none, so it can't settle on that turn.
- `effects-preconditions.service.ts` also calls `verifyPartAttachment`, for an earlier run's transfer. It reads only the outcome and settles nothing; unchanged.
- `stock-attribution.service.ts` settles a link never sent on its item's 404. Nothing was written, so nothing can outlive the item; unchanged.
- Readers of the two reasons: `supportedStates` (not written, settled), the contract, the Added view and both migrations. The meaning is narrower and no reader changes.

**Pre-review pass, by the implementer.** Tried:

- Seven answers that prove nothing, to the effect's own read as well as to the Part's; a changed orphan; a wrong-bytes orphan; the record deleted first and the Part second; a stock photo left by its Part's deletion; and a check stopped between the two reads and the settle.
- The other model's 404 for each kind, such as a parameter's 404 for an attachment.
- A late write after both 404s: an attachment's or a new parameter's PK is known only from its reply, so its write has already landed, and an update of a deleted row or Part answers 404.
- 480 seeded sequences (240 seeds under each of `/3` and `/4`), with the effect's own record deleted, edited, unreadable or left on no Part between any two calls; and the old condition put back, which the sequence test fails on in `/3` and `/4`.

Found in the tests, not the fix: the fake's second Part deletion would have removed orphans, and the sequence generator reached none until a deletion and a misread write were made one event.

### Second pre-review pass (#632 fix, head `ee643ce1`), 2026-12-23

Made by the coordinator, on `ee643ce1`.

**Checked:**

- The proof comes from this check's own retained reply, not the stored label.
- `unavailable`, a 200 whose content changed and a 404 that doesn't name the record all stay unknown.
- A Part image needs only the Part's 404.
- All four calls pass their own read: the Part attachment, the stock attachment, and the stage effects' verification and send.
- The operator text is true in every case that settles.

**Found:** nothing to change. #1153 is widened from creates to every unknown effect whose own record was deleted, including attachments, datasheets and parameter fills.

### Round 2 (#632 fix, reviewed head `dec06e53`), 2026-12-23T03:05+11:00

Codex raised six findings. The coordinator triaged them; five are fixed here and one is a separate, older defect.

1. **An interrupted update with a known target strands.** Not fixed here: it needs no deletion, so it is #1157. `effects.md` said an update is attributed "even when its response is lost"; it now says a lost reply is, and a crash before the result is recorded is not.
2. **A Part proven deleted still read as ready and could take dependent writes.** Fixed. `provenDeleted` derives the deleted Parts and stock items from the run's own journalled reads and checks that answered the deleted-record 404, so the parent proof, the create's own check and any other re-read all count. `supportedStates` marks the create `recordDeleted` and each unsent effect on that record `targetDeleted`.
   - The create stays confirmed. The run's Part output says `deleted` and isn't `usable`, and a later round can't reuse the Part (`prior_part_unconfirmed`).
   - Unsent siblings are skipped by apply, refused by recovery selection and not counted by the cutover. The Added view says they never will be sent, so the run settles `settled_incomplete`.
   - Preparing with such a Part showed only Review's fallback, "The command was not accepted", which named neither the Part nor what to do. `ManualWorkspace.tsx` now has a message for `prior_part_unconfirmed` and one for `prior_record_unconfirmed` (a new location or supplier), which fell through too. Neither claims a deletion, since each code also covers a record inspected as missing or changed, one that couldn't be read and one never confirmed.
   - A deleted stock item had the same gap: after one photo settled, a second still offered a resume that could only stop. The same rule covers it.
   - RED: with the rule disabled, a parameter resumed after its new Part was proven deleted was sent and confirmed on no Part, and every unsent effect on a deleted Part still offered `resume_effect`, for created and existing Parts under `/3` and `/4`, and the Part read as usable. RED too: the Added view tests for the Part row, the stock line and the effect row.
3. **"Every plan version" overclaimed.** The spec delta, D6, `effects.md` and the code comment now name the kinds and versions: Part attachments under `/1`–`/4`; datasheet and parameter fills and Part images under `/3` and `/4`; stock attachments under `/4`. The `/1`–`/3` stock attachment, which goes through the earlier executor, is a limit in Risks, shown by a `/3` test.
4. **No flow-level regression.** `manual-runner.functional.test.ts`, which is registered, now takes a deleted Part through the HTTP API: the conflict, the Part's usability, no recovery offered or accepted for the unsent stock, an unchanged write count, and a later lot added on another Part.
5. **The fake couldn't delete a Part whose stock had `/3` attachments.** Fixed: they go with their items, as `deleteItem` already did. The `/3` limit test is its regression.
6. **The sequence test counted uploads in total.** It now matches each request to its planned effect (an upload by its artifact key), allows one, and allows none after the effect is confirmed, settled or barred by a deleted Part. A confirmed effect must also have its own request.

**Impact check**, by `git grep` in `intake-server/src` for `supportedStates(`, `logicalEffectKey(`, `'create_part'`, `partOperationKey`, `.verification`, `missing_or_changed`, `dependencyMet(`, `usable`, `confirmedPartPk`, `remote_pks` and `part_outputs`, and in `frontend/src` for `part_outputs` and `usable`. Readers that resolve or display a run-created Part:

- Changed, through `recordUsable`: `confirmedPartPk` (parameter, manufacturer, supplier, Part attachment and Part image), `runs.service.ts`'s Part outputs, `effects-plan.service.ts`'s reuse of a Part (and, with the same meaning as before, of a location or company), and `dependencyMet` for a stock attachment.
- Changed, through `targetDeleted`: apply's step loop, which also covers `stockCreateBody` and the effects that name their Part by PK.
- Changed, through `resumable`: Review's offer, `selectSupportedRecovery` and the cutover's pending-write check.
- Unchanged, because they verify or report something already sent: `sentCreateBody`, `targetPart` when verifying, `resolvedStockOperation`, `confirmedTransfer` and `snapshot`.
- Unchanged, because they read a run back and a refusal there would hide it: `requirePriorPart`. A round that reuses a Part deleted since is stopped by its stock line's own re-read, and that 404 then marks its effects.
- Unchanged: `linkRecovery` and the link's gate. A link never sent reads its item itself and settles as `link_item_missing`.

**Pre-review pass, by the implementer.** Tried:

- Each of the five effects as the one that proves an existing Part deleted, with the other four and the stock line unsent, under `/3` and `/4`.
- A created Part proven deleted by its attachment, its image, or its own create's check followed by the attachment's, with the parameter, image, attachment and stock unsent; and a resume selected before the deletion and dispatched after the proof.
- A Part deleted between two writes in one attempt: the second write's re-read stops it, and that 404 alone bars the rest.
- Two new Parts in one run with one deleted: the other's parameter, attachment and stock are still sent and confirmed.
- A verification of an effect already sent, after the Part's own create was found deleted.
- 480 seeded sequences (240 seeds under each of `/3` and `/4`) with the per-effect counts, whose default seeds now also reach an effect barred by a deleted Part.

Found: the parameter, manufacturer and supplier window, now #1160. The proof can't close it, since nothing has read the Part yet.

### Third pre-review pass (#632 fix, head `b68e1725`), 2026-12-23

Made by the coordinator, who read the whole diff `dec06e53..b68e1725`.

**Checked:**

- `recordUsable` and `resumable` at every reader, against the conditions they replaced.
- `targetDeleted` is set only on effects never sent, so a verification still runs.
- The skip in apply's loop, against recovery.
- Digests are checked before a 404 counts as proof.
- Existing, reused and created Parts, and stock items.
- A later lot moved to another Part still prepares.

**Found:** no code defect. The window the implementer reported is filed as #1160 (Medium).

### Round 3 (#632 fix, reviewed head `4c76b4e2`), 2026-12-23T04:15+11:00

Codex raised no code findings and one blocking docs finding.

1. **The docs left out the confirming outcome.** `effects.md`, D6 and the `apply-execution` spec said that no verification can match an effect once its Part or stock item is deleted, or that any other answer leaves it unknown. A record that InvenTree stored after the deletion, or that outlived its stock item, is confirmed when it reads back as sent, as Risks already said. All three places now give the same three outcomes: confirmed, settled as the conflict on both deleted-record 404s, or still unknown and verifiable. The comment on `settleDeletedParent` says so too.
   - The spec gained the scenario "Own record reads back as sent". No test verified such a record cleanly: the existing one changes it first, and the sequence test accepts either ending. `deleted-part-effects.integration.test.ts` now has one test for each kind that can outlive its Part ("… stored after its Part was deleted confirms when it reads back as sent"), under `/3` and `/4`, and `fourth-effects.integration.test.ts` has one for a stock photo left by its deleted item. All passed on the unchanged code.

**Search for the same claim**, by `git grep` for "no verification can", "can't match" or "succeed", "never succeed", "any other answer", "deleted-record 404", "outlive", "was deleted", `attachment_parent_missing` and `part_missing`, over the intake-server source, tests and docs, contracts, frontend, `docs/`, the TESTING guides and this change:

- Fixed: the three places above and the `settleDeletedParent` comment.
- Already right: Risks ("A record that outlives its deleted Part or stock item"), the state table's conflict row (it needs both 404s) and its "Record deleted, target deleted" row, `effects-state.service.ts`, `execution/ARCHITECTURE.md`, `schema.ts` and the Added view's conflict text, which is shown only after both 404s.
- Different cases: #1153's Risks entries and D4's link recovery, where the effect's own record is gone.
- Left as history: earlier rounds in these notes and task 8's mention of #632 in `tasks.md`.
- The TESTING guides and the fixtures README don't make the claim.

### Round 4 (#632 fix, reviewed `4c76b4e2..4eb23569`), 2026-12-23T04:20+11:00

Codex raised nothing blocking and two low test tidy-ups, both in `deleted-part-effects.integration.test.ts` and both fixed. No assertion or runtime code changed.

1. A comment said an attachment can't outlive its Part, and a test name said a record stored after the deletion "never settles as gone". The comment now says what the conflict reasons are, and the test is named for what it asserts: a changed record stays unknown until it is deleted too. Nothing else named that test.
2. A blank line was missing before `storedAfterDeletion`'s comment.

### CI, written lines (#632 fix, head `79a27015`), 2026-12-23

Every CI test job passed, and the Coverage job failed the written-lines rule: unit tests ran 36 of the 118 lines written (30.5%; the rule is 80%). The behaviour was covered by database tests, which the rule doesn't count. No runtime behaviour, rule, exclusion or gap changed; four gap entries went because their files now have a unit test.

- **Moved.** The pure rules over a run's states are now in `effects/state-rules.ts`: `fileExpectation`, `createdRecord`, `writtenTo`, `withDeletedTargets`, `resumable`, `withUnconfirmedDependencies`, `dependencyMet` and `recordUsable`. `effects-state.service.ts` keeps the journal reads.
- **Tested directly.** `state-rules.test.ts` and `supported-effect-result.test.ts` use one real `/4` plan that holds every effect kind on a created, a reused and an existing Part (`tests/support/effects-run-plan.ts`).
- **Tested on a fake pool.** `effects-state.service.test.ts`, `effects-body.service.test.ts` and `stage-effects-apply.service.test.ts` use `tests/support/fake-supported-journal.ts`. The real `loadRun` and `lockRun` check its rows and digests, a statement or column it doesn't know fails, and it says which paths it suits: it keeps inserts apart and doesn't add them to later reads.
- **Result.** 98 of 120 lines (81.7%), and 33 of 33 in the new file. Each of eleven deliberate faults, one at a time in the covered code, failed a unit test.
- **Still run only by database tests.** `effects-apply.service.ts`'s skip, the two attachment services' settle calls, the cutover, recovery selection, preparation's reuse of a Part or record, the run snapshot, and the Part image paths of `stage-effects-apply.service.ts`.

**Found while testing:** one large 404 page made a run unreadable. Fixed; see the next entry.

### Fourth pre-review pass (#632 fix, head `990723f2`), 2026-12-23

Made by the coordinator, who checked the rules moved to `state-rules.ts` against the originals, and every importer. The moves are unchanged.

**One defect, found by the coverage work and not by a review round.** `provenDeleted` threw `supported_result_authority_missing` for a 404 whose body the journal hadn't kept. The journal keeps no body over 64 KiB, and a file download accepts up to 20 MiB, so one large 404 page for a download (a proxy's, say) made every later state read of that run fail for good.

- **Fix.** Such a reply proves nothing. A reply with no digest is still refused, and every kept request and body is still checked against its digest.
- **Tests, red first.** `effects-state.service.test.ts` covers an oversized 404 alone, one beside a real deleted-record 404 in either order, and each kind of corruption. `deleted-part-effects.integration.test.ts` has an attachment whose download answers a 70,000-byte 404: the run still reads, the effect stays unknown and verifiable, and a later good check confirms it.

**Search for other readers that assume a kept body**, by `git grep` for `responseBytes`, `response_bytes`, `responseDigest`, `recordGone(` and `performSupportedRequest(` in `intake-server/src` and `migrations`, over every file this change touches:

- `deletedRecords`: already skips a missing body.
- `ownRecordGone` and `settleDeletedParent`: read the reply just received, not the kept one.
- `supportedStates`' own check of a create's reply: unchanged by this fix, and still refuses a missing body. Only downloads of an attachment or a Part image raise the 64 KiB limit, and those are journalled as reads or verifications. A larger reply to a create is recorded as a lost one.
- `conflictOwner`, `classifyScan` and `itemBarcodeHash`: older than this fix, and each already handles a missing body.
- The run snapshot, the reuse of a Part or record, the cutover and recovery selection read bodies only through `supportedStates` and `provenDeleted`.
- Migration `0081`: reads no body.

The written-lines figure is now 100 of 121 (82.6%).

### Round 5 (#632 fix, reviewed `4eb23569..0bff4474`), 2026-12-23

Codex raised no runtime finding. Three blocking findings and two low ones, all fixed; only a comment and a local name changed in runtime code.

1. **The fake journal took duplicate attempts.** It answered the previous-intent query with nothing, so two checks of one effect were both attempt 1. `fake-supported-journal.ts` now adds what is inserted to every later read and refuses a second intent with the same run, operation, kind and attempt, as migration `0010` does. The tests assert each check's attempt.
2. **Some seeded rows were ones the executor can't write.**
   - The fake no longer takes a certainty or PKs. It is given the request body and the reply, and works both out with `supportedResponseEvidence`.
   - `stage-effects-apply.service.test.ts` seeds nothing: each run sends its write through the real code, then checks it. The parameter update still loses its reply; the datasheet's upload is answered and the check after it is lost.
   - A created Part's reply repeats every field sent. The new parameter's reply names its row and nothing else. A settled conflict has the two deleted-record 404s that prove it.
   - New test: an upload whose reply is lost names no record to check.
3. **The stage transport ignored its arguments.** Each test now lists the calls it expects, with their arguments and replies, and the calls made must equal that list. An upload is compared by its decoded multipart. Each reply names the fake handler, fault or recording it follows, and the `part.part` create is marked as `/3` only.
4. **`settleDeletedParent`'s comment** called a parameter part of the Part. It now says what the conflict reports as lost, and the flag is `usesPartMissingReason`.
5. **The repository test** sorts the requests before comparing them, since the query fixes no order.

**Deliberate faults.** Thirteen, one at a time, run against the `0bff4474` tests and these. These tests catch all thirteen; the earlier ones caught only the last.

- Attempt always 1.
- The parameter check, the attachment check or the Part check reads another PK.
- The list or the upload names another Part.
- The update is sent to the Part's PK, or sends the whole row; the create is sent as an update, or with no value.
- An upload is confirmed by its own reply; a lost upload keeps a PK.
- A create is confirmed by a reply holding only a PK.

**Search for the same problems** in every test and fixture file this fix adds or changes (`git diff --name-only origin/main...HEAD`), reading each hand-written state, journal row and reply:

- `state-rules.test.ts`: a create with two PKs was `confirmed`, and a stock create had been sent after an unknown Part create. Both fixed.
- `deleted-parent.service.test.ts`: a Part image had an attachment's PK rather than its Part's, and one was unknown with a check that matched. Both fixed.
- `supported-effect-result.test.ts`: an effect settled as `part_missing` was still `unknown`. Fixed to `none`.
- `deleted-records.test.ts`: a 404 with no body was called a lost reply, which has no status. It is one too large to keep; renamed.
- The database tests and `part-effects.ts` run the executor against the owned fake and the real schema, so they can't hold such rows. The frontend fixtures are API results, and theirs are ones the server can return.

**What the fixes could break.** The fake pool and the plan helpers are used only by these unit tests. The plans' evidence digests changed to match real bytes, and no test pins them. The fake journal refuses a link, which it doesn't model.

The written-lines figure is now 102 of 121 (84.3%).

### Link resend and settle never claimed (#1172 fix), 2026-12-23

**Cause.** `retainDispatch` returned without claiming or settling a queued dispatch when the run needed checking and the selection wasn't verification only. `supportedVerificationOnly` accepts only `verify_effect`. A link's resend and settle are offered only while its result is unknown, so every one the operator chose was refused there, and nothing delivers a dispatch twice. The recovery tests called apply directly, so none went through the runner.

**Fix.** Under the decision lock, before the row lock, `neverRuns` says why a queued dispatch will never run, or that it may (design D9). A link choice may run while `linkRecovery` still offers it. One that will never run is settled, `dispatch_cancelled` or the new `dispatch_not_offered`, by the one path that already settled a cancelled dispatch. Apply's own checks are unchanged, so a resend is still sent at most once.

**Queued dispatches the gate refused:**

| Queued dispatch                                                                                    | Before                                                          | Reachable                                                                                                                     | Now                                                                                |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Link resend or settle the run still offers                                                         | Stuck                                                           | Yes: #1172                                                                                                                    | Claimed once the writer check passes; apply then decides from its own read or scan |
| Link resend or settle no longer offered                                                            | Stuck, or claimed and did nothing on a `settled_incomplete` run | Only if a killed runner's apply child records a reply after the next runner settled its dispatch and the operator chose again | `dispatch_not_offered`                                                             |
| Start, with a result unknown or the run complete                                                   | Stuck                                                           | No: a start needs an untouched run with no dispatch                                                                           | `dispatch_not_offered`                                                             |
| `resume_effect`, a stock resume or an attachment repair, with a result unknown or the run complete | Stuck                                                           | No in normal use: none is offered then, and the run offers nothing new while its dispatch is queued                           | `dispatch_not_offered`                                                             |
| A link choice mixed with anything else                                                             | Stuck                                                           | No: a request takes one kind of key, and nothing else is offered beside an unknown link but checks                            | `dispatch_not_offered` while a result is unknown                                   |

A check is claimed in every state, as before. A verify-only runner's refusal, the target-switch rules and the permanent refusals, which fail the workflow, are unchanged.

**Decisions:**

- A settle waits for the writer check too. It sends no write, but it runs in the writer process, its scan uses the write token, and a lost or unreadable scan settles nothing, so the operator would have to choose again. A waiting one can be cancelled.
- `finished`, not `interrupted`: an `interrupted` dispatch reports a settled run as needing checks, and this one sent nothing.
- The reason is decided once, before the source is released. Deciding again under the row lock could settle a dispatch whose source was never released.

**Searches:**

- `git grep linkRecovery(` in `intake-server/src`: Review's offer (`supported-effect-result.ts`), the selection (`effects-recovery.service.ts`), the journal (`effects-journal.service.ts`), and apply's resend, settle and re-check (`stock-attribution.service.ts`). The claim now uses the same rule; none of the others changed.
- `git grep selectSupportedRecoveryKinds`: `supportedVerificationOnly`, which reads only `kind`, and the new `selectedLinks`.
- `git grep 'launch: false'` in `runner.service.ts`: three returns, each after a settle or for a dispatch no longer queued.
- `git grep safe_code` and `safeCode`: `run-state.ts` shows only writer waits, so the new code reaches no page. `manual_dispatch.safe_code` has no list of allowed values.

**Impact check and adversarial pass:**

- Lock order: the source is still released in apply's own transaction between the decision lock and the row lock. The new reads take no lock.
- The runner loop's sweep reads dispatches the same way, so a cancelled run's dispatch that is no longer offered is settled there too.
- A dispatch already `running` when delivered again is settled for inspection, as before.
- A cancel in each gap between apply's requests was tried for both choices. Before the read-back or the settle's scan is authorised, apply stops with `recovery_authority_changed`, the link stays unknown and the source stays held (#1159, now reachable from these two choices). After it, with the scan answered, the run settles and its source is free. The link was sent at most once each time.
- Sent requests: a resend reads the item, links it and scans the key; a settle scans the key.

**Tests.** The three integration tests of the claim decision failed before the fix; the cancelled case already passed. The functional tests, and the link choices added to the runner's seeded sequence, are left to CI.

### Coordinator's pre-review pass (#1172 fix, `503e8454`), 2026-12-23T16:55+11:00

The coordinator read the rule (`stillOffered`, `linkSelection`), both callers of `readDispatch` (an attempt and the runner loop's sweep), the lock order and every kind of recovery the app can send.

It checked that no offered recovery can be settled as `dispatch_not_offered`. An attachment repair is offered only while its attachment is `none`, so the run isn't complete. A repair and a `resume_effect` are both refused while a result is unknown.

No findings.

### Review round 1 (#1172 fix, reviewed `415bf3cd..503e8454`), 2026-12-23T17:05+11:00

Codex, on GPT-6.3 Astra, found no fault in the claim gate or in what is sent. Its two blocking and two low findings are fixed.

**1. Scenarios that promised too much (blocking).** The resend and settle scenarios promised a send, or an unlinked settle, on the writer check alone. A lost link can land first, and a scan can be lost or unreadable. Each now states its conditions. The same check of the other text found:

- the third scenario said "a recovery its run no longer offers", but a check always runs. It now names the two link choices, and says when the source stays held;
- design D9 and `ARCHITECTURE.md` said no dispatch stays queued with nothing to deliver it again. A permanent refusal still leaves one so, and both now say it;
- the table above said a link choice is "applied once", and the text said the source is free after any cancel past the last request. Both now state the condition.

**2. States the journal can't hold (blocking).** `effects-recovery.service.test.ts` chose a check for a Part create that was never sent. The check is now of a confirmed create, the resume is of a location never sent, and a test asserts the run offers both. The other new fixtures, read the same way:

- `link-recovery.test.ts`: a link with a recorded conflict was still `unknown`, a confirmed one had a scan that found no owner, and sent effects had no create. Its selections mixed kinds, or named two links, which one request can't save. It is rewritten on one journal, in order.
- `dispatch-offer.test.ts`: paired selections with states they can't meet. The split in finding 3 removed the pairs.
- `runner.service.integration.test.ts`: the test of a queued start whose run already has a result is removed, since no sequence reaches it. `journalOffers` has the rule in a unit test, and no database test covers that refusal. In the late-scan test, the operator now chooses again while the child's scan is in flight, as it would happen.
- `manual-dispatch.ts`: `linkDispatch` and `chooseLink` go through the app's API and apply, and assert the offer they choose. No change.

**3. Repeated reads under the lock (low).** Each attempt at a start or recovery of an effects plan loaded the run's states twice. `selectedLinks` now tells a link choice from its kinds before it loads any state, and the journal's snapshot is read only when neither a check nor a link choice decides. The rule is two pure functions, `selectionOffered` and `journalOffers`.

**4. Lost and unreadable settle scans (low).** The design said both offer `verify_effect`. A lost reply keeps its intent and a `transport_loss` result but adds no assessment, so the settle is offered again. The design's table and `effects.md` now separate them. No test covered a lost one: the fake gains `scan_lost`, `fourth-effects.integration.test.ts` a test beside the unreadable case, and the `/4` sequence test the fault.

**Searches:**

- `git grep -n "stillOffered\|linkSelection\|LinkSelection"`: the two modules, the runner, their tests, design D9 and its state table, `ARCHITECTURE.md` and the entries above, which keep the earlier names as history.
- `git grep -n "scan_unreadable"`: the fake, its README, its own test, and the three integration tests that set it.
- `git grep -n "unreadable or lost\|Unreadable, or lost"`: the design's table and `effects.md`.

**Impact check:**

- `neverRuns` gives the same answer as before for every selection and journal state: a check always runs, a link choice follows its offer, and anything else follows the journal.
- A check no longer reads the journal before its claim, so a journal whose retained bytes are corrupt now fails in the check itself rather than before it.
- The lock order, the release before the row lock and the settle are unchanged. Both callers of `readDispatch` use the same path.
- `scan_lost` changes no existing fault. Adding it to the sequence test's list changes what its seeds generate.

### Coordinator's pre-review pass (#1172 fix, `fe0ffec6`), 2026-12-23

The coordinator compared the split rule (`selectionOffered`, `journalOffers`) with round 1's version for checks, link choices, starts, resumes and repairs, on every journal state. The outcomes are the same. No findings.

### Review round 2 (#1172 fix, reviewed `230fb8fd..fe0ffec6`), 2026-12-23

Codex found no fault in the code and two sentences to correct. Both are fixed.

**1. A lost settle scan does leave records (blocking).** Round 1's text said nothing is recorded. The scan's intent and a `transport_loss` result are kept; only the assessment is missing. `effects.md`, the design's table, round 1's entry above and the test's title now say so.

**2. The resend scenario still promised too much (blocking).** "Nothing else outstanding" allowed a line that settled unlinked, which leaves the run `settled_incomplete`. The scenario now needs every other operation and attachment to be confirmed.

**Search:** `git grep -i "records nothing\|recorded nothing\|nothing is recorded\|nothing new is recorded"` in `intake-server`, `docs` and this change. Two more were wrong: `effects.md` and the design's state table said an item read that finds another barcode after a sent link "records nothing", but the read is kept, and it is what stops a resend. Both now say "records no conflict". The others, in the agent, capture and event code and design's note on a lost database, are about other records and are true.

**Written lines.** Against `415bf3cd`, the unit tests run 12 of this fix's 14 written lines (85.7%). The two left are where `selectedLinks` loads a link's states. The fake journal holds no link, so only the database tests reach them.

### Merge of the final #1152 fix (`fd7b8374`), 2026-12-23

Three files conflicted: these notes, `gaps.txt`, and `link-recovery.test.ts`, which #1205 also added on `main`. Its tests of `linkRecovery` are kept, and this branch's own tests of the same function are dropped. The tests of a dispatch's link choices are kept, on its helpers. #1172 stays out of the open items and the design's Risks. #1159's entries now say that a link's resend and settle can reach it.

**Page wording from the #1152 fix, read again now that a resend and a settle run:**

- Queued, waiting, running and cancelled: the heading, strip, banners and cancel text are true of both.
- A settle's result is recorded just before the runner finishes its dispatch. In that moment the run is unfinished with a running dispatch, so the round says "Adding to InvenTree" and the strip "Adding now". The same can happen after a resend when another effect was never sent. This is #1211's case, and those labels predate both fixes.

### Sync and archive (task 9), 2026-12-23

- **Drift.** Five of the seven main specs changed after the plan (`3dac5d591`), through the archives of BI-022, BI-040, BI-065 and BI-069 and two feature PRs (#704 and the structured logging one). The deltas had been rebased onto each as it landed. A word-level comparison of the sync with `main` shows only wording this change replaces.
- **Overlap.** Before the sync, `pnpm openspec:overlap` reported four requirements also changed by BI-043. BI-043 is planned on this change's text and syncs after it (its task 9), so the order was settled. BI-011, BI-033, BI-050, BI-071, BI-072 and `load-inventory-details-on-demand` touch the same capabilities but other requirements.
- **Sync.** One rename, 14 modified and 11 added requirements. Afterwards the check found all 26 operations applied and no conflict. The `inventory-target-protection` Purpose, edited by hand, now also names a server the operator has designated.
- **Scenario renamed.** "Owned fake moves to the fourth version" is now "Owned fake on the current version", here, in the main spec and in BI-043's delta. BI-043 had renamed it for `/5`, which the CLI refuses as a dropped scenario.
- **Tasks.** 1.8, 4.5, 5.7, 6.5, 7.6 and 8.6 are ticked on the evidence of #596, #613, #649, #1145, #687 and #1150: each was reviewed, green and merged. 8.4's evidence was on #1150 but not collapsed; it is now.
- **Issues filed for limits that had none:** #1244, #1245 and #1246, and #1248 from review round 1.

### Coordinator's pre-review pass (archive, `7767a88b`), 2026-12-23

- **Readers.** The impact report named every moved or synced file. Links to the old path were repaired in `ARCHITECTURE.md`, BI-011, BI-043 and BI-082. The two source edits are TODO comments.
- **Tried.** The overlap check for BI-043 and strict validation of BI-011 and BI-043 after the move: one dropped-scenario refusal, fixed by the rename above. The backlog validator on the Done record: it needed a `delivery` block and quoted text, both fixed. A block-by-block comparison of the sync: every requirement equals its delta and no other changed.
- **Searches.** `git grep "changes/bi-042-write-to-real-inventree\|\.\./bi-042-write-to-real-inventree"`, the renamed requirement's old name, and every code name in the deltas that the source lacks. None was left.

### Review round 1 (archive, reviewed `63914b42..7767a88b`), 2026-12-23

GPT-6.3 Astra found six blocking points, no lost requirement among them. All are fixed.

1. **A refused designation can leave a deployment.** The spec said it creates nothing. That holds for the checks, but not when publishing the activation fails. The requirement now says so, with a scenario.
2. **Approve can omit the server's name.** The button falls back to "InvenTree" until the header's connection request answers. The spec now says so, and the gap is filed as #1248.
3. **The read-only mock writes nowhere.** The connection status scenario said `owned_test` for any mock. Fixed here, in the main spec and in BI-043's delta. Readiness's scenario already said "writable mock".
4. **The drift note was wrong.** It compared from a later commit than the plan. Corrected above.
5. **The pre-review pass wasn't recorded.** It is now, above.
6. **A reference and two owner links were missed.** BI-049's design named the delta by a bare path, which the link searches didn't match. A search for `bi-042-write-to-real-inventree` alone, in every active change, `docs` and the packages, shows no other path; the rest name the change.

### Coordinator's pre-review pass (archive, round 1 fixes), 2026-12-23

- **Checked against the code.** `writeActivation` runs last in `designate`, after the deployment is recorded, and `designation.functional.test.ts` completes the same designation after a refused gate. `applyTarget` returns `none` with no deployment ID, which `stack.cjs` omits for any read-only target. `approvalDestination` falls back to "InvenTree".
- **Siblings.** `git grep "owned_test"` in the specs: readiness's scenario already named the writable mock. `git grep "in one step\|create nothing"` in the main target specs: no other claim about designation. It didn't cover BI-043's delta, which still had one (review round 2).
- **Tried.** The block comparison again for all seven specs, and strict validation of BI-043 and BI-049. No finding.

### Review round 2 (archive, reviewed `7767a88b..838b662f`), 2026-12-23

GPT-6.3 Astra found five blocking points: spec text that says more than the code does, as in round 1. Two rounds of one class, so single sentences are no longer fixed one at a time. The rule: **every claim in a requirement this change synced has code that makes it true, or an open issue.** All 25 modified and added requirements were checked against `838b662f`, claim by claim: the coordinator took the target ones, and two agents who know the code took the rest, read-only.

**Round 2's five points, all fixed:**

1. A publish that fails after the activation is linked still reports a refusal. The requirement no longer promises otherwise, and #1249 tracks the wrong report.
2. BI-043's designation text still said "in one step". Corrected there.
3. The read list left out reads the transport has.
4. The stock plan's create checks for an owned target, not a capability.
5. The reply comparison has exceptions the spec didn't name.

**Also corrected by the check:**

| Capability                                          | Claims corrected                                                                                                                                                                                                                                                                                                                                                    | Evidence                                                                                                                                                                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inventory-target-protection`                       | The writer's roles as InvenTree names them; where the writer token is used; the identity check is itself a request; Part image paths; what the health and token checks read                                                                                                                                                                                         | `REQUIRED_ROLES`, `checkServer`, `requireDesignatedWriter`, `qualifiedMediaPath`, `verifyCandidate`                                                                                                                               |
| `apply-execution`                                   | What precedes a plan's refusal; which `/2` runs block the switch; what a run may look up by its own key; the list of recoveries; a scan before a create against one after a link; what an item read settles; the order of a link's recoveries; reply comparison; a photo after its lot is restored; effects with no known key; unsent effects that keep their offer | `runner.service.ts`, `cutover.service.ts`, `attachment-apply.service.ts`, `effects-recovery.service.ts`, `stock-attribution.service.ts`, `link-recovery.ts`, `effects-evidence.ts`, `deleted-parent.service.ts`, `state-rules.ts` |
| `changes-commit`                                    | The default ticks stop at 10 lots; which rows and records link; the test-target note's place; the server a lost create names                                                                                                                                                                                                                                        | `ReadyToAdd.tsx`, `RoundOutcome.tsx`, `approval-target.ts`                                                                                                                                                                        |
| `app-settings`, `header-connection-status`          | A stale token check reads Unavailable; nothing is said about writes before the connection is read                                                                                                                                                                                                                                                                   | `ApiTokenRow.tsx`, `approvalSentence`                                                                                                                                                                                             |
| `approval-preparation`, `operations-backup-restore` | None: every claim held                                                                                                                                                                                                                                                                                                                                              | `stage-plan.service.ts`, `fourth-effects-scope.ts`, `readiness.ts`                                                                                                                                                                |

`effects.md` and `linkRecovery`'s comment made the same claim about a link's recoveries, and are corrected.

**Defects the check found, filed with a TODO at each site:** #1249 (Low), #1250 (Low, goes with BI-011's PR-K), #1251 (Low, a lost create doesn't name the record to look for), #1252 (Low, a refused gaps fill links to Capture), #1253 (Medium, Dev mode always says approvals write only to the test InvenTree) and #1254 (Low, a configured server reads as not configured until the connection is read). The spec states the intended behaviour for #1251, #1252 and #1254.

### Coordinator's pre-review pass (archive, round 2 fixes), 2026-12-23

- **Checked.** The agents' main evidence was read again before their wording was used. One proposed sentence, that a reply never confirms a file, was left out: a company created with a logo is confirmed by its reply.
- **Siblings.** BI-043 modifies five of these requirements, and its text has each correction that applies. `git grep "in one step\|reaches only\|sends something new"` over the specs, active changes, docs and packages leaves no other claim about these behaviours.
- **Tried.** The block comparison (25 requirements, none different), strict validation, and the overlap check for BI-043. The code edits are comments only.

### Review round 3 (archive, reviewed `838b662f..d82d80c0`), 2026-12-23

GPT-6.3 Astra found six blocking points, all fixed. Four are text beside a corrected requirement that no longer agreed with it, two are corrections still too loose.

1. **The writer's identity read was exempt in one requirement only.** The rule is now stated once, in "Apply one committed intent per actual request": that read comes before the claim, changes nothing and isn't one of the run's requests. "Apply single physical writer", "Apply external activation gate" and the four writer scenarios use the same words. The first three are new to this change's delta, which now has 17 modified requirements.
2. **An unreadable settle offers a check again.** The requirement, `effects.md` and `linkRecovery`'s comment now speak of the latest read-back.
3. **Unticking prepares again only when a preparation is shown.** The scenario starts from one.
4. **Tag case is ignored only between wholly ASCII tags.**
5. **A held photo can be released by a later matching check.** `effects.md`, BI-082 and the open items now say so.
6. **The six new issues were missing from the open items.** Added.

### Coordinator's pre-review pass (archive, round 3 fixes), 2026-12-23

- **Checked against the code.** `attemptManualDispatch` runs the writer check before `retainDispatch` claims. `linkRecovery` compares the latest receipt only. `ReadyToAdd` prepares on a tick only when a preview exists. `asciiTagKey` folds only wholly ASCII names. `recordUsable` reads the latest verification.
- **Siblings.** Every line with "any request", "any HTTP request", "sends nothing", "nothing sent" or "no request" in the four apply and target specs and in BI-043's and BI-011's deltas. The rest are about one effect, the transport, the designation command or the launcher, or are covered by the rule in point 1. `git grep -i "nothing releases"`: only the two corrected places.
- **Tried.** The block comparison (28 requirements, none different), strict validation of BI-011, BI-043 and BI-049, and the overlap check. No finding.

### Review round 4 (archive, reviewed `a6d325d2..4323232a`), 2026-12-23

GPT-6.3 Astra found three blocking points, all fixed.

1. **A lost settle reply keeps the settle on offer.** The requirement now speaks of the latest recorded read-back, and says what an unreadable and a lost reply each do.
2. **`linkRecovery`'s comment was still too loose.** It repeated the rule for the third time in different words. It no longer does: the code states the rule, and `effects.md` and the requirement give it in full.
3. **BI-082 named `dependencyReady`, which is now `dependencyMet` in `state-rules.ts`.**

### Coordinator's pre-review pass (archive, round 4 fixes), 2026-12-23

- **Checked against the code.** `readBack` returns before any assessment when a scan has no reply, and records `unavailable` for an unreadable one; `noOwnerAfter` compares the recorded receipt with the latest link and with the item read that stopped a resend.
- **Siblings.** Every file and code name that BI-082 and `effects.md` cite was looked up in the source. None is missing.
- **Tried.** A settle whose scan is lost, unreadable, unowned, or names this or another item, read through the requirement and then through `linkRecovery`: they agree.

### Review round 5 (archive, reviewed `4323232a..f57e11d3`), 2026-12-23

GPT-6.3 Astra found one blocking point: "Resent link lost again" said that selecting a settle settles the run, though a settle whose scan is lost or unreadable doesn't. The scenario now needs the scan to find no owner. The coordinator read the other link scenarios for the same assumption; each already names what its scan or read answers. This one-clause fix and a merge of `main` were not reviewed again.
