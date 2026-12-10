# Implementation notes

Not started: the plan is under review.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-11T13:20+11:00, review scope and bar:** agreed before the first plan review round.
  - **Scope.** The plan must cover:
    - classifying and moving every TypeScript test without losing, skipping or weakening one;
    - keeping every required CI check and today's PR seed counts;
    - enforcing placement and budgets;
    - the test kit, builders, parity vectors and fake transport;
    - the outlier splits;
    - the end-to-end layer;
    - the root and per-package `TESTING.md` files;
    - the ten known issues it says it fixes.
  - **Non-goals:**
    - the backend Python tests;
    - product behaviour;
    - real-VM and real-inventory qualification;
    - the domain fixes behind the sequence-oracle issues.
  - **Blocking bar.** A finding blocks if it would:
    - lose or silently skip a test, or lower CI coverage;
    - break a required check or a CI tier;
    - rest on a repository fact that is wrong;
    - leave a task undeliverable as written;
    - leave a claimed issue fix that the plan does not deliver.

    Wording and minor consistency findings are fixed when cheap and do not block. The bar is set for test and CI tooling, which needs less than a deployed path.

## Review rounds
