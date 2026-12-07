# Implementation notes

Planned, not yet implemented: PR-A to PR-E as the [task map](tasks.md#pr-delivery-map) sets out.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-07T19:42+11:00, review scope and bar:** agreed before the next plan review round, after 13 earlier rounds.
  - **Scope.**
    - Old and new coordinators and guests in every pairing, with the capability sent flat, in the map or both.
    - Plain and tool-worker routes given manifests at each revision.
    - A claim wait with busy, idle, stale and newly greeting peers, under the 30 s unclaimed timer and the 45 s tool-worker wait.
    - Any change to a write's effective request or 2xx response against `CLIENT_LEVEL` and the append-only ledgers.
    - For every session, each write's outcome: rolled back, commit unknown, or committed with a later step failed, including durable effects of reads.
    - The synthetic lead not republishing an uncertain lot proposal while its checkpoint is reused.
    - `/6` publication against each of the six reliance checks, including KI-001's Undo case.
  - **Non-goals.** As the proposal lists: operation IDs and any lead-side reconciliation of uncertain writes (KI-003), a new protocol identifier, per-field capabilities, a second browser version, semantic write changes the document does not show, and automatic retries.
  - **Blocking bar.** A plan defect that, implemented as written, gives a defect a real user or caller reaches in normal use on the deployed path. Also blocking: a defect that leaves a required test unable to pass, or unable to tell the right implementation from a plausible wrong one. Size the bar to the stakes: the synthetic lead is a fixture agent, and it and other undeployed code get a lower bar. Findings below the bar go to the register, not into the loop.
  - **Rules for the classes earlier rounds kept hitting.** The plan states each rule once; a new case of one is fixed at the rule, not patched alone.
    1. A write reports rollback only on affirmative evidence; anything else after `COMMIT` is uncertain ([design](design.md#write-tools-report-what-is-known-about-their-outcome)).
    2. Every durable effect a tool commits is enumerated and reported, receipts and retained views included; none is described as "changed nothing" (task 7.1).
    3. One `eligible(connection, turn)` rule governs claim, demand, eviction and timeout classification ([design](design.md#claiming-a-compatible-guest)).
    4. One cumulative revision, from frozen per-revision schemas, is used by the guest, the tool worker and the coordinator ([design](design.md#a-cumulative-manifest-revision)).
    5. No client-side reconciliation of uncertain writes; only server-side dedupe closes it (KI-003, [design](design.md#operation-ids-move-to-a-follow-up)).
    6. Every `file:line` citation is checked against the current head after a merge or rebase.

## Open items

- [KI-036](../../../docs/KNOWN_ISSUES.md#ki-036--the-synthetic-lead-leaves-an-uncertain-write-it-treated-as-final-unreconciled) (Low): the synthetic lead leaves an uncertain write it treated as final unreconciled.
- [KI-037](../../../docs/KNOWN_ISSUES.md#ki-037--a-previews-committed-render-requests-are-lost-when-guest-staging-fails) (Medium): a preview's committed render requests are lost when guest staging fails.
- [KI-003](../../../docs/KNOWN_ISSUES.md#ki-003--a-retried-agent-write-can-be-applied-twice): operation IDs, descoped from this change; older lead images and lost checkpoints can still resend.
- [KI-028](../../../docs/KNOWN_ISSUES.md#ki-028--closing-ki-001-fails-the-known-issues-check-on-its-own-test-fixtures) must be closed before or with PR-E, which closes [KI-001](../../../docs/KNOWN_ISSUES.md#ki-001--6-proposals-are-kept-on-a-lot-set-that-has-moved).
