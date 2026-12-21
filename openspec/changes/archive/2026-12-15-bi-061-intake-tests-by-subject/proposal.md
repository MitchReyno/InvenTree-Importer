# Change proposal

## Problem and intended outcome

BI-060 (`bi-060-intake-tests-by-name`) put each intake-server test's kind in its file name and moved tests next to their code. Two things came out differently from what Mitch wanted:

- **Most tests still sit under `tests/`.** 202 of the 363 test files are in `intake-server/tests/`. The placement rule put a test in the closest area that every module it imports shares, so one import from a second area sent the file to `tests/`. `tests/agents/agent-sessions-supported.test.ts` tests one function, `sessionsSupported` in `src/agents/session/sessions.ts`. It also imports a constant and a predicate from `processing` to build its inputs, and those two imports kept it out of `src`.
- **Some unit tests assemble the app.** A test's kind is decided only by what it needs to run. `tests/api/api.test.ts` builds the whole HTTP server with `createServer`, registers the processing routes and calls endpoints. It needs no database or child process, so it is a unit test today.

The outcome Mitch asked for:

- A test sits next to the code it tests. What it tests decides the place. What it imports to build inputs does not.
- `tests/` holds only tests whose subject really spans areas or lies outside `src`, and each of those is listed with its reason.
- A test that assembles the HTTP app is an integration test.

No product behaviour changes. Every test keeps its cases and assertions.

## Change identity and linked items

- Change name: `bi-061-intake-tests-by-subject`. Branches and subjects use it, for example `test/intake-tests-by-subject-rules` and `test(intake-tests-by-subject): place intake tests by subject`.
- Linked item: BI-061 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Known issues this change fixes: none.
- Related issues this change does not close: #634 and #635 (forms the placement guard and check miss) and #643 (unit files near the unit budget).
- Follows BI-060 (`bi-060-intake-tests-by-name`), which is Done. Coordinates with BI-052 (`bi-052-intake-services-and-repositories`); see [Impact and dependencies](#impact-and-dependencies).

## Current behavior and evidence

Measured on `main` at `7472713c8` (2026-12-14).

- **Layout.** 363 intake test files: 161 under `src/` and 202 under `tests/<area>/`. The 202 are 39 unit, 3 policy, 88 integration, 68 functional and 4 serial.

- **The rule.** The [intake testing guide](../../../../intake-server/TESTING.md#layout-and-scripts) says: "Put tests of several modules together in their closest common area under `src/`. Cross-area tests go directly in `tests/<area>/`." BI-060's table took "modules" to be the modules a file imports.

- **What the 202 files use.** A count of how often each file's cases use the names it imports at run time from `src`, leaving out `config.ts`, the model files and `errors`, and counting each area-specific support helper as its area:

  | Group                              | Files |
  | ---------------------------------- | ----- |
  | At least 80% of use is in one area | 53    |
  | 60–80% of use is in one area       | 42    |
  | Use is spread over areas           | 76    |
  | Nothing imported from `src`        | 31    |

  This is an estimate from text, not a placement. The reviewed table in task 2 decides each file.

- **The check accepts any file under `tests/<area>/`.** `tooling/test-placement/check.cjs` reports `legacy-location` for a `tests/` file that is nested or sits in a reserved directory, and `missing-source` for a `src/` test in a directory with no source. Nothing asks why a file is in `tests/`.

- **Unit tests that assemble the app.** Eight plain `.test.ts` files import `createServer` from `src/api/server.ts` or a route module at run time: `agents/credential-routes`, `api/api`, `api/web-logging`, `attention/attention-routes`, `capture/capture-static`, `events/request-recorder-sequence`, `header/header-routes` and `records/records-existing`, all under `tests/`. Others may reach the server through a support helper; task 2 finds them. Thirteen route modules exist under `src` (`routes.ts`, `credential-routes.ts`).

- **Files that cannot move.** The deployment smoke scripts (`smoke.sh`, `live-tools.sh`) name nine files under `tests/agents/`, and the VM image mounts that directory tree.

- **Readers of test paths.** After BI-060 few readers name a test file:
  - `intake-server/scripts/run-media-pg.cjs` lists about 35 paths;
  - `.github/workflows/deep.yml` names five, two of them under `tests/`;
  - `.github/scripts/test_ci_paths.py` names the required audits;
  - `tooling/test-budgets/allow.json` keys its entries by path;
  - fourteen active OpenSpec changes, the intake testing guide and one qualification README mention paths in prose.

- **What already works for tests in `src`.** The app image, the source lints, knip, the three source scans, the budget report and the impact tool handle `src/**/*.test.ts` since BI-060. Support and fixtures are imported through `#test/`, so those imports do not change when a file moves.

- **The move tooling is gone.** BI-060's `intake-move.cjs` and its table were deleted in #804. The inventory reporter, the suite reporter, the guard and `tier-baseline.yml`'s fast run remain.

## Scope and non-goals

In scope, for `intake-server` only:

- **Location by subject.** A test's subject is the module or modules whose behaviour its cases call and assert on. Modules used only to build inputs, fake a dependency or name a type are not subjects.
  1. One subject module: the test sits beside it.
  2. Several subject modules in one area: the test sits in the closest directory that holds them all.
  3. Subjects in several areas, or a subject outside `src`: the test sits in `tests/<area>/` and is listed in a register with its reason.
- **A register for `tests/`.** `intake-server/tests/placement.json` lists every test file under `tests/` with one of three reasons: it spans named areas, its subject lies outside `src`, or the VM image mounts it. The check fails a `tests/` file that is not listed.
- **Integration includes the assembled app.** A test that imports the HTTP server or a route module at run time is an integration test, with or without PostgreSQL. The check and ESLint refuse those imports in unit and policy files.
- **Tests already under `src/` are read again.** The old rule placed those 161 files too, so each is checked against the subject rules and moved if it is in the wrong directory.
- **Splitting files that hold several subjects.** Where every case in a file has one subject and the subjects are in different places, the file is split and each part placed by its subject. This is separate from the move, so the move stays rename-only.
- **The plumbing**: the readers listed above, the testing guides, and the active OpenSpec changes that name a moved path.

Non-goals:

- The other packages' layouts, and the frontend.
- The meaning of policy, functional and serial, and how the scripts select files by name.
- Changing assertions, case names or deadlines, or making slow tests faster.
- Archived OpenSpec changes keep their historical paths.

Compatibility: none of this reaches runtime, stored data or the API. An open branch that adds a test under `tests/` after the move fails the check until the file moves or is listed.

## Reuse and dependency assessment

The runner, the selection by name, the guard and the case inventory all exist. The question is how to make "placed by subject" hold after the move, because no tool can read a test's subject from its text reliably.

| Option and relevant version                                                                    | Goal fit and strengths                                                                                                       | Limitations, risks and total adoption cost                                                                                                                | Primary evidence and date checked                             | Unknowns / proof of fit |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------- |
| A register of every file under `tests/`, checked against the tree by the existing static check | Placing a test outside `src` becomes a visible, reviewed line with a reason; the check is exact and cheap; no new dependency | The reason is a person's judgement; the check cannot tell a wrong reason from a right one                                                                 | `tooling/test-placement/check.cjs` on `7472713c8`, 2026-12-14 | None                    |
| A rule computed from imports (a `tests/` file must import at run time from two areas)          | Fully mechanical                                                                                                             | This is the rule that misplaced 100 files: imports do not show the subject. A functional test that drives the app through HTTP imports nothing from `src` | The four-group count above                                    | Not pursued             |
| A subject annotation in each test file, read by the check                                      | The subject is stated where the test is                                                                                      | 363 files to annotate, and the annotation can drift from the cases just as a register can                                                                 | None                                                          | Not pursued             |

Recommendation: the register, with the reviewed one-off table deciding each current file. No dependency is added.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. This changes test layout and tooling, with no product behaviour, so the change declares `skip_specs: true`.

## Impact and dependencies

- **Applications and tooling:** `intake-server` tests and scripts; `tooling/test-placement/`; `tooling/test-budgets/allow.json`; `.github/workflows/deep.yml`; `.github/scripts/test_ci_paths.py`; the root and intake testing guides; active OpenSpec changes that name intake test paths.
- **The fast suite loses the route tests.** The files that assemble the app leave `pnpm test` and run in the integration job, which needs the test PostgreSQL server even when a file does not use it. CI runs that job on every pull request that selects the intake checks.
- **Seeded harnesses.** `request-recorder-sequence` is a seeded sequence test with its own fixed 25 seeds. It does not read the run profile, so it runs the same seeds in the integration job and Deep's coverage does not change.
- **BI-052 (`bi-052-intake-services-and-repositories`).** Its first PR (#813) is open and moves no code. Its owner PRs move source files and carry each colocated test, a step BI-060 widened to every kind. More tests are colocated after this change, so more move with their code. The move PR here rewrites BI-052's test paths. Whichever of the two has a PR open when the other merges takes a merge of `main`; Git follows the renames.
- **Open branches.** Four open pull requests touch files under `intake-server/tests/` today (#576, #813, #822 and #828). The move PR's body lists the old and new path of every file.

## Open decisions and assumptions

- **Assumed:** an integration test that needs no PostgreSQL runs in the existing integration script, beside the tests that do. A second integration script without the database would give "integration" two meanings and a seventh selection.
- **Assumed:** a functional test that drives one area's behaviour through the running app is that area's test, and sits in that area's `src` directory under rule 2.
- **Assumed:** a test of a script, a fixture, a support module or a built artefact stays in `tests/<area>/`, listed as outside `src`.
- No decision is open.
