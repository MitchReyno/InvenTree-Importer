# Change proposal

## Problem and intended outcome

An intake-server test's kind and what it needs to run are both read from its directory: `tests/<kind>/<tier>/<area>/<name>.test.ts`. That has three costs:

- **A test is far from its code.** A reader of `src/capture/repository.ts` cannot see that it has tests, or which. A change to a module and its tests touches two distant trees.
- **The name says nothing.** `repository.test.ts` could be a unit test, a database test or a process test; only the path tells.
- **Two axes for one decision.** The kind (how much is real) and the tier (what must be running) are set separately, and they disagree in practice. A functional test can be `local` or `pg`; an integration test can be `local`, `pg` or `process`. Choosing a place means answering both, and #674 and #740 are files placed wrongly on one of them.

The outcome Mitch asked for:

- The kind is what a test needs to run, so one axis decides both what a test is and which run picks it up.
- The kind is in the file name, and the runners select by name.
- A test sits next to the code it covers when that is one file or one area, and under `tests/` only when it spans areas.
- Every test sits inside a `describe()`.

No product behaviour changes. Every test keeps its cases and assertions; files change name, place, and the outer `describe()` around their cases.

## Change identity and linked items

- Change name: `bi-060-intake-tests-by-name`. Branches and subjects use it, for example `test/intake-tests-by-name-rules` and `test(intake-tests-by-name): select intake tests by name`.
- Linked item: BI-060 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Known issues this change fixes (each delivering PR says `Fixes #n`):
  - \#674: `shared-vm-terminal` tests sit in the process tier but start no worker process. Their fixture starts `openssl`, so under the new kinds, where functional means "starts any child process", the file is functional and correctly placed.
  - \#657: the raw output deadline test imports `pg` only to stub it, and the unit lint refuses that import. The unit lint drops its `pg` ban, because the guard now refuses a real connect, so the test becomes unit.
  - \#740: two structured-logging files hold cases of another kind. The source-text guards in `event-log` move to a policy file; the HTTP case in `log-error-record` needs no move once functional means "starts processes".
  - \#658: the media-decoder logo matcher unit test also audits shipped assets. That case moves to a policy file in media-decoder's existing `tests/policy/local/` layout, the one piece of this change outside the intake server.
  - \#798: the app-image smoke run cannot load the two smoke files that import the test kit, because the image has no dev dependencies. The move PR touches the smoke run's mounts anyway and needs that run to load every smoke file, so it also mounts the test kit read-only.
- Related issues this change does not close:
  - \#643 (unit files near the unit budget). The shared budget stays, and slow files stay slow.
  - \#634 and #635 (forms the placement guard and check miss). The guard and check change here, but those gaps are their own.
- Coordinates with BI-052 (`bi-052-intake-services-and-repositories`), which splits about 180 `src` files into `*.repository.ts` and `*.service.ts`. See [Impact and dependencies](#impact-and-dependencies).

## Current behavior and evidence

Measured on `main` at `6aecdb76c` (2026-12-12).

- **Layout.** 355 test files: unit/local 81, policy/local 5, integration local/pg/process 71/42/1, functional local/pg 17/96, system process/serial 38/4. No test file is in `src`.
- **Kinds and tiers.** The [root testing guide](../../../../TESTING.md#kinds-of-test) defines kinds by how much is real; the [intake testing guide](../../../../intake-server/TESTING.md#layout-and-scripts) defines tiers by script. "Functional" means the test file itself reaches one of the server's entry points.
- **Selection is by directory.** `intake-server/package.json` lines 13–19 select `tests/*/local/**`, `tests/*/pg/**`, `tests/*/process/**` and `tests/*/serial/**`. `run-media-pg.cjs` walks `tests/<kind>/<tier>/`.
- **Placement is read from the path.**
  - `tooling/test-placement/guard.mjs:27` guards `tests/(unit|policy)/`.
  - `check.cjs` takes the kind and tier from path segments and maps each tier to its script.
  - `eslint.mjs:16` scopes the unit import ban to `tests/{unit,policy}/**`.
  - `tooling/test-budgets/report.cjs:52` takes the kind from the path; anything else is `unclassified`, so the enforced unit budget would silently stop applying to a renamed file.
- **The unit guard blocks file writes and sockets, as well as processes.** A test that writes a temporary file or opens a loopback socket cannot be unit today, which is why 71 `integration/local` files exist.
- **How many tests start processes.** A search for spawn, fork, Docker and the process-starting support helpers finds about 14 of the 71 `integration/local` files, 6 of the 17 `functional/local` files and 23 of the 138 PostgreSQL files. These are upper bounds: a match can be a mention, not a start.
- **`describe()` is barely used.** One file uses it. 346 call `test()` at the top level and 8 only inside a loop. One file, `fourth-effects-sequence`, declares its own function named `describe`.
- **Tests in `src` would ship and be linted as source.**
  - `tooling/deployment/images/app.Dockerfile` copies all of `intake-server/src`.
  - `lint:readability` and its typed rules cover `intake-server/src/**/*.ts`.
  - knip's intake entries are `tests/**/*.ts` and `src/**/*-main.ts`.
  - Three tests scan `src` by depth: `session-failures`, `event-kinds` and `event-log`.
- **References.** About 160 mentions of intake test paths sit in 45 active OpenSpec changes, plus the testing guides, `docs/tech-debt.md`, the deployment smoke scripts (`smoke.sh`, `live-tools.sh`, the deployment README) and `host-decoder-contention.ts`.

## Scope and non-goals

In scope, for `intake-server` only:

- **New kinds**, each defined by what a test needs:

  | Kind                  | Needs                                                                  | Name                          | Run by                             |
  | --------------------- | ---------------------------------------------------------------------- | ----------------------------- | ---------------------------------- |
  | Unit                  | Only the test process: fakes, temporary files, loopback sockets        | `x.test.ts`                   | `test:unit`                        |
  | Policy                | Source or configuration read as data                                   | `x.policy.test.ts`            | `test:policy`                      |
  | Integration           | A real isolated PostgreSQL; no child processes                         | `x.integration.test.ts`       | `test:integration`                 |
  | Functional            | Real child processes: app workers, the decoder, Docker, agent children | `x.functional.test.ts`        | `test:functional` (parallel phase) |
  | Functional, run alone | As functional, and the machine to itself                               | `x.functional.serial.test.ts` | `test:functional` (serial phase)   |

  Run each type independently. The existing database scripts remain available to shard work. Keep `test` as a convenience for unit and policy, and `TEST_PROFILE=deep` as an optional increase in seeded cases within a type.
- **CI by type.** Run intake unit, policy, integration and functional tests in separate jobs. Keep package checks separate and retain the three required check names as summaries.
- **Location:**

  1. A test of one source file sits next to it.
  2. A test of several files in one area sits in that area's `src` directory.
  3. A test spanning several areas, or the whole app, sits in `tests/<area>/`.

  `tests/support/`, `tests/fixtures/`, `tests/qualification/` and `tests/support/workers/` stay. The VM smoke files that `smoke.sh` and `live-tools.sh` run stay under `tests/agents/`, as the [design](design.md#location-rules) explains.
- **Every test inside a `describe()`**, enforced. The move PR renames the files and the next PR wraps them, so the rename stays a clean rename for open branches; the [design](design.md#every-test-inside-a-describe) explains.
- **The plumbing**: package scripts, the placement guard and check, ESLint scopes, budgets, the impact tool, knip, the app image's ignore file, `run-media-pg.cjs`, the deployment smoke scripts, and every reference in non-archived docs and active OpenSpec changes.
- **The four classification fixes** above (#674, #657, #740, #658).

Non-goals:

- `contracts`, `media-decoder` and `test-kit` keep their `tests/<kind>/` layout. Moving them is a possible follow-up; the placement check supports both layouts until then.
- The frontend, which already keeps tests next to its code with kind suffixes.
- The repository-wide meaning of the kinds. The root guide keeps its kinds by "how much is real" for the other packages and points to the intake guide for the intake server's.
- Splitting large test files, changing assertions, or making slow tests faster.
- Archived OpenSpec changes keep their historical paths.

Compatibility: none of this reaches runtime, stored data or the API. Open branches that add tests at old paths fail the placement check after the move and move their files then.

## Reuse and dependency assessment

The work is a layout change in an existing stack. The question is whether the runner can select by name without a custom file lister.

| Option and relevant version                                                                                       | Goal fit and strengths                                                                                                                                                                                                         | Limitations, risks and total adoption cost                                                                                                   | Primary evidence and date checked                                                                                                                                                                                                                                                                                                                                       | Unknowns / proof of fit                                                  |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Node's built-in test runner (Node 24.22.2, `.node-version`) through `tsx` 4.23.15, as today, selecting by extglob | Already in use; `node --test` expands its patterns with `fs.glob`, which supports extglob, so the fast script's pattern is `!(*.integration\|*.functional\|*.functional.serial).test.ts`, which collects unit and policy files | A long pattern per script; the placement check must read it to know what each script collects                                                | [Node test runner: running tests](https://nodejs.org/docs/latest-v24.x/api/test.html#running-tests-from-the-command-line) and [`fs.glob`](https://nodejs.org/docs/latest-v24.x/api/fs.html#fspromisesglobpattern-options), checked 2026-12-12. A probe on Node 24.22.2 ran exactly the plain `*.test.ts` files across `src/` and `tests/` and none of the suffixed ones | `tsx --test` passing the patterns through unchanged is checked in task 1 |
| A small selector script that lists files by suffix and passes them to `tsx --test`                                | Simple patterns; one place for the rule                                                                                                                                                                                        | Custom code; the scripts become two-step; argument length grows with the file count                                                          | Repository scripts                                                                                                                                                                                                                                                                                                                                                      | Not needed if extglob works                                              |
| Move the intake server to Vitest projects, as the frontend uses                                                   | Projects with include and exclude lists                                                                                                                                                                                        | A runner migration for 355 files, their JUnit and budget plumbing, the guard's Node hooks and `--test-global-setup`; far outside this change | [`frontend/vite.config.ts`](../../../../frontend/vite.config.ts)                                                                                                                                                                                                                                                                                                        | Not pursued                                                              |

Recommendation: keep Node's runner and select by extglob. The proof above leaves only the `tsx` pass-through to confirm. No dependency is added.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. This changes test layout and tooling, with no product behaviour, so the change declares `skip_specs: true`.

## Impact and dependencies

- **Applications and tooling:** `intake-server` tests, scripts and docs; `tooling/test-placement/`, `tooling/test-budgets/`, `tooling/impact-analysis/`, `tooling/deployment/`, `eslint.config.mjs`, `knip.json`; the root and intake testing guides; active OpenSpec changes that name intake test paths.
- **Tier contents change.** At most about 20 fast-suite files and 23 PostgreSQL files start processes, and move to the process tier. Process-tier files that start none move to the PostgreSQL tier or the fast suite. The final kinds come from recording what each file does when it runs, not from this estimate. The fast suite stops running the process-starting tests on every save; CI's Intake database jobs still run them on every PR that touches the intake server.
- **Budgets.** The enforced unit file budget (2.6 s) will apply to files that used to be local integration and functional tests. The budget is shared with the other packages, so it stays. Task 4 remeasures only intake's elapsed gate on the fast command; files over it go in `allow.json` with an issue, under the rule that speed findings are non-blocking.
- **BI-052 (`bi-052-intake-services-and-repositories`).** It is Planned and not started. This change goes first. BI-052's owner moves then carry each colocated test with its source, which its "standard owner move" step 7 already plans for unit tests. This change's move PR (PR-B) rewrites BI-052's test paths and widens that step to every colocated kind, so a split subject's tests are placed again by the location rules. If BI-052 starts first, this change waits for it to finish, and the classification is regenerated on its result.
- **Open branches.** The move PR is rename-only plus path rewrites, and the wrap PR changes indentation only. Each merges on the day it is green. The move PR's body lists the old-to-new mapping.

## Open decisions and assumptions

- **Assumed:** unit tests may write under the OS temporary directory, and may connect only to servers they start themselves, on loopback or a Unix socket under the temporary directory. Writes elsewhere and connections to anything else stay blocked, as do processes and workers. Mitch agreed to unit tests using temporary files and loopback sockets; the narrower limits are the plan's.
- **Assumed:** the area-level test of rule 2 sits in the area's top `src` directory (`src/capture/`), not a sub-directory, unless all the files it covers share one sub-directory.
- No decision is open.
