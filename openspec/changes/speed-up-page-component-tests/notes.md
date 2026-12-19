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
