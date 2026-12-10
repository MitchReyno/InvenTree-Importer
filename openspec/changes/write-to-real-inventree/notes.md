# Implementation notes

Task 1 (PR-A, #596) recorded InvenTree 1.5.0's write behaviour on the local stack as fixtures. Tasks 2 and 3 (PR-B, #608) add the designated profile, capability gates, designation command and writer identity check. Task 4 (PR-C) makes the owned fake answer as InvenTree 1.5.0 for `/4`. Tasks 5–9 remain.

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

## Unexpected challenges

- **2026-12-11T04:38+11:00, task 1:** The shared local stack was already running for other work, so it was not reset to a fresh seed as task 1.1 says. The recording created its own category, location and Part, named `bi042-recording-<run>`, and wrote nothing else. The fixtures pin the PKs it got.
- **2026-12-11T05:10+11:00, task 1:** Task 1.2's scan "plugin match" case can't be produced locally: the stack has only the built-in barcode plugin, which answers both InvenTree's own barcodes and `bi1:` keys. D4 treats any other plugin as unreadable without a recorded example.

- **2026-12-11T06:22+11:00, task 4:** A barcode reply's item is not the detail read. `barcode_scan_hit.json` and `barcode_link_taken.json` serialise it without the counts a `GET /api/stock/<pk>/` annotates: `allocated`, `child_items`, `installed_items` and `tracking_items` are null and `expired` and `stale` null, where the read has numbers and booleans. The fake builds each from its own recording, and the replay test caught the first version that reused the read.

## Decisions made during implementation

- **2026-12-11T05:17+11:00, task 2 (PR-B):** The per-kind capability gates (D7) live in a table beside the effects manifests, not inside them, because each manifest's digest is sealed in retained approvals and must stay byte-for-byte.
- **2026-12-11T04:38+11:00, task 1:** The fixture test reads the API yaml by indentation instead of adding a YAML parser dependency for one test. It checks that each request is a schema operation with a declared success status or a listed deviation. It does not validate reply bodies against the schema; it pins the reply facts later tasks rely on case by case.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** Deployment checks now also require the target's profile to match the deployment's capability, so a designated capability can't run against an owned profile or the reverse.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** The new refusal codes are internal to the operator command and the runner, so no contracts change was needed. A missing argument or parse error prints only `designation_failed`.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** The writer's roles are read from `GET /api/user/me/roles/`, as D2 says; 1.5.0 also serves `/api/user/roles/`.

- **2026-12-11T06:22+11:00, task 4:** A request the recordings don't cover gets 501 `{"fake_unmodelled": "<reason>"}` under the 1.5.0 behaviour, not a guessed answer. That includes a missing or non-`Token` header, any write with the reader token except a scan, stock create fields other than `part`, `quantity`, `location`, `barcode` and `tags`, a read or link of a missing item, an unlink of an unkeyed item, InvenTree's own JSON barcode, attachment model types other than `part` and `stockitem`, and a parameter create whose `model_type` isn't `part`.
- **2026-12-11T06:22+11:00, task 4:** Stock replies leave out `part_detail`, `location_detail`, `location_path` and `supplier_part_detail`: the fake holds no Part or location records to fill them. Every other recorded key is present, and the replay test compares every value except PKs and what a fresh record changes: its key hash, upload date, file name and size.
- **2026-12-11T06:22+11:00, task 4:** An unknown token gets the recorded 401 on every `/api/` path, not only the three recorded ones, because DRF authenticates before any view runs. The fake knows a writer and a reader token, answering `/api/user/me/` and `/me/roles/` with the recorded `intake-writer` and `intake-reader` bodies. `manualFixture({ fourth: true })` gives the runner the writer token and the web the reader's.
- **2026-12-11T06:22+11:00, task 4:** Attachment downloads under `/media/attachments/` are served with the uploaded bytes although no recording covers them (see the plan change above): D6's confirmation needs them, and the fake can't record what the local stack doesn't serve. Task 7's recorded token download replaces this assumption. `is_image`, `thumbnail` and the uploader keep their recorded values; the fake doesn't model image detection.
- **2026-12-11T06:22+11:00, task 4:** New faults, all on the existing `fake_control` row: `link_lost` (the link is stored, its reply lost), `scan_unreadable` (503), `key_taken` (before a scan or link of a free key, a new item on Part 29 takes it), `stock_two_rows` (one item stored, two rows listed) and `attachment_drop` (upload stored, reply lost). `drop_response` and `read_unavailable` keep their meanings for the `/4` routes.

## Open items

- #592: CLI evidence uploads send a dotted `model_type` that 1.5.0 refuses. It is outside this change and marked with `TODO(#592)`.
- #607: the apply gate's witness and writer-claim files are written in place, so a crash can leave a partial file that blocks apply until repaired by hand. It is merged behaviour outside this change, marked with `TODO(#607)`.
- For task 5 (PR-D), from task 4:
  - The `/3` executor sends a parameter create with `model_type` "part.part" (`effects-body.ts`). 1.5.0 recorded only "part" being accepted, and refuses a dotted attachment model type, so the `/4` fake refuses "part.part" as unmodelled. `/4` must send "part", or record that 1.5.0 accepts "part.part".
  - The fake's Part image `PATCH` and parameter create replies keep the `/3` subset of fields (`pk`, `name`, `image`; `pk`, `template`, `model_type`, `model_id`, `data`); the recordings return the full records. A `/4` decoder that reads more must extend the fake from `part_image_patch.json` and `parameter_create.json` first.
  - `review/runner-config.ts` refuses an owned profile holding `owned-fake-effects/4` (`effectsCapable`), so the `/4` fixture writes a runner config no runner can load yet.
- A full "run stays queued" scenario test and a designated runner using `mediaBlobRoot` wait for task 5's `/4` plan.
- Cross-tool duplicates between `invimport:` and `bi1:` keys (deferred limit; design "Risks and open decisions").

## Review rounds

### Round 1 (PR-B, reviewed head `015d5930`), 2026-12-11T05:36+11:00

Findings and fixes:

- **B1 (blocking): a reused gate left a designation that could never finish.** An existing gate holding another deployment's `activation.json` let the transaction commit and then refused the activation, so every rerun said `designation_exists`. Fix: a first designation checks the gate without writing (absent under an existing parent, or a private directory of ours holding at most an empty `witnesses/`, else `designation_gate_refused`) and refuses a claim path another target holds (`designation_gate_in_use`). The gate is created only after the commit. Migration 0069 adds a trigger, `claim_root_bound_to_another_target`, keeping a claim path to one target. It is a trigger with an advisory lock, not a unique index, so a database that already shares a path still migrates.
- **B2 (blocking): a partly written `activation.json` read as a finished designation.** Fix: `publishExclusive` in `ownership.ts` syncs a temporary file, hard-links it into place (failing if the path exists), removes the temporary name and syncs the directory, so the activation is whole or absent. Witnesses and the writer claim still use `durableExclusive` (see the impact check).
- **M1: some checks ran after the gate existed.** A missing context, an origin another target uses and hosts `isDesignatedOrigin` accepted but the 0069 trigger refused (`https://[::1]`, `a_b.example`) ended as `designation_failed` with the gate left behind. Fix: those checks now run before any write, with codes `designation_target_refused` and `designation_origin_in_use`. A concurrent claim that slips past them maps the trigger errors to the same codes. `isDesignatedOrigin` now uses the trigger's host pattern.
- **M2: capabilities were still compared directly.** `approve-preparation.ts` uses `stageEffectsAdmitted`. `review/effects-plan.ts` takes stage and record content from the gate table and the plan version from `effectsVersionFor(capability)`.
- **M3: the README designation steps were incomplete.** They now say the runner's user must own the gate and activation, the runner must name the exact recorded claim path, and how to run under Compose (no designation service yet).
- **M4: the identity reads didn't refuse a token echo.** Designation and the runner identity check now read with `refuseEcho`. An echo is `designation_token_echoed` for designation and `writer_identity_unreadable` for the runner.
- **M5: the ready line named owned fakes.** The runner now prints `Bench Intake manual runner ready (<profile kind>).`. Readers match on "manual runner ready".
- **M6: test gaps.** Refusal tests now assert the gate directory is absent. The read-only-gate crash stand-in is skipped as root. The scripted server returns 401 to an unknown token on every path, `GET /api/` included.

Pre-review impact check:

- **Readers of changed state.**
  - `executor_target_claim` (search `executor_target_claim` in `intake-server/src` and `migrations`). Readers: `boundClaimRoot` (writer check, effects switch, designation rerun). Writers: `requireWriterClaimLocation` (first owned writer), `cutover-bind.ts` (trusted bind for retained deployments) and designation. The new trigger applies to all three writers: a writer or trusted bind whose gate path another target already claims is now refused rather than sharing it. No existing test binds one path for two targets.
  - `activation.json`. Readers: `ExternalGate.activation`/`check` and the designation rerun's existence check. The publish leaves only a dot-named temporary file in the gate root after a crash. The gate reads only `activation.json`, `witnesses/` and `writer/`, so the leftover is ignored. The rerun test covers it.
- **Sibling call sites.**
  - `durableExclusive(` matches `ownership.ts` witness (184) and writer owner (202). They keep exclusive in-place writes: a partial witness or owner file fails closed (the gate refuses to parse it), and changing them is outside PR-B. This is reported to the coordinator for a known-issue decision.
  - `refuseEcho: true` matches `read-target.ts` (2) plus the two new identity transports.
  - `isDesignatedOrigin` matches `designate.ts`, `runner-config.ts` and `transport.ts`'s `designatedTargetWritable`. All three now admit only what the trigger admits.
  - Direct capability comparisons (search `=== STAGE_EFFECTS_CAPABILITY`, `capability === '`, `!== STAGE_EFFECTS_CAPABILITY`). Matches:
    - `approve-preparation.ts` ×2 and `review/effects-plan.ts`: fixed.
    - `cutover-policy.ts:66`: kept; it is a cutover identity check, not a kind gate.
    - `effects-plan.ts` `effectsCapable`: kept; it tests for a plan version.
    - `apply.ts:83`: kept; it checks the media capability.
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

- **Readers of changed state.** The trigger change only skips its check for a target that already has a row, which `ON CONFLICT` then leaves untouched. A first insert for a new target still takes the lock and the check. The three writers (`requireWriterClaimLocation`, `cutover-bind.ts`, designation) were rerun in the designation, effects-cutover and dev-retained-grants PG files.
- **Sibling call sites.** Search `/var/lib/intake/apply` in `tooling/deployment` and `intake-server/src`: the Apply service compose file, the Apply and `apply-upgrade` README steps (unchanged, correct for owned Apply), and the designation step (fixed). No code names the designated path.
- **Moved steps.** None.
