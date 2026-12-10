# Implementation notes

Task 1 (PR-A) recorded InvenTree 1.5.0's write behaviour on the local stack as fixtures. Tasks 2–9 remain.

## Changes to the plan

- **2026-12-11T04:38+11:00, task 1 (PR-A):** A 1.5.0 barcode link to an item that already has a barcode replaces it and returns 200. Design D4 now reads the item and requires an empty `barcode_hash` before every link and resend. The `apply-execution` delta adds "Apply links only to unkeyed items".
- **2026-12-11T04:38+11:00, task 1 (PR-A):** 1.5.0 refuses uploads over 10 MiB, while the app bounds attachments at 20 MiB. Design D6 and a new `approval-preparation` requirement, "Attachments within the server's upload limit", block larger files at preparation. BI-043's archive bound moved to 10 MiB to match.
- **2026-12-11T04:38+11:00, task 1 (PR-A):** A stock create honours `tags` without `?tags=true`; only reads need the flag. BI-043 keeps tags as a separate step, and its design D3 now gives the real reason.

## Unexpected challenges

- **2026-12-11T04:38+11:00, task 1:** The shared local stack was already running for other work, so it was not reset to a fresh seed as task 1.1 says. The recording created its own category, location and Part, named `bi042-recording-<run>`, and wrote nothing else. The fixtures pin the PKs it got.

## Decisions made during implementation

- **2026-12-11T04:38+11:00, task 1:** The fixture test reads the API yaml by indentation instead of adding a YAML parser dependency for one test, and lists every success status the server returns that the yaml declares differently.

## Open items

- #592: CLI evidence uploads send a dotted `model_type` that 1.5.0 refuses. It is outside this change and marked with `TODO(#592)`.
- Cross-tool duplicates between `invimport:` and `bi1:` keys (deferred limit; design "Risks and open decisions").
