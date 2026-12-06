# Implementation and delivery tasks

## Plan context

- **Plan:** [proposal](proposal.md) and [design](design.md).
- **Change name:** `harden-validation-follow-ups`.
- **Specs:** none; `.openspec.yaml` declares `skip_specs: true` because behaviour is preserved.
- **Linked BI items:** none.

## Completion and commit ordering

Mark a task checked when it is done and verified, and commit the `tasks.md` update with that work.

## Task map and dependencies

The tasks are independent of one another; all of them close open items from `dedupe-contract-validation-schemas`.

1. Refusals list their issues after the transaction (code).
2. Memoise the rewrite's serialisation (code).
3. Measure optimiser memory (investigation).
4. Make the synthetic lead's batch read honest (code and fast test).
5. Bounded decode in PG and process tests (test support).
6. Docs, notes, and closing the previous change's open items (documentation).

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | All six follow-ups | Tasks 1–6 | Small, related fixes from one investigation, reviewed together | #314, #316 merged | `interactive-app`, `fix/contract-validation-follow-ups`, `fix(harden-validation-follow-ups): …` | Contracts, fast, PG and process tiers; typecheck, lint, format; clean independent review; green CI |

## 1. Refusals list their issues after the transaction

- **PR delivery:** PR-A.
- **Outcome:** a rejected tool argument no longer compiles the inlined diagnostic validator inside the call's transaction. A cold `conforms` may still compile the shared validator there, as `validate` did.
- **Approach:** add a `conforms` export; `validated()` passes a function that lists the issues, and `refusalOutput` resolves it first.
- **Acceptance:** same refusal and issue list; inlined compile only on listing.

- [x] 1.1 Add `conforms`, with `validate` built on it.
- [x] 1.2 Add a regression test counting compiles: `conforms` compiles once, and listing issues compiles a second time.
- [x] 1.3 Let `ToolRefusal` accept a lazy issue list; `refusalOutput` resolves it before its transaction.
- [x] 1.4 Typecheck and lint; the PG `session-tools` tier confirms the issue lists.

## 2. Memoise the rewrite's serialisation

- **PR delivery:** PR-A.
- **Outcome:** the one-off rewrite costs less, with byte-identical output.
- **Approach:** a per-call serialiser and plain-data cache.

- [x] 2.1 Record the baseline time and output.
- [x] 2.2 Implement, compare the output byte for byte, and measure the time.
- [x] 2.3 Run the contracts suite, including the differential test.

## 3. Measure optimiser memory

- **PR delivery:** PR-A.
- **Outcome:** the open item closed with measurements.

- [x] 3.1 Measure the production path's peak RSS with default flags and with `--max-opt=1`, and compare it with the differential test.

## 4. Synthetic lead batch read

- **PR delivery:** PR-A.
- **Outcome:** a transient `read_batch` failure no longer produces an identity the server refuses.

- [x] 4.1 Write the fast-tier tests and confirm they fail on the old lead.
- [x] 4.2 Retry `tool_failed`, restart paging when a view is gone, and throw by name otherwise.
- [x] 4.3 Run the tests green.

## 5. Bounded decode in tests

- **PR delivery:** PR-A.
- **Outcome:** test setup waits for a real decode instead of accepting `busy` or `deferred`.

- [x] 5.1 Add `tests/support/media-decode.ts`.
- [x] 5.2 Switch the call sites that need a ready decode, and keep the outcome-specific tests on `processMediaCommand`.
- [x] 5.3 Run the PG and process tiers, including `media-executor` and `header-work`.

## 6. Documentation and closing items

- **PR delivery:** PR-A.

- [x] 6.1 Update the contracts README and the agents architecture.
- [x] 6.2 Write `notes.md`, and point the previous change's open items here.

## Delivery evidence and lifecycle follow-up

- [x] Run independent review rounds until one finds nothing new; fix each round's findings. Stopped after round 14 at Mitch's direction; its two open findings are in `notes.md` for a follow-up PR.
- [x] Open the PR with its evidence in the description.
- [x] CI green.
- [x] Merged as PR #318.
