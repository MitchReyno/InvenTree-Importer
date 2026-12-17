# Design assessment

## Context and grounding

The change adds rules, a checker and two checked-in lists. It touches no product code. The pieces it builds on:

- `tooling/test-placement/` lists every test file with its package, kind and tier, follows a test's imports to see whether it reaches database support or assembles the app (`check.cjs`, `intake-kind.cjs`, `intake-rules.cjs`), and already keeps a checked-in register with stale-entry rules (`intake-server/tests/placement.json`).
- `tooling/test-coverage/run.cjs` runs each suite with coverage and reads the lcov totals.
- The intake server names a test's kind in its file name and puts it beside its subject. The frontend does the same with fewer kinds. `contracts`, `test-kit` and `media-decoder` name the kind by directory, under `tests/<kind>/local/`.
- The planning schema's guides and templates under `openspec/schemas/bench-intake/` are where a rule for every plan lives.

Complexity: moderate. The checker is about the size of the placement check. The risk is not in the code: it is in making a coverage figure decide a required check when coverage runs are slower and less steady than test runs.

## Goals and constraints

The outcomes are in [proposal.md](proposal.md). The constraints that shape the design:

- `main` passes the check on the day it lands. Nothing in this change writes a missing test for existing code.
- A rule an agent can follow without reading the checker: one guide section, and a failure message that says what to add and where.
- Many sessions work at once. A checked-in list must not make their branches conflict often, and a new required check must not fail their open pull requests without warning.
- Slowness and timing failures under coverage are never a reason a pull request cannot merge.

## Decisions and alternatives

### What a source file owes

A source file is a `.ts` or `.tsx` file under a package's `src`, other than a test, a declaration file and the frontend's `src/test/` support. The checker reads each one with the TypeScript parser and puts it in one class:

| Class        | How it is recognised                                                      | Owes                                                                            |
| ------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Logic        | Has at least one function, method, arrow function, class or accessor body | A unit test beside it, and the coverage floor                                   |
| Declarations | No such body: types, interfaces, constants, re-exports                    | Nothing                                                                         |
| Generated    | Under a `generated/` directory, or a path the config lists                | Nothing                                                                         |
| Entry        | Listed in the register as an entry point, with the test that starts it    | The named integration or functional test exists. No unit test and no unit floor |

A unit test is "beside" a source file when it is in the same directory and its name is the source file's stem, then optional dot-separated words, then the unit suffix: `sessions.service.test.ts` and `sessions.service.supported.test.ts` both belong to `sessions.service.ts`. When two source files' stems match, the longer stem owns the test. In the frontend, a component test (`.test.tsx`) counts as the unit test of a `.tsx` file.

A file whose logic is tested from a neighbour's test file, with no test of its own, takes a `tested-by` entry in the register naming that test. The coverage floor still applies to it, so the entry cannot hide an untested file.

Rejected: a hand-kept list of exempt files by category. The class is a fact about the file, and a parser can read it. A list would need an entry for each of several hundred type-only files.

Rejected: requiring a test file and not measuring it. A file-exists rule is met by an empty test.

Rejected: coverage alone, with no test file rule. The file rule is what tells an agent where the test goes, and it works on a draft pull request, where the coverage jobs do not run.

### The floor, the debt list and the ratchet

A logic file meets the floor when its package's tests run at least 80 percent of its lines and 70 percent of its branches. Task 2 reads the measured spread first and may propose other figures.

Which tests count depends on the file:

- For most files, the unit tests. In the frontend that is every Vitest project, as its coverage run has it today.
- For a file with a SQL, route or workflow trigger (below), the unit and integration tests together. Its lines are mostly statements that only a real database runs, and a unit floor would ask for tests that fake the database. The integration tier is not measured yet, so until task 7 such a file has no floor and no changed-lines rule. Its unit test and integration test files are still required.
- For an entry point, none.

Today's gaps go in a checked-in debt list, written by the checker and never by hand. An entry records what the file owes and how many of its lines and branches no counting test runs:

```json
{ "file": "intake-server/src/media/store.ts", "owes": ["unit-test", "floor"], "uncovered": { "lines": 57, "branches": 21 } }
```

The rules:

1. A logic file not on the list meets every obligation in full.
2. A file on the list has no more uncovered lines or branches than its entry records. The count is of uncovered lines, not a percentage, so deleting covered code does not fail the check.
3. An entry that owes nothing is stale and fails the check, as does an entry for a file that is gone.
4. Against the base branch, a package's debt does not grow: the sum of uncovered lines, the sum of uncovered branches, and the number of entries owing each kind of test are each no higher than on the base. Within that, `--update` may add and change entries. So splitting an untested file, or moving untested code from one file to another, passes, and adding untested code does not.
5. `pnpm test:obligations --update` rewrites the list from the measurement. The check does not fail on a figure that could be lowered.

Rule 4 lets a pull request trade debt: it can add an untested file if it deletes another. The list's diff shows every such trade to the reviewer, and the changed-lines rule below still applies to the new code.

The list has one line per file, sorted by path, so two branches that change different files do not conflict.

The changed-lines rule covers what the list would otherwise let through: of the lines a pull request adds or changes in logic files that have a floor, at least 80 percent are run by the tests that count for the file. It applies to files on the debt list too, so new code in an old file is tested even while the old code is not. A line that was moved, not written, is left out: an added line whose text matches a line the same pull request removes.

Rejected: recording every file's percentage and failing on any drop. It would put about 1,300 lines in the list, and removing covered code lowers a percentage without making anything worse.

Rejected: a list that only ever loses entries. Splitting or moving untested code makes a new file that owes what the old one did, and such refactors are common here.

Rejected: comparing with the base commit's coverage from Coveralls or an artifact. A missing or carried-forward base build would decide the check.

### Where an integration or functional test is required

The guide states the triggers for a person. The checker detects the ones a parser can see. In the intake server:

| Trigger                                                                  | Detected by                                                                                      | Owes                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| Runs SQL: a `.query(` call, the query builder at run time, a transaction | Source text and run-time imports                                                                 | An integration test                          |
| Is a route module                                                        | File name `routes.ts` or `*-routes.ts`                                                           | An integration test, which assembles the app |
| Defines durable workflow steps                                           | Run-time import of the workflow SDK                                                              | An integration test                          |
| Starts a process or a worker, or is a worker's entry file                | Run-time import of `node:child_process` or `node:worker_threads`; files the worker scripts start | A functional test                            |

In `contracts`, a file that sends or serves HTTP owes an integration test, which that package runs against its own loopback listener.

These are triggers by the guide only, because the intake rules already let a unit test use the real thing: a protocol client (a unit test with its own loopback listener), filesystem behaviour such as atomic writes and renames (a unit test with temporary files), and a clock or timer (the installed test clock). The guide says to use the real seam in those unit tests and not a fake of it.

The guide also lists what falls under the SQL trigger, so an agent recognises it: row mapping for JSON columns, dates and 64-bit integers; idempotency keys; outbox and retry records; persisted queues and schedules; caches invalidated from the store; and permission checks written into a query. Migrations are not a per-file trigger: every integration test runs them when its database is made.

An obligation is met by a test of the right kind beside the file, named for it, or by a `tested-by` entry naming a test of the right kind whose imports reach the file. The placement check already follows a test's imports, and the checker reuses that. Files that meet neither today go on the debt list with `integration-test` or `functional-test` owed.

When the integration tier is measured (`add-test-coverage` task 4), task 7 gives the SQL, route and workflow files their floor on unit and integration coverage together, and drops `tested-by` for them: a file the integration tests do not run then shows in its figure. The integration tier is slow to measure, so that floor is checked where the tier's coverage runs, which that change decides. Functional tests get no line floor: a child killed by a signal writes no coverage ([#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962)), and the process tier is the slowest to measure.

Rejected: an import of the PostgreSQL driver as the SQL trigger. 372 of the 381 files that import it import only types.

### Core flows

A core flow is a path a person or operator takes through a public entry point that ends in a durable result: a row, a file, a write to the inventory, or a state another process acts on. A flow is proved by a test at that entry point:

- In the intake server, an integration test that assembles the app, or a functional test. A flow marked as crossing a process (a worker, the decoder, the agent VM) needs a functional one.
- In the frontend, a feature test.
- Across both, an end-to-end journey. It counts for both sides.

The register is one checked-in file with an entry per flow: an ID, a name, the spec capabilities it comes from, whether it has a server side, a UI side and a process boundary, and the test files that prove each side. The checker holds that:

- each named test exists and has a kind that can prove that side;
- a side with no test is on the debt list as `flow-test` owed, and nowhere else;
- every directory under `openspec/specs/` is named by at least one flow or by the register's list of capabilities that hold no flow, with a reason. A new spec therefore fails the check until someone decides which it is.

It cannot hold that the test exercises the flow. Review does, as it does for the placement register's reasons.

Rejected: generating the flows from spec scenarios. There are 1,564 scenarios, most of them rules of one screen or one function, which unit and component tests own.

The first draft, from the main specs. The owner edits this list; task 5 builds the register from it and maps the existing tests.

| ID                       | Flow                                                                                               | Specs                                                                          | Server | UI  | Process |
| ------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ | --- | ------- |
| `access-bootstrap`       | First start: the development key is made, and a server not yet set up refuses commands             | `access-identity`                                                              | Yes    | Yes | No      |
| `settings-agents`        | Change agent settings, sign in to a provider, and pick a model from the provider's list            | `app-settings`, `shared-vm-execution`                                          | Yes    | Yes | Yes     |
| `connection-status`      | The header reports the inventory connection, and a check can be forced                             | `header-connection-status`                                                     | Yes    | Yes | No      |
| `capture-create-batch`   | Create a batch that starts from the app's defaults, and change its settings                        | `capture-records`, `capture-batch-settings`                                    | Yes    | Yes | No      |
| `capture-add-evidence`   | Add photos and notes, by picker, drop, paste or phone, into groups                                 | `capture-grouped-evidence`, `capture-media`                                    | Yes    | Yes | No      |
| `capture-media-pipeline` | A retained original is decoded and its previews and crops are made, with a busy decoder waited for | `capture-media`                                                                | Yes    | No  | Yes     |
| `capture-remove-restore` | Delete evidence and restore it, with a refusal where history must stay                             | `capture-grouped-evidence`, `capture-media`                                    | Yes    | Yes | No      |
| `capture-edit-lots`      | Add, split, merge, move and bulk-edit lots under revision checks and idempotency                   | `capture-records`, `capture-inference-preferences`                             | Yes    | Yes | No      |
| `capture-references`     | Pick a location or supplier, or propose a new one                                                  | `capture-reference-selection`                                                  | Yes    | Yes | No      |
| `capture-archive-resume` | Archive a batch and resume it                                                                      | `capture-records`                                                              | Yes    | Yes | No      |
| `processing-start`       | Start processing: the job, its attempt and its lane, with the command dispatched durably           | `processing-coordination`                                                      | Yes    | Yes | Yes     |
| `processing-examine`     | The lead session forms draft lots from observations, and new evidence wakes it                     | `processing-lot-forming`                                                       | Yes    | Yes | Yes     |
| `processing-stages`      | Examine hands on to the later stages, which run in parallel on a stable identity                   | `processing-stage-pipeline`                                                    | Yes    | Yes | Yes     |
| `agent-turn`             | One agent turn on the shared VM: admission, tools, streamed status and settlement                  | `processing-agent-sessions`, `shared-vm-execution`, `provider-runtime`         | Yes    | No  | Yes     |
| `agent-question-answer`  | An agent asks, the operator answers step by step, and the session continues                        | `processing-agent-sessions`, `processing-coordination`, `processing-workspace` | Yes    | Yes | Yes     |
| `agent-cancel-recover`   | Cancel or pause a session; shutdown settles turns in flight; startup confirms held capacity        | `processing-agent-sessions`, `processing-coordination`                         | Yes    | Yes | Yes     |
| `agent-raw-output`       | A turn's raw provider output is captured, redacted, stored and read                                | `processing-agent-sessions`                                                    | Yes    | Yes | Yes     |
| `agent-web-tools`        | VM web tools run under the sealed web setting and the egress rules                                 | `shared-vm-execution`, `processing-agent-sessions`                             | Yes    | No  | Yes     |
| `processing-match`       | Search the inventory by strong keys, ask the match question and record the decision                | `processing-match`, `inventory-target-protection`                              | Yes    | Yes | Yes     |
| `processing-research`    | A research session reads sources through the broker within its budget, leaving receipts            | `research-broker`                                                              | Yes    | No  | Yes     |
| `processing-images`      | The Images stage proposes crops and logos through the app's image tools                            | `processing-agent-sessions`, `processing-workspace`                            | Yes    | Yes | Yes     |
| `processing-rework`      | An answer, an edit or removed evidence supersedes values and reworks only what relied on them      | `processing-stage-pipeline`, `processing-lot-forming`                          | Yes    | Yes | Yes     |
| `agents-overview`        | List sessions across batches and recover a failed one                                              | `agents-overview`                                                              | Yes    | Yes | No      |
| `review-lots-records`    | Review lots and records, edit a record, steer the proposing step and exclude a lot                 | `review-records`, `review-workspace`                                           | Yes    | Yes | No      |
| `review-map`             | Draw and edit regions on the review map                                                            | `review-workspace`                                                             | Yes    | Yes | No      |
| `approval-prepare`       | Prepare the selected lots: read the target, freeze the plan and report blocking issues             | `approval-preparation`, `processing-match`                                     | Yes    | Yes | No      |
| `apply-run`              | Approve the exact plan and apply it: one writer, one intent per request, honest results            | `apply-execution`, `changes-commit`                                            | Yes    | Yes | Yes     |
| `apply-cancel-recover`   | Cancel a run, stop on an unknown outcome, and recover the original run                             | `apply-execution`                                                              | Yes    | Yes | Yes     |
| `apply-attachments`      | Images and attachments are written to the inventory and confirmed                                  | `apply-execution`, `approval-preparation`                                      | Yes    | No  | Yes     |
| `target-protection`      | Writes go only to an owned loopback target, sent once, with reads on the allowlist                 | `inventory-target-protection`                                                  | Yes    | No  | No      |
| `live-updates`           | A committed change reaches an open page, and a gap resets the page to a fresh read                 | `live-updates`                                                                 | Yes    | Yes | No      |
| `workflow-status`        | The header summarises the batch's work and what needs attention                                    | `header-workflow-status`                                                       | Yes    | Yes | No      |
| `batch-navigation`       | Move between a batch's tabs, with old links redirected                                             | `batch-navigation`                                                             | No     | Yes | No      |
| `operations-maintenance` | Migrate, refuse a mismatched schema, report readiness, drain the web process, back up and restore  | `operations-backup-restore`                                                    | Yes    | No  | Yes     |
| `dev-launcher`           | `pnpm dev` brings up the stack and the agent VM, and stops what it started                         | `development-launcher`                                                         | Yes    | No  | Yes     |
| `request-logging`        | A request's records carry its ID through the web process and the tool server                       | `server-logging`                                                               | Yes    | No  | Yes     |

Capabilities that hold no flow, with the reason the register records:

- `ui-design-system`, `photo-framing`, `debug-mode`: rules of appearance and local preference, which component and screenshot tests own.
- `frontend-api-access`: a rule about where requests go, which a policy test and the feature tests' transport hold.
- `digikey-durable-import`, `durable-import-execution`, `import-demo`, `import-request-observation`, `importer-configuration`: the Python importer, which is out of scope.

### Flows in plans

A plan's design names, under "Verification strategy", each core flow the change touches: the flow's ID, what the change does to it, and the functional test it adds or extends. It says `None` with a reason when the change touches no flow. A change that makes a new flow adds its register entry in the pull request that builds it, and the tasks name the test in that task's verification.

Implementation may add a functional test the plan did not name, when it would catch something no lower test can. It needs no plan update: the pull request body says what was added and why.

The rule goes in the planning guide, the apply guide, the design and tasks templates and the schema's instruction text. It binds plans written after it merges.

Rejected: requiring a plan update for each unplanned functional test. It would make the cheaper choice not to add the test.

### Tests beside source in the three small packages

`contracts`, `test-kit` and `media-decoder` take the intake server's scheme: the kind is a suffix (`.test.ts`, `.policy.test.ts`, `.contract.test.ts`, `.integration.test.ts`, `.functional.test.ts`, and `contracts`' existing `.deep.test.ts`), and a test sits by the intake rules: beside its one subject, in the closest directory holding several, or under `tests/` with a register entry when its subject is outside `src`. Fixtures, compile-only cases and support stay under `tests/`.

The placement tooling's suffix rules become shared rules for every Node package, in place of a directory scheme for three and a suffix scheme for one. The move goes first, so the debt list is first written against the final layout.

### Report first, then required

The check runs in two parts:

- **Static part.** Test files beside source, triggers, the registers and stale entries. It needs no coverage, runs in a few seconds, and joins `pnpm lint:tests`, so it runs on drafts.
- **Coverage part.** The floor, the uncovered-count rule and the changed-lines rule. It runs in the coverage jobs, on the suites those jobs ran.

Both report without failing at first. The static part fails the lint job once the debt list is in place and every active session has been told. The coverage part becomes required only after 20 consecutive coverage runs on `main` with no test that failed only under coverage.

A suite whose tests failed under coverage has incomplete figures. The coverage part then skips that suite's rules, says so at the top of the job summary, and passes or fails on the rest. The suite's tests get one retry under coverage first. A skipped suite on `main` is logged as a known issue, as other speed failures are.

Rejected: failing the check when a suite could not be measured. A timing failure under a slower run would then block a merge.

## State, authority and failure behavior

No application state changes. The change adds two checked-in files the checker reads and writes:

| File            | Meaning                                                                                                  | Set by                                                                | Cleared by                                           | Read by                               | Invariant                                                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Debt list entry | A source file or flow side that does not meet an obligation, and its uncovered lines and branches        | `--update`, from the measurement; the first list is written in task 2 | `--update`, when nothing is owed or the file is gone | The static and coverage parts; BI-067 | Every entry owes something now and names a file or flow that exists; the measured uncovered counts are no higher than the entry's; a package's totals are no higher than the base branch's |
| Register entry  | A flow and its tests; an entry point and its test; a `tested-by` link; a capability with no flow and why | By hand, in the pull request that adds the flow, file or spec         | By hand, when the flow or file goes                  | The static part; plans, by flow ID    | Every named file exists and has a kind that can prove what the entry claims                                                                                                                |

Failure behaviour:

- An lcov file that is missing or empty for a suite the job ran fails the coverage part. The coverage runner already fails on that.
- A source file the parser cannot read fails the static part with the file named.
- A debt entry and a register entry for the same obligation fail the check.
- Without a base commit to compare with (a shallow checkout, or a push to `main`), the changed-lines rule and the comparison with the base's debt are skipped and the summary says so.

## Verification strategy

- **Checker rules:** unit tests under `tooling/tests/`, on small fixture trees: each class of file, test-name matching with the longest stem, each trigger with a control file that must not trigger, each stale-entry case, and the changed-lines arithmetic against a diff and an lcov file written by hand. Each refusal has a passing control beside it.
- **The checker on the repository:** `pnpm test:obligations` passes on the branch that adds it, and a mutation run shows it fails: add a logic file with no test, delete a named flow test, delete a test so a file's uncovered count rises, add a debt entry that raises a package's total. Restore from a copy each time.
- **The file moves:** the case lists of the three packages before and after, compared with `tooling/test-placement/case-list.cjs`. The same cases must run, under their new paths.
- **Coverage part in CI:** read on the pull request that adds it: the job summary names the suites measured, and a deliberate uncovered line on a scratch commit is reported.
- **Guides and templates:** `pnpm test:openspec`, the Markdown checks, and a trial `openspec instructions design` on a scratch change to see the flow rule reach an author.
- **Core flows touched by this change:** None. It changes no product behavior.
- Not verified locally: the integration-tier figures, which exist only in CI and only after `add-test-coverage` task 4.

## Migration, rollout and recovery

No data migrates. Rollout is staged as above: move the tests, land the checker reporting, tell the active sessions, fail the static part, then make the coverage part required after the evidence window.

To back out, remove the step from the lint and coverage jobs. The lists and guides are inert without it.

## Risks and open decisions

- **A coverage figure that moves between runs.** Seeded tests use fixed seeds, but a test that takes a different path under load would move a file's figure. Task 2 measures this over repeated runs before any figure can fail a job, and allows a few lines of slack in rule 2 if it must.
- **A class that fits badly.** A schema file built from calls, with no function body, is declarations and owes no unit test; in `contracts` those files stay under that package's contract tests, which this change does not count. A file of constants that holds one small arrow function is logic. The fix for a real misfit is a `tested-by` entry, not a looser rule.
- **Open pull requests when the check starts failing.** A branch that adds a source file with no test fails once it merges `main`. The report-only stage and a message to each active session are the mitigation.
- **Deferred limit: no floor on SQL, route and workflow files.** Until task 7, such a file is held by its unit and integration test files, by name or by a `tested-by` link, and not by a measured figure or the changed-lines rule. In the intake server that is roughly the 200 files the trigger counts in the proposal cover. Owner: task 7 of this change, or BI-067 if `add-test-coverage` task 4 has not merged when the other bundles have.
- **Deferred limit: functional tests are held by the register, not measured.** Owner: none planned. [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962) would need fixing first.
- **Open for the owner:** the drafted flow list, and the branch-protection change in task 6.
