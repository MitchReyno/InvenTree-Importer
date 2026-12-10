# Implementation notes

Task 1 (PR-A, #596) recorded InvenTree 1.5.0's write behaviour on the local stack as fixtures. Tasks 2 and 3 (PR-B) add the designated profile, capability gates, designation command and writer identity check. Tasks 4–9 remain.

## Changes to the plan

- **2026-12-11T04:38+11:00, task 1 (PR-A):** A 1.5.0 barcode link to an item that already has a barcode replaces it and returns 200. Design D4 now reads the item before every link and resend: an empty `barcode_hash` allows the link, the MD5 of the run's own key goes straight to the read-back, and any other hash is a conflict. The `apply-execution` delta adds "Apply links only to unkeyed items".
- **2026-12-11T05:10+11:00, task 1 (PR-A):** The planned miss criterion ("no `plugin`") was wrong: every recorded miss carries `plugin` "None", and a hit comes from `InvenTreeBarcode`. D4 and the "Scan answer that proves nothing" scenario now state the recorded shapes.
- **2026-12-11T04:38+11:00, task 1 (PR-A):** 1.5.0 refuses uploads over 10 MiB, while the app bounds attachments at 20 MiB. Design D6 and a new `approval-preparation` requirement, "Attachments within the server's upload limit", block larger files at preparation. BI-043's archive bound moved to 10 MiB to match.
- **2026-12-11T05:10+11:00, task 1 (PR-A):** A stock create echoes `tags` but never stores them, with or without `?tags=true`; a `PATCH` stores them. An earlier reading of the create reply alone had suggested the opposite. BI-043 design D3 now states the recorded reason for its separate tags step. A Part create does store tags, so `/4`'s new-Part tags are unaffected. The sequence also records BI-043's planned `PATCH /api/stock/<pk>/?tags=true` storing tags on a fresh untagged item.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** Designation takes a `--reader-token-file` as well as the writer's, because the separate-writer check needs the read token's user. Design D2 now lists it.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** Designation creates the empty gate before the transaction rather than after, so the transaction can bind the gate's location (`executor_target_claim`) and a second activation can't appear in another gate. An empty gate grants nothing. Design D2 now gives this order.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** PR-B's migration admits only `inventree-effects/1` with build `bench-effects/4`. `owned-fake-effects/4` is added by task 4, which provisions the `/4` fake; task 4's scope now says so.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** The activation field is `targetClass`, matching the file's existing camelCase fields; the state table now says so.

## Unexpected challenges

- **2026-12-11T04:38+11:00, task 1:** The shared local stack was already running for other work, so it was not reset to a fresh seed as task 1.1 says. The recording created its own category, location and Part, named `bi042-recording-<run>`, and wrote nothing else. The fixtures pin the PKs it got.
- **2026-12-11T05:10+11:00, task 1:** Task 1.2's scan "plugin match" case can't be produced locally: the stack has only the built-in barcode plugin, which answers both InvenTree's own barcodes and `bi1:` keys. D4 treats any other plugin as unreadable without a recorded example.

## Decisions made during implementation

- **2026-12-11T05:17+11:00, task 2 (PR-B):** The per-kind capability gates (D7) live in a table beside the effects manifests, not inside them, because each manifest's digest is sealed in retained approvals and must stay byte-for-byte.
- **2026-12-11T04:38+11:00, task 1:** The fixture test reads the API yaml by indentation instead of adding a YAML parser dependency for one test. It checks that each request is a schema operation with a declared success status or a listed deviation. It does not validate reply bodies against the schema; it pins the reply facts later tasks rely on case by case.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** Deployment checks now also require the target's profile to match the deployment's capability, so a designated capability can't run against an owned profile or the reverse.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** The new refusal codes are internal to the operator command and the runner, so no contracts change was needed. A missing argument or parse error prints only `designation_failed`.
- **2026-12-11T05:17+11:00, task 3 (PR-B):** The writer's roles are read from `GET /api/user/me/roles/`, as D2 says; 1.5.0 also serves `/api/user/roles/`.

## Open items

- #592: CLI evidence uploads send a dotted `model_type` that 1.5.0 refuses. It is outside this change and marked with `TODO(#592)`.
- A full "run stays queued" scenario test and a designated runner using `mediaBlobRoot` wait for task 5's `/4` plan.
- Cross-tool duplicates between `invimport:` and `bi1:` keys (deferred limit; design "Risks and open decisions").
