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

### Round 1 (2026-12-11, GPT-6.2 Sol, reviewed `09d51635`)

Eight blocking findings, all accepted:

1. Use cases that write tables whose owner moves later (Review's `command` and `outbox` inserts, designation's `target` update). Added carry-overs for reads and writes.
2. Joined Drizzle statements need foreign table constants. `joined` entries are now per statement, name the constants and the row locks, and authorise only those imports.
3. Legacy entries keyed by file, table and access could hide a new statement. Entries are now keyed by fingerprint with a count, and `entries-shrink.cjs` stops the lists from growing.
4. The SQL comparison erased interpolations and counted Drizzle calls. It now matches every occurrence by full text, with the connection expression, and stays until PR-Z.
5. Operational SQL: `schema_migration` is now mapped to `operations`. Archive's `media_blob` reads and `history_identity` update move with their owners. The dynamic relation lock is a listed exemption.
6. SQL fragments spliced into another module's statement now have their own listed exception.
7. `processing_match_own_part` is migration-only and written by Match. The ownership rule now covers raw-only tables, with this one as a candidate for `processing/match`.
8. Test preservation now compares names with outcomes, collected files through the rename map, and sequence tuples under `TEST_PROFILE=ci`, against all seven base reports.

Impact check before round 2:
- Readers of the fingerprint: the legacy, joined, fragment and exempt entries, and `entries-shrink.cjs`. Including interpolation source would have broken moves that rename variables. Fingerprints are now shape-based, and the comparison script keeps full text.
- Siblings: `entries-shrink.cjs` compared entries by file, which would have refused carry-overs that move file. It now compares by fingerprint. Listed grant exemptions would have blocked BI-033's new grant code under the shrink rule; privilege statements are now exempt by keyword.
- Ordering: carry-overs let any owner move first, so the PR order is unchanged.
- Search used: `grep -n "joinedReads\|shrinking-legacy\|ESLint's module list\|sql-inventory\|test-name"` across the change. Every match was updated.
