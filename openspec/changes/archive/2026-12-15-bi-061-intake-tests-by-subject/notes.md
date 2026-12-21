# Implementation notes

## Open items

Final, at archive. This change fixes no known issue and leaves none: no finding about merged behaviour is open. Related: #634, #635 and #643.

- **Delivered.** The plan in #831, the rules and table in #848, the move in #864, the splits in #865 and the CI checks named by kind in #863. 285 intake test files sit beside the code and 92 are under `tests/`, each listed in the register. Before, it was 168 and 204.
- **The ruleset.** Mitch approved the change on 2026-12-15. "Require CI checks to pass" now requires `Test / Packages and tooling`, `Intake Tests / Unit`, `Intake Tests / Policy`, `Intake Tests / Integration` and `Intake Tests / Functional` in place of the three old names. Nothing else in it changed. A pull request opened before #863 merged reports the old names and merges only after it takes `main`.
- **Not shown by any run** (limits, not defects): GitHub's conclusions for the rollups on a really cancelled run, and a rerun of only the failed shards. If a partial rerun did not find the earlier attempts' reports, the rollup would fail and a full rerun would clear it.
- **The register can go stale in meaning.** Nothing detects a listed reason that no longer holds; review does, as the design says.
- **Seen during delivery, already tracked:** the intermittent provider-status case (#659) failed once in #863's CI and once in a base baseline run, and the tooling job hung once on #673.

## PR-C: the splits

### Scope and bar

- Scope: the four files the table marked are split by subject into nine part files, their shared helpers move to `tests/support/`, their register entries go, and the table, the two one-off scripts and the table's tests are deleted. Non-goals: any change to a case's body or name, and any other placement.
- Bar for a blocking finding: a case lost, renamed or run with a different outcome, a part of the wrong kind or in a place the checks refuse, or something that still reads a deleted file. Wording and speed do not block.

### What changed

| Before                                          | Parts                                                                                                                                                      | Cases   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `tests/api/api.integration.test.ts`             | `src/api/server.integration.test.ts`, `src/config.research.test.ts` (unit)                                                                                 | 7, 3    |
| `tests/events/event-log.test.ts`                | `src/events/event-log.test.ts`, `src/redaction/log-redaction.test.ts`                                                                                      | 25, 4   |
| `tests/media/drizzle-locks.integration.test.ts` | `src/capture/repository.locks.integration.test.ts`, `src/media/worker.claim-locks.integration.test.ts`                                                     | 3, 1    |
| `tests/redaction/credential-sources.test.ts`    | `src/dev/agent-writer.credential-redaction.test.ts`, `src/dev/state.credential-redaction.test.ts`, `src/review/runner-config.credential-redaction.test.ts` | 1, 1, 1 |

- Each part's outer suite is named for its subject module. Case names and bodies are unchanged, apart from calls to the two helpers that moved.
- Helpers two parts needed: the lock helpers (`backendPid`, `observeBlocked`, `release`) are `tests/support/pg-locks.ts`, and the one-line error record is `loggedErrorLine` in `tests/support/logs.ts`.
- The three config cases ran in the integration tier only because they shared a file with server cases. They assemble nothing and are now a unit file.
- All four files' parts left `tests/`, so the register lost four entries and has 92.
- Deleted: `intake-subjects.json`, `intake-subjects.cjs`, `intake-move.cjs` and `intake-subject-table.test.mjs`. The switch `intake-rules.cjs` and the rule tests in `intake-subject-placement.test.mjs` stay, since the checks read them. Nothing outside this change's plan names a deleted file.
- The intake guide named the lock test by path; it names the two parts now.

### Checks

- Each part holds exactly the cases the split map gives it, by name: 46 cases, nine files, each with its kind's suffix.
- `pnpm typecheck`, `pnpm lint`, `pnpm lint:tests`, `pnpm lint:unused`, `pnpm lint:readability`, `pnpm format:check`, `pnpm lint:markdown`, `pnpm test:openspec`, `pnpm test:tooling` (794) and `pnpm test:intake:unit` (1,182) pass. The placement check passes.
- The three integration parts pass through `pnpm db:intake test:files` (11 cases).
- The case comparison (task 4.3): `tier-baseline.yml` ran twice at the base `591ed052b` and once at `87385ceb5`, after the deletion, each with eight shard reports naming its commit. A base case in a split file is keyed by the part the split map gives it and by its name without the outer suite. Both sides have 3,393 cases, with none missing and none extra, and 46 of them are in the nine part files. One name differs between the two base runs and is left out: the provider-status case of #659, which failed in one base run. The commits after `87385ceb5` change plan files only; CI runs the tiers at the final head.

### Adversarial pass before round 1

Made by the author on the commit under review.

- **A case lost or renamed.** Compared each part's case names with the split map by script, as above. The baseline comparison is the full check.
- **Cases that shared state through their old file.** The credential cases register secrets in the process-wide redactor. Each registers its own values and asserts only on them, and each part now runs in its own process, so none depended on another. The lock cases each build their own fixture. The config cases use no server state.
- **A part of the wrong kind.** The config part is the only kind change. It imports `config.ts` alone, and the unit guard and the placement check pass on it.
- **A reader of a split or deleted file.** Searched for the four old paths and their bare names, and for the three deleted tooling files, outside archives and this change: one guide line, fixed.
- **Suites with the same name in several files.** `agent-writer`, `config` and `repository` now name suites in more than one file. Nothing keys on the suite name alone: the reports and the comparison key on the file.

### Round 1 (GPT-6.2 Sol, on `87385ceb5`)

No blocking finding. The reviewer compared every case with its original: 43 match byte for byte, and the three credential cases differ only in the helper's new name and line breaks. One minor finding, fixed: the design's verification table still pointed at the table's consistency test, which this PR deletes. The row now says it covered PR-A and PR-B and where the test last existed.

## PR-B: the move

### Scope and bar

- Scope: every row of the table applied, the readers of test paths rewritten, the register written, both checks switched on, the guides rewritten, and one command to run named integration and functional files locally. Non-goals: any change to a case, the splits (PR-C), the CI job names (PR-A2).
- Bar for a blocking finding: a case that no longer runs or runs with a different outcome, a file where the checks then refuse it, a reader left on an old path that a script, a workflow or a check follows, or a rule that fails or passes the wrong real file now that it is on. Wording, a row whose subject could be read another way, and speed do not block.

### Departures from the plan

- **372 rows.** `main` gained six test files from the Match sweep work after the table was reviewed. Five were already beside their subject. `tests/processing/match-drift.integration.test.ts` moves to `src/processing/match/` under rule 2: its cases call `requestDriftedSearches` with a drift memory, most through the running sweep, and its subjects are all in that directory.
- **`log-writing` keeps its name.** PR-A's last review round found that it now covers `interface-lines.ts` and `entrypoint.ts` as well as `log.ts`. Its row is rule 2 with the three subjects, so it moves to `src/events/` unrenamed.
- **A new action, `pnpm db:intake test:files <file>...`.** Task 3.4 asks for the command that runs one integration file against the test server. There was none: `pnpm db:intake test` takes no file, and earlier changes used local scripts. The action starts the test server and runs the named integration and functional files with the tiers' runner flags. It sweeps stale test databases first, as the tiers do, and runs one file at a time when any named file is serial. It refuses anything else, and a path that is not a file of the package, before it touches Docker. It is listed with the other runners in `intake-runners.test.mjs`, with the 60 s deadline.
- **The table test after the move.** It now checks every row whose file is still where the table put it, and that no moved file's old path has come back. A test added or removed later has no row, and the placement check covers it. The table and this test go in PR-C.
- **This PR was built before PR-A2 merged.** PR-A2 was waiting on a ruleset change, and nothing here depends on it. Whichever merges second takes a merge of `main`.

### What the move did

- 153 files change path: 116 from `tests/` into `src/`, 8 from `src/` out to `tests/`, 29 within a root. After it, 276 test files are beside the code and 96 are under `tests/`, each listed in `tests/placement.json` (61 `cross-area`, 26 `outside-src`, 9 `vm-mounted`).
- Eight files become integration tests, as planned. None reads the run profile, so `deep.yml` gains no entry (task 3.5). Its one edit is the new path of the continuation test it already ran.
- The script listed no non-literal path to fix. The hand edits were the four the rehearsal found: the glob in `test_ci_paths.py`, the test that pins the switch, and two comments naming a renamed test.
- Readers rewritten by the script: `run-media-pg.cjs`, `deep.yml`, `test_ci_paths.py`, `allow.json`, `test-scripts.test.mjs`, two guides, an architecture note and 20 files of other active changes.
- Old paths (task 3.7): each of the 152 old paths that no row takes was searched for outside archives, the table and this change. None remains. The one path a row leaves and another takes, `src/agents/shared-vm-raw-output.functional.test.ts`, has one reader, `bi-029-capture-agent-raw-output/notes.md`, and it names the file its text describes.

### Checks on the moved tree

- `checkTable` on all 372 rows: no problem. `check.cjs` with the rules on: ok.
- `pnpm typecheck`, `pnpm lint`, `pnpm lint:tests`, `pnpm lint:unused`, `pnpm lint:readability`, `pnpm test:openspec`, `pnpm test:deployment` and `pnpm test` (1,244 intake unit cases; 1,955 Python) pass.
- The eight files that became integration tests pass through `pnpm db:intake test:files`: 50 cases.
- The case comparison (task 3.6): `tier-baseline.yml` ran twice at the base `37eb8fc92` and once at the move commit `3232584f6`, each with eight shard reports naming its commit. The two base runs agree on all 3,390 cases. With base files mapped through the table, every one of them is at the head with the same outcome, in 372 files on both sides. The head has three more cases, the new ones for `test:files`. The two commits after `3232584f6` change that one test file and no moved file; CI runs the tiers at the final head.

### Adversarial pass before round 1

Made by the author on the commit under review.

- **A moved test that finds a file from its own location.** Typecheck cannot see these, and most are in the tiers CI runs. Every `new URL(..., import.meta.url)` and every join on `import.meta.dirname` in a moved file was resolved from the new place: 42 paths, all present but one. That one is the optional artefact directory of the decoder resource test, at the repository root, which is the same distance from the old and the new place. Three other uses only resolve a package. Nothing to fix.
- **A file its runner no longer selects.** The scripts select by suffix under both roots, and each of the eight kind changes was run by name. The baseline comparison is the full check.
- **A reader left on an old path.** The search above, by set difference, with the chained path read by hand.
- **The rules, now on, against the real tree.** `check.cjs` passes, and so do `lint` and `lint:tests`, which carry the ban on a unit file assembling the app.
- **The new action.** Tried: no file, a unit file, a missing file, a path that leaves the package, a flag in place of a file. All refused before Docker. Found and fixed: two serial files named together ran two at a time, so any serial file now makes the run one at a time; and the run skipped the stale-database sweep that both tiers do first, so a stopped local run would leave databases that no local command removes. It now runs the same global setup.
- **Formatting.** The rewritten import paths changed line lengths in seven moved files, which `format:check` caught. They were formatted; no case changed.

### Round 1 (GPT-6.2 Sol, on `3232584f6`)

- **Blocking: `test:files` refused a path written with a leading `./`.** The check compared the argument with its normalised form. Fixed: each argument is normalised to its path in the package first, then must be an integration or functional file that exists there, and the normalised path goes to the runner. Tests cover `./` and a path with `..` that stays inside, and refuse a real file outside the package by both an absolute and a relative path, and a directory.
- **Minor: two task files of other changes named renamed tests by bare file name.** The move script rewrites paths, not bare names. Fixed as a class: every renamed file's old name was searched for as a bare name in active files. Nine mentions in six files, each with one new name, were rewritten; none is left.
- **Minor: the root guide still said every `pg` file reaches database support.** Fixed: an intake integration file reaches database support or assembles the app.

Impact check before round 2:

- Readers of `testFiles`: `main` only. It now passes normalised paths to `runTestFiles`, whose serial test reads the same names.
- Siblings: the tier actions take no file argument. `e2e` forwards its arguments to Playwright unchanged, which is its contract.
- Newly accepted: `../intake-server/src/x` from the package now resolves to the file in the package and runs, which is correct. Newly refused: a directory whose name matches the pattern.
- Search for the bare-name class: old file names from the table, as whole names not inside a longer path, outside archives, the table and this change. Matches: `bi-031-explicit-agent-turn-state` design, proposal and tasks, `bi-032-name-agent-failure-causes` design and notes, `bi-036-prepared-vm-guests` draft design. All rewritten.

### Round 2 (GPT-6.2 Sol, on `879dce893`)

No blocking finding. Three minor ones, all fixed:

- The refusal case for a directory failed on its name before the regular-file check. It now uses a directory in the package whose name matches. Removing the check makes the case fail.
- The root guide's command table called the integration command PostgreSQL tests. It now says PostgreSQL or the assembled app.
- These notes said `deep.yml` was unchanged. It gains no entry; its one edit is a path.

## PR-A2: intake checks named by kind

Mitch asked for this on 2026-12-14, while PR-A was in CI: one group, `Intake Tests`, with a check per kind, and the bigger ones sharded. It is task 6.

### Scope and bar

- Scope: the names and grouping of the intake server's CI jobs, the functional shard count, time limits on three jobs, and every reader of the old names. Non-goals: what any job runs, path selection, the Deep and tier-baseline workflows' own names, artifact names.
- Bar for a blocking finding: a selected job that no longer runs, a required check that cannot report or cannot fail, a baseline that no longer measures every shard, or a reader left on an old name that fails a check. Wording and speed findings do not block.

### Decisions

- **Its own PR, before the move.** A rename of required checks merges alone, so the ruleset changes with one merge and the move's CI already runs under the new names.
- **The summary job is removed.** It existed to keep one required name over three jobs. Each of the three is now required by name.
- **Functional goes from two parallel shards to four.** On PR-A's last run the two took 921 s and 922 s of a 1,200 s limit, 863 s of it in tests. Integration's shards took 281 s to 527 s and stay at four. Unit took 150 s and is not sharded.
- **Time limits on Unit, Policy and Packages and tooling.** PR-A's first CI run sat for 25 minutes in the tooling step on known issue #673, in a job with no limit. The limit does not fix #673; it bounds it.
- **Artifact names are unchanged** (`intake-shard-pg-*`, `intake-shard-process-*`, `test-speed-intake-*`). Nothing shows them in the checks list.

### Impact check and adversarial pass before round 1

- Readers, by search for the old job ids, check names and the workflow file name outside archives: `ci.yml`, `tier-baseline.yml`, `tier_baseline.py`, `test_ci_paths.py`, `test_shard_rollups.py`, `test_tier_baseline.py`, `test_changes_code.py`, `tooling/tests/test-placement.test.mjs`, `tooling/tests/test-budgets.test.mjs` (a report title), `README.md`, `TESTING.md`, `intake-server/TESTING.md`, `contracts/TESTING.md`, `docs/tech-debt.md`, `AGENTS.md`. Each is updated. `test_shard_report.py` uses the old rollup titles as arbitrary strings and is left. The other match, in `bi-031-explicit-agent-turn-state/notes.md`, is a record of a past run and is left. `ci_paths.py` names no workflow file.
- Siblings: `deep.yml` has jobs named Intake unit and Intake policy in its own group; left, as the scope says.
- Tried: a run where intake is not selected (the caller is still called, every job skips, and a skipped required check passes); a draft (the same); a tier baseline (unit and policy skip on `baseline`, and the verify step expects the nine shard reports the matrix now has, which a test ties together); a shard name colliding with a rollup name (`Integration (1/4)` is not `Integration`, and a required name matches exactly); artifact names with five functional rows (the job index keeps them distinct).
- Found: nothing to fix. One thing to do at merge and not before: the ruleset. Until it changes, this PR cannot merge; once it changes, pull requests opened earlier need `main`.

### Round 1 (2026-12-14, GPT-6.2 Sol, reviewed `bc51e1feb`)

- **Blocking, fixed: a rollup could pass with a shard missing.** When a runner never picks up one matrix leg, GitHub can still give the shard jobs a combined result of success, and the report script accepted any non-empty set of clean reports. The rollups on `main` have the same gap; it matters more now that they are the only required check for their kind, so it is fixed here. Each rollup passes its matrix's row count as `EXPECTED_SHARDS`, the script fails on any other number of reports, and a test ties the count to the matrix.

- **Minor, fixed: the move plan said eight baseline manifests.** There are ten with `fast` set. Task 3.6 and the design now say every manifest the Baseline reports job lists.

- **Minor, fixed: Unit and Policy inherited the caller's `actions: write`.** They now ask for `contents: read` only.

- **Found on the draft's first CI run, fixed: a skipped shard group showed as `Intake Tests / matrix.tier.name`.** GitHub shows a skipped matrix job's name unexpanded. The job names now spell the kind out and take only the shard label from the matrix, so a skipped group reads as Integration or Functional. That run also showed the five required names report as written.

### Impact check before round 2 (on the round 1 fixes)

- Readers of `shard_report.py`: the two rollup jobs, both updated, and its tests. `publish` keeps its three-argument form for the existing tests; `main` refuses a missing or invalid count, so a rollup cannot run without one.
- Readers of a shard's recorded name (`shard.json`): `shard_report.py` and `tier_baseline.py`, both for display only. The name is built from the group and the label and reads as before.
- Siblings: `tier_baseline.py` already counts its shards exactly. No other script reads a group of shard reports.
- Tried: three of four reports with a combined result of success (fails, and says 3 of 4); four of four (passes); five where four are expected (fails); a count of nothing, zero or a word (exit 2). Whether a job-level `permissions` block is allowed in a called workflow when it does not exceed the caller's: it is, and `contents: read` is within the caller's grant. Uploading an artifact needs no `actions` permission.
- Not shown locally: a rerun of only the failed shards. A run keeps the artifacts of its earlier attempts, so the count should still hold. If it does not, the rollup fails where it should have passed, and rerunning every job clears it. CI on the PR shows the ordinary case.

### Round 2 (2026-12-14, GPT-6.2 Sol, reviewed `9f0b783f8`)

- **Blocking, fixed by rule: a cancelled run could skip a selected rollup.** The rollups excluded a cancelled run and a skipped shard result, and a skipped required check passes. This is the class round 1 found: selected shard work must be accounted for before the required check can pass. Two rounds, one class, so the rule is now stated and tested instead of patching the case. **Rule: a rollup skips only on the condition that skips its shards; otherwise it always runs, and its report step always runs and decides the result.** The job condition is now `always()` with the two selection inputs and nothing about the shards' result; the checkout, download and report steps each run `always()`; the script already fails on any shard result but success and on a wrong report count.
- **Minor, fixed: the workflow test read the whole file,** so one rollup's report step could be removed while the other's text satisfied the assertion. The test now reads each rollup job on its own and compares its report step whole.

### Impact check before round 3 (on the round 2 fixes)

- Readers of the rollups' condition: `test_shard_rollups.py` and the draft count in `test_changes_code.py`, both updated; the guides that said a rollup is skipped with its shards, updated.
- What now runs that did not: on a cancelled run, and on a run a newer push replaced, each selected rollup runs for a few seconds and fails. A replaced run's checks belong to an old commit, so nothing reads them.
- A tier baseline passes `intake` and no draft, so its rollups run as before.
- Tried: the two selection inputs each false (skipped, as the shards are); shards cancelled, skipped or failed (the script exits 1 on any result but success); a checkout that fails (the report step still runs, finds no script and fails); the download failing (it may, by design; the count then fails).
- Unit, Policy and Packages and tooling have no dependency, so a cancelled run leaves them cancelled, not skipped, and a cancelled required check does not pass.
- Not shown locally: GitHub's conclusions on a real cancelled run. The rule does not depend on which of cancelled or failed GitHub reports, only on it not being skipped.

### Round 3 (2026-12-14, GPT-6.2 Sol, reviewed `22605545f`)

No blocking finding: no path found, in a normal push, a rerun or a manual cancel, where a selected Integration or Functional check ends skipped or successful without every shard having passed. Two minor, both fixed, and not reviewed again:

- The routing test supplied the `baseline` value itself. It now reads the default the workflow declares, and a test pins that `ci.yml` leaves the input out.
- `bi-052-intake-services-and-repositories` told its reviewers to verify seven baseline manifests. Its design and tasks now say every manifest the Baseline reports job lists.

Left for CI on the ready PR, as the round notes: the selected jobs running under the new names, and the four functional shards' times. GitHub's conclusions on a real cancelled run and on a rerun of only failed shards are not shown by any run here; the rule needs only that a selected rollup is never skipped.

## PR-A: rules, table and move tooling

### Departures from the plan

- **App assembly is a capability, not a support list.** The plan had the check keep a list of support modules that build the server. `scanModule` now marks a module `app` when it imports the server or a route module's `register` name, and the existing walk through support modules carries it to each test. No list can go stale. A unit test that reaches the server through a `src` module other than the server is not seen. That limit is in the plan's wording too ("directly or through support").
- **One switch.** `tooling/test-placement/intake-rules.cjs` holds `subjectPlacement`, read by the check's package entry and by the ESLint rule, so both turn on together. The move script sets it and writes the register, which covers task 3.3.
- **366 files, not 363.** `main` gained three test files after the plan was written, two of them while this PR was in review. The table has a row for each.
- **A file goes with the area nearly all its cases assert.** The first reading marked 78 files cross-area. Many had one case, or one assertion, about a second area. I placed those with their main area and said so in each row's `why`: 15 files, and two more in round 1. A file stays cross-area when a real share of its cases assert each area: 61 files.
- **One file may take the path another leaves.** `tests/agents/shared-vm-raw-output.functional.test.ts` moves to the path `src/agents/shared-vm-raw-output.functional.test.ts` leaves. The rehearsal found this. The move script now renames in two steps, and the table check allows it; both have a test.
- **An unreadable register is a finding.** A register that is not a JSON list of entries reports `invalid-placement-entry` on the register file instead of stopping the check.
- **Four splits the first reading proposed are not marked.** `tests/events/event-log.policy.test.ts` and `tests/inventory/transport-fourth.test.ts` share a helper that would have to move first. `src/capture/catalogue.test.ts` and `src/execution/attachments/part-attachment-wire.test.ts` have one or two stray cases each and stay with their main subject (round 1).

### How the table was reviewed

`intake-subjects.cjs propose` gave each file's use counts and a first guess. Eight readers each took about 46 files, read the cases against the design's rules and wrote one decision per file with the reason. I then read every rule 3 row, every split, every name collision and every row a reader marked doubtful, and changed 30 rows. The table check then passed on every row. 87 rows give `drives` because the file reaches its subject over HTTP, through a worker or through support; the check cannot confirm those, and review of PR-B's diff is the second look.

### Table summary

- Beside the code: 163 files now, 270 after the move. Under `tests/`: 203 now, 96 after.
- 152 rows change path: 115 leave `tests/` for `src/`, 8 leave `src/` for `tests/`, and 29 move or are renamed inside `src/` or `tests/`.
- Rule 1: 160 rows. Rule 2: 110. Rule 3: 96, of which 61 are cross-area, 26 test a script, fixture or support module, and 9 are mounted by the VM smoke scripts.
- Eight unit files become integration, the eight the plan named. None reads the run profile (searched each for the profile's names), so none joins Deep.
- Four files are marked to split, into nine parts.

### Rehearsal (task 2.7)

On a copy of the tree with its own git repository, the move script renamed 153 files (152 after round 1's table changes, rehearsed again) and listed nothing to fix by hand. The table check and the placement check passed with the rules on. On the moved copy `pnpm typecheck`, `pnpm lint`, `pnpm test:openspec`, `pnpm test:deployment` and `pnpm test` passed (1,219 Node tests and 1,955 Python tests).

Two checks failed, each for a reason PR-B handles by hand:

- `pnpm test:tooling`: 806 of 807 passed. The one failure is this PR's own test that the rules are off for the real package. PR-B turns them on and changes that test to expect it.
- The `.github/scripts` tests: 102 of 103 passed. `test_a_policy_script_missing_an_audit_is_caught` writes the glob `tests/live/*.policy.test.ts` by hand. `event-kinds.policy.test.ts` moves to `src/live/`, and the move script rewrites file paths, not globs. PR-B changes that glob to `src/live/*.policy.test.ts`.

Both are listed under task 3.2.

### Adversarial pass before round 1

- **Route module pattern.** Listed every `*routes.ts` under `src`: 13 files, all matched. A re-export of a `register` name under another name still counts, because the original name is read. `export *` from a route module counts as unread names.
- **Import forms.** Tried namespace, default-with-named, destructured and undestructured `import()`, `require`, a relative specifier and a support module. A namespace or undestructured form counts; a pure helper by name passes.
- **Register.** Tried one area, a repeated area, a file named as an area, an area that is not a directory, a subject under `src`, a subject outside the repository, an empty `why`, two entries for one file and a register that is not a list. Found the last stopped the check; fixed.
- **`pg-without-db`.** With the rules off the old condition holds, so the real tree is unchanged. Ran the check with the rules on: the eight files, and nothing through shared support.
- **Table check.** Tried a half-moved tree, a copy that leaves its source, a half-split row, a pinned file renamed or split, a mounted file moved or given another reason, a suffix that disagrees with the kind, and a kind change on a file that assembles nothing. Each is refused.
- **Move script.** Tried a duplicate source and destination, a path leaving the package, a taken destination, a chained move, another package's path with the same tail, and a bare file name in a guide. It checks every row before it renames anything.
- **Mutations.** Changed 17 conditions across the check, the lint rule, the table check and the move script, one at a time. Sixteen failed a test. The one that passed (a copy that leaves its source) got a test, and now fails too.

### Round 1 (2026-12-14, GPT-6.2 Sol, reviewed `426629ab9`)

One blocking finding and four minor. The reviewer opened 33 test files across the three rules, including all eight moves out of `src/`, the eight kind changes and the split rows, and traced the readers through the rewrite.

1. **Blocking: four split rows placed the whole file by its main part only.** The design places a file awaiting its split by all its subjects. Fixed: `tests/api/api.test.ts` and `tests/events/event-log.test.ts` are rule 3, cross-area, until PR-C splits them. `src/capture/catalogue.test.ts` and `src/execution/attachments/part-attachment-wire.test.ts` are no longer split; each has one or two stray cases and stays with its main subject. The table check has a new finding, `split-outside-row`, for a part whose subject is in an area the whole row does not name. The "part keeps the file's path" allowance had no use left and is removed.
2. **Minor: the table check accepted a rule 3 destination in a directory named for a kind or tier**, which the placement check refuses. No row had one. Fixed: the table check refuses it, using the package's own lists.
3. **Minor: ESLint misses a relative import of the server and a dynamic import of a `register` name.** Not fixed: a pattern for `./server.ts` would also match the session tool server, and `no-restricted-imports` does not read `import()`. The check catches both forms, and `pnpm lint:tests` runs the check first. Recorded in the PR body as a limit of the editor hint.
4. **Minor: `pg-without-db` passed an app-only integration file with the switch off.** Fixed: the exemption is behind the switch, and the switch-off control expects the finding.
5. **Minor, PR-B: one path is both left and taken**, so a search for every old path would report it. Fixed in task 3.7's wording: search for the paths no row takes, and check the readers of the reused path by hand.

### Impact check before round 2 (on the round 1 fixes)

- **Readers of the four changed rows:** the move script, the register and PR-C's split map. Rehearsed the move again on a fresh copy: 152 renames, nothing to fix by hand, table check and placement check pass with the rules on, and `pnpm typecheck`, `pnpm lint` and `pnpm test:openspec` pass.
- **Siblings of the split rule:** searched the table for every row with `split` (four). Each part's subject area is named by its row. The 17 rows placed by their main area have no split, so the new finding does not apply to them.
- **Siblings of the reserved-directory rule:** the placement check's `legacy-location` is the only other place the kind and tier names are refused; the table check now reads the same lists from the package entry.
- **The switch:** searched `check.cjs` for every use of the `app` capability (two: `unit-assembles-app` and the `pg-without-db` exemption). Both are now behind `subjectPlacement`.
- **Removed allowance:** searched for `keeps` and `newParts`; no use remains in code, tests or the table.

### Adversarial pass before round 2

- **`split-outside-row`.** Tried a part in the root area (`src/config.ts`, area `.`) under a row that registers `.`: passes. Tried a row with an `outside-src` reason and a part under `src`: refused unless the row names the subject. Tried a part in the row's own area: passes.
- **Reserved directory.** Tried `tests/pg/x`, `tests/unit/x` and a nested `tests/a/b/x`: all refused. An ordinary area name passes.
- **The switch.** With it off, an app-only integration file is `pg-without-db` again, as on `main`. With it on, it passes, and one that also reaches process support is still refused.
- **Rehearsal again**, because four rows changed: the move, both checks, `pnpm typecheck`, `pnpm lint`, `pnpm test:openspec`, `pnpm test` and `pnpm test:deployment` pass on the moved copy.

### Round 2 (2026-12-14, GPT-6.2 Sol, reviewed `3657e197f`)

No blocking finding, two minor, both fixed. The reviewer sampled 46 files across the rules and traced imports, fixtures and the named readers through the rewrite.

1. **Minor: a rule 2 row with one subject skipped rule 1's name.** Eleven rows had one subject under rule 2, ten of them left by placing a file with its main area. Fixed: ten are rule 1 and named for their subject, and `agent-hints` lists the seven agents modules its cases call. The table check now refuses rule 2 with fewer than two subjects.
2. **Minor: the table check accepted a destination in `tests/support/`.** No row had one. Fixed: `support`, `fixtures` and `qualification` are refused with the kind and tier names. This is the second finding of one class (a destination the placement check refuses but the table check accepts), so I compared the two checks' path rules instead of adding one more case: the placement check refuses a `tests/` path that is nested, named for a kind or tier, or under a support directory. The table check now refuses all three, and the rehearsal runs the placement check itself on the moved tree, which is the gate for anything else.

### Impact check before round 3 (on the round 2 fixes)

- **Readers of the five renamed destinations:** the move script and the register. None of the five is pinned, so no reader names them. Rehearsed again on a fresh copy: the move, the table check, the placement check, `pnpm typecheck` and `pnpm lint` pass.
- **Siblings:** searched the table for rule 2 rows with fewer than two subjects (none left) and for split parts under rule 2 (one, with four subjects).
- **Adversarial pass:** tried rule 2 with one subject, with one subject listed twice, and with two subjects in one directory; the first two are refused. Tried rule 3 destinations in `tests/support/`, `tests/fixtures/` and `tests/qualification/`; all refused.

### Round 3 (2026-12-14, GPT-6.2 Sol, reviewed `86b531dcc`)

No blocking finding. Both round 2 fixes hold. The reviewer opened 42 files and replayed the rewrite in memory. Two minor findings, both of the test-path reader class:

1. **A fixture path in `test-budgets.test.mjs` matched a moving row**, so the move would have rewritten it and the assertion would no longer cover a path under `tests/`. Fixed here: the fixture uses a made-up path no row can match.
2. **Two code comments name a renamed test by bare file name.** The move rewrites bare names only in the guides. Added to task 3.2 as hand edits for PR-B.

These landed after round 3 and were not reviewed again: one fixture string in a test, and one sentence in `tasks.md`. `pnpm test:tooling`'s budget test file, `pnpm format:check` and `pnpm lint` were run on them.

### CI on the ready PR (2026-12-14)

- **The table test failed on the merge with `main`.** `main` had gained two intake test files, so the table lacked two rows. Fixed: merged `main` and added the rows (both are rule 1 and already beside their subject). The test on the real tree would have failed every later PR that added an intake test before the move lands, so it now leaves out a file with no row and a row whose file is gone; task 3.1 brings the table up to date in the move PR. Every other rule still applies to the real table. Checked with a probe file that the test passes with an unlisted file present.
- **The tooling step hung once before that**, for 25 minutes until cancelled: a `relay-turns` case failed and left a child running. That is known issue #673, in a file this PR does not touch; noted there.
- Rehearsed the move again on the merged tree: the move, both checks, `pnpm typecheck` and `pnpm lint` pass.

## Plan review

### Scope and bar

- **Scope:** the plan in `proposal.md`, `design.md` and `tasks.md` for placing intake tests by subject, listing what stays under `tests/`, and making app-assembling tests integration tests.
- **Non-goals:** other packages, the meaning of the other kinds, assertions and speed.
- **Blocking bar:** a step that cannot be carried out as written, a case that would be lost or run twice, a reader left on an old path that the plan's gates would miss, or a claim about the current tree that is false and changes a decision. This is test tooling, so wording and speed findings do not block.

### Adversarial pass before round 1 (2026-12-14, on the first draft)

What the plan does, and what I tried against each part:

- **Subject rules.** Tried the shapes the 202 files take: one module called with built inputs; route tests through the server; a functional test of one area through the running app; a journey; a test with no `src` import. Each has a row in the design's shapes table. Found that a test of a support module or a recording had no rule, and added the outside-`src` reason.
- **The register.** Tried to pass a single-area test as `cross-area` by naming a second area that does not exist, and to pass a `src` subject as `outside-src`. Both are `invalid-placement-entry`. A true-looking but wrong reason still passes; the design says so.
- **VM smoke files.** Tried moving one through the table. The consistency test and the move script both refuse it, and `unmounted-vm-entry` stops the reason being used for other files.
- **App assembly.** Counted the files by run-time import instead of by a text search for `createServer(`, because the text search also matched Node's own HTTP server in fakes. Eight files, not the seventeen first estimated. Tried a helper that builds the server on the test's behalf; that is why the rule follows a named support list.
- **Kind change and the case comparison.** A file that leaves `test:unit` for `test:pg` would fail a per-script comparison, so the comparison is over all scripts together with files mapped through the table. The existing `wrong-tier-script` finding covers the script each file runs in.
- **Integration without a database.** Checked that `test:pg`'s global setup needs the admin URL, so these files cannot run without the test server. Recorded as a cost, not hidden.
- **Readers.** Searched non-archived files for `tests/<area>/<name>.test.ts`. Matches: `run-media-pg.cjs`, `deep.yml`, `test_ci_paths.py`, `allow.json`, `smoke.sh`, `live-tools.sh`, five tooling tests (fixture paths only), the intake testing guide, the native-session qualification README and fourteen active changes. `host-decoder-contention.ts` finds files by stem. Each is in the design's reader table.
- **Open work.** #813 is BI-052's first PR and moves no code. #576, #822 and #828 touch files under `tests/`.

### Round 1 (2026-12-14, GPT-6.2 Sol, reviewed `8b076df9`)

Five blocking findings and two minor, all accepted. Round 1 confirmed the file counts, the eight app-assembling files, the readers and the global setup.

1. **`pg-without-db` would fail an integration file with no database.** Fixed: the finding passes a file that reaches database support or assembles the app, and still fails one that does neither (task 1.6).
2. **A ninth file imports a route module**, `src/media/media-renditions.test.ts`, for a pure helper. Fixed: assembling the app means importing the server or a `register` function from a route module. The helper import stays unit and is a control case.
3. **The move script refused rows that stay put.** Fixed: the destination and old-path checks apply only to rows whose path changes.
4. **A sixth Deep entry fails `intake-runners.test.mjs`.** Fixed: task 3.5 updates that test.
5. **A split could leave `run-media-pg.cjs` and its test copy on a retired path.** Fixed: files a reader names are pinned, a split row names the part each reader takes, and the split PR rewrites the readers and repeats the old-path search.
6. **Minor:** the comparison dispatches with `fast` set, checks eight manifests and compares `case` rows.
7. **Minor:** the two contention stems are pinned.

Findings 4, 5 and 7 are one class: a reader of test paths that the first reader search missed or described too thinly. Pinning is the rule that covers it. The consistency test finds the named paths itself, so a reader edit cannot be forgotten for a file the table moves or splits.

### Impact check before round 2 (on the round 1 fixes)

- **Readers of the app test:** the check's `unit-assembles-app`, the check's `pg-without-db`, ESLint and the table's kind column. All four use the server import or a `register` name. ESLint cannot follow support modules. The check does, and the design calls ESLint editor feedback.
- **Search for other tooling tests with fixed lists:** searched `tooling/tests` for `deepEqual` over workflow entries and file lists. `intake-runners.test.mjs` (Deep entries, the runner list) and `test-scripts.test.mjs` (`formerPg`) are the two. Both are now in the reader table.
- **Search for dynamic route-module imports in tests:** `src/media/media-renditions.test.ts` imports a pure helper. `tests/media/media-renditions.functional.test.ts` imports `register` names, and is functional already.
- **Rows that stay put and the register:** a kept row still gets its register entry, so `unlisted-tests-file` holds for files that never move.

### Round 2 (2026-12-14, GPT-6.2 Sol, reviewed `d3e30dc6`)

Two blocking findings and one minor, all accepted. Round 2 confirmed round 1's other fixes.

1. **`request-recorder-sequence` reports no tuples, so the Deep evidence could not be produced.** It reads its own seed count, not the run profile. Fixed: it does not join Deep. No file that changes kind reads the run profile, and task 2.4 records that for each.
2. **A split pinned file could leave a named suite running only some of its cases.** This is the reader class again, two rounds in a row, so I changed the rule instead of adding another check: a pinned file is never split. The class cannot occur for splits now.
3. **Minor:** `pg-without-db` keeps the check's `db` capability, which counts a direct import, and adds app assembly.

### Impact check before round 3 (on the round 2 fixes)

- **What still reads a moved pinned file:** the move script rewrites every reader in the table for a file whose path changes, and the old-path search in task 3.7 checks it. That path is unchanged since round 1.
- **Search for readers of the run profile among the files changing kind:** searched the eight files for the profile's names (`TEST_PROFILE`, the profile import, harness counts). No match.
- **What the never-split rule costs:** a pinned file with several subjects stays whole in the closest shared directory or under `tests/`. About 45 files are pinned: the `run-media-pg.cjs` lists, two Deep entries, the required audits, the nine smoke files and the two contention stems.
- **Files marked to split:** the draft kept them in place with a register entry that fitted none of the three reasons. They are now placed whole by rule 2 or 3 in the move PR, so every register entry is valid at each merge.

### Round 3 (2026-12-14, GPT-6.2 Sol, reviewed `540f61f9`)

Two blocking findings and two minor, all accepted. Round 3 confirmed round 2's fixes and found no further path reader.

1. **The table left out tests already under `src/`.** Some are in the wrong directory by the new rules, such as `session-resume-ended.test.ts`. Fixed: the table has a row for all 363 files.
2. **The consistency test would fail on the moved tree.** Fixed: it has a before mode and an after mode, read from the tree, and a half-moved tree fails.
3. **Minor:** each split part has its own kind.
4. **Minor:** the database wrapper runs the whole tier. The intake guide gains the command for one integration file.

### Impact check before round 4 (on the round 3 fixes)

- **Readers of the table:** the consistency test, the move script, the case comparison in tasks 3.6 and 4.2, and the old-path search in 3.7. Each already skips or accepts a row with `from` equal to `to` since round 1, so the 161 new rows need nothing more from them.
- **The register and `src/` rows:** the register lists only rule 3 rows. A `src/` test that the review sends to `tests/` gets an entry like any other.
- **When the consistency test runs:** in PR-A (before mode), in the rehearsal and PR-B (after mode), and in PR-C until the table is deleted. In PR-C a split file's `to` no longer exists, which the after mode as first written would fail. The after mode now accepts a `split` row as the whole file or all of its parts, so the test and the table stay until the comparison in task 4.2 has used them.

### Round 4 (2026-12-14, GPT-6.2 Sol, reviewed `88aad513`)

One blocking finding and two minor, all accepted. Round 4 confirmed round 3's fixes.

1. **The consistency test rejected a subject reached through a re-export**, which the design's own example uses. Fixed: a re-export chain counts as importing the subject, with a fixture in both modes.
2. **Minor:** Deep's matrix names five files, not two. All five are pinned, and the runner test asserts each exists (task 1.7).
3. **Minor:** the index entry sizes the table at 363 files.

### Impact check before round 5 (on the round 4 fixes)

- **Other indirect ways a test reaches its subject:** a re-export, a support helper, a worker program, a script, HTTP and a child process. The first is now import evidence. The rest are `drives`, which is free text a reviewer checks.
- **Search for the count of Deep entries in the plan:** searched the plan for "two" near `deep.yml`. The proposal and the reader table said two; both now say five.

### Round 5 (2026-12-14, GPT-6.2 Sol, reviewed `297f8684`)

One blocking finding and two minor, all accepted. Round 5 confirmed round 4's fixes.

1. **The register could not describe `tests/app/cutover-phase.test.ts`**, whose subjects are `src/config.ts` and `src/agents/drain-build.ts`. Fixed: the modules directly under `src` are an area, written `.`.
2. **Minor:** the runner test finds the 60 s entry by base name. The reader table names that assertion.
3. **Minor:** the split PR's comparison ran before its last commit. The split map is saved first, the tooling deleted, and the comparison run on the final head.

Rounds 4 and 5 each found a validity rule that rejected one real file. That is one class: the rules were written from the files read so far, and 363 files will hold more shapes. Patching one shape per round does not converge, so the plan now says how the class is handled: the consistency test runs on the real table in PR-A, and a rule that rejects a correctly read row is changed there, with a fixture and a note. The rules are tooling in PR-A's own diff, so this needs no new plan round.

### Impact check before round 6 (on the round 5 fixes)

- **Readers of "area":** the subject rules, the register's `areas` field, the `invalid-placement-entry` finding and rule 3's `tests/<area>/` directory. For the root area the directory is `tests/app/`, which exists today and holds `cutover-phase` and `startup`.
- **Order in PR-C:** the consistency test is deleted with the table in task 4.2, before the final comparison, so no check reads a table that has gone.

### Round 6 (2026-12-14, GPT-6.2 Sol, reviewed `1307c77f`)

No blocking findings. Round 6 confirmed round 5's fixes and every claim about the tree.

- **Minor, fixed:** rule 3 itself says a test whose entry point is directly under `src` goes in `tests/app/`.
- **Minor, fixed:** only task 4.3 records the split comparison.

The loop stops here. Two classes came back in consecutive rounds and were closed by a rule, not by more cases:

- **Readers of test paths** (rounds 1 and 2): a file a reader names is pinned. It keeps its name or its row names the reader edit, and it is never split.
- **Validity rules that reject a real file** (rounds 4 and 5): the consistency test runs on the real table in PR-A, and a rule that rejects a correctly read row is changed there.
