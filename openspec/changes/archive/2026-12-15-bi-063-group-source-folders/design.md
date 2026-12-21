# Design assessment

## Context and grounding

The proposal's table shows where files pile up. For the first folder, a script classified each file of `frontend/src/components/processing` by its name prefix and counted the imports that would cross between groups (run on `fcdd32ef2`):

| Group       | Source files | Members                                                                                                          |
| ----------- | ------------ | ---------------------------------------------------------------------------------------------------------------- |
| `brief`     | 13           | `Brief*`, `brief-styles`                                                                                         |
| `match`     | 9            | `Match*`, `MatchedBy`, `ProcessingMatch`                                                                         |
| `session`   | 18           | `Session*`, `ChatBubble`, `AnswerBubble`, `ConversationRow`, `DrawerAnswers`, `AttemptDivider`                   |
| `questions` | 9            | `Question*` except figures, `AnsweredQuestion*`, `ClosedQuestion`, the answer forms, `StepInput`, `NeedsYouCard` |
| `figures`   | 10           | `Figure*`, `Crop*`, `QuestionFigure*`, `useRetriedImage`                                                         |
| `images`    | 7            | `Images*`, `ProcessingImage*`                                                                                    |
| `history`   | 7            | `History*`, the two history style files                                                                          |
| top level   | 24           | `Processing*` pages, the lot table and details, `StepPage` and the rest                                          |

About 60 imports cross a group boundary, most of them between the top level and `session` or `history`. None forms a new cycle, because the imports themselves do not change.

Tests, `fixtures/` and style modules sit beside these files today and are counted with their subject.

## Goals and constraints

- A reader finds one feature's files in one folder.
- Each move is reviewable as a rename: `git diff -M` shows renames whose only changed lines are imports and the path corrections listed below.
- Every test runs before and after with the same name and outcome.
- The import path rule holds: `./` for the same folder or below, `#/` for anything else in the package.

## Decisions and alternatives

### What makes a subfolder

A subfolder is named for a responsibility in the module's own words, in kebab-case. A file joins it when its name carries the group's prefix, or when every file that imports it is in the group. A group needs at least three source files, not counting tests. A file several groups use stays at the module's top level.

Rejected: grouping by file type (`components/`, `hooks/`, `styles/`, or `services/` and `repositories/`). It separates files that change together, and BI-052's suffixes already mark the type.

Rejected: a size limit enforced by lint. A count cannot tell a cohesive folder from a mixed one, and the largest folder here is deliberate reference data.

### One level, no renames, no barrels

Subfolders are one level deep. File names keep their prefixes (`brief/BriefCard.tsx`, not `brief/Card.tsx`), so a search by name still works and the diff stays a pure rename. No folder gets an index file: the frontend guidelines limit barrels to three folders, and the intake server imports the owning module.

### Tests, fixtures and styles move with their subject

A frontend component test sits beside the component it mounts, as the [frontend testing guide](../../../../frontend/TESTING.md) says: what that component's children render is part of its behaviour, so a child from another group does not make a second subject. A test that mounts a component from another folder to reach its subject, such as the workspace or a parent in another group, stays in the closest folder common to the two. An intake-server test is placed by BI-061's rules, not by its name alone: beside the one file it asserts on, or in the closest folder common to its subjects when it asserts on several. So a test named for a credentials file that also exercises the coordinator stays at the `shared-vm` level. Each mapping records the subjects of every test it moves, and keeps the placement exceptions, such as tests mounted into the VM. A fixture or style module moves with its only consumer's group, or stays at the top level when several groups use it. For intake-server tests this is BI-061's placement rule, and `intake-server/tests/placement.json` is checked for entries that name a moved subject.

### Moving the files

A throwaway script applies a reviewed mapping with `git mv` and rewrites import specifiers. It resolves every import edge on the old tree, in files that move and in files that import them, then writes each specifier from the two final paths: `./…` when the target is in the importer's folder or below it, `#/…` otherwise. So a top-level file imports `./images/ProcessingImages`, and a moved file imports `#/components/processing/ProcessingParts`. The mapping goes in the PR body. Prettier runs on the files whose import lines changed length.

A moved file can also hold a path worked out from its own location: `new URL('../…', import.meta.url)`, `import.meta.dirname`, a child process's entry point or working directory. Each such literal in a moved file is found by search and corrected so it resolves to the same target as before, and the PR body lists them. These are the only non-import lines a move may change.

A source path that an older app image is asked for does not change. The deployment smoke tests run against the previous image as well as the current one, in two ways: a script imports a source file by path (`tooling/deployment/tests/decoder-dispatch.sh` imports `src/media/decoder-runner.ts`), and `dispatch/smoke.sh` mounts the current checkout's `tests/` over the image, so every `src` path a mounted test or support file imports must exist in the old image too (`tests/support/processing.ts` imports `agents/raw-output-storage.service.ts`). Before a mapping is written, both kinds are listed: the paths the smoke scripts name, and the `#/` imports of the mounted tests the smoke run executes on an older image, with the support files they load. Those files stay where they are, and a group that would lose its main file to this rule is left for later.

### Every reader of a path

Before each move, every moved file's old path and base name is searched across the repository, and each match is updated or noted as needing no change. Known readers: the Deep workflow's matrix in `.github/workflows/deep.yml`, `intake-server/scripts/run-media-pg.cjs` and its tooling tests, `tooling/unused-code/baseline.json`, policy tests that build a source path with `join()`, `knip.json`, `intake-server/clock-rule.json`, `intake-server/scripts/build-guest.cjs`, `tooling/test-budgets/allow.json`, `intake-server/tests/placement.json`, `intake-server/table-ownership.json`, `tooling/deployment`, the architecture documents and active plans under `openspec/changes/`. Archived plans are left as they are.

Two readers have rules of their own, as BI-052's session reported:

- `intake-server/clock-rule.json` accepts a new path only when git reports the file as a rename of a listed one. A moved file changes only import specifiers and the listed path corrections, and before the PR opens `git diff -M --name-status` against its base must report each listed file as a rename. A listed file git does not report as a rename stays in place until it leaves the list. Its `entryPoints` paths change in the same PR, and each entry point keeps `time/install.ts` as its first import.
- `intake-server/table-ownership.json` names files in `joined[].file`, `fragments[].producer.file` and `fragments[].consumers[].file`. `node tooling/data-layer/ownership.cjs generate` rewrites the fragments; the joined entries are edited by hand. A plain subfolder stays in its parent's owner module, because only a folder with its own `schema.ts` is an owner, and the ESLint data-layer rules are generated from the tree, so neither needs a configuration change.

`shared-vm` needs extra care. Its entry points are built into the guest image by path, and its smoke tests load over older app images. The move PR lists each entry point and shows the guest build and the build-guest tests still pass.

### Candidates not planned here

Seen in the same reading, for a later change or another owner:

- `frontend/src/components/ui` (72 components): by role, such as `overlays`, `status`, `evidence`, `debug` and `inputs`. A judgement call; callers use the `#/components/ui` barrel and would not change.
- `contracts/src` (57 files): `capture`, `client`, `records`, `match` and `sessions`. The package's export paths are a public surface, so this needs its own look at how other packages import them.
- `intake-server/src/agents/session`: `synthetic-lead*` and `group-*`.
- `intake-server/src/review`: `media-*`, `preparation*`, runs and runner, `match-*`.
- `intake-server/src/capture` and `intake-server/src/execution`: weaker prefix families.

The groups seen in the planned intake folders:

- `agents/shared-vm`: `credentials` (about 15 files: `credential-*`, `claude-token-*`, `claude-credential`, `codex-login`, `api-key`), `turns` (`turn-*`, `guest-turn`, `native-turn`, `worker-turn`, `native-outcome`), `evidence` (`evidence-*`, `stage-evidence`).
- `agents`: `raw-output` (9 files), `credentials`, `failures` (with `sign-in-failures`), `providers` (`claude`, `codex`, `provider-status*`).
- `media`: `decoder` (`decoder-*`, `docker-decoder`, `dispatcher-*`, `local-*`), `blobs` (`blob-*`, `blobs.repository`, `store-*`), `image-selections`, `removal`, `figure-renders`.
- `processing`: `questions`, `attempts`, `brief`, `jobs`, `sessions`.

Each move PR reruns the classification on its own base, since files will have been added or renamed by then.

## State, authority and failure behavior

Nothing persisted changes. No stored value holds a source path.

## Verification strategy

| Claim                        | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The move is a rename         | `git diff -M --stat` shows only renames; a script confirms every changed line in a renamed file is an import or export specifier or a listed path literal                                                                                                                                                                                                                                                                                                             |
| Frontend tests are preserved | The list of test names from Vitest before and after, compared with file paths mapped: equal, with the same outcomes                                                                                                                                                                                                                                                                                                                                                   |
| Intake tests are preserved   | `pnpm tier:reports` for base and head, each shard manifest's commit checked, the shards of a tier combined (a rename can move a file to another shard), then the mapped file paths, full case names and outcomes compared as multisets, skips included. The unit and policy suites are compared locally, and the PostgreSQL and process files that test a moved subject are run locally with `pnpm db:intake test:files` first. The PR's own CI stays a separate gate |
| Nothing else broke           | Typecheck, lint, `lint:tests`, `lint:unused`, format check, the frontend build, and for `shared-vm` the guest build tests                                                                                                                                                                                                                                                                                                                                             |
| No stale path                | The search above, recorded in the PR body                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Migration, rollout and recovery

Each of the three move PRs can be reverted on its own; PR-C holds one commit per module. An open PR that touches a moved folder merges `main`; git follows the renames for edits inside files, and new files added to the old location are moved by hand using the PR's mapping.

## Risks and open decisions

- **Open branches.** A move conflicts with any branch adding files to the same folder. Each move is announced to the sessions known to be working there, and each move PR is kept short-lived.
- **BI-052.** Task 3's folders are being reorganised by that change, and its archive PR shares SQL again in files task 3 would move. Task 3 starts only after that archive PR merges.
- **A group that reads wrong in practice.** The mapping is reviewed before the move, and a later move is cheap.
- **Guest image paths.** Covered above; if a `shared-vm` entry point cannot move without changing a built image's layout, it stays where it is and the PR says so.
- No decision needs Mitch.
