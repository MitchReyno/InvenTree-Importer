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

### Round 1 (2026-12-11, GPT-6.2 Sol, reviewed `4a37134b`)

Nine blocking findings and one minor. All were accepted and fixed in the next commit.

1. **Removing typecheck from `test.yml` would leave code changes untyped.**
   - `lint.yml`'s typecheck runs only for static-only changes, so the two typechecks are complementary, not duplicated.
   - Fixed: the dedupe is dropped and the proposal's evidence is corrected. Policy tests use `test:policy` in the same static-only step.
2. **Kind cannot decide CI tier.**
   - The PG files that spawn `src/main.ts` would have left the PG tier.
   - Fixed: the path is now `<kind>/<tier>/<area>`, with the tier copied from today's directory. Runner arguments are kept per script, comparisons are made per tier across shards, and `run-media-pg.cjs` discovers files recursively.
3. **Placement by module name rejected type-only imports and missed fixtures that reach the database through support code.**
   - Fixed: a transitive capability map over support code, ignoring type-only imports. Tests use cases cut from real files, and ESLint is reduced to fast feedback on direct imports.
4. **The Vitest projects overlapped.**
   - Fixed: inline exclusive projects, `*.dom.test.ts` for unit tests that need a DOM, and a check that each file is collected once.
5. **Deep coverage and seed counts were not wired through.**
   - Fixed: only the slow contracts case moves, into the required contracts job in the same PR; the `ci` counts are pinned per harness from the baseline; `TEST_PROFILE=ci` is set in every CI job; logged counts are compared; regression seeds are kept after porting.
6. **#484 was still reachable in CI.**
   - Fixed: the sequence test is chunked into subtests with every seed and mode kept, verified by five loaded runs. `deep.yml` jobs have time budgets.
7. **`vite preview` has no API proxy, and deleting `chrome.cjs` broke the required request-target check.**
   - Fixed: the intake server serves the built UI through `FRONTEND_ASSETS`. `check-request-targets.cjs` stays and is fixed in place with a synthetic bootstrap and mount assertions; `chrome.cjs` stays.
8. **PR-H needs PR-D, and CI path selection was missing for the new packages.**
   - Fixed: the PR-H prerequisite is added, with `ci_paths.py` rules and tests for the tooling, `test-kit/` and `e2e/`.
9. **#414, #419 and #456 had weak acceptance.**
   - #414 is no longer claimed: a current snapshot is not the before/after comparison it asks for. It was set back to Backlog.
   - #419 gets an enforced feature budget and loaded runs.
   - #456 asserts a draft made while the database was online, and a socket opened after adoption.
10. **Minor: stale task references and wording.** Fixed.

Impact check of these fixes, before round 2:

- **Profile selection.** It changes which counts run in every CI job. The readers are every harness (seven seeded harnesses plus the counted loops), `deep.yml` and local runs. All read `profile`, and CI sets `TEST_PROFILE=ci` explicitly as well as through `CI`.
  - Search used: `grep -rlE "mulberry32|0x6D2B79F5"` over the test directories found 7 files.
  - Each match is in task 1.1.4's baseline list and task 4.5's migration.
- **Tier kept in the path.** It changes every script glob.
  - Scripts that read test paths: `intake-server/package.json` (4 tier scripts), `run-media-pg.cjs`, the `lint.yml` source-audit step, `knip.json` and `ci_paths.py`. All are listed in task 2.
  - `global-setup` stays attached to `test:pg` and `test:process:parallel` only.
- **The capability check** replaces the ESLint import rules. Its only reader is the lint job. `pnpm lint` and the CI lint step both call `lint:tests`.
- **#414 dropped.** It is removed from the proposal's fixed table, the task map and the plan context, and listed among the related issues. Its status reads Backlog.
- **The request-target check stays.** `Test / Frontend` still runs it, and the end-to-end job is additive.
- **Path readers outside the tests.**
  - Search used: `grep -rlnE "tests/(pg|process|[a-z0-9-]+\.test\.ts)|tests/\*"` over code, configuration and workflows, excluding `node_modules` and archives.
  - It found readers the first plan missed: `support/processing-process.ts` (which spawns `tests/process/processing-worker.ts`), `qualification/host-decoder-contention.ts`, `.github/scripts/test_ci_paths.py` (which asserts the source-audit command) and a comment in `event-kinds.test.ts`.
  - Five non-test worker entry points live in `tests/process/`.
  - The fix: the move relocates the workers to `tests/support/workers/`, rewrites references in code as well as docs from a search, and updates `test_ci_paths.py` with the source-audit step in task 1.
  - No backend Python file reads the TypeScript test paths.
