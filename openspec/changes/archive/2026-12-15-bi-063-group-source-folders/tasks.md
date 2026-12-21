# Implementation and delivery tasks

## Plan context

- [Proposal](proposal.md) and [design assessment](design.md). No new dependency.
- No delta specs: the change declares `skip_specs: true`, because it moves files and changes no behaviour.
- Change name: `bi-063-group-source-folders`. Every branch and commit or PR subject includes it.
- Linked item: BI-063 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md), which owns its status.
- Fixes no known issue.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work, and stage the `tasks.md` update in the same commit. Leave incomplete actions unchecked. Review, publication, CI and merge actions stay pending until they happen.

## Task map and dependencies

| Task                                    | Type     | Prerequisites                                                             | Acceptance                                                                                                                |
| --------------------------------------- | -------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1. Frontend processing components       | Refactor | None                                                                      | Design: what makes a subfolder; moving the files. Verification: rename, frontend tests, nothing else broke, no stale path |
| 2. Agents shared-vm                     | Refactor | #903 (`bi-055-inject-the-clock`) merged; before that change's PR-E starts | As task 1, with intake tests and the guest build                                                                          |
| 3. Agents, media and processing modules | Refactor | Task 2 merged and BI-052 archived                                         | As task 2                                                                                                                 |
| 4. Sync and archive                     | Docs     | Tasks 1 to 3 merged                                                       | No unchecked box; overlap check                                                                                           |

## PR delivery map

| Bundle | Outcome and included work                                    | Tasks | Why this boundary                         | Prerequisites and merge order                              | Base, branch and subject                                                                                                              | Gates                                    |
| ------ | ------------------------------------------------------------ | ----- | ----------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| PR-A   | `frontend/src/components/processing` grouped into subfolders | 1     | One folder, one package, no intake checks | None                                                       | `main`, `refactor/group-source-folders-frontend-processing`, `refactor(group-source-folders): group the processing components (PR-A)` | Review clean on the exact head; CI green |
| PR-B   | `intake-server/src/agents/shared-vm` grouped                 | 2     | Guest image paths need their own review   | After PR-A and #903; before `bi-055-inject-the-clock` PR-E | `main`, `refactor/group-source-folders-shared-vm`, `refactor(group-source-folders): group the shared-vm files (PR-B)`                 | As PR-A, plus the tier comparison        |
| PR-C   | The three intake modules grouped, one commit per module      | 3     | Same rules and readers; waits on BI-052   | PR-B merged and BI-052's archive PR merged                 | `main`, `refactor/group-source-folders-intake-modules`, `refactor(group-source-folders): group agents, media and processing (PR-C)`   | As PR-B                                  |
| PR-Z   | Archive                                                      | 4     | Final step                                | PR-A to PR-C merged                                        | `main`, `docs/group-source-folders-archive`, `docs(group-source-folders): sync specs and archive`                                     | Review clean on the exact head; CI green |

## 1. Frontend processing components

- PR delivery: PR-A.

- Outcome: The folder's files sit in `brief`, `match`, `session`, `questions`, `figures`, `images` and `history`, with page-level and shared files at the top level.

- Verification: `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:tests`, `pnpm lint:unused`, `pnpm format:check`, `pnpm test:frontend`, `pnpm build`.

- [x] 1.1 Rerun the classification on the PR's base and write the mapping, deciding each unprefixed file by the rule in the design and each test by the design's placement rule.

- [x] 1.2 Record the list of frontend test names and outcomes on the base.

- [x] 1.3 Apply the mapping with `git mv`, rewrite the imports from each edge's final paths, correct any path a moved file works out from its own location, and format the files whose import lines changed.

- [x] 1.4 Update every reader of a moved path: documents, active plans, `tooling/test-budgets/allow.json` and fixtures.

- [x] 1.5 Show the move is a rename, the test list is unchanged apart from paths, and the checks above pass.

## 2. Agents shared-vm

- PR delivery: PR-B.

- Outcome: `credentials`, `turns` and `evidence` subfolders, each only as far as task 2.1's lists allow, with entry points and shared files at the top level.

- Verification: `pnpm typecheck`, `pnpm lint`, `pnpm lint:tests`, `pnpm lint:unused`, `pnpm format:check`, `pnpm test:intake`, `pnpm test:tooling`, the guest build tests, `pnpm db:intake test:files` on the PostgreSQL and process files that test a moved subject, and the tier comparison in CI.

- [x] 2.1 List each guest entry point, every file that names a shared-vm path, every path a file works out from its own location, every source path a deployment smoke script names, and every `#/` import of the mounted tests the smoke run executes on an older image, with the support files they load. Those files do not move. Record the subjects of each test to be moved.

- [x] 2.2 Write the mapping and dispatch or reuse the base's tier reports with `pnpm tier:reports`.

- [x] 2.3 Apply the mapping, rewrite the imports and update `clock-rule.json`, `build-guest.cjs`, `knip.json`, `placement.json` and the other readers.

- [x] 2.4 Show the move is a rename and the unit and policy lists are unchanged locally, run the affected PostgreSQL and process files locally, and show the tier cases are unchanged in CI by the multiset comparison in the design.

## 3. Agents, media and processing modules

- PR delivery: PR-C.

- Outcome: The groups the design lists for `agents`, `media` and `processing`, reclassified on the base of the day.

- Prerequisites: PR-B merged and BI-052's archive PR merged.

- Verification: as task 2, without the guest build.

- [x] 3.1 Confirm PR-B and BI-052's archive PR have merged.

- [x] 3.2 Classify each module and write the mappings, leaving in place `media/decoder-runner.ts`, `agents/raw-output-storage.service.ts` and every other path task 2.1's lists give for these modules, and any clock-listed file git would not report as a rename. Make task 2.1's lists for each module and fetch the base's tier reports.

- [x] 3.3 Apply each module's mapping in its own commit, with its readers, including the `file` entries of `table-ownership.json`, the Deep workflow's matrix, `run-media-pg.cjs` and the unused-code baseline.

- [x] 3.4 Show each move is a rename, run the affected PostgreSQL and process files locally, and show every test case is unchanged as in task 2.4.

## 4. Sync and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every box is checked, the final open items are in `notes.md`, the change is archived and BI-063 points to the archive.

- Verification: `pnpm openspec:overlap --change bi-063-group-source-folders` and no unchecked box.

- [x] 4.1 Reconcile `tasks.md` so every box outside this task is checked. Do not check work that has not been done.

- [x] 4.2 Run `pnpm openspec:overlap --change bi-063-group-source-folders`. There is nothing to sync.

- [x] 4.3 Record the final open items in `notes.md`, archive the change, and update BI-063's status and links. Post-merge cleanup follows `openspec/schemas/bench-intake/guides/archive.md`.

## Delivery evidence and lifecycle follow-up

Each PR body records the mapping, the reviewed commit, the comparison results and the merge. BI-063 becomes Done only after PR-A, PR-B and PR-C have merged with their comparisons shown.
