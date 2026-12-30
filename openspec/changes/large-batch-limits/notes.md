# Implementation notes

PR-A delivers all three limits. PR-Z archives the change.

## Changes to the plan

None.

## Unexpected challenges

None.

## Decisions made during implementation

- **2026-12-30T17:20+11:00, task 1:** #1487 needs no paging. The review's lists are bounded by its contract, so only its byte check and the answers that retained it had to go.

- **2026-12-30T17:20+11:00, task 1:** an over-limit lot shows its other problems too, rather than only the limit as media still being prepared does. That wait ends by itself; this one lasts until the operator acts.

- **2026-12-30T17:35+11:00, before review round 1, impact and adversarial pass:**
  - **Readers** of the retained answers (search: `git grep "editMedia("`, `git grep "\.dismiss("`, `git grep "\.instruct("`): only the two route files and tests in the server, and the evidence workspace, Images' confirm, the review map, the dismissal and the instruction forms in the browser. All take a later snapshot; only the selection's rebase relied on the answer's revision.
  - **Siblings** (search: `git grep "idempotent("`): every other command retains a small receipt, except a Capture edit and a prepared preview, whose own limits (240 KiB) are below what a retained answer holds and refuse the change by name.
  - **Codes:** nothing outside a contained read now throws `media_input_capacity` to a read across batches, and `operator_review_capacity` is gone.
  - **Tried:** a replay after another edit, a replay with another payload, a Part and its lot both over the limit, a lot reviewed with no media that then goes over it (`over_limit` keeps that review from counting), and a failed read inside a command (it rolls back).

## Open items

None.
