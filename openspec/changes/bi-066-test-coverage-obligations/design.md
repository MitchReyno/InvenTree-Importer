# Design assessment

## Context and grounding

The change adds rules, a checker and two checked-in lists. It touches no product code. The pieces it builds on:

- `tooling/test-placement/` lists every test file with its package, kind and tier, and keeps a checked-in register with stale-entry rules (`intake-server/tests/placement.json`). Its import walk follows support modules only (`capabilityMap`, `isSupportModule` in `check.cjs`), and it treats everything under `test-kit/src` as support.
- `tooling/test-coverage/run.cjs` runs each suite once with coverage, all of its projects together, and reads the lcov totals. It keeps each suite's outcome in memory and writes a table for people. It exits non-zero when a suite wrote no report.
- `coverage.yml` runs on pull requests that are not drafts, for the paths that changed, with a default shallow checkout and a 20-minute deadline per job. `lint.yml`'s TypeScript job is selected only when frontend or intake paths change. Other workflows already publish an always-reporting rollup over path-selected jobs (`intake-tests.yml`). Task 11 replaced those jobs with the single `Coverage` job described under [Coverage in the test jobs](#coverage-in-the-test-jobs).
- The intake server names a test's kind in its file name and puts it beside its subject. The frontend does the same with fewer kinds. `contracts`, `test-kit` and `media-decoder` name the kind by directory, under `tests/<kind>/local/`.
- The planning schema's guides and templates under `openspec/schemas/bench-intake/` are where a rule for every plan lives.

Complexity: moderate. The checker is about the size of the placement check.

## Goals and constraints

The outcomes are in [proposal.md](proposal.md). The constraints that shape the design:

- `main` passes the check on the day it lands. Nothing in this change writes a missing test for existing code.
- A rule an agent can follow without reading the checker: one guide section, and a failure message that says what to add and where.
- Many sessions work at once. A checked-in list must not make their branches conflict often, and a new required check must not fail or strand their open pull requests without warning.
- Slowness and timing failures under coverage are never a reason a pull request cannot merge.
- Two rules the first two review rounds showed the design must hold by construction, not by a growing set of cases:
  - **Gaps may move with code and may not be created.** The check can tell the two apart only from what it can see: the diff and one measurement. So it keeps no recorded coverage figures to compare with.
  - **A check runs wherever its rule applies, and never takes a missing measurement for a violation.** The Coverage job passes with a note when a test job was skipped, failed, was cancelled or timed out. The other things that fail each part are under [failure behaviour](#state-authority-and-failure-behavior).

## Decisions and alternatives

### The source inventory

The checker and the coverage runs use one list of source files. A shared module gives each package's include and exclude globs, and each package's Vitest coverage config reads the same module. A file is in the inventory exactly when coverage counts it: a `.ts` or `.tsx` file under the package's `src`, other than tests, declaration files, the frontend's `src/test/` and `src/test-setup.ts`, and generated code. `contracts/generated/` is outside `src` and outside the inventory.

A test under `tooling/tests/` holds the two together: every file the checker lists is one the coverage config includes, and the reverse.

### Which files owe a unit test

The checker reads each inventory file with the TypeScript parser and looks only at its top-level statements:

| Class        | How it is recognised                                                                                                                                                                                                              | Owes                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Entry        | A `main.ts` or `*-main.ts` file listed in the register as an entry point, with the functional test that starts it                                                                                                                 | The named functional test exists and names the file's path. No unit test, and no other trigger applies |
| Logic        | Any top-level function or class declaration; a top-level `const` whose initializer is itself a function or arrow function; or a top-level statement that is not an import, an export, a type declaration or a `const` declaration | A unit test beside it                                                                                  |
| Declarations | Everything else: imports, exports, type declarations, and `const` declarations whose initializer is not a function                                                                                                                | No test file                                                                                           |

The classes are tried in that order, so a file is in exactly one. A schema built by a call is declarations even when the call takes callbacks. (`contracts/src/capture-stock.ts` was the example here, but that file also declares functions, so it is logic; see `notes.md`.) A `const` initialized by a call with a side effect is also declarations: the rule is about syntax, and this is its accepted limit. The written-lines rule below applies to every class, so code inside such a file is still measured.

A unit test is "beside" a source file when:

- it is in the same directory;
- its name is the source file's stem, then a dot, then anything, ending in `.test.ts` or `.test.tsx`;
- the placement tooling classes it as a unit kind of its package (the "unit level" column in the table below). The kind comes from the tooling that runs the file, not from words in its name, so the intake server's `log.contract.test.ts` is a unit test and `routes.integration.test.ts` is not. A policy audit is not a unit kind: `logo-match.policy.test.ts` beside `logo-match.ts` does not meet the obligation;
- its run-time imports reach the source file, directly or through other files of the package. An import of types only does not count.

When two source files' stems match a test, the longer stem owns it. So `sessions.service.test.ts` and `sessions.service.supported.test.ts` both belong to `sessions.service.ts`.

A file whose logic is tested from another test of a unit kind, with no test of its own, takes a `tested-by` entry in the register naming that test, which must reach it by a run-time import.

Rejected: a hand-kept list of exempt files by category. The class is a fact about the file, and a parser can read it.

Rejected: a test-file rule with no measurement. A test that never calls its subject would meet it. The written-lines rule is the measurement.

### Coverage by level

Coverage is measured in runs that each hold one level's projects, one lcov file per suite and level, and each project still runs once. Task 2 made those runs in coverage jobs of their own; task 11 moved them into the test jobs ([Coverage in the test jobs](#coverage-in-the-test-jobs)):

| Suite           | Unit level                      | Other level                                  | Not measured                                           |
| --------------- | ------------------------------- | -------------------------------------------- | ------------------------------------------------------ |
| `frontend`      | `unit`, `unit-dom`, `component` | `policy`, `feature`, `scripts`               | End-to-end journeys                                    |
| `contracts`     | `unit`, `contract`              | `policy`, `integration` (loopback listeners) | `deep`                                                 |
| `media-decoder` | `unit`                          | `policy`, `functional`                       | –                                                      |
| `test-kit`      | `unit`                          | `integration`                                | `owned.test.ts`, on the built-in runner                |
| `intake-server` | `unit`                          | `policy`                                     | `functional`, unless `TEST_COVERAGE_KINDS` turns it on |

The intake server's `integration` tier is a level of its own, measured by default. The guide carries this table. `contracts`' `contract` project is a unit kind: its tests call the schemas in process. Policy audits are measured apart, so a line only an audit runs does not count as unit-tested.

Coveralls still receives every level of every suite. The split by itself leaves each suite's totals as they are, which task 2 checks before anything else changes. The shared inventory then changes them once, in the four Node packages, because a source file no test loads starts to count. Task 2 records the totals on each side of that step, and the first upload from `main` after the merge is the new base. The test that holds the uploaded flags equal to the runner's suites is updated in the same task.

### Coverage in the test jobs

The owner's requirement, given after task 2 merged: coverage is collected as part of the standard test jobs, no job runs the tests a second time for it, and one coverage job collects what the finished test jobs measured. Task 11 delivers it, and tasks 4, 7 and 9 build on it.

- **The switch.** A test run measures coverage when `TEST_COVERAGE_DIR` names a directory for its report, and is unchanged when it does not. Every Vitest config reads it. The four Node packages take the settings from `tooling/test-coverage/config.cjs`; the frontend's config repeats them, as it repeats the globs. The report directory is never emptied, because it comes from the environment. The variable does not choose the tests. A run of both levels given the variable writes one report for both, and Vitest's own `--coverage` flag measures with the variable unset; neither is refused. CI and `pnpm coverage` set the variable only on the runs in the table, and a test holds those runs to one level each.
- **One level to a run.** A run's report belongs to a level only if the run holds that level's projects and no others. The frontend's CI runner makes one run for each project, where component and feature shared one. `contracts`, `test-kit` and `media-decoder` gain `test:other`, and their `test:unit` becomes the unit level exactly: it drops `policy` in `contracts` and `media-decoder`, and in `test-kit` it gains the file kept on the built-in runner. `test` is unchanged. The intake server's `test:unit` and `test:policy` are already its two levels. `tooling/test-coverage/runs.cjs` is the one table of these runs, read by the local command, the frontend's CI runner and the collector.
- **Parts.** Each run writes `coverage/<suite>/<level>/<part>/lcov.info`. The collector merges a level's parts into `coverage/<suite>/<level>/lcov.info`, summing each line's, function's and branch's hits, and writes nothing for a level that is missing a part. Tests hold the merge's arithmetic on small reports. On the frontend's unit level, the merge of the three parts matched the level run whole in every line and function, and in all but 3 of 18,028 branches; those three are on one line that no part reported as hit, so the difference is in what Vitest reports for one project at a time and not in the merge.
- **The jobs.** `Test / Frontend`, `Test / Packages and tooling`, `Intake Tests / Unit` and `Intake Tests / Policy` set the variable and keep `coverage/` as a `coverage-part-…` artifact. The packages job runs `test:unit` and `test:other` in place of `test`, so each file still runs once. One job, `Coverage` in `ci.yml`, needs the two test workflows, runs when either suite group is selected on a ready pull request or a push to `main`, downloads the parts, runs the collector and uploads the ten Coveralls flags. It runs no test. `coverage.yml` and `coverage-main.yml` are deleted.
- **What "measured" means.** A level is measured when its test job succeeded and its merged report exists. Each reusable workflow hands on its measuring jobs' results as outputs, and the Coverage job gives them to the collector with the changed-paths selection of each group. The collector writes one verdict for each level, and only a measured level is uploaded to Coveralls; a level whose tests failed keeps its figures in the table, marked incomplete. Nothing is stored for it: the results file, the second attempt and the attempt deadline that this plan first gave task 7 are gone, because the test job's own result already says whether the tests passed. The rule in one place: a level is uploaded only when its job passed, every one of its parts is whole, and the parts were all downloaded. A part is whole when it has a source record and does not end inside one. One table of damaged cases tests the rule: a part missing, empty, cut short or cut inside its last marker, a failed job, a missing result and a failed download each leave the level not uploaded.
- **When the Coverage job fails.** The other sections refer to this list. It fails when the reports and the results disagree, each of which means the wiring is broken: a test job that succeeded left a level without a report; a job the changed paths selected has no result, which a selected job always has; or a job said not to have run, or a kind that is switched off, left a report. The second and third are there because a result that the workflow failed to hand on would otherwise read as a skip. A failed or cancelled test job is reported in the table and does not fail it; that job has already failed the run. The test jobs' coverage uploads are best effort, so a failed upload shows here and not in a required job. It also fails when the parts could not all be downloaded, and when `TEST_COVERAGE_KINDS` holds a word that names no kind. Task 7 adds two more, on a pull request: a written-lines violation, and a checker that could not run. All of these stay failures: the job is advisory, so they do not block a merge by themselves, and passing would hide the problem.
- **`main`.** The Coverage job runs on a push to `main` under the same path selection as the test jobs, and levels that were not measured keep their Coveralls figures. A push that selects neither group, and a run a later push cancelled, make no Coveralls build.
- **Speed.** The required test jobs now carry coverage's cost. Their elapsed gates and file budgets are measured again with coverage on. A measured frontend run gets the two-minute case and hook deadlines the coverage jobs used. A test that fails only under coverage now fails a required job, so it is fixed: a survey of the last 57 coverage runs on `main` found one such file, `raw-output.test.ts` ([#994](https://github.com/MitchReyno/InvenTree-Importer/issues/994)), which task 11 fixes.

Rejected: coverage jobs of their own, and the test jobs calling the coverage runner, which is what the owner ruled out or amounts to it. Rejected: Vitest's blob reports merged in the Coverage job, which needs the packages installed and the source transformed again there. Rejected: leaving the merge to Coveralls, which would leave the summary and the checker without a level's report. Rejected: selecting a level's projects by an environment variable inside one config, which hides from the collection check which files a script runs. Rejected: changing `main`'s concurrency so that no run is cancelled, which is a wider change than coverage.

### Written lines are covered

This is the one rule that coverage decides. Of the lines a pull request writes in inventory files, at least 80 percent are run by the unit level of the file's package. It is applied twice: over the whole pull request, and over each file the pull request adds.

The test jobs only measure. Each publishes its levels' lcov files, and one checker, in the Coverage job, joins them with the diff and applies the rule once over the pull request. So a pull request with 7 of 10 written lines covered in one package and 10 of 10 in another is judged on 17 of 20.

- **Written** means code that is added or changed, and not moved. The checker compares each file's lines of code at the comparison commit with its lines of code now, so comments, blank lines, imports and re-exports of names are neither written nor moved: an edit to a comment writes nothing, and code taken out of a comment is written. A run of three or more consecutive added lines is a move when the same pull request removes the same run, compared with indentation stripped. Each removed run is matched once. A file Git pairs with a deleted source file is that file renamed: it is compared with it and is not a new file. Code that comes out of a test or a support file is written, and a source file made from one is new. Lines are compared token by token, so a comment or spacing between tokens changes nothing. So one removed `return null` exempts nothing, copied code is written code, a rename with no edit writes nothing, and a function moved into another file or scope is not written.
- Only lines that lcov has a record for count, in both halves of the fraction. Where fewer than ten such lines are written, in the pull request or in one new file, up to two of them may be uncovered.
- A file with a SQL, route or workflow trigger (below) is left out. Its lines are mostly statements that only a real database runs, and the integration level is not measured yet. Entry points are left out too.
- A suite that was not measured is left out of both halves of the fraction, and the summary names it. The rule still applies to the suites that were measured: an unmeasured suite never fails the check and never hides a violation in another.

So new code arrives tested at the unit level, in new files and old ones. Code that only a feature test runs does not pass, which is the measured half of "a unit test beside it".

What this rule does not decide, and where that goes instead:

- **Old lines that lose coverage**, because a test was deleted or weakened. The diff shows the deleted test to the reviewer, and Coveralls reports the drop against the base on the pull request. The checker does not gate it.
- **Old code that was never covered.** The checker prints a report, per package and level, of the files under 80 percent of lines or 70 percent of branches. Nothing fails on it. It is BI-067's worklist.

Rejected, after two review rounds: a checked-in list of each under-covered file's uncovered counts, with rules that a package's total may not rise and that a new entry must name the entry it came from. Each round found another way to add debt while appearing to move it (borrowing from an untouched file, a file falling under a percentage by deleting covered code), and each fix needed the base commit's measurement to tell the cases apart, which a checked-in number does not give.

Rejected: measuring the base commit in the same job to compare line by line. It doubles the slowest part of a job that already runs close to its deadline under load.

### The gap list

Files that owe a test and do not have it today are on a checked-in gap list: a path and what it owes (`unit-test`, and later `integration-test` and `functional-test`), one line per file and kind, sorted. A file that owes two kinds has two lines. It holds no figures. Its header names the kinds it holds.

The rules:

1. A file that owes a test and is not on the list has the test.
2. An entry for a file that is gone, or that no longer owes what the entry says, is stale and fails the check.
3. Against the comparison commit (below), an entry may be new only when:
   - its kind is one the comparison's header does not name. Only a change to the checker adds a kind, and that pull request writes the kind's first entries; a kind the checker does not know fails the check; or
   - its file is new, and every line in it is moved, by the definition above, other than imports and re-exports of names (`export { … }`, `export … from`). An `export` that holds an expression or a declaration is code and must be moved like any other line. The source is files the comparison's list held for the same kind. A rename is the whole-file case. A split that also adds code does not qualify: the new file gets its test, or the split and the addition go in separate pull requests.
4. A pull request that writes ten or more lines in a file listed for `integration-test` or `functional-test` removes the entry: it adds the test. This holds for every file listed for those two kinds, whether or not the written-lines rule also measures it. The SQL, route and workflow files among them are outside that rule, so without this a listed repository could keep growing untested. A file listed only for `unit-test` needs no such rule, because the written-lines rule already measures what is added to it.
5. `pnpm test:obligations --update` removes stale entries and adds the entries rule 3 allows.

So a rename or a pure split of an untested file carries its gap, because the code only moves. A new file cannot borrow a gap from a file it took nothing from, and cannot bring new code in under one. An existing file that comes to owe a test, because it gains its first function or its first SQL call, gets the test.

What the list does not bound: fewer than ten written lines at a time in a file listed for an integration or functional test. That is the allowance for a small fix, and it is in the risks below.

The list only changes on lines for files a pull request touches, so two branches rarely conflict.

### The comparison commit

Rules 3 and 4, the written-lines rule and the flow register's rule compare the tree under test with one commit:

- In CI on a pull request, the job tests the merge commit, and the comparison is its first parent: the base branch's tip. The jobs fetch two commits deep so that parent is present.
- Locally, it is the merge base with `origin/main`.
- On a push to `main`, the static part compares with the pushed commit's first parent, which is the tip before the merge, so the same rules run on what each merge brought in. The written-lines rule does not run there: the coverage run on `main` only measures and reports.

In the static part on a pull request, a comparison commit that cannot be read fails the check: that job has no slow step to excuse it.

### Where an integration or functional test is required

The guide states the triggers for a person. The checker detects the ones a parser can see:

| Trigger                                        | Detected by                                                                                                                                                                                                                                                                                                   | Owes                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Runs SQL (intake server)                       | The file is named `*.repository.ts`; or it calls `.query(` on a client, a pool or a transaction; or it imports a query helper from `src/db/` at run time (`queryDatabase`, `executeDatabaseQuery`, `transaction` and any other the register lists). The query builder is reached only through `queryDatabase` | An integration test                                              |
| Is a route module (intake server)              | File name `routes.ts` or `*-routes.ts`                                                                                                                                                                                                                                                                        | An integration test, which assembles the app                     |
| Defines durable workflow steps (intake server) | Run-time import of the workflow SDK                                                                                                                                                                                                                                                                           | An integration test                                              |
| Starts a process or a worker (intake server)   | Run-time import of `node:child_process` or `node:worker_threads`                                                                                                                                                                                                                                              | A functional test                                                |
| Hand-written HTTP transport (`contracts`)      | The files the register lists, at first `client-runtime.ts` and `client-policy.ts`                                                                                                                                                                                                                             | An integration test of that package, against a loopback listener |

An entry point is not subject to these: it owes the one test its register entry names. Only a `main.ts` or `*-main.ts` file may be one, and the test is a functional test that names the file's path, so an ordinary module cannot take the exemption. So a worker's main file that imports the workflow SDK owes its functional test and nothing else.

These are triggers by the guide only, because the intake rules already let a unit test use the real thing: a protocol client (a unit test with its own loopback listener), filesystem behaviour such as atomic writes and renames (a unit test with temporary files), and a clock or timer (the installed test clock). The guide says to use the real seam in those unit tests and not a fake of it.

The guide also lists what falls under the SQL trigger, so an agent recognises it: row mapping for JSON columns, dates and 64-bit integers; idempotency keys; outbox and retry records; persisted queues and schedules; caches invalidated from the store; and permission checks written into a query. Migrations are not a per-file trigger: every integration test runs them when its database is made.

An obligation is met in one of two ways:

- a test of the right kind beside the file, named for it; or
- a `tested-by` entry naming a test of the right kind that reaches the file.

A test reaches a file in one of two ways, and the checker has its own walk for both, because the placement check's stops at support modules:

- **By import.** The file is in the test's import closure: static imports and literal dynamic imports, followed through the package's own files, its generated ones included. A test that assembles the app reaches every repository the server imports, and `contracts`' loopback tests reach `client-runtime.ts` through the generated client.
- **By starting it.** For a functional test, the test or a support module in its closure names the file's path in a string, as `session-worker.functional.test.ts` names `session-worker-main.ts`. The placement register's `vm-mounted` check already reads paths this way.

Files that meet neither today go on the gap list.

When the integration tier is measured (`add-test-coverage` task 4), task 9 adds it as a level and reports two things for SQL, route and workflow files: the written-lines figure on the unit and integration levels together, and whether the integration level alone runs any line of the file. Both are reports in this change. Functional tests get no line measure: a child killed by a signal writes no coverage ([#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962)), and the process tier is the slowest to measure.

Rejected: an import of the PostgreSQL driver as the SQL trigger. 372 of the 381 files that import it import only types.

### Core flows

A core flow is a path a person or operator takes through a public entry point that ends in a durable result: a row, a file, a write to the inventory, or a state another process acts on. A flow is proved by a flow test, which is a test at that entry point:

- In the intake server, an integration test that assembles the app, or a functional test. A flow marked as crossing a process (a worker, the decoder, the agent VM) needs a functional one.
- In the frontend, a feature test.
- Across both, an end-to-end journey. It counts for both sides.

The register is one checked-in file, `tooling/test-obligations/register.json`, with an entry per flow in its `flows` list: an ID, a name, the spec capabilities it comes from, whether it crosses a process, and for each side it has (`server`, `ui`) the test files that prove it. A flow that crosses a process has a server side. The checker holds that:

- each named test exists and has a kind that can prove that side;
- a side with no test is on the gap list, and nowhere else. A side is never added to the gap list after task 5 writes it: a new flow, or a new side of one, arrives with its test;
- every directory under `openspec/specs/` is named by at least one flow or by the register's `specsWithoutFlow` list, with a reason, and not by both. A new spec therefore fails the check until someone decides which it is;
- against the comparison commit, no flow ID, no side of a flow and no process mark has gone. A flow that is really retired or merged moves to the register's `retiredFlows` list with a reason and the ID that replaces it, and with the side or `process` when only that went. The reviewer reads the reason.

It cannot hold that the test exercises the flow, or that an integration test assembles the app. Review does, as it does for the placement register's reasons. A flow test that is skipped without an environment variable, as the real-VM tests are, still counts.

Rejected: generating the flows from spec scenarios. There are 1,564 scenarios, most of them rules of one screen or one function, which unit and component tests own.

The first draft, from the main specs. Task 5 built the register from it and mapped the existing tests; the register is the list from then on, and the owner edits it there.

| ID                        | Flow                                                                                                                                                                                        | Specs                                                                          | Server | UI  | Process |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ | --- | ------- |
| `access-bootstrap`        | Bootstrap reports the configured development-key mode and its actor without returning the key, a request with the wrong Host or Origin is refused, and a server not set up refuses commands | `access-identity`                                                              | Yes    | Yes | No      |
| `settings-agents`         | Change agent settings, sign in to a provider, and pick a model from the provider's list                                                                                                     | `app-settings`, `shared-vm-execution`                                          | Yes    | Yes | Yes     |
| `settings-inventory`      | See the inventory server and its token's status in Settings, check the token, replace it with one checked before it is saved, and go back to the environment token                          | `app-settings`, `header-connection-status`                                     | Yes    | Yes | No      |
| `connection-status`       | The header reports the inventory connection on its own schedule                                                                                                                             | `header-connection-status`                                                     | Yes    | Yes | No      |
| `capture-create-batch`    | Create a batch that starts from the app's defaults, and change its settings                                                                                                                 | `capture-records`, `capture-batch-settings`                                    | Yes    | Yes | No      |
| `capture-add-evidence`    | Add photos and notes, by picker, drop, paste or phone, into groups, and move evidence between groups or out of them in one atomic command                                                   | `capture-grouped-evidence`, `capture-media`                                    | Yes    | Yes | No      |
| `capture-media-pipeline`  | A retained original is decoded and its previews and crops are made, with a busy decoder waited for                                                                                          | `capture-media`                                                                | Yes    | No  | Yes     |
| `capture-remove-restore`  | Delete evidence and restore it, with a refusal where history must stay                                                                                                                      | `capture-grouped-evidence`, `capture-media`                                    | Yes    | Yes | No      |
| `capture-edit-lots`       | Add, split, merge, move and bulk-edit lots under revision checks and idempotency                                                                                                            | `capture-records`                                                              | Yes    | Yes | No      |
| `capture-proposed-values` | An agent proposes a quantity or tags from evidence, and the value stays a proposal until a person reviews it                                                                                | `capture-inference-preferences`, `review-records`                              | Yes    | Yes | Yes     |
| `capture-references`      | Pick a location or supplier, or propose a new one                                                                                                                                           | `capture-reference-selection`                                                  | Yes    | Yes | No      |
| `capture-archive-resume`  | Archive a batch and resume it                                                                                                                                                               | `capture-records`                                                              | Yes    | Yes | No      |
| `processing-start`        | Start processing: the job, its attempt and its lane, with the command dispatched durably                                                                                                    | `processing-coordination`                                                      | Yes    | Yes | Yes     |
| `processing-examine`      | The lead session forms draft lots from observations, and new evidence wakes it                                                                                                              | `processing-lot-forming`                                                       | Yes    | Yes | Yes     |
| `processing-stages`       | Examine hands on to the later stages, which run in parallel on a stable identity                                                                                                            | `processing-stage-pipeline`                                                    | Yes    | Yes | Yes     |
| `agent-turn`              | One agent turn on the shared VM: admission, tools, streamed status and settlement                                                                                                           | `processing-agent-sessions`, `shared-vm-execution`, `provider-runtime`         | Yes    | No  | Yes     |
| `agent-question-answer`   | An agent asks, the operator answers step by step, and the session continues                                                                                                                 | `processing-agent-sessions`, `processing-coordination`, `processing-workspace` | Yes    | Yes | Yes     |
| `agent-cancel-recover`    | Cancel or pause a session; shutdown settles turns in flight; startup confirms held capacity                                                                                                 | `processing-agent-sessions`, `processing-coordination`                         | Yes    | Yes | Yes     |
| `agent-raw-output`        | A turn's raw provider output is captured, redacted, stored and read                                                                                                                         | `processing-agent-sessions`                                                    | Yes    | Yes | Yes     |
| `agent-web-tools`         | VM web tools run under the sealed web setting and the egress rules                                                                                                                          | `shared-vm-execution`, `processing-agent-sessions`                             | Yes    | No  | Yes     |
| `processing-match`        | Search the inventory by strong keys, ask the match question and record the decision                                                                                                         | `processing-match`, `inventory-target-protection`                              | Yes    | Yes | Yes     |
| `processing-research`     | A research session reads sources through the broker within its budget, leaving receipts                                                                                                     | `research-broker`                                                              | Yes    | No  | Yes     |
| `processing-images`       | The Images stage proposes crops through the app's image tools                                                                                                                               | `processing-agent-sessions`, `processing-workspace`                            | Yes    | Yes | Yes     |
| `processing-rework`       | An answer, an edit or removed evidence supersedes values and reworks only what relied on them                                                                                               | `processing-stage-pipeline`, `processing-lot-forming`                          | Yes    | Yes | Yes     |
| `agents-overview`         | List sessions across batches and recover a failed one                                                                                                                                       | `agents-overview`                                                              | Yes    | Yes | No      |
| `review-lots-records`     | Review lots and records, edit a record, steer the proposing step and exclude a lot                                                                                                          | `review-records`, `review-workspace`                                           | Yes    | Yes | No      |
| `review-map`              | Draw and edit regions on the review map                                                                                                                                                     | `review-workspace`                                                             | Yes    | Yes | No      |
| `review-dismiss-warning`  | Dismiss a warning with a reason so review can go on; the dismissal holds across a restart and lapses when the subject's facts change                                                        | `approval-preparation`, `review-records`                                       | Yes    | Yes | No      |
| `approval-prepare`        | Prepare the selected lots: read the target, freeze the plan and report blocking issues                                                                                                      | `approval-preparation`, `processing-match`                                     | Yes    | Yes | No      |
| `apply-run`               | Approve the exact plan and apply it: one writer, one intent per request, honest results                                                                                                     | `apply-execution`, `changes-commit`                                            | Yes    | Yes | Yes     |
| `apply-cancel-recover`    | Cancel a run, stop on an unknown outcome, and recover the original run                                                                                                                      | `apply-execution`                                                              | Yes    | Yes | Yes     |
| `apply-attachments`       | Images and attachments are written to the inventory and confirmed                                                                                                                           | `apply-execution`, `approval-preparation`                                      | Yes    | No  | Yes     |
| `target-protection`       | Writes go only to an owned loopback target, sent once, with reads on the allowlist                                                                                                          | `inventory-target-protection`                                                  | Yes    | No  | No      |
| `live-updates`            | A committed change reaches an open page, and a gap resets the page to a fresh read                                                                                                          | `live-updates`                                                                 | Yes    | Yes | No      |
| `workflow-status`         | The header summarises the batch's work and what needs attention                                                                                                                             | `header-workflow-status`                                                       | Yes    | Yes | No      |
| `batch-navigation`        | Move between a batch's tabs, with old links redirected                                                                                                                                      | `batch-navigation`                                                             | No     | Yes | No      |
| `operations-maintenance`  | Migrate, refuse a mismatched schema, report readiness, drain the web process, back up and restore                                                                                           | `operations-backup-restore`                                                    | Yes    | No  | Yes     |
| `dev-launcher`            | `pnpm dev` brings up the stack and the agent VM, and stops what it started                                                                                                                  | `development-launcher`                                                         | Yes    | No  | Yes     |
| `vm-setup`                | `pnpm vm:setup` prepares the agent VM from a fresh clone, and running it again is safe                                                                                                      | `development-launcher`                                                         | Yes    | No  | Yes     |
| `request-logging`         | Each request to the web process and to the tool server is recorded under that server's own request ID                                                                                       | `server-logging`                                                               | Yes    | No  | Yes     |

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

`contracts`, `test-kit` and `media-decoder` take the intake server's scheme: the kind is a suffix (`.test.ts`, `.policy.test.ts`, `.contract.test.ts`, `.integration.test.ts`, `.functional.test.ts`, the intake server's `.functional.serial.test.ts`, and `contracts`' existing `.deep.test.ts`), and a test sits by the intake rules: beside its one subject, in the closest directory holding several, or under `tests/` with a register entry when its subject is outside `src`. Task 1 places each test by reading what it asserts on; `contracts`' loopback client tests have `client-runtime.ts` and `client-policy.ts` among their subjects. Fixtures, compile-only cases and support stay under `tests/`.

The placement tooling's suffix rules become shared rules for every Node package, in place of a directory scheme for three and a suffix scheme for one. The placement check stops treating every file under `test-kit/src` as support: a test file there is checked as a test, and the helpers beside it are still followed as support.

The move goes first, so the gap list is first written against the final layout.

### Report first, then binding

The check runs in two parts:

- **Static part.** Test files beside source, triggers, the registers and the gap list. It needs no coverage and runs in seconds. It is its own job, `Lint / Test obligations`, selected on every pull request whatever paths changed, drafts included. So a pull request that only adds a spec, or only edits the gap list, is checked.
- **Coverage part.** The written-lines rule and the report of under-covered files. The test jobs measure and publish; the checker runs once, in the Coverage job, over what they published.

**What "measured" means.** A level is measured when the collector's verdict for it is `true`: its test job succeeded, every part is whole and the parts were all downloaded, which is also when its merged report exists and its job passed ([Coverage in the test jobs](#coverage-in-the-test-jobs)). The checker applies the written-lines rule only to a measured unit level. Any other is unmeasured. No results file, second attempt or attempt deadline exists: the plan first gave them to task 7, and task 11 made them unnecessary.

**The Coverage job's result.** The rollup is the one `Coverage` job. From task 4 it reports the written-lines result and does not fail on it. From task 7 it fails when the checker ran and reported a violation. When the path selection or a draft skips it, it has no result. When no unit level was measured because a test job failed or was cancelled, it passes and says why at the top of its summary. When some were measured and others were not, it judges the measured ones and names the rest. It has other failures too, which [Coverage in the test jobs](#coverage-in-the-test-jobs) lists. It is the only coverage job, and it is advisory: [workspace checks](../../../docs/workspace-checks.md#before-merging) says how to judge a failure.

**The order.** Each step is its own task:

1. Both parts report and fail nothing (tasks 2 to 5).
2. The static part's reports on open pull requests are read, and every session with an active change is told the date it will fail and what its own pull requests would fail on.
3. `Lint / Test obligations` fails on a violation and is added to the required checks (task 6). Before that, the full rule set is run against every open pull request, drafts included, as it would merge today: its head merged with `main` in a scratch worktree, which takes seconds. A run already on the pull request does not count, because it may predate a rule. Each violation found is read and its owner told what to add. The job has run on every pull request event since task 2, so no pull request is left without a result when it becomes required.
4. The rollup lands and fails on a violation. It is advisory and is not added to the required checks (task 7).

The required checks do not ask for a branch to be up to date, so a pull request can merge on a result from before a rule existed. Step 3 finds those ahead of time. If one lands anyway, the static job fails on that merge's push to `main`, and the fix is the missing test or a revert. A written-lines violation merged that way is not flagged on `main`; the Coveralls report shows the drop.

A rule added later reports first. A static rule is then surveyed as in step 3 before it fails the job. For a coverage rule, open pull requests are surveyed from CI: read the Coverage job's report from a CI run on each one's current head, leave out runs that did not measure the level, and check that each reported violation is a true one. Step 3's local survey cannot do this, because the integration level is measured only in CI. Task 9's two measures stay reports in this change. Making them fail the Coverage job belongs to BI-067, and that job stays advisory.

Rejected: failing the rollup when a level could not be measured because its tests failed or were cancelled. That would let one failure show as two, and a cancelled run fail the job.

Rejected: a rollup job separate from the Coverage job. The owner asked for a single coverage job, and one job can hold both the table and the rule.

Rejected: making the rollup a required check, which this plan first had as its last step. The owner decided on 2026-12-30 that coverage is advisory. A failed result needs a judgment of the case, which a required check cannot make.

## State, authority and failure behavior

No application state changes. The change adds checked-in files the checker reads and writes. Whether a level was measured is not stored: the Coverage job derives it from the test jobs' results and the reports they left.

| File           | Meaning                                                                                                                                                                               | Set by                                                                                                                                 | Cleared by                                                        | Read by                            | Invariant                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gap list entry | A source file that owes a test it does not have, or a flow side with no test                                                                                                          | Task 2, 3 or 5 writes a kind's first entries; after that `--update`, only for a new file made wholly of code moved out of listed files | `--update`, when the test exists or the file is gone              | The static part; BI-067            | Every entry names a file or flow side that exists and owes what it says; against the comparison commit, a new entry meets rule 3 and rule 4 holds; a flow side is never new |
| Register entry | A flow and its tests; a retired flow and its replacement; an entry point and its test; a `tested-by` link; a listed query helper or transport file; a capability with no flow and why | By hand, in the pull request that adds the flow, file or spec                                                                          | By hand, when the file goes; a flow leaves only through `retired` | The static part; plans, by flow ID | Every named file exists, has a kind that can prove what the entry claims, and reaches what it claims to test; no flow or side is missing against the comparison commit      |

Failure behaviour:

- A source file the parser cannot read fails the static part with the file named.
- A gap entry and a `tested-by` entry for the same obligation fail the check.
- A comparison commit that cannot be read fails the static part on a pull request.
- In the coverage part, a skipped, failed or cancelled test job passes with a note. The job fails on a reported violation, when its checker could not run, when the reports could not all be downloaded, when `TEST_COVERAGE_KINDS` holds a word that names no kind, and when the reports and results disagree.

## Verification strategy

- **Checker rules:** unit tests under `tooling/tests/`, on small fixture trees, each refusal beside a passing control:
  - each class of file, with `capture-stock.ts`'s shape and an effectful `const` as named cases;
  - test-name matching with the longest stem, the kind taken from the placement tooling (`log.contract.test.ts` as a unit test, a policy audit refused), and a beside test that does not import its subject or imports only its types;
  - each gap-list rule: a stale entry, an unknown kind, a newly enrolled kind, a renamed file, a pure split, and the three cases the reviews found (a new file that holds nothing moved, a fully new repository beside an untouched listed one, and a split that also adds a query), with rule 4's ten-line threshold on each side;
  - each trigger with a control that must not match, entry-point precedence, and both ways a test reaches a file;
  - the written-lines arithmetic against a diff and lcov files written by hand: the per-file rule for a new file, a file covered only at the other level, a pull request spread over two packages judged as one, the small-change allowance, and controls for a duplicated line, copied code and a reindented move.
- **The inventory:** a test that the checker's file list and each coverage config's include and exclude agree.
- **The checker on the repository:** `pnpm test:obligations` passes on the branch that adds it, and a mutation run shows it fails: add a logic file with no test, add a test beside it that does not import it, add a gap entry by hand for a new file, delete a named flow test, remove a flow. Restore from a copy each time.
- **The file moves:** the case lists of the three packages before and after, compared with `tooling/test-placement/case-list.cjs compare` and a mapping from old paths to new, with the deep project's cases and `owned.test.ts`'s cases included.
- **In CI, on real pull requests:** a spec-only pull request and a draft both run `Lint / Test obligations`; the comparison commit is found; a scratch commit with an uncovered function is reported by the Coverage job; a scratch commit that fails a unit test leaves that level unmeasured, and the Coverage job passes and names it.
- **Guides and templates:** `pnpm test:openspec`, the Markdown checks, and a trial `openspec instructions design` on a scratch change to see the flow rule reach an author.
- **Core flows touched by this change:** None. It changes no product behavior.
- Not verified locally: the integration level, which exists only in CI and only after `add-test-coverage` task 4.

## Migration, rollout and recovery

No data migrates. Rollout is the order above.

To back out, remove `Lint / Test obligations` from the required checks. The lists and guides are inert without it.

## Risks and open decisions

- **Lost coverage on old lines is not gated.** A deleted or weakened test passes the checker. The diff and Coveralls' comparison are the guard. This is the price of keeping no recorded figures, accepted after two rounds showed what the figures cost.
- **A written line that only looks covered.** Coverage shows a line ran, not that anything was asserted. Review, and the guide's rule that a regression test is shown to fail, stay the guard.
- **A class that fits badly.** The class rule is syntactic. A `const` initialized by an effectful call is declarations and owes no test file; its lines are still under the written-lines rule.
- **A listed file that grows a little.** Fewer than ten written lines at a time in a file listed for an integration or functional test are not gated. BI-067 removes the entries.
- **A merge on a result from before a rule.** The required checks do not ask for an up-to-date branch. The pre-activation runs in task 6 are the guard. The static job's run on the merge's push to `main` is the signal for the static rules; nothing flags a written-lines violation merged that way.
  - A green result from the reporting job counts for the required check too, since the check keeps its name. So the pre-activation run, the required-checks change and the merge of task 6 happen in one sitting, and any pull request whose head moved in between is run again. A new check name was weighed and left: it would leave every open pull request waiting on a check until its next push.
  - The CI workflow cancels a run on `main` when the next push arrives, and that next run compares with its own first parent, which already holds the earlier merge. `main-obligations.yml` therefore runs the check for each push in a run that is not cancelled. A push of several commits is still compared only with its last commit's parent ([#1300](https://github.com/MitchReyno/InvenTree-Importer/issues/1300)).
- **A trigger that misses a file.** A file that runs SQL through a helper the register does not list is not marked. Task 3 lists every exported function of `src/db/` and every `*.repository.ts` file and checks each is caught.
- **A pull request with no coverage result.** By design the Coverage job is skipped when the test jobs are, so such a pull request has none. A run takes both skips from one read of the pull request's draft state, so a push and a mark-ready together no longer leave a ready pull request unmeasured ([#913](https://github.com/MitchReyno/InvenTree-Importer/issues/913)).
- **A test that fails only when measured now fails a required job.** Task 11 fixed the one known case, and records the survey. A new one is fixed with a controlled clock, as the guide says, or logged as a known issue when it is a speed budget.
- **Deferred limit: no Coveralls build for some commits on `main`.** A push that selects neither suite group, and a run a later push cancelled, upload nothing, so a pull request based on such a commit has no base build to compare with. Fixing it means measuring on every push or changing `main`'s concurrency, both out of proportion here. Owner: none planned; the job summary and the artifact do not depend on Coveralls.
- **Deferred limit: a rerun can gather an earlier attempt's reports.** The Coverage job downloads parts by name. When a test job is rerun and writes no report at all, as when its install fails, the artifact from its earlier attempt is still there. That job's result is then failure, so its levels are marked incomplete and are not uploaded; the figures shown are the earlier attempt's, for the same commit. Fixing it means passing each job's artifact ID with its result, which is out of proportion for an advisory job. Owner: [#1657](https://github.com/MitchReyno/InvenTree-Importer/issues/1657).
- **Deferred limit: a download that reports success is trusted.** `actions/download-artifact@v7` warns and succeeds when an archive's digest does not match. If such an archive still unpacks into whole reports, the collector takes them. A later major version can make the mismatch an error, which the download's outcome would then carry; the upgrade is part of [#1657](https://github.com/MitchReyno/InvenTree-Importer/issues/1657).
- **Accepted limit: the switch does not refuse a run of mixed levels.** A developer who sets `TEST_COVERAGE_DIR` on a package's `test` script, or passes `--coverage`, gets a report that belongs to no level. Nothing reads such a report unless it is written into a part's directory by hand. Refusing it would mean reading Vitest's project selection inside each config, which is the hidden selection this design rejected. The guide says which runs to measure.
- **Open pull requests when a check starts failing.** Steps 2 and 3 of the order are the mitigation.
- **Accepted limit: a query helper is seen only as a named static import.** A file that reaches `transaction` or another helper through a namespace import or an `import()` is not marked as running SQL. No file does today. The workflow and process triggers read every run-time import.
- **Accepted limit: a comment that splits JSX text.** `Hello{/* note */}world` reads as two tokens and `Helloworld` as one, so adding or removing such a comment writes that line.
- **Accepted limit: a link replaced by a file.** A path that was a link at the comparison and is a regular source file now is compared with the link's target path as its old text, and is not new.
- **Accepted limit: trailing space in multi-line JSX text.** Removing it writes the line, although the rendered text is the same. The formatter removes such space, so a change seldom does.
- **Accepted limit: a listed file replaced by a link to a directory.** Rule 3 reads the path and stops with an error. No package tracks a link.
- **Accepted limit: a line break only the parser sees.** The code view splits lines as Git does, at a line feed. Code that differs only by a U+2028 or U+2029 between two tokens compares as the same. No source file holds one.
- **Accepted limit: the register's lists are kept by hand.** A helper name that `src/db/` no longer exports stays listed and marks nothing, and a new helper marks nothing until it is listed. Review of a change to `src/db/` is the guard.
- **Accepted limit: a file missing from a measured report is left out of the written-lines rule.** The summary names it. Every package's coverage counts its source files loaded or not, so this should not happen for a source file.
- **Deferred limit: no coverage rule on SQL, route and workflow files.** They are held by their test files and by reach, and task 9 only reports their figures. Owner: BI-067. Task 9 stays here, because `add-test-coverage` task 4 has merged.
- **Deferred limit: functional tests are held by the register, not measured.** Owner: none planned. [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962) would need fixing first.
- **Reach shows an import, not a use.** A beside test whose only use of the file is in a type position, with a plain `import`, counts as reaching it, although the compiler drops that import. So does a test that imports the file and never calls it. Review is the guard. Rejected for now: reading each test through the package's transform, which costs a transpile of every test file on every run.
- **A moved piece under three lines does not carry its gap.** Extracting a one-line function from a listed file into a new file means writing its test. The threshold is what stops common short lines from counting as moves.
- **Moved code is compared with indentation stripped.** A change inside a multi-line template literal that only re-indents it still counts as the same code, so that file carries its gap although its text changed. Code taken from both sides of a line that stays behind, such as a re-export, is two runs, and each must reach three lines. In that case the new file gets a test.
- **The reporting job waits on `Changed paths`.** `ci.yml` calls the lint workflow after that job, so when it fails the report is skipped. That job is a required check, so the pull request is already blocked.
- **Accepted limit: a named flow test may prove only part of its flow.** Task 5's mapping names tests that reach the flow's entry point and its durable result, and several leave part of the description unproved: an agent's proposal injected in process, a refusal proved only by a unit test, a real-VM test that runs only when paired. The pull request lists each. Tightening them is the uplift's work.
- **Open for the owner:** the flow list and its mapping in the register. The branch-protection change in task 6 is settled: the owner approved it on 2026-12-18.
