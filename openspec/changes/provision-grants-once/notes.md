# Implementation notes

Not started: the plan is under review in #340.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-07T19:40+11:00, review scope and bar:** agreed before the next plan review round, after nine rounds.
  - **Scope.** The plan must handle:
    - provisioning every runtime kind from the matrix, in `grant` and `check` modes, by kind or by sets;
    - additive reruns, including after a migration, and a migration in progress;
    - refusing logins whose attributes, ownership or memberships exceed the matrix, and keeping writer logins dedicated across databases, by every granting path;
    - deployment `provision` with the manifest, overlay declarations and hand-managed logins, including stale manifests and a replaced scheduler login;
    - the Apply upgrade keeping its confirmation gate;
    - `post-restore` on a completed, quarantined restore, refusing the live source, a database that was never restored, another archive of the same store and another database given this restore's evidence.
  - **Non-goals.** Changing any role's privileges; automated revocation; creating or rotating logins other than `intake_api`; shared group roles; holding the gate or serializing activation during `post-restore`; checking hand-managed logins beyond writer identity; changing how backup works.
  - **Blocking bar.** A plan defect that, implemented as written, gives a defect a real operator or caller reaches in normal use on the deployed path, or makes a required test unable to pass or unable to tell the right implementation from a plausible wrong one. The deployed path is deployment `provision`, `provision check`, `provision settings`, `apply-upgrade` and `post-restore` on a real installation. Development setup, the two development scripts and test fixtures get a lower bar: only a defect that breaks them or a test built on them blocks.
  - **Operator preconditions, out of the bar.** Two operators provisioning one login in two databases at once, and an operator changing the Apply gate while `post-restore` runs. The plan states both: the login claim refuses the first, and `post-restore` requires exclusive maintenance for the second.
  - **Rules the plan states once,** for the classes of finding the nine rounds kept hitting:
    1. Validate before the effect, on the connection and in the transaction that makes it, against state that statement can see (rounds 6 to 9: restore evidence, the gate recheck, the claim's fresh snapshot).
    2. A cluster-wide fact is checked across the cluster and through every role the login can reach, not only its direct entries in this database (rounds 5 to 9: the marker, `pg_shdepend`, group roles, predefined roles).
    3. Every entry point applies the same rule: kind and sets, the transitional wrappers, manifest and hand-managed logins, `provision` and `post-restore` (rounds 5 to 7).
    4. Evidence is bound to the exact instance it vouches for, never to a shared or repeatable identity such as a store ID or a database name and OID (rounds 6 to 8).
    5. A check's guarantee is stated as what it observes, and anything it cannot observe is an explicit operator precondition (rounds 8 and 9).
  - **Register overlap.** No `docs/KNOWN_ISSUES.md` entry covers grants, provisioning or restore. The plan delivers [technical debt](../../../docs/tech-debt.md) item 4, and automated revocation stays in its [other findings](../../../docs/tech-debt.md#other-findings).

## Open items

- KI-038: `post-restore` does not hold the gate, so a gate changed after its final recheck goes unseen.
- KI-039: hand-managed logins get only the writer checks, so their other access paths go unchecked.
- KI-040: the writer check refuses a fixed list of predefined roles, which a later PostgreSQL release can outgrow.
