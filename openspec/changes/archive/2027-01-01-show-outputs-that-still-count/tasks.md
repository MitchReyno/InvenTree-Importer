# Tasks

## 1. The rule

- [x] 1.1 Write the rule as one function over a lot's outputs, with unit tests for each row of the design's table.
- [x] 1.2 Read every attempt's outputs, newest first, and choose before any limit.
- [x] 1.3 Read which amendments Match holds.

## 2. Readers

- [x] 2.1 Show the outputs in Processing for jobs with an attempt, waiting and ended.
- [x] 2.2 List a job that ended with no attempt when it had a session. Count it in the header.
- [x] 2.3 Offer values from current outputs whatever the job's state, and credit from stale ones too.
- [x] 2.4 Show a job with no attempt number in the frontend.
- [x] 2.5 Order the datasheet queries as the read orders outputs, and use no datasheet once the newest output is stale (#1690).
- [x] 2.6 Make BI-028's plan refuse an output that no longer counts, not one whose attempt is no longer current.
- [x] 2.7 Count a kept output as the newest of its kind, and have a session decide on a stale newest output though an older one still holds.
- [x] 2.8 Plan a confirmed fill, and call a lot finished, only from the newest output. Keep the credit of accepted stock details.

## 3. Tests and docs

- [x] 3.1 PostgreSQL regressions for a restart, a session that finishes without publishing a kind, a cancelled wait, a stale credit, and an amendment kept and dropped.
- [x] 3.2 A seeded sequence over requeue, Start fresh, Cancel, regroup, publish, stale and retire that checks the design's table after each step.
- [x] 3.3 Update the Processing architecture and records guides.

## 4. Sync specs and archive

- [x] 4.1 Run the overlap check, sync the delta specs and archive the change. Delivered in one PR with `restart-finished-lots-for-notices`, which was planned on top of this change, and not in a PR of its own.
