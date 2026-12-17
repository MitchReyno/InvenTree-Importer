# Design assessment

## Context and grounding

The change adds rules, a checker and two checked-in lists. It touches no product code. The pieces it builds on:

- `tooling/test-placement/` lists every test file with its package, kind and tier, and keeps a checked-in register with stale-entry rules (`intake-server/tests/placement.json`). Its import walk follows support modules only (`capabilityMap`, `isSupportModule` in `check.cjs`), and it treats everything under `test-kit/src` as support.
- `tooling/test-coverage/run.cjs` runs each suite with coverage and reads the lcov totals. It keeps each suite's outcome in memory and writes a table for people. It exits non-zero when a suite wrote no report.
- `coverage.yml` runs on pull requests that are not drafts, for the paths that changed, with a default shallow checkout. Other workflows already publish an always-reporting rollup over path-selected jobs (`intake-tests.yml`).
- The intake server names a test's kind in its file name and puts it beside its subject. The frontend does the same with fewer kinds. `contracts`, `test-kit` and `media-decoder` name the kind by directory, under `tests/<kind>/local/`.
- The planning schema's guides and templates under `openspec/schemas/bench-intake/` are where a rule for every plan lives.

Complexity: moderate. The checker is about the size of the placement check. The risk is not in the code: it is in making a coverage figure decide a required check when coverage runs are slower and less steady than test runs.

## Goals and constraints

The outcomes are in [proposal.md](proposal.md). The constraints that shape the design:

- `main` passes the check on the day it lands. Nothing in this change writes a missing test for existing code.
- A rule an agent can follow without reading the checker: one guide section, and a failure message that says what to add and where.
- Many sessions work at once. A checked-in list must not make their branches conflict often, and a new required check must not fail or strand their open pull requests without warning.
- Slowness and timing failures under coverage are never a reason a pull request cannot merge.

## Decisions and alternatives

### The source inventory

The checker and the coverage runs use one list of source files. A shared module gives each package's include and exclude globs, and each package's Vitest coverage config reads the same module. A file is in the inventory exactly when coverage counts it: a `.ts` or `.tsx` file under the package's `src`, other than tests, declaration files, the frontend's `src/test/` and `src/test-setup.ts`, and generated code. `contracts/generated/` is outside `src` and outside the inventory.

A test under `tooling/tests/` holds the two together: every file the checker lists is one the coverage config includes, and the reverse.

### What a source file owes

The checker reads each inventory file with the TypeScript parser and puts it in one class:

| Class        | How it is recognised                                                                                                                                                   | Owes                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Logic        | Has a function, method, arrow function, class or accessor body, or a top-level statement that is not an import, an export, a type declaration or a `const` declaration | A unit test beside it, and the coverage floor                              |
| Declarations | Only imports, exports, type declarations and `const` declarations                                                                                                      | Nothing                                                                    |
| Entry        | Listed in the register as an entry point, with the test that starts it                                                                                                 | The named integration or functional test exists. No unit test and no floor |

A `const` whose initializer calls a function is still a declaration, so a schema file is declarations. A file that runs a statement when loaded, such as a call that registers something, is logic.

A unit test is "beside" a source file when it is in the same directory and its name is the source file's stem, then optional dot-separated words, then a unit suffix of the package:

- intake server and the three small packages: `.test.ts`, with no kind word before it (`policy`, `contract`, `integration`, `functional`, `serial`, `deep`);
- frontend: `.test.ts`, `.dom.test.ts` and `.test.tsx`, but not `.policy.test.ts` or `.feature.test.tsx`.

So `sessions.service.test.ts` and `sessions.service.supported.test.ts` both belong to `sessions.service.ts`. When two source files' stems match, the longer stem owns the test.

A file whose logic is tested from another test file, with no test of its own, takes a `tested-by` entry in the register naming that test. The coverage floor still applies to it, so the entry cannot hide an untested file.

Rejected: a hand-kept list of exempt files by category. The class is a fact about the file, and a parser can read it.

Rejected: requiring a test file and not measuring it. A file-exists rule is met by an empty test.

Rejected: coverage alone, with no test file rule. The file rule is what tells an agent where the test goes, and it works on a draft pull request, where the coverage jobs do not run.

### Which coverage counts

The floor is 80 percent of a file's lines and 70 percent of its branches. Task 2 reads the measured spread first and may propose other figures.

The figure is the package's coverage suite as `pnpm coverage` runs it today. That is the package's in-process tests, and it is not only unit tests. The guide states it per package:

| Suite           | Projects in the figure                                              | Left out                                           |
| --------------- | ------------------------------------------------------------------- | -------------------------------------------------- |
| `frontend`      | Every Vitest project, feature tests included                        | End-to-end journeys                                |
| `contracts`     | `unit`, `policy`, `contract` and `integration` (loopback listeners) | `deep`                                             |
| `media-decoder` | Every project, the one functional file included                     | –                                                  |
| `test-kit`      | Every Vitest project                                                | `owned.test.ts`, which runs on the built-in runner |
| `intake-server` | `unit` and `policy`                                                 | `integration` and `functional`, until task 8       |

So the floor says a file is run by its package's fast tests. It does not say which kind of test ran it. The test-file rule says a unit test exists, and the rules below say an integration or functional test exists and reaches the file. `test-kit`'s `owned.ts` is measured without the one test that covers it most; if that leaves it under the floor it sits on the debt list, which is accepted.

A file with a SQL, route or workflow trigger (below) is different. Its lines are mostly statements that only a real database runs, and a floor on unit coverage would ask for tests that fake the database. Until the integration tier is measured, such a file has no floor and no changed-lines rule. Its test files are still required. Task 8 gives it a floor.

### The debt list and the ratchet

Today's gaps go in a checked-in debt list, written by the checker and never by hand. An entry records what the file owes and how many of its lines and branches the counting tests do not run:

```json
{ "file": "intake-server/src/media/store.ts", "owes": ["unit-test", "floor"], "uncovered": { "lines": 57, "branches": 21 } }
```

The list's header names the kinds of obligation it holds: `unit-test` and `floor` at first, then `integration-test` and `functional-test` (task 3), `flow-test` (task 5), and `data-floor` and `integration-reach` (task 8). A kind the checker does not know fails the check.

The rules:

1. A logic file not on the list meets every obligation in full.
2. A file on the list has no more uncovered lines or branches than its entry records. The count is of uncovered lines, not a percentage, so deleting covered code does not fail the check.
3. An entry that owes nothing is stale and fails the check, as does an entry for a file that is gone.
4. Against the comparison commit (below), a package's sums of uncovered lines and of uncovered branches are no higher. The sums are taken per kind of floor, so `floor` and `data-floor` are each compared with themselves.
5. Against the comparison commit, an entry that owes a test is one the comparison's list also had, or it names in `from` an entry the comparison's list had that owed the same kind of test. `from` is how a split or a rename carries its debt: the new file owes what the old one did.
6. A kind of obligation the comparison's header does not name is not compared under rules 4 and 5. Only a change to the checker adds a kind, and that pull request writes the kind's first entries. Tasks 3, 5 and 8 each do this once.
7. `pnpm test:obligations --update` rewrites the list from the measurement. The check does not fail on a figure that could be lowered.

Rules 4 and 5 let a pull request move debt and do not let it add any. Splitting a file that has no unit test passes: the lines are conserved and the new file names the old one. Splitting a file that has a unit test and is only under the floor does not carry over a missing test: the new file needs its own unit test, or a `tested-by` entry naming the old file's. Adding an untested file does not pass, unless it deletes as much untested code elsewhere in the package and claims a `from`. That trade shows in the list's diff for the reviewer.

The list has one line per file, sorted by path, so two branches that change different files do not conflict.

Rejected: recording every file's percentage and failing on any drop. It would put about 1,300 lines in the list, and removing covered code lowers a percentage without making anything worse.

Rejected: a list that only ever loses entries. Splitting or moving untested code makes a new file that owes what the old one did, and such refactors are common here.

### The comparison commit

Rules 4 and 5 and the changed-lines rule compare the tree under test with one commit:

- In CI on a pull request, the job tests the merge commit, and the comparison is its first parent: the base branch's tip. The lint and coverage jobs fetch two commits deep so that parent is present.
- Locally, it is the merge base with `origin/main`.
- On a push to `main` there is no comparison, and those rules do not run. The summary says so.

On a pull request, a comparison commit that cannot be read fails the check. It is not skipped.

### Changed lines

Of the lines a pull request adds or changes in logic files that have a floor, at least 80 percent are run by the counting tests. It applies to files on the debt list too, so new code in an old file is tested even while the old code is not.

A moved line is left out. A run of three or more consecutive added lines is a move when the same pull request removes the same run of lines, compared with indentation stripped. Each removed run is matched once. So one removed `return null` exempts nothing, copied code is new code, and a function moved into another scope is still a move.

Only lines that lcov has a record for count, in both halves of the fraction.

### Where an integration or functional test is required

The guide states the triggers for a person. The checker detects the ones a parser can see, in the intake server:

| Trigger                                                   | Detected by                                                                                                                                                                                                                                     | Owes                                         |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Runs SQL                                                  | The file is named `*.repository.ts`; or it calls `.query(`, the query builder or `transaction`; or it imports a query helper from `src/db/` at run time (`queryDatabase`, `executeDatabaseQuery`, `transaction` and any other the config lists) | An integration test                          |
| Is a route module                                         | File name `routes.ts` or `*-routes.ts`                                                                                                                                                                                                          | An integration test, which assembles the app |
| Defines durable workflow steps                            | Run-time import of the workflow SDK                                                                                                                                                                                                             | An integration test                          |
| Starts a process or a worker, or is a worker's entry file | Run-time import of `node:child_process` or `node:worker_threads`; files the worker scripts start                                                                                                                                                | A functional test                            |

Triggers apply to logic files and entry points. The other packages have none: `contracts`' HTTP client is generated, outside the inventory, and its loopback tests stay under `tests/` with an `outside-src` placement reason.

These are triggers by the guide only, because the intake rules already let a unit test use the real thing: a protocol client (a unit test with its own loopback listener), filesystem behaviour such as atomic writes and renames (a unit test with temporary files), and a clock or timer (the installed test clock). The guide says to use the real seam in those unit tests and not a fake of it.

The guide also lists what falls under the SQL trigger, so an agent recognises it: row mapping for JSON columns, dates and 64-bit integers; idempotency keys; outbox and retry records; persisted queues and schedules; caches invalidated from the store; and permission checks written into a query. Migrations are not a per-file trigger: every integration test runs them when its database is made.

An obligation is met in one of two ways:

- a test of the right kind beside the file, named for it; or
- a `tested-by` entry naming a test of the right kind that reaches the file. "Reaches" means the file is in the test's import closure through production source: static imports and literal dynamic imports, followed from the test through `src`. The placement check's walk stops at support modules, so the checker has its own. A test that assembles the app reaches every repository the server imports.

Files that meet neither today go on the debt list with `integration-test` or `functional-test` owed.

When the integration tier is measured (`add-test-coverage` task 4), task 8 adds two things for SQL, route and workflow files:

- **A floor** on the fast suite's and the integration tier's coverage together.
- **Proof of reach by measurement.** The integration tier alone runs at least one line of the file. This replaces the `tested-by` import closure for these files. A file the unit tests cover fully and the integration tests never touch meets the floor and still fails this.

Functional tests get no line floor: a child killed by a signal writes no coverage ([#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962)), and the process tier is the slowest to measure.

Rejected: an import of the PostgreSQL driver as the SQL trigger. 372 of the 381 files that import it import only types.

### Core flows

A core flow is a path a person or operator takes through a public entry point that ends in a durable result: a row, a file, a write to the inventory, or a state another process acts on. A flow is proved by a flow test, which is a test at that entry point:

- In the intake server, an integration test that assembles the app, or a functional test. A flow marked as crossing a process (a worker, the decoder, the agent VM) needs a functional one.
- In the frontend, a feature test.
- Across both, an end-to-end journey. It counts for both sides.

The register is one checked-in file with an entry per flow: an ID, a name, the spec capabilities it comes from, whether it has a server side, a UI side and a process boundary, and the test files that prove each side. The checker holds that:

- each named test exists and has a kind that can prove that side;
- a side with no test is on the debt list as `flow-test` owed, and nowhere else;
- every directory under `openspec/specs/` is named by at least one flow or by the register's list of capabilities that hold no flow, with a reason. A new spec therefore fails the check until someone decides which it is;
- against the comparison commit, no flow ID and no side of a flow has gone. A flow that is really retired or merged moves to the register's `retired` list with a reason and the ID that replaces it, which the reviewer reads.

It cannot hold that the test exercises the flow. Review does, as it does for the placement register's reasons.

Rejected: generating the flows from spec scenarios. There are 1,564 scenarios, most of them rules of one screen or one function, which unit and component tests own.

The first draft, from the main specs. The owner edits this list; task 5 builds the register from it and maps the existing tests.

| ID                        | Flow                                                                                                                                                                            | Specs                                                                          | Server | UI  | Process |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ | --- | ------- |
| `access-bootstrap`        | A page starts a session: bootstrap reports the development-key mode and its actor, a request with the wrong Host or Origin is refused, and a server not set up refuses commands | `access-identity`                                                              | Yes    | Yes | No      |
| `settings-agents`         | Change agent settings, sign in to a provider, and pick a model from the provider's list                                                                                         | `app-settings`, `shared-vm-execution`                                          | Yes    | Yes | Yes     |
| `settings-inventory`      | See the inventory server and its token's status in Settings, and check the token on demand                                                                                      | `app-settings`, `header-connection-status`                                     | Yes    | Yes | No      |
| `connection-status`       | The header reports the inventory connection on its own schedule                                                                                                                 | `header-connection-status`                                                     | Yes    | Yes | No      |
| `capture-create-batch`    | Create a batch that starts from the app's defaults, and change its settings                                                                                                     | `capture-records`, `capture-batch-settings`                                    | Yes    | Yes | No      |
| `capture-add-evidence`    | Add photos and notes, by picker, drop, paste or phone, into groups                                                                                                              | `capture-grouped-evidence`, `capture-media`                                    | Yes    | Yes | No      |
| `capture-media-pipeline`  | A retained original is decoded and its previews and crops are made, with a busy decoder waited for                                                                              | `capture-media`                                                                | Yes    | No  | Yes     |
| `capture-remove-restore`  | Delete evidence and restore it, with a refusal where history must stay                                                                                                          | `capture-grouped-evidence`, `capture-media`                                    | Yes    | Yes | No      |
| `capture-edit-lots`       | Add, split, merge, move and bulk-edit lots under revision checks and idempotency                                                                                                | `capture-records`                                                              | Yes    | Yes | No      |
| `capture-proposed-values` | An agent proposes a quantity or tags from evidence, and the value stays a proposal until a person reviews it                                                                    | `capture-inference-preferences`, `review-records`                              | Yes    | Yes | Yes     |
| `capture-references`      | Pick a location or supplier, or propose a new one                                                                                                                               | `capture-reference-selection`                                                  | Yes    | Yes | No      |
| `capture-archive-resume`  | Archive a batch and resume it                                                                                                                                                   | `capture-records`                                                              | Yes    | Yes | No      |
| `processing-start`        | Start processing: the job, its attempt and its lane, with the command dispatched durably                                                                                        | `processing-coordination`                                                      | Yes    | Yes | Yes     |
| `processing-examine`      | The lead session forms draft lots from observations, and new evidence wakes it                                                                                                  | `processing-lot-forming`                                                       | Yes    | Yes | Yes     |
| `processing-stages`       | Examine hands on to the later stages, which run in parallel on a stable identity                                                                                                | `processing-stage-pipeline`                                                    | Yes    | Yes | Yes     |
| `agent-turn`              | One agent turn on the shared VM: admission, tools, streamed status and settlement                                                                                               | `processing-agent-sessions`, `shared-vm-execution`, `provider-runtime`         | Yes    | No  | Yes     |
| `agent-question-answer`   | An agent asks, the operator answers step by step, and the session continues                                                                                                     | `processing-agent-sessions`, `processing-coordination`, `processing-workspace` | Yes    | Yes | Yes     |
| `agent-cancel-recover`    | Cancel or pause a session; shutdown settles turns in flight; startup confirms held capacity                                                                                     | `processing-agent-sessions`, `processing-coordination`                         | Yes    | Yes | Yes     |
| `agent-raw-output`        | A turn's raw provider output is captured, redacted, stored and read                                                                                                             | `processing-agent-sessions`                                                    | Yes    | Yes | Yes     |
| `agent-web-tools`         | VM web tools run under the sealed web setting and the egress rules                                                                                                              | `shared-vm-execution`, `processing-agent-sessions`                             | Yes    | No  | Yes     |
| `processing-match`        | Search the inventory by strong keys, ask the match question and record the decision                                                                                             | `processing-match`, `inventory-target-protection`                              | Yes    | Yes | Yes     |
| `processing-research`     | A research session reads sources through the broker within its budget, leaving receipts                                                                                         | `research-broker`                                                              | Yes    | No  | Yes     |
| `processing-images`       | The Images stage proposes crops and logos through the app's image tools                                                                                                         | `processing-agent-sessions`, `processing-workspace`                            | Yes    | Yes | Yes     |
| `processing-rework`       | An answer, an edit or removed evidence supersedes values and reworks only what relied on them                                                                                   | `processing-stage-pipeline`, `processing-lot-forming`                          | Yes    | Yes | Yes     |
| `agents-overview`         | List sessions across batches and recover a failed one                                                                                                                           | `agents-overview`                                                              | Yes    | Yes | No      |
| `review-lots-records`     | Review lots and records, edit a record, steer the proposing step and exclude a lot                                                                                              | `review-records`, `review-workspace`                                           | Yes    | Yes | No      |
| `review-map`              | Draw and edit regions on the review map                                                                                                                                         | `review-workspace`                                                             | Yes    | Yes | No      |
| `approval-prepare`        | Prepare the selected lots: read the target, freeze the plan and report blocking issues                                                                                          | `approval-preparation`, `processing-match`                                     | Yes    | Yes | No      |
| `apply-run`               | Approve the exact plan and apply it: one writer, one intent per request, honest results                                                                                         | `apply-execution`, `changes-commit`                                            | Yes    | Yes | Yes     |
| `apply-cancel-recover`    | Cancel a run, stop on an unknown outcome, and recover the original run                                                                                                          | `apply-execution`                                                              | Yes    | Yes | Yes     |
| `apply-attachments`       | Images and attachments are written to the inventory and confirmed                                                                                                               | `apply-execution`, `approval-preparation`                                      | Yes    | No  | Yes     |
| `target-protection`       | Writes go only to an owned loopback target, sent once, with reads on the allowlist                                                                                              | `inventory-target-protection`                                                  | Yes    | No  | No      |
| `live-updates`            | A committed change reaches an open page, and a gap resets the page to a fresh read                                                                                              | `live-updates`                                                                 | Yes    | Yes | No      |
| `workflow-status`         | The header summarises the batch's work and what needs attention                                                                                                                 | `header-workflow-status`                                                       | Yes    | Yes | No      |
| `batch-navigation`        | Move between a batch's tabs, with old links redirected                                                                                                                          | `batch-navigation`                                                             | No     | Yes | No      |
| `operations-maintenance`  | Migrate, refuse a mismatched schema, report readiness, drain the web process, back up and restore                                                                               | `operations-backup-restore`                                                    | Yes    | No  | Yes     |
| `dev-launcher`            | `pnpm dev` brings up the stack and the agent VM, and stops what it started                                                                                                      | `development-launcher`                                                         | Yes    | No  | Yes     |
| `vm-setup`                | `pnpm vm:setup` prepares the agent VM from a fresh clone, and running it again is safe                                                                                          | `development-launcher`                                                         | Yes    | No  | Yes     |
| `request-logging`         | A request's records carry its ID through the web process and the tool server                                                                                                    | `server-logging`                                                               | Yes    | No  | Yes     |

Capabilities that hold no flow, with the reason the register records:

- `ui-design-system`, `photo-framing`, `debug-mode`: rules of appearance and local preference, which component and screenshot tests own.
- `frontend-api-access`: a rule about where requests go, which a policy test and the feature tests' transport hold.
- `digikey-durable-import`, `durable-import-execution`, `import-demo`, `import-request-observation`, `importer-configuration`: the Python importer, which is out of scope.

### Flows in plans

A plan's design names, under "Verification strategy", each core flow the change touches: the flow's ID, what the change does to it, and the evidence for each side it touches. The evidence is a flow test that already exercises the changed behaviour, named, or the flow test the change adds or extends. The plan says `None` with a reason when the change touches no flow. A change that makes a new flow adds its register entry in the pull request that builds it, and the tasks name the test in that task's verification.

Implementation may add a functional test the plan did not name, when it would catch something no lower test can. It needs no plan update: the pull request body says what was added and why.

The rule goes in the planning guide, the apply guide, the design and tasks templates and the schema's instruction text. It binds plans written after it merges.

Rejected: requiring a plan update for each unplanned functional test. It would make the cheaper choice not to add the test.

### Tests beside source in the three small packages

`contracts`, `test-kit` and `media-decoder` take the intake server's scheme: the kind is a suffix (`.test.ts`, `.policy.test.ts`, `.contract.test.ts`, `.integration.test.ts`, `.functional.test.ts`, the intake server's `.functional.serial.test.ts`, and `contracts`' existing `.deep.test.ts`), and a test sits by the intake rules: beside its one subject, in the closest directory holding several, or under `tests/` with a register entry when its subject is outside `src`. Fixtures, compile-only cases and support stay under `tests/`.

The placement tooling's suffix rules become shared rules for every Node package, in place of a directory scheme for three and a suffix scheme for one. The placement check stops treating every file under `test-kit/src` as support: a test file there is checked as a test, and the helpers beside it are still followed as support.

The move goes first, so the debt list is first written against the final layout.

### Report first, then required

The check runs in two parts:

- **Static part.** Test files beside source, triggers, the registers, and debt rules 3 to 6, which compare the two lists as recorded. It needs no coverage, runs in a few seconds, and joins `pnpm lint:tests`, so it runs on drafts.
- **Coverage part.** The floor, rule 2 and the changed-lines rule. It runs in the coverage jobs, on the suites those jobs measured. A pull request that changes the debt list or a register selects every coverage suite, so a recorded figure is always checked against a measurement before it merges.

**What "measured" means.** The coverage runner writes a results file beside the lcov files: for each suite, whether it ran, whether its tests passed, whether its report is present and complete, and how many attempts it took. A suite whose tests fail, or which leaves no report, is run once more. The checker applies the coverage rules only to a suite whose final attempt passed with a complete report. Any other suite is unmeasured: its rules are skipped, the top of the summary names it, and it does not fail the obligations result. The coverage job's own result still shows the failure. An unmeasured suite on `main` is logged as a known issue, as other speed failures are.

**The result people merge on.** A rollup job, `Coverage / Obligations`, runs on every pull request event the coverage workflow does. It reports success when the coverage jobs were skipped, by path or because the pull request is a draft, and otherwise reports the checker's result. It is the only job that becomes required, so a pull request that changes no measured path, and one opened before the check existed, both get a result.

**The order.** Each step is its own pull request or setting change:

1. Both parts report and fail nothing (tasks 2 to 5).
2. Every session with an active change is told the date the static part will fail.
3. The static part fails the lint job (task 6).
4. The rollup exists and reports the real result, and is not required. The complete rules run in report mode for 20 consecutive coverage runs on `main`, counting a run as clean only when no suite was unmeasured and no rule reported a violation on `main` itself (task 7, first half).
5. Every open pull request that is not a draft has a result from the rollup, by its own next run or a re-run. Then, with the owner's approval, the rollup is added to the required checks (task 7, second half).

If the window in step 4 is never met, the rollup stays a report, and the cause is a known issue.

Rejected: failing the check when a suite could not be measured. A timing failure under a slower run would then block a merge.

Rejected: making the coverage job itself required. It is skipped by path and on drafts, and a required check with no result blocks a merge.

## State, authority and failure behavior

No application state changes. The change adds checked-in files the checker reads and writes, and one file the coverage runner writes for it:

| File                  | Meaning                                                                                                                                      | Set by                                                                                                      | Cleared by                                                        | Read by                               | Invariant                                                                                                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Debt list entry       | A source file or flow side that does not meet an obligation, its uncovered lines and branches, and the entry it came `from`                  | `--update`, from the measurement; a kind's first entries are written by the pull request that adds the kind | `--update`, when nothing is owed or the file is gone              | The static and coverage parts; BI-067 | Every entry owes something now and names a file or flow that exists; measured uncovered counts are no higher than the entry's; rules 4 and 5 hold against the comparison commit |
| Register entry        | A flow and its tests; a retired flow and its replacement; an entry point and its test; a `tested-by` link; a capability with no flow and why | By hand, in the pull request that adds the flow, file or spec                                               | By hand, when the file goes; a flow leaves only through `retired` | The static part; plans, by flow ID    | Every named file exists and has a kind that can prove what the entry claims; no flow or side is missing against the comparison commit                                           |
| Coverage results file | Each suite's final outcome in one coverage run                                                                                               | The coverage runner, every run                                                                              | The next run                                                      | The coverage part                     | Not checked in. A suite absent from it is unmeasured                                                                                                                            |

Failure behaviour:

- A source file the parser cannot read fails the static part with the file named.
- A debt entry and a register entry for the same obligation fail the check.
- A results file that is missing where the coverage part runs fails it: that is a broken job, not a slow test.
- A comparison commit that cannot be read fails the check on a pull request.

## Verification strategy

- **Checker rules:** unit tests under `tooling/tests/`, on small fixture trees: each class of file with a control, test-name matching with the longest stem and each suffix, each trigger with a control that must not match, each of the seven debt rules, the `from` rule for a split and a rename, a newly enrolled kind, the comparison commit present and unreadable, and the changed-lines arithmetic against a diff and an lcov file written by hand, with controls for a duplicated line, copied code and a reindented move.
- **The inventory:** a test that the checker's file list and each coverage config's include and exclude agree.
- **The checker on the repository:** `pnpm test:obligations` passes on the branch that adds it, and a mutation run shows it fails: add a logic file with no test, delete a named flow test, delete a test so a file's uncovered count rises, add a debt entry that raises a package's total, remove a flow. Restore from a copy each time.
- **The file moves:** the case lists of the three packages before and after, compared with `tooling/test-placement/case-list.cjs compare` and a mapping from old paths to new, with the deep project's cases and `owned.test.ts`'s cases included.
- **In CI:** read on the pull requests themselves: the comparison commit was found, both comparison rules ran, the summary names the suites measured, and a deliberate uncovered function on a scratch commit is reported.
- **Guides and templates:** `pnpm test:openspec`, the Markdown checks, and a trial `openspec instructions design` on a scratch change to see the flow rule reach an author.
- **Core flows touched by this change:** None. It changes no product behavior.
- Not verified locally: the integration-tier figures, which exist only in CI and only after `add-test-coverage` task 4.

## Migration, rollout and recovery

No data migrates. Rollout is the order above.

To back out, remove the step from the lint job, or remove the rollup from the required checks. The lists and guides are inert without them.

## Risks and open decisions

- **A coverage figure that moves between runs.** Seeded tests use fixed seeds, but a test that takes a different path under load would move a file's figure. Task 2 measures this over repeated runs before any figure can fail a job, and allows a few lines of slack in rule 2 if it must.
- **A class that fits badly.** A schema file is declarations and owes no unit test; in `contracts` those files stay under that package's contract tests. A file of constants that holds one small arrow function is logic. The fix for a real misfit is a `tested-by` entry, not a looser rule.
- **A trigger that misses a file.** A file that runs SQL through a helper the config does not list is not marked. Task 3 lists every exported function of `src/db/` and every `*.repository.ts` file and checks each is caught.
- **A rollup that reports success without a measurement.** The rollup passes when the coverage jobs were skipped. If a push and a mark-ready together skip the jobs on a pull request that should have run them, as [#913](https://github.com/MitchReyno/InvenTree-Importer/issues/913) describes for the test jobs, the rollup passes too. This change does not fix that; the next push measures the pull request, and `main` is measured on every push.
- **Open pull requests when the check starts failing.** A branch that adds a source file with no test fails once it merges `main`. The report stage, the message to each active session and the order above are the mitigation.
- **Deferred limit: no floor on SQL, route and workflow files.** Until task 8, such a file is held by its unit and integration test files, by name or by a `tested-by` link, and not by a measured figure or the changed-lines rule. In the intake server that is roughly the 200 files the trigger counts in the proposal cover. Owner: task 8 of this change, or BI-067 if `add-test-coverage` task 4 has not merged when the other bundles have.
- **Deferred limit: functional tests are held by the register, not measured.** Owner: none planned. [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962) would need fixing first.
- **Open for the owner:** the drafted flow list, and the branch-protection change in task 7.
