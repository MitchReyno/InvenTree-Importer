# Implementation notes

## 2026-12-19T17:59+11:00 — Task 1

Leave/Return cases in `AgentsSection.test.tsx` only unmount and remount the Agents page. None of them query Settings nav or the InvenTree section, so the harness can remount `AgentsSection` directly. Baseline of the four Agents files plus `Settings.test.tsx`: 200 tests passed in 25.47 s locally without coverage.

## 2026-12-19T18:16+11:00 — Tasks 1–3

After mounting `AgentsSection`, `AgentsSection.test.tsx` was still 25.9 s locally, so it split into status, credentials, credential saves, and the remaining page tests. Shared mounts live in `src/test/agents-section.tsx`. The readiness mock loads `src/test/agents-readiness.ts` so it does not import the page.

`OperatorReview.test.tsx` was 13.9 s locally without coverage and 37.7 s on the earlier CI run, so it split into queue/table, lots, and Batch files with fixtures in `src/test/operator-review.tsx`. Batch cases still mount `Batch`. Processing workspace files were all under 6 s locally, so they were left as they are.

`allow.json` stays until CI times the files with coverage. Local case-time sums without coverage: AgentsSection 7.6 s, status 6.2 s, credentials 6.2 s, credential saves 6.0 s, PageSave 8.8 s, OperatorReview 6.5 s, lots 3.9 s, Batch 6.2 s. Related to #671; `scene.dom.test.ts` and `ProcessingProof.dom.test.ts` are unchanged.

## 2026-12-19T18:20+11:00 — Verification and commit impact

On `dd090d667`, the 11 affected component files passed: 266 tests in 24.53 s. `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:tests`, `pnpm format:check`, `pnpm lint:readability` and `pnpm test:obligations` passed. Full `pnpm test:frontend` is left to CI.

Commit impact: readers of the new support modules are the split test files. Siblings that still mount Settings are `Settings.test.tsx`, `useSubsectionInView.test.tsx` and `AgentReadinessStrip.test.tsx`. Original AgentsSection and OperatorReview test titles are all present, with no extras or duplicates. Leave/Return still remounts AgentsSection. The eight Batch cases still mount Batch. The readiness mock loads `agents-readiness.ts` and does not import the page.

## 2026-12-19T18:25+11:00 — Draft PR

Draft PR [#1094](https://github.com/MitchReyno/InvenTree-Importer/pull/1094) is open against `main` from `ded851689`. Review has not started.

## 2026-12-19T18:50+11:00 — Scope added: component CI job

The user asked to put the component tests in their own CI job on this PR. The plan now includes that split. `Test / Frontend` stays the required check, as a rollup of `Frontend other` and `Frontend component`, so ruleset 26298509 does not change. Coverage still reads the rollup result. Local whole-suite commands stay whole-suite.

## 2026-12-19T19:00+11:00 — Task 4

`vitest-projects.cjs` now takes `--only` and `--except`. CI runs `Frontend other` and `Frontend component` in parallel; `Frontend` is the rollup that keeps the required check name. Coverage still reads that rollup's result. Each child uploads its own speed and coverage artifacts.

Owning checks: `tooling/tests/coverage.test.cjs`, `tooling/tests/test-budgets.test.mjs` and `tooling/tests/direct-runner-calls.test.mjs` passed (88 tests); `.github/scripts/test_ci_paths.py` passed (71 tests, 10 skipped without the pinned TypeScript). The impact pass found `.github/scripts/test_changes_code.py` still expected four `!inputs.draft` guards in `test.yml`; that count is now six, and the GitHub script tests passed. `pnpm lint:tooling`, `pnpm lint:markdown`, `pnpm format:check` and `pnpm lint:backend` passed. The first `pnpm test:tooling` run was aborted at 180 s and killed six files; those six files were rerun and passed. Full `pnpm test:frontend` and the new CI jobs are left to GitHub Actions.

## 2026-12-19T19:05+11:00 — Draft PR update

Commit `f6d1f0531` is on `test/speed-up-page-component-tests`. Draft PR [#1094](https://github.com/MitchReyno/InvenTree-Importer/pull/1094) now describes the component CI job. Review has not started.

## 2026-12-19T19:10+11:00 — Pre-review pass on `b40765b47`

Scope: Agents suites mount `AgentsSection`; Leave/Return remounts it; OperatorReview splits by area and keeps `Batch` for Batch wiring; component tests run in `Frontend component`, the other projects in `Frontend other`, and `Test / Frontend` stays the required rollup. Non-goals: application behaviour, feature-test CI, `deep.yml`, file budgets, and a new required check. Blocking bar: a lost or duplicated assertion, a Settings or Batch mount dropped where the case still needs it, or a failed component job that can pass `Test / Frontend`.

Tried the split titles against `origin/main`: AgentsSection 86 titles and OperatorReview 56 titles match, with none missing or added. The eight `<Batch` mounts on main are the eight in `OperatorReview.batch.test.tsx`; the other `<Batch` strings are `BatchCommandsProvider`. Leave/Return still toggles `mounted` around `AgentsSection`. Coverage still reads `jobs.frontend.result`. A child failure fails the rollup because its `if` includes `always()` and the step exits unless both results are `success`. Draft and unselected frontend paths skip both children and the rollup. `--only` with `--except`, an unknown project, and a missing project name are refused. `deep.yml` still runs the whole frontend suite. No defect found to fix before review.

## 2026-12-19T19:05+11:00 — Review round 1 on `b40765b47`

Two independent read-only reviews of `b40765b47261c39eb2ccc9be50cf4920542a0904`. Neither ran tests.

The Cursor subagent returned `BLOCKING: 0 | NON-BLOCKING: 0`. It reported two out-of-scope items: `frontend/ARCHITECTURE.md` still names only `OperatorReview.test.tsx` after the split (Low), and each CI job now scales file budgets from its own files (Low; file budgets are a non-goal).

Codex `gpt-6.2-sol` returned `BLOCKING: 0 | NON-BLOCKING: 1`. The non-blocking finding is that `AgentsSection.credentials.test.tsx` and `AgentsSection.credentials-saves.test.tsx` duplicate the check-queue mock, lifecycle hooks, API-boundary assertions and helpers (`credentialRow`, `savedCredentials`, `useKey`). `frontend/TESTING.md` says what several files of one suite share goes in a support module under `src/test/`. Codex also reported the speed-budget calibration as out of scope, Medium.

Decisions: the duplicated credential support is in scope and will be extracted before the next round. The architecture sentence still names a file that exists, so it is not a false claim; the split files can be named in the same docs pass if that sentence is updated. The speed-factor change is related to [#689](https://github.com/MitchReyno/InvenTree-Importer/issues/689), which already records that the frontend cohort sets the factor; file budgets stay a non-goal of this change. The PR stays draft. The new CI jobs still have not run.

## 2026-12-19T19:20+11:00 — Shared credential support

`frontend/src/test/agents-credentials.ts` now holds the check queue, hold-route mock, API-boundary assertions, `API_KEY`, `credentialRow`, `savedCredentials` and `useKey`. Both credential suites install it after `installAgentsSectionTest`, so the hold mock still replaces `send` after the section setup. `frontend/ARCHITECTURE.md` names the three OperatorReview files. The two credential files passed 31 tests. `pnpm typecheck`, `lint:frontend`, `lint:tests`, `format:check`, `lint:readability` and `test:obligations` passed.

## 2026-12-19T19:22+11:00 — Pre-review pass on `d88252360`

Fix since round 1: shared credential support moved to `src/test/agents-credentials.ts`, and the architecture sentence names the three OperatorReview files.

Readers: both credential suites import the moved helpers and still stage checks with `credentialChecks.push`. Search `installCredentialChecks|credentialChecks|function credentialRow|let checks` under `frontend/src/components/settings` and `frontend/src/test`: the only remaining local `let checks` is `CredentialCheckDialog.test.tsx`, a different suite. Titles in the two credential files: 31 before and 31 after, none missing or added. `installCredentialChecks` still runs after `installAgentsSectionTest`. Hold routes still answer without taking from the queue. An empty queue still throws `unexpected_check`. The architecture sentence names files that exist. No defect found to fix before the next round.

## 2026-12-19T19:29+11:00 — Review round 2 on `641ac352f`

Codex `gpt-6.2-sol` reviewed `641ac352f4e51862802ecdcbc9cedbbac3abd4ea` read-only and returned `BLOCKING: 0 | NON-BLOCKING: 0`. It found the round 1 credential-support duplication resolved, the original assertions and required mounts still in place, and the Frontend rollup failing unless both child jobs succeed. No out-of-scope findings. No tests were run. The new CI jobs still have not run on this draft.

## 2026-12-19T19:35+11:00 — Docs budget after merging `main`

CI run 50464757254 on `641ac352f` failed **Lint / Markdown**: `pnpm docs:check --ci` found `frontend/ARCHITECTURE.md` 31284 → 31286, `TESTING.md` 8029 → 8067 and `README.md` 3020 → 3048. `main` had moved to `1c7f42188` and now runs that checker. Existing excess can shrink; further growth above budget fails. `origin/main` is merged into the branch as `deec7924a`. `TESTING.md`, `README.md` and `frontend/ARCHITECTURE.md` are restored to `origin/main`. The architecture sentence still names `OperatorReview.test.tsx`, which exists. `frontend/TESTING.md` stays under its 3000-word budget and still names `Test / Frontend other`, `Test / Frontend component` and the required rollup. `pnpm docs:check --base origin/main` then reported 0 blocking documentation findings.

The root testing guide still names `Test / Frontend` as the job that sets `TEST_COVERAGE_DIR`. After this change the child jobs measure coverage, and Coverage still reads the rollup result. That sentence cannot be corrected in `TESTING.md` without growing a guide that is already over budget. The frontend testing guide is the owner of the CI layout.

## 2026-12-19T19:38+11:00 — Pre-review pass after the docs restore

Fix since round 2: merge `origin/main`, restore the three over-budget guides, keep the CI job description in `frontend/TESTING.md`.

Readers: `frontend/TESTING.md` is the guide that names the two jobs and the rollup. Root `TESTING.md` and `README.md` still name the required check `Test / Frontend`, which this change keeps. Search `Test / Frontend` in `TESTING.md`, `README.md`, `frontend/TESTING.md`, `.github/workflows/test.yml` and `.github/workflows/ci.yml`: the required check name is unchanged; Coverage still reads `jobs.frontend.result`; both children upload `coverage-part-frontend` and `coverage-part-frontend-component`. `test.yml` still has six `!inputs.draft` guards, matching `.github/scripts/test_changes_code.py`. The rollup still uses `always()` and fails unless both children succeeded. No defect found to fix before the next round.

## 2026-12-19T19:42+11:00 — Review round 3 on `a0bb25e20`

Codex `gpt-6.2-sol` reviewed `a0bb25e20aa5e11c10760df8d018e5ebfebce3ef` read-only. Try 1 read no files (`exec` 0). Try 2 read 12 execs and 59792 tokens and returned `BLOCKING: 0 | NON-BLOCKING: 2`. No tests were run.

1. Medium, out of scope: each CI job now scales file budgets from its own files against the whole-suite reference median. Related to [#689](https://github.com/MitchReyno/InvenTree-Importer/issues/689). File budgets stay a non-goal.
2. Low: `frontend/TESTING.md` still said a feature test fails over 4.9 s. `tooling/test-budgets/budgets.json` and root `TESTING.md` set 9.2 s. `origin/main` already has the stale 4.9 s figure. This change rewrites that paragraph, so the figure is corrected here to 9.2 s.

**Lint / Markdown** passed on `a0bb25e20` (run 50465943219). The new frontend jobs still have not run on this draft.

## 2026-12-19T19:45+11:00 — Pre-review pass after the 9.2 s correction

Fix since round 3: `frontend/TESTING.md` now says a feature test fails over 9.2 s, matching `tooling/test-budgets/budgets.json` and root `TESTING.md`. `origin/main` moved to `3de013f25` and is merged as `126810e53`.

Readers: search `4.9` and `9.2` in `frontend/TESTING.md`, `TESTING.md` and `tooling/test-budgets/budgets.json`. The frontend guide, the root guide and the configured budget now agree on 9.2 s. The CI job names in that paragraph are unchanged. `pnpm docs:check --base origin/main` reports 0 blocking findings. No other defect found to fix before the next round.

## 2026-12-19T19:48+11:00 — Review round 4 on `3edf3e745`

A Cursor subagent reviewed `a0bb25e20aa5e11c10760df8d018e5ebfebce3ef` read-only and returned `BLOCKING: 0 | NON-BLOCKING: 0`. It reported three out-of-scope items: root `TESTING.md` still names `Test / Frontend` for coverage measurement (Low; budget restore), `frontend/ARCHITECTURE.md` still names only `OperatorReview.test.tsx` (Low; that file still exists), and per-job speed-factor calibration (Low; related to [#689](https://github.com/MitchReyno/InvenTree-Importer/issues/689)).

Codex `gpt-6.2-sol` reviewed `3edf3e7454d18d1578b81623a86e0e91dc4a502f` read-only. Try 1 read 9 execs and 65794 tokens and returned `BLOCKING: 0 | NON-BLOCKING: 0`. It confirmed the original cases, Leave/Return remounts, the eight Batch mounts, the Frontend rollup, and the 9.2 s figure. The speed-factor finding remains out of scope under #689. No tests were run. The new CI jobs still have not run on this draft.

## 2026-12-27 — Archive

PR-A merged as #1094 (`2fd813cd8`). `Frontend component`, `Frontend other` and the `Frontend` rollup all passed on its merged head, which is the CI run the review rounds had not seen. The overlap check found no conflict, and there are no delta specs.

The archive shares a pull request with `share-media-test-world` and `bi-080-split-session-turn-and-worker-start`, not the PR-Z branch the delivery map names.

## Open items

- Speed-factor calibration for each job stays out of scope under [#689](https://github.com/MitchReyno/InvenTree-Importer/issues/689), pre-existing.
- Round 4's two wording points no longer apply: root `TESTING.md` and `frontend/ARCHITECTURE.md` no longer name `Test / Frontend` or `OperatorReview.test.tsx`.
