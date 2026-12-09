# Notes

## 2026-12-01T16:55+11:00

Local review found two gaps. The task table had a bare pull-request URL, which markdown lint refuses. The file-delivery fetch past a spent budget returned the image but the test did not check that the photo view was recorded. The citation test now counts `photo_view` rows around that fetch.

## 2026-12-01T16:45+11:00

A missing delivery mode now means file, the same default the guest and the launcher already use. The 8 MiB budget applies only when delivery is explicitly `inline`. A session worker with no VM bridge sets `inline` itself, because that route has no guest file. The citation test covers both: an explicit inline fetch is withheld once the budget is full, and a fetch with no mode is delivered without counting.

## 2026-12-01T16:23+11:00

The 8 MiB reservation stays in the coordinator. File delivery skips it by the delivery mode the session worker already can parse, and the development launcher now passes that mode through. Inline delivery and a worker with no VM bridge are unchanged.

The new citation assertions passed for manifest, notice, lead and original: a full budget still withholds an inline image, and file delivery returns the image without increasing the recorded usage. The image-tool file-delivery assertion was not confirmed. `formedBatch` failed first, in the lead's `propose`, with `terminating connection due to idle-in-transaction timeout` inside `releasedPages`. That is the fixture database dropping an idle transaction, not the budget check. The same file's inline spent-budget test had passed in an earlier concurrent run.

The regression was added with the fix, so there is no separate failing run on record. One tool reply is still bounded by the 12 MiB evidence frame. A single original whose base64 reply exceeds that frame still cannot cross, and this change does not add another cap in front of it.

## Archive

2026-12-06T19:15+1100 — Synced to the main specs and archived. Merged as #312. Replaced "Bounded agent evidence images", "Photo views are recorded" and "Configurable VM evidence delivery" in processing-agent-sessions.
