# Implementation notes

Not started: the plan is under review.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-11T12:45+11:00, review scope and bar:** agreed before the first plan review round.
  - **Scope.** The plan must cover:
    - the service, repository and plain-module rules and file naming;
    - an owner for every live table, and a rule for deciding disputed owners;
    - cross-module access, joined statements and the `db` exception;
    - the ownership check, its legacy list and ESLint feedback;
    - proving each move leaves SQL, locks, transactions and tests unchanged;
    - the PR order and its coordination with `test-kinds-and-test-kit` and `provision-grants-once`.
  - **Non-goals:** changing any SQL, splitting joins, database views, grant narrowing, new product tests, other packages.
  - **Blocking bar.** A finding blocks if it would:
    - let a PR change behaviour while passing its gates;
    - leave a table, module or cross-module access the plan does not cover;
    - rest on a repository fact that is wrong;
    - leave a task undeliverable as written, or put one task in two PRs;
    - conflict with the merged or planned `test-kinds-and-test-kit` work.

    Wording and minor consistency findings are fixed when cheap and do not block. The plan touches no deployed path until its PRs land, so the bar is set for a plan.

## Open items

- Mitch to confirm the strict services rule (proposal, "Open decisions and assumptions").

## Review rounds

### Adversarial pass before round 1 (2026-12-11T12:55+11:00)

- **What was tried:**
  - Followed a joined read from a module that moves late through each earlier owner PR's acceptance line.
  - Checked `processing/match` against a "module finished" claim in PR-F.
  - Checked each consumer list against the inventory.
  - Checked whether PR-B and PR-C touch code that BI-041's PR-F splits tests for.
- **What was found and fixed:**
  - "No legacy entries remain for the owner" could not hold while later modules' joined statements name its tables. The design now states two exact legacy conditions per owner, checked for each module in `migratedModules`.
  - `processing/match` is now its own owner, so PR-F can finish `processing` before PR-G.
  - Two consumer lists in tasks 4 and 5 were corrected against the inventory.
  - The scan's boundary (`src` only, not tests or `scripts/`) is stated.
- **Nothing else found:** PR-B and PR-C touch one `processing` file and one `media` file for imports only, and no `agents` file.
