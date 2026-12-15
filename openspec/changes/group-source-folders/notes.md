# Implementation notes

## Open items

- #915 (Low, Testing): `codex-login.catalog-read.test.ts` also asserts on the model-catalogue normaliser. It sat beside `codex-login.ts` before PR-B and still does.
- #910 and #911 (Low, Testing): two CI flakes seen once on PR-A's first run, in the end-to-end fixture's shutdown and the request-targets check's dev-server pass. Neither touched moved code; a rerun passed.
- The BI-052 session answered on 2026-12-15: it leaves the `agents`, `media` and `processing` folders to task 3, to start after its archive PR merges, and it does not touch `agents/shared-vm`.
- The `inject-the-clock` session answered on 2026-12-15: its open #903 edits the shared-vm entry points, and its later PR-E converts the shared-vm files. Task 2 runs after #903 merges and before PR-E starts; that session was told.
- Open for Mitch, not blocking: whether `clock-rule.json`'s `entryPoints` should match a pattern such as `*-main.ts`. The clock session advises against a pattern for `legacy`, which its PR-F deletes.
- Candidates left out of this change are listed in [the design](design.md#candidates-not-planned-here).

## Plan review

### Adversarial pass before round 1 (2026-12-15)

Tried to break the plan against the tree at `fcdd32ef2`:

- Group sizes against the minimum. `shared-vm`'s `evidence` and `media`'s `figure-renders` have three source files each, under the first draft's minimum of four. The minimum is now three, since both are clear prefix families.
- The import rule. No file in `frontend/src/components/processing` imports with `../`, so `./` or `#/` covers every rewrite.
- Readers of frontend paths outside the folder: `frontend/tests/fixtures/processing.html`, `tooling/test-budgets/allow.json`, `frontend/src/test/processing-workspace.tsx`, `frontend/ARCHITECTURE.md` and `docs/agent-sessions.md`. Task 1.4 covers them; the `fixtures` folder itself does not move.
- Rules owned by other changes. Both owning sessions answered; their constraints (rename-only for the clock list, `table-ownership.json` file entries, ordering around #903, PR-E and BI-052's archive) are in the design and the task prerequisites.
- Files added between plan and move. Each move reclassifies on its own base.

Nothing else found.

### Round 1 (commit 25d02a6f6, 2026-12-15)

Five blocking findings, all fixed in the plan:

1. A moved file's own relative paths (`import.meta.url` fixtures, a child's working directory) break even when their targets stay. The design now allows and lists these corrections.
2. The rewrite recipe broke the import rule for a top-level importer of a moved file, and missed edges where only the importer moves. It now resolves every edge and writes the specifier from both final paths.
3. `decoder-dispatch.sh` loads `src/media/decoder-runner.ts` inside the previous app image. That file stays put, and each move checks for others like it.
4. Tasks 2 and 3 lacked the local run of affected PostgreSQL and process files, and the shard comparison was loose. Both are now stated.
5. PR-C could start before PR-B merged, and archive and Done accepted handed-over work. The map now orders them and requires merges.

Non-blocking, fixed: more named path readers, the top-level count (24), and "one PR per folder" wording.

Impact check of these fixes: they change plan text only. Siblings searched with `grep -n "handed over\|one PR per folder\|import or export specifier" openspec/changes/group-source-folders/*.md`; every match now follows the new wording.

### Adversarial pass before round 2

Tried each fix against the tree: the new specifier rule on a top-level importer, a moved importer and two files in one new folder (all give a legal specifier); the stay-put rule against `shared-vm`, whose smoke-loaded files task 2.1 must list before any mapping; the ordering against a late #903 (task 2 waits, task 1 does not). Nothing new found.

### Round 2 (commit f8454ed68, 2026-12-15)

Four blocking findings, fixed in the plan:

1. Mounted tests imported by an older image. One more case of round 1's third finding, so the design now states the shared rule: a source path an older app image is asked for, by a smoke script or by an import from the mounted `tests/` tree, does not change.
2. A test named for one file can assert on several. Tests are now placed by BI-061's rules, with their subjects recorded in the mapping.
3. The clock list's rename rule clashed with the allowed path corrections. Corrections are allowed; a listed file git does not report as a rename stays in place.
4. PR-Z's gate lacked the exact-head review.

Non-blocking, fixed: the proposal's non-goal now allows the path corrections.

Impact check: plan text only. Searched `grep -n "import specifiers\|only changed lines\|named for" openspec/changes/group-source-folders/*.md`; the three matches agree with the new rules.

### Adversarial pass before round 3

Tried the older-image rule on each planned folder: the frontend is not in an app image's `src`, so PR-A is unaffected; `shared-vm` and the three modules get their lists in tasks 2.1 and 3.2 before any mapping. Tried the test rule on a test with one subject (moves with it) and with subjects in two groups (stays at the common level). Nothing new found.

### Round 3 (commit 48a310553, 2026-12-15)

No blocking finding. One wording note, fixed: the older-image rule now covers the tests the smoke run executes rather than every file under `tests/`, and task 2's outcome depends on that list.

## PR-A: frontend processing components

Base `8270c6df7`. After round 1, 82 files are in groups: `brief` 15, `match` 9, `session` 22, `questions` 12, `figures` 11, `images` 8, `history` 5. As first committed, 87 of the folder's 125 files moved into `brief` (15), `match` (10), `session` (23), `questions` (12), `figures` (11), `images` (8) and `history` (8); 38 stay at the top level, with `fixtures/` unmoved. 37 files had import specifiers rewritten, 22 of them unmoved importers.

Decisions:

- A test that renders its subject through a parent (`HistoryEntry.test.tsx` through `SessionConversation`, `ProcessingMatch.test.tsx` and `SessionPage.test.tsx` through `ProcessingWorkspace`) moves with the subject it is named for and asserts on. The parent is the harness, not a second subject.
- `InterruptedSessionSurfaces.test.tsx` asserts on files at the top level and in `session`, so it stays at the top level.
- No moved file works out a path from its own location, so no line other than an import changed.

### Adversarial pass before round 1 (PR-A)

- Specifiers the typecheck cannot see: `vi.mock` paths and dynamic imports in and of the folder. The one relative mock (`ProcessingStage.test.tsx`) and its target both stay at the top level; no dynamic import names a moved file.
- Readers outside `frontend/src`: `frontend/ARCHITECTURE.md`, `docs/agent-sessions.md`, `docs/tech-debt.md` and the active `push-agent-activity-live` plan named moved files and are updated. `frontend/tests/fixtures/processing.html` and `tooling/test-budgets/allow.json` name only `fixtures/`, which did not move. Archived plans are left as they are.
- The import rule: no `../` import exists under the folder after the move; a top-level importer reaches a group with `./group/File`, and a moved file reaches the top level with `#/components/processing/File`.
- Test preservation: `vitest list --json` gives 2,897 tests before and after, equal as a multiset of file (mapped), project and name.
- Checks on the moved tree: typecheck, `lint:frontend`, `lint:tests`, `lint:unused`, format and markdown checks pass; `pnpm test:frontend` passes (300 files, 3,267 tests and 1 expected failure); `pnpm build` succeeds. The staged diff is 87 renames and 22 modified importers, and every changed source line is an import.

### Round 1 (PR-A, commit 8a7427fdf, 2026-12-15)

The reviewer verified all 87 renames and 73 rewritten imports. Three blocking findings of one class, a test placed by its name although it asserts on two groups, all fixed by keeping the test at the top level:

1. `ProcessingMatch.test.tsx` asserts on the overview's step links and the workspace's fallbacks and never mounts `ProcessingMatch`.
2. `HistoryEntry.test.tsx` also asserts on `AnswerBubble` (`session`).
3. `SessionPage.test.tsx` also asserts on `BriefCard` (`brief`).

The shared rule: read each test's assertions, not its imports, before placing it. The earlier note that a parent is only a harness was wrong for these three and is withdrawn. Non-blocking, fixed: `history-styles.ts` and `history-row-styles.ts` are used by several groups and stay at the top level.

Superseded by the test-names PR below. Follow-up as first recorded, after PR-A merges (Mitch asked on 2026-12-15 whether these could be split): move `SessionPage.test.tsx`'s brief cases into `BriefCard.test.tsx` and `HistoryEntry.test.tsx`'s answer case into a session test, so each remainder can join its group, and rename `ProcessingMatch.test.tsx` to `ProcessingWorkspace.match.test.tsx`. That rewrites test code, so it is its own small PR with a before-and-after case comparison.

Impact check of these fixes: the five files moved back and thirteen files' specifiers changed again; nothing else. Siblings, by `ls frontend/src/components/processing/*/*.test.tsx`: the eleven tests still in a group each mount their named subject directly, or a sibling in the same group (`AnsweredQuestion.test.tsx`, `SteppedAnswerForm.test.tsx`), and none mounts a parent from another group, which is what the three misplaced ones had in common.

Rechecked after the fix: typecheck, `lint:frontend`, `lint:tests`, `lint:unused` and format pass. The folder's tests (29 files, 440 tests) failed one test on the first run, made while other checks were running, and passed on two reruns; the failing test's name was not captured. `vitest list` is equal to the base again.

### Round 2 (PR-A, commit edef5bd5a, 2026-12-15)

The fix was confirmed. Five more findings of round 1's class: tests in a group whose assertions also touch a child component from another group (`AnsweredQuestion`, `SteppedAnswerForm`, `ProcessingImages`, `SessionPanel`, `QuestionFigures`). Two rounds in a row found this class, so the rule was changed instead of moving five more files.

Departure from the plan: the design said a test goes where the files it asserts on have a common folder. Read strictly, almost every component test would leave its component, because a rendered component shows its children. The design now says a frontend component test sits beside the component it mounts, which is the frontend testing guide's rule, and only a test that mounts a component from another folder to reach its subject goes to the common folder. Under that rule the five stay where they are, and round 1's three (which mount `ProcessingWorkspace` or `SessionConversation` from another folder) stay at the top level.

Check of every grouped test against the new rule, by the component each mounts: `AnsweredQuestion` mounts `AnsweredQuestions` and `ClosedQuestion` (questions); `SteppedAnswerForm` mounts `QuestionAnswer` (questions); the other nine mount the component they are named for. All eleven sit beside what they mount.

Non-blocking, left: `QuestionDetails.tsx` is in `questions` by its name; its one importer is in `history`. The name rule is kept so a search by prefix finds it.

### Round 3 (PR-A, commit 0ee30b934, 2026-12-15)

No blocking finding; all 28 component tests follow the revised rule. One wording note, fixed: task 1.1 now points at the design's placement rule.

## Test names after PR-A

PR-A merged as `5586e659f`. Under the rule round 2 settled (a component test sits beside the component it mounts), splitting the three top-level tests is not needed. Two mount the whole workspace, so they stay beside `ProcessingWorkspace` whatever they are split into; the third mounts `SessionConversation` and can move beside it whole. Naming each for what it mounts fixes them without rewriting test code:

- `ProcessingMatch.test.tsx` becomes `ProcessingWorkspace.match.test.tsx`.
- `SessionPage.test.tsx` becomes `ProcessingWorkspace.session-page.test.tsx`.
- `HistoryEntry.test.tsx` becomes `session/SessionConversation.history.test.tsx`.

`InterruptedSessionSurfaces.test.tsx` mounts components at the top level and in `session`, and stays.

Adversarial pass: looked for readers of the three old names (one historical line in another change's notes, left as a record of that change); checked the moved test's one relative import; compared `vitest list` before and after with paths mapped.

Reviewed on `eecb3b7b4` (2026-12-15): no blocking finding; one wording note on the paragraph above, fixed.

## PR-B: agents shared-vm

Base `eca4ab329` (after #903). 39 of the folder's 86 files moved: `credentials` 23 (14 source, 9 tests), `turns` 13 (9 source, 4 tests), `evidence` 3 (source only). 47 stay at the top level. (Round 1 moved one test back to the top level; round 3 moved another into `turns`.)

Task 2.1's lists:

- Guest entry points, named by `scripts/build-guest.cjs`, `clock-rule.json` and the runner image: `catalog-main.ts`, `credential-main.ts`, `guest-main.ts`, `rollback-main.ts`, `tool-worker.ts`, `source-map-probe.ts`. All stay, `credential-main.ts` included, although it carries the `credential-` prefix.
- Source paths a smoke script names: `journal.ts` (`guest-restart.sh`, which also runs a previous image, and `journal-recovery.sh`). It is in no group and stays.
- Source paths the nine VM-mounted tests reach, traced through the support files they load: `coordinator.ts` only. It is in no group and stays.
- Paths worked out from a file's own location: one, the fixture URL in `codex-login.catalog-read.test.ts`, corrected by one `../` so it resolves to the same file. The other `new URL(...)` calls in the folder parse runtime values.
- Clock list: nine `legacy` files moved, and git reports each as a rename; `node tooling/clock/legacy-shrinks.cjs` passes against `main`. No entry point moved.

Decisions:

- A test moved into a group only when every shared-vm module it imports is in that group. A test that imports from the top level or from two groups stays at the top level, whatever its name. This is stricter than BI-061's subject rule needs, and is chosen because imports can be checked mechanically. `guest-main.functional.test.ts` is named for a top-level entry point and stays.
- Tests under `tests/` keep relative imports of `src`, as the testing guide requires for mounted checkouts.

Departure from the plan: other changes' plan files under `openspec/changes/` that name moved paths are not edited. Five of those changes have open branches, and editing their task lines would conflict with their own ticks. Their paths describe the tree at the time each line was written. Live docs, the agents architecture, the deployment README and two bridge comments are updated.

Checks on `9ee1e869c`: intake typecheck, `lint:readability`, `lint:tests`, `lint:unused`, `format:check`, `lint:markdown`, `test:tooling`, `test:intake:policy` and `test:intake:unit` pass. `node scripts/build-guest.cjs` builds every entry. Six affected functional files pass locally with `pnpm db:intake test:files` (108 tests): three moved ones and three top-level ones that import moved modules. The list of test files is equal before and after with paths mapped (381). The full integration and functional tiers are left to CI.

### Adversarial pass before round 1 (PR-B)

- Specifiers the typecheck cannot see: `mock.module` paths and dynamic imports naming a shared-vm file (one, `journal.ts`, unmoved); file names held as strings in moved files (comments only).
- Readers outside TypeScript: `clock-rule.json`, `tooling/test-budgets/allow.json`, `knip.json` and `build-guest.cjs` (entry points, unmoved), `runner.Dockerfile` (copies a fixture into the folder's top level, unaffected), `check-launches.test.cjs` (`tool-worker.ts`, unmoved), `table-ownership.json` and `placement.json` (no shared-vm source path).
- An older image: only `journal.ts` and `coordinator.ts` are asked for by path, and neither moved.
- The fixture `tests/fixtures/claude-store-stall.ts` imports a moved file by relative path; its test passes after the move.

### Round 1 (PR-B, commit 8c5eff393, 2026-12-15)

One blocking finding: `shared-vm-lane-sequence.functional.test.ts` imports only `native-turn.ts` from the folder, but drives the real coordinator through the `vm-lanes` support module and asserts on its dispatch and reaping. It is back at the top level. The import-only test rule missed a subject reached through a support module.

Non-blocking, fixed: bare file names in `docs/tech-debt.md` and one relay comment now carry their new folders.

Impact check: one test moved back with its one import; three doc lines and one comment changed. Siblings, by `grep -ln "#test/support/\(vm-\|guest-turn\|fake-vm\)" credentials/*.test.ts turns/*.test.ts`: no other moved test loads a support module that drives the coordinator or a guest (the only other support import is `paths`).

### Adversarial pass before round 2 (PR-B)

Checked each of the twelve moved tests for a second subject reached outside its imports: support modules (above), spawned fixtures (`claude-token-reader.functional.test.ts` spawns a fixture that imports only `claude-token-reader.ts`), and sockets to a process outside the group (`shared-vm-api-key.functional.test.ts` imports only `credentials` modules). Nothing further found.

### Round 2 (PR-B, commit bc54e853f, 2026-12-15)

The fix was confirmed. One finding marked blocking: `codex-login.catalog-read.test.ts` passes the pages it reads to `agents/model-catalog/normalise.ts` and asserts on the result, so read strictly it has a second subject outside the folder and belongs in `src/agents/`. Not changed here, and recorded as #915: the test sat beside `codex-login.ts` on `main` with the same second subject, PR-B keeps it beside that file, and moving a test out of the folder is outside this change's scope. It is a defect in merged test layout, not one the move adds.

This is the second PR-B round with a placement finding, and the two differ: round 1's was a test the move itself misplaced (fixed, with the sibling check above); this one predates the move.

Non-blocking, fixed: four more bare file names in the agents architecture now carry their folders. One provenance comment inside a test file is left, so the test's diff stays a pure rename.

### Round 3 (PR-B, commit 8f9f469fd, 2026-12-15)

No blocking finding. Two notes, fixed: `guest-turn.claim.functional.test.ts` has one subject, `turns/guest-turn.ts`, and uses `frames.ts` and `pair.ts` only to build its peer, so it moves beside its subject; and the remaining bare names of moved files in the live docs carry their folders.

That test loads the `vm-hops` and `vm-pairing` support modules, which round 1's sibling search would have flagged. The difference is what it asserts on: only `serveGuestTurn`'s `onClaimed` callback, with the support modules building the test peer; it does not drive the coordinator.

### PR-B merged

#914 merged as `eac5b4782` on 2026-12-15. Its final commit `2b3557475` (round 3's two notes) was not re-reviewed. Evidence for tasks 2.2 and 2.4, which could only be shown once CI had run: `pnpm tier:reports` fetched nine shard reports for base `eca4ab329` and nine for head `2b3557475`, each manifest on its commit. Combined by tier and with moved paths mapped, both sides hold 2,243 cases, 2,224 passed and 19 skipped, equal as a multiset of tier, file, suite, name and outcome. Every CI check on the head passed.

## PR-C: audit before the move (2026-12-15, on `eac5b4782`)

BI-052 was archived as `fbff98f71`, and PR-B has merged, so task 3's prerequisites hold. The `inject-the-clock` session asked for PR-C to open after its #919 merges, because #919 adds a line to about 95 test files in these folders. PR-C waits for that, and the lists below are redone on that base.

Paths an older image is asked for, which stay:

- By a smoke script: `media/decoder-runner.ts` and `media/decoder-admission.ts` (`decoder-dispatch.sh`).
- By the VM-mounted tests' support modules: `agents/raw-output-storage.service.ts` and `agents/raw-output-events.ts` (`vm-smoke-world.ts`, `processing.ts`), `media/blob-store.service.ts` (`processing.ts`) and `processing/session-input.ts` (`sessions.ts`).

Effect on the groups the design lists:

- `agents/raw-output`, `media/blobs` and `media/decoder` each lose a central file to that rule, so they are left for later, as the design says. They can move once the smoke tests stop loading those paths from an older image.
- Planned for PR-C: in `agents`, `credentials` (5 source files), `failures` (3) and `providers` (4); in `media`, `image-selections` (4), `removal` (4) and `figure-renders` (3); in `processing`, `questions` (8), `attempts` (5), `brief` (4), `jobs` (5) and `sessions` (6, with `session-input.ts` left at the top level).

Other readers found: `clock-rule.json` lists five of the `agents` files to move; `table-ownership.json` names eleven repositories to move, in `joined` and `fragments` entries; `scripts/native-session-probe/codex.cjs` names `agents/codex.ts`. One file to move, `media/local-launcher.ts`, works out a path from its own location, and it is in the `decoder` group that stays.
