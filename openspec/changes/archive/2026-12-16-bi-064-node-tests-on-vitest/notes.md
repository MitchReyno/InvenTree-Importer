# Implementation notes

## Open items

- [#920](https://github.com/MitchReyno/InvenTree-Importer/issues/920) (Low, Testing): no test covers the tie case of the media decoder's half-even rounding. Found by PR-A's mutation run; it predates this change.
- [#952](https://github.com/MitchReyno/InvenTree-Importer/issues/952) (Low, Testing): a functional media case failed once in CI with `write EPIPE`. Found by PR-D's baseline run, before the functional tier was converted.
- [#957](https://github.com/MitchReyno/InvenTree-Importer/issues/957) (Low, Testing): the report join accepts a cut mounted JUnit report whose closing tag appears inside a comment. Found by PR-E's review round 3.
- [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962) (Low, Testing): coverage leaves out source a test runs only in a child process, such as the media decoder's `decoder-main.ts`. Deferred in the design.
- Open for Mitch, not blocking: whether app images should carry Vitest so the nine VM-mounted tests can move off the built-in runner.
- The trial did not run sharded CI, the serial functional files, Docker decoder tests, coverage or `contracts`. Task 1.8 and each tier's PR covered them.

Final state, 2026-12-16T08:40:57+11:00: PR-A (#921), PR-B (#936), PR-C (#944), PR-D (#950), PR-E (#955) and PR-F (#959) are merged. The four packages run on Vitest. Ten files stay on the built-in runner: the nine `vm-mounted` intake tests and the test kit's `owned.test.ts`. The overlap check found no conflict, and the change has no delta specs to sync.

## Implementation

### PR-A, task 1

- 2026-12-15T18:07:28+11:00, task 1.2. Departure: real timers are put back by the shared runner, not a setup file. A setup file's `afterEach` runs before a test's `onTestFinished` hooks, and the leak fixture has a hook that still reads the fake clock. A Node package's project opts in with `TEST_RUNNER_NODE_PACKAGE` in `test.env`, so the frontend keeps its timing. `design.md` now says so.

- 2026-12-15T18:07:28+11:00, task 1.3. A forked Vitest worker does not run `process.on('exit')` listeners. The plan expected a launch from one to be refused; it never happens. The fixture is now a characterisation of that, and a second fixture launches from a timer that outlives the file. That one passed unrefused while the runner deactivated the guard after the verdict, so a Node package's project now keeps the guard on (`seal`).

- 2026-12-15T18:07:28+11:00, task 1.3. The functional rule's verdict needs the case count PR-E builds. Until then the intake policy fails a functional file run under Vitest, so one cannot pass unchecked. No intake file is in a Vitest project yet.

- 2026-12-15T18:07:28+11:00, task 1.3. The collection check is a new file, `tooling/test-placement/node-collection.cjs`; the frontend's `vitest-collection.cjs` is unchanged. It follows the package scripts by reading them, and compares the result with `vitest list`. `vitest list` ignores `--shard`, so the shard proof in task 1.8 reads the files from real runs.

- 2026-12-15T18:07:28+11:00, task 1.5. Departure: under Vitest `testCleanup` registers one `onTestFinished` hook per context and runs the helper's hooks in registration order. Calling `onTestFinished` once per hook would reverse `vm-hops.ts` and `vm-lanes.ts`, which register several. Search for tests that register several cleanup hooks in one test: `grep -n "onTestFinished\|afterAll\|afterEach" test-kit/tests/*/local/*.test.ts media-decoder/tests/*/local/*.test.ts`. Matches: `io.test.ts:11`, `integration/local/owned.test.ts:16`, `owned-cleanup.test.ts:65` and `:80`. Each test registers one hook, so none depends on order.

- 2026-12-15T18:07:28+11:00, task 1.8. Vitest gives a `describe`'s timeout to each case; the built-in runner bounds the suite. The fixture's two cases exceed it only in sum and both pass. One suite in the repository sets one, `intake-server/src/processing/match/ui-events-channel.test.ts`; task 3.2 now owns it.

- 2026-12-15T18:07:28+11:00, task 1.9. The kept `tests/unit/local/owned.test.ts` is byte-identical, and the Vitest pair is a new file, `owned-cleanup.test.ts`. The comparison's mapping therefore lists nine added rows and no folded ones. Case lists: `test-kit` 39 cases in 7 files with those nine entries, `media-decoder` 114 cases in 8 files, both equal to the base at `eca4ab329`.

- 2026-12-15T18:07:28+11:00, task 1.9. Coverage measures the Vitest run only, so the kept file adds nothing to `test-kit`'s figure. It adds no covered file: `src/owned.ts` is loaded by the Vitest tests too. Covered source files, against a run of the base at `eca4ab329`: `test-kit` has the base's seven plus the new `src/cleanup.ts`; `media-decoder` has twelve of the base's thirteen. The one lost is `src/decoder-main.ts`, which the functional test runs as a child process: the built-in runner's coverage follows children and Vitest's does not. The figures also count differently (the decoder's lines went from 3,207 to 1,159 counted), so they are not comparable across the change. Coverage has no threshold and is not a required check; `TESTING.md` names the limit. Vitest's coverage needed `exclude: ['tests/**']` with no `include`: `include: ['src/**']` counted every file under `src`, loaded or not, and the decoder's 483 logo images with them.

- 2026-12-15T18:07:28+11:00, task 1.9. Neither package has a mock or fake-timer test, so the two mutations were source lines the converted tests assert on: `sha256Hex` returning base64 failed 1 test, and `roundHalfEven` always rounding down failed 5. Both restored from copies. The runner's own leak and teardown tests cover mocks and timers. A third mutation, `fraction >= 0.5`, passed: nothing tests the tie. That gap is in merged code and predates this change.

- 2026-12-15T18:07:28+11:00, task 1.10. The launcher resolved `vitest/vitest.mjs`, which the package does not export, so its Vitest path would have thrown on first use. It now finds the binary through the package's manifest, and a test runs it.

- 2026-12-15T18:07:28+11:00, task 1.10. Callers the launcher changes: a filter that runs no case fails, where `run-media-pg.cjs` passed with none; `run-media-pg.cjs`, the deep workflow and the contention check now load the placement guard; `test:files` with a serial file runs the others two at a time first. PR-D's `globalSetup` must skip the sweep under `INTAKE_TEST_NO_SWEEP`; task 4.2 says so.

- 2026-12-15T19:05:00+11:00, task 1.10. The contention check ran from this branch against a checkout of `eca4ab329`, which has no launcher: both cases arrived on their own sockets and the check exited 0. `pnpm db:intake test:files` ran one integration and one functional file through the launcher, 6 and 16 cases passed. The deep workflow dispatch waits for the pushed head.

- 2026-12-15T19:05:00+11:00, task 1.3. The runner probes first wrote into the real package test directories. The collection check, run in parallel by `pnpm test:tooling`, saw one and failed. They now run in a stand-in directory under `.temp/`, built from the same project definitions.

- 2026-12-15T19:05:00+11:00, task 1.9. `media-decoder` no longer uses `tsx`; the unused-code check refused the leftover dependency, so it and its lockfile entry are removed.

### PR-A review

#### Adversarial pass before round 1 (2026-12-15)

What the change does: one Vitest runner for every project; a guard that applies the intake policy and the `execve` wrapper under either runner; an ownership list that the configs, the static checker, the collection check and the launcher read; `testCleanup`; the codemod; the report's package-labelled inputs and the comparator; the launcher and its four callers; two packages converted.

Tried, and what each found:

- A launch after the file's verdict, from a timer. Passed unrefused; fixed by keeping the guard on (`seal`). Replacing `seal` with `deactivate` fails the fixture.
- A helper that registers three hooks under Vitest. Ran in reverse; fixed in `testCleanup`.
- Removing the timer reset from the runner. The leak and teardown-order fixtures fail.
- The collection check against a script that calls another twice, a root script that reaches a package twice, a file under the wrong runner, a file in no script, a command it cannot follow, a script that calls itself and a workflow naming a script it does not follow. Each is reported. A `--project=<name>` spelling or a file argument is read as the whole package, so it over-counts and fails rather than passes.
- The collection check while probes are written. Found the race above.
- The launcher's Vitest path with the real binary. Found the unexported path above.
- A name filter that matches nothing, a functional file filtered to a case that starts nothing, and a filtered integration case that spawns. Fails, passes and refused, as intended.
- The test kit's `test` script when Vitest fails: the kept file does not run and its report is missing. The job is already failing, so nothing passes that should not.
- Coverage with `include: ['src/**']`. Counted every file under `src`; fixed. The child-process limit is recorded above.
- `Set(['node:test', 'vitest'])` in the lint rule matched the policy test's argument-list pattern. Rewritten as a predicate; the policy test's detector is textual and stays so.
- The executed lines under Vitest's default reporter. They still start their line, so `executed-summary.cjs` reads them.

Not run locally: the full PostgreSQL and process tiers, `run-media-pg.cjs` for real, and the deep workflow. CI and the dispatch cover them.

#### Round 1 (commit f4ae35cc7, 2026-12-15)

2026-12-15T18:54:37+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol. Seven blocking findings and one non-blocking.

1. The collection check read a run with a narrowing argument (`--test-shard=1/2`, a file after `vitest run`) as running every file. Fixed: every word of a runner command must be one the check knows, and anything else fails as an argument it cannot read. The static checker reads Vitest commands through the same parser. A shard set from the environment is allowed, and the check then requires the workflow to list every shard of one count.
2. Entry points sat outside the check: root `test:policy`, workflow calls written `pnpm --filter … run <script>` or through a matrix variable, and package `test` scripts the list did not name. Fixed: the check follows every `test` script of a package and every root script, and resolves a workflow's variable call through its matrix. The hand-kept lists of partial and root scripts are gone.
3. The launcher passed a file its runner reported nothing for, and accepted a directory. Fixed: a file with no result line fails with a message, the reporter writes a line for a file left with no case, and an argument must be a regular `.test.ts` file.
4. A launch after a file's verdict was refused but left the Vitest run green. Fixed: the guard raises it as an uncaught exception under Vitest, and the fixture asserts the exit code.
5. A functional file whose cases all skip passes the interim refusal. Kept: the rule exempts such a file under both runners. The design now says so, and a fixture pins it.
6. The one-suite rule was switched on only by the probe. Fixed: the shared project builder sets it for the intake server, and the probe builds its project through that builder.
7. The codemod turned `context.mock.method(...)` into `context.vi.spyOn(...)`. Fixed: it converts a tracker call on any receiver, and names a tracker or context member it has no row for.
8. Non-blocking: the test kit's case list leaves out the file kept on the built-in runner. Kept: that file never changes runner, so it is outside the comparison; the design says so.

Findings 1 and 2 are one class. The shared rule: the collection check fails on anything it cannot read, and finds entry points by reading the manifests and workflows instead of a list someone keeps.

#### Impact check and adversarial pass before round 2 (2026-12-15)

2026-12-15T18:54:37+11:00, PR-A, task 1.

Readers of what the fixes changed, found with `git grep -n "ROOT_SCRIPTS\|workflowText\|partial:\|vitestProjects(\|file-results-reporter\|verdictGiven" -- tooling .github intake-server/scripts '*/vitest.config.ts'`:

- `ROOT_SCRIPTS` and `workflowText`: no reader left. `partial` is now worked out in `loadPackages` only.
- `vitestProjects`: the two package configs, which are not in the one-suite set and so are unchanged, and the probe.
- `file-results-reporter.mjs`: read by the launcher only. Its new whole-file lines are counted by `resultCounts`, which fails a file only on a `fail` line.
- `verdictGiven` in the guard: set in one place and read in `block()`. The frontend runs the same guard, so its suite was re-run.
- `check.cjs` now imports the collection check's parser; `node-collection.cjs` does not import `check.cjs`, so there is no cycle.

Siblings: the built-in and Vitest command parsers follow the same rule (known words only). The launcher's two result readers (its reporter, and the summary it reads from a checkout without one) both return no entry for a file the runner did not finish.

Tried, and what each found:

- A file whose only suite is skipped (`describe.skip`), through the launcher. The first version of fix 3 reported nothing for it and failed it. Fixed: the reporter writes a skipped suite as its file's line. A real-run test pins it.
- A root script that starts a runner inside a package through `pnpm --filter … exec vitest run <file>`. Went unseen; now refused, with a test.
- A quoted package filter in a root script or a workflow. Went unseen; now read, with tests.
- `vitest run --project gone`, `--project=unit`, a conditional `--testNamePattern`, `--test-name-pattern`, and a non-test path after a built-in command. All refused.
- A workflow that lists shards 1/3 and 3/3, and one that lists 2/2 twice. Both refused.
- A name filter across two real files that matches no case. Both files get a line with no case counted, and the run fails on the filter, as before.
- An unknown project name was first reported as two arguments. Now one.

Left as it is: a workflow whose matrix is written in another YAML form reads as having no matrix script and fails, which is the safe side. A Vitest file whose cases a filter all leaves out must still appear in Vitest's report or the launcher fails it; no intake file is on Vitest yet, so task 3.3 checks this on a real file.

Checks on the working tree before the commit: `pnpm lint`, `pnpm typecheck`, `pnpm test:tooling`, `pnpm test:intake`, `pnpm test:formatting` and `pnpm test:unused` passed. `pnpm test:frontend` failed with ten timeouts at a load average of 50 from other sessions; those ten files passed when run alone (145 tests). CI runs the whole frontend suite.

#### Round 2 (commit 9229f7df1, 2026-12-15)

2026-12-15T19:06:02+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol. Five blocking findings.

1. A root script could pass an argument on to a package script (`… test --project unit`) and narrow it unseen. Fixed: an argument after the script's name is refused, in a root script and in a workflow line.
2. The workflow checks read names and shard labels, not what runs: a call repeated in a job, or a shard number fixed in place of the matrix value, passed. Not fixed by more parsing. See the rule below.
3. The launcher's Vitest step took Vitest's own worker count when no concurrency was given, and swept again after a built-in step had. Task 4.2 would hit both. Fixed: the same default of two for either runner, and one sweep for the selection, by the first step that reaches the database.
4. A name filter lifted the interim refusal of a functional file under Vitest. Fixed: the refusal is checked first, with a fixture.
5. The codemod converted one of a file's two runner import lines and left the other. Many intake files have two. Fixed: every line is merged into one Vitest import, and a type-only import line leaves the file for a person.

Findings 1 and 2 are the class round 1 found, so the loop was not converging on it. The rule, now in `design.md`: the collection check proves the scripts and fails on what it cannot read; it does not model a workflow's jobs, conditions or environment, so it does not prove CI ran every file. The runs prove that: the speed report against the collection list in the packages job, and from task 4.3 the shard summary against the collection list in the sharded tiers. The workflow reading that remains is a cheap early check and is described as one. A call repeated in a job runs files twice and skips none, so it is left to the runs. The fixed shard number is how the tiers could already go wrong before this change, in workflows PR-A does not edit; it is a deferred limit under the design's risks, owned by task 4.3.

#### Impact check and adversarial pass before round 3 (2026-12-15)

2026-12-15T19:06:02+11:00, PR-A, task 1.

Readers: `vitestStep` is called from `plan` only. `filteredScript` from `rootRuns` only. The policy's `finish` from the guard's `fileVerdict` only; under the built-in runner `uncounted` is false, so its order there is unchanged. The codemod's `IMPORT` pattern is read in `convert` only. Found with `git grep -n "vitestStep\|filteredScript\|\.finish()\|IMPORT\b" -- tooling intake-server/scripts`.

Siblings: the launcher's two step builders now share the default concurrency and one sweep flag. The root-script and workflow readers both refuse an argument after a script's name.

Tried, and what each found:

- Selections through the launcher's plan: Vitest unit with built-in functional, Vitest integration with built-in serial, Vitest unit only, three Vitest projects, and `--no-sweep`. One sweep at most, by the first step that reaches the database; none with `--no-sweep`.
- The codemod on `intake-server/src/agents/container-memory.test.ts`, which has two import lines, and on two identical import lines. One Vitest import, no runner import left.
- Workflow lines that end in a redirect, a pipe, `&&` or the closing quote of a timed command. Read as before. `-- <file>` and `--project unit` after a script. Refused.
- A filtered functional probe under Vitest. Refused. An all-skipped one still passes.

#### Round 3 (commit 39b46bcf8, 2026-12-15)

2026-12-15T19:29:34+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol. Seven blocking findings and one non-blocking.

1. An argument could still reach a package script through a root alias (`pnpm run kit --project unit`) or a conditional word. Fixed: any call from a root script that reaches a package's tests may carry nothing after the script's name, set or conditional, at every hop. This is the class of rounds 1 and 2, within the scope the design kept (scripts).
2. A root aggregate could drop a package unseen. Fixed: `test`, `test:all` and `test:intake` must reach every package.
3. `import { execve } from 'node:process'` was reported to bypass the guard's wrapper. Not reproduced: fixtures under both runners show the named import refused with and without the change. The guard now re-syncs the built-in exports after wrapping anyway, and both fixtures stay.
4. A serial-only Vitest selection would not be swept, because the design gave `functional-serial` no `globalSetup`. Fixed in the plan, where the behaviour is still unbuilt: that project gets the sweep too, `test:process:serial` turns it off for the tier, and task 5.2 shows a serial-only selection swept once. The launcher's code already treats every project that reaches the database as sweeping.
5. The codemod removed `{ concurrency: 1 }` from a fixture call. Fixed: runner options change only on `describe`, `suite`, `test` and `it` calls.
6. The codemod turned a test's `t.after` hooks into `onTestFinished`, which reverses them; 57 intake files register two or more. Fixed by changing the conversion: `t.after(fn)` becomes `testCleanup(t).after(fn)`, which keeps the order and shares one queue with the helpers. The design's table and hook-order section say so.
7. The packages job left `contracts` out of the report reconciliation. Fixed: `--package contracts`. Run locally with both contracts reports: passes; without the deep report: fails.
8. Non-blocking: `testCleanup` kept its queue across a Vitest retry. Fixed, with a test.

#### Impact check and adversarial pass before round 4 (2026-12-15)

2026-12-15T19:29:34+11:00, PR-A, task 1.

Readers: `rootRuns` is called from `checkCollection` and itself. The codemod's `runnerOptions` and `cleanupHooks` from `convert` only. `testCleanup` from `ownedResources` and seven intake support modules; each registers within one attempt, so dropping the queue when its hook runs changes nothing for them. The guard's extra sync runs once a process, where the wrapper is installed. Found with `git grep -n "rootRuns\|runnerOptions\|cleanupHooks\|testCleanup(" -- tooling test-kit/src intake-server/tests/support`.

Siblings: a root call to a package script and a root call to a root alias go through one helper, so both refuse the same arguments.

Tried, and what each found:

- The codemod over all 431 intake and contracts test files. None throws. On `vm-agent-drain.integration.test.ts` both fixture `concurrency` options stay and its two `t.after` hooks go through `testCleanup`.
- A file that already imports `testCleanup`, one that imports another name from the test kit, and `time.clock.after(1)`. Import reused, name added, call left.
- `pnpm run lint --fix` in a root script. Not refused, because it reaches no package test.
- Removing the guard's new sync. Both `execve` fixtures still pass, which is why finding 3 is recorded as not reproduced.
- The speed report with `--package contracts` and one report missing. Fails and names the deep file.

#### Round 4 (commit 8e3d5d41f, 2026-12-15)

2026-12-15T19:44:47+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol, with the bar applied strictly: a finding blocks only when an existing file or a numbered task hits it. Three blocking findings and two non-blocking.

1. The launcher swept, and so needed the database, for a selection of unit files alone. Fixed: a step sweeps only when one of its files reaches the database, under either runner.
2. The codemod left a skip reason chosen by a condition (`skip: image ? false : '…'`), which Vitest's types refuse, without naming it. Fixed: such a file is named. Twelve intake files are.
3. Task 5.3 did not say the static placement check needs the mounted script as an owner. Fixed in the plan.
4. Non-blocking: a package alias could carry a conditional word. Fixed, same rule as the root scripts.
5. Non-blocking: the design described workflow checking two ways. Fixed.

#### Impact check and adversarial pass before round 5 (2026-12-15)

2026-12-15T19:44:47+11:00, PR-A, task 1.

Readers: the launcher's `plan` is the only place a sweep is chosen; both step builders take the choice as an argument. `hasSkipReason` is read in `convert` only. Found with `git grep -n "sweptBy\|hasSkipReason\|nodeTestStep(\|vitestStep(" -- tooling intake-server/scripts`.

Tried, and what each found:

- `node scripts/run-test-files.cjs src/config.test.ts` with no database flag. Passes with no sweep.
- Plans for a unit file with a serial file, and a serial file alone. The serial step sweeps in both.
- The codemod over all 431 files, counting notes: 12 skip reasons, 11 with subtests, 13 context members, 3 mock calls. A skip reason inside a nested call's options is not named.
- A conditional word on a package alias. Refused.

Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test:formatting`, `pnpm test:unused` and `pnpm test:tooling` passed. `pnpm test:intake` failed once on two cases of `src/agents/raw-output.test.ts`, the known flake [#777](https://github.com/MitchReyno/InvenTree-Importer/issues/777), which this change does not touch; the file passed twice alone and the whole command passed when run again.

#### Round 5 (commit f7f9b16c4, 2026-12-15)

2026-12-15T19:58:58+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol, on the round-4 fixes only. Two findings it called blocking and two non-blocking.

1. The codemod does not name a skip reason held in a variable (`{ skip }`, `{ skip: skipDecoder }`), in five files task 5.2 converts. Not fixed in the codemod, and not blocking: the conversion is not silent. A probe file with such a variable fails `pnpm typecheck` (TS2769), and the design already makes typecheck the net for what the codemod's text matching cannot see. The table row now says which skip reasons the codemod names and which typecheck names. This is the second round with a finding about skip reasons; the shared rule is that the codemod names only what is written in the options, and typecheck covers the rest.
2. The plan had only the collection check learn the `INTAKE_TEST_NO_SWEEP=1` prefix, so the static placement check would drop the serial command. Fixed in the plan: the parser both checks share learns it, with a fixture in each (task 5.2).
3. Non-blocking: a boolean comparison that contains a quoted word (`skip || provider !== 'claude'`) is named though it needs no change. Kept: the note asks a person to look, and the file it names stays on the built-in runner.
4. Non-blocking: the launcher's path for a checkout without a launcher still swept for a unit file. First given the main path's rule, then put back after round 6: see below.

#### Impact check and adversarial pass before round 6 (2026-12-15)

2026-12-15T19:58:58+11:00, PR-A, task 1.

Readers: `reachesDatabase` was used by `plan` and `legacyPlan`, the two places a sweep is chosen (round 6 took it out of `legacyPlan` again). `legacyPlan` is called from `runTestFiles` for a checkout without a launcher; its one caller in the repository, the contention check, names functional files, whose first file still sweeps. Found with `git grep -n "reachesDatabase\|legacyPlan(" -- tooling intake-server`.

Tried: legacy plans for a unit file alone (no sweep), a unit file before a functional and a serial file (the functional file sweeps), and the earlier functional-then-serial case (unchanged). A probe test with `{ skip }` holding `string | false` under `pnpm --filter @invimport/test-kit typecheck`: refused, then removed.

#### Round 6 (commit 7257cf67b, 2026-12-15)

2026-12-15T20:05:59+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol, on the round-5 fixes only. One blocking finding.

1. Round 5's change to the launcher's path for a checkout without a launcher read each file's kind from its name. An older checkout names its files by directory (`tests/pg/media-executor.test.ts`), so the contention check against one lost its sweep. Fixed by putting that path back as it was: it always sweeps before its first file. `intake-server/TESTING.md` says so, and a test uses that file path.

Impact check and adversarial pass on this fix: `legacyPlan` is back to the code rounds 1 to 4 reviewed, plus a comment. `reachesDatabase` is now read by `plan` only, which runs in a checkout that has the launcher and therefore the name suffixes. Tried the legacy plan with an old-style path first and a functional file second: the first sweeps, the second does not. `pnpm lint`, `pnpm test:formatting` and the launcher's tests pass.

#### Round 7 (commit 45100bd32, 2026-12-15)

2026-12-15T20:13:17+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol, on the round-6 fix only. No blocking finding. One non-blocking: the testing guide said a checkout without a launcher is always swept, and `--no-sweep` still turns it off. The wording is fixed in the commit that adds this entry, which changes no code and was not reviewed again.

A correction to the checks behind 45100bd32: the `pnpm test:tooling` run made just before that commit failed in one file, `tooling/tests/turn-keeper-install.test.cjs`, where a stand-in `rc-service` call was ended by its alarm. That is the known load flake [#917](https://github.com/MitchReyno/InvenTree-Importer/issues/917) in code this change does not touch. The file passed alone, and the whole suite passed when run again on the same content (53 of 53 files). The impact note recorded for that commit, and the round-7 brief, said the suite had passed; it had not yet.

The loop took seven rounds. Rounds 1 to 3 each found the same class in the collection check, so the design was changed in round 2 to say what the check proves (the scripts) and what the runs prove (that CI ran every file), and the bar was applied strictly from round 4. Rounds 4 to 6 found single, unrelated items, the last of them a regression from a round-5 fix to a non-blocking finding.

#### After round 7: main merged, and a CI failure fixed (2026-12-15)

2026-12-15T20:25:50+11:00, PR-A, task 1. The pull request had conflicted with `main` since `9229f7df1`, so CI had not run on the later commits. `main` is merged in `37ebc6e08`. Two support modules conflicted, `tests/support/guest-turn.ts` and `tests/support/vm-hops.ts`: `main` dropped their `systemClock` import and this branch replaced their `TestContext` import, so each keeps this branch's test-kit import and no clock import.

CI's last run, on `9229f7df1`, had failed in the packages job: two cases of `tooling/tests/case-list.test.mjs` that run Vitest for real match its summary line as plain text, and Vitest colours its output when `CI` is set. The speed report then failed only because the step before it had. Fixed: the two test helpers that run Vitest for real turn colour off. Running the tooling suite with `FORCE_COLOR=1` then showed the launcher's path for a checkout without a launcher misreading the built-in runner's coloured summary and failing the file; the launcher now turns colour off for that one path, whose output it reads. Real CI does not set `FORCE_COLOR`, so this second one was not failing there.

Impact check and adversarial pass: the launcher's environment change applies only where `step.reads` is `spec`, the legacy path; the other steps inherit the caller's environment as before. Tried the four tooling tests that run a runner for real under `FORCE_COLOR=1 CI=true` and under `CI=true GITHUB_ACTIONS=true`, with and without the fix: `case-list` fails without it and passes with it. The whole tooling suite passes under `FORCE_COLOR=1 CI=true` on the merged tree (52 of 52 files), and `pnpm lint`, `pnpm typecheck`, `pnpm test:formatting`, `pnpm test:unused` and `pnpm test:intake` pass there.

#### Round 8 (commit f0d9620f3, 2026-12-15)

2026-12-15T20:30:04+11:00, PR-A, task 1. Reviewer: gpt-6.2-sol, on the merge's two conflict resolutions and the colour fix. No blocking finding. One non-blocking: no test held the launcher's colour suppression, because the fixture inherited the caller's settings. Added in the commit that adds this entry: the launcher's real-run fixture forces colour, and with the suppression removed its case for a checkout without a launcher fails. That commit changes one test line and these notes, and was not reviewed again.

#### CI on the reviewed head (commit 60f94ef66, 2026-12-15)

2026-12-15T20:56:38+11:00, PR-A, tasks 1.8 and 1.10. CI run 49508492846 and Deep run 49508492948 both succeeded on `60f94ef66`. The Deep run covers the launcher on real files: the intake unit and policy jobs, three named integration files and two named functional files. That closes task 1.10. `Lint / Typecheck` and `Test / Shared workflow sync` were skipped by their own path rules; the frontend and intake jobs typecheck when they run, and no skill or agent changed.

One job needed a second attempt. `Intake Tests / Integration (2/4)` failed once in `src/agents/provider-status.service.integration.test.ts`, which saw two status requests where it expects one. That is known issue [#659](https://github.com/MitchReyno/InvenTree-Importer/issues/659); this change touches neither the test nor the service, and the job passed when run again.

CI timing for task 1.8, from the packages job, against main's run 49505141886 where the two packages still ran on the built-in runner: the media decoder's tests took 18 s (21 s on main), the test kit's under 3 s (2 s), and the step that times each package's unit run 49 s (64 s). The tooling step took 111 s (118 s) with this change's eight added test files.

### PR-B: contracts

2026-12-15T21:43:31+11:00, PR-B, task 2. Base `79c88a7ea`. The codemod converted all 50 files with nothing left by hand. Four files needed one hand edit each afterwards, to drop a test context parameter that nothing reads once `context.mock.method` became `vi.spyOn`: `tests/contract/local/catalogue.test.ts`, and `client.test.ts`, `client-media.test.ts` and `client-processing.test.ts` under `tests/integration/local/`. No file uses subtests, `t.after` or fake timers, so there is no fake-timer test to mutate.

Case lists, base against converted, both recorded locally under the `quick` profile: `test` is equal at 407 cases in 49 files, and `test:deep` at 1 case in 1 file.

Departures from the plan:

- **The deep project has its own deadline.** The built-in runner set no test timeout; the shared projects set 60 seconds, and the deep comparison runs for minutes, so it timed out. Its project takes 15 minutes. `design.md` now says so.
- **`--max-opt=1` stays on the deep project only.** Locally the deep run takes 98 s with the flag under Vitest and 150 to 182 s without, against 100 s under the built-in runner with it. The other projects are slower with the flag (21.6 s against 18.5 s for `test`), so they run without it.
- **`test:policy` passes with no file.** The package has no policy test, and Vitest fails a run that finds none. The script carries `--passWithNoTests`, and the collection check reads that flag, since it changes an exit code and not the selection. The check no longer lists `--max-opt`, which no built-in runner script carries now.
- **Coverage is limited to `src` by excluding the rest.** Vitest's provider counts every loaded file, which added `generated/` and `scripts/`. With those excluded the covered-file list equals `main`'s (69 files, from the `coverage-intake` artifact of run 49516484377). Listing `src` as an include would instead count files no test loads, which the other Node packages do not.
- **`tsx` is no longer a dependency of `contracts`.** No script uses it; the unused-code check named it.
- **Three tooling tests used contracts as their built-in-runner package.** `test-scripts.test.mjs` now reads contracts' scripts through its Vitest projects. `test-placement.test.mjs` runs its three allowance fixtures with the test kit's built-in-runner command, since intake refuses allowances. `node-packages-vitest.test.mjs` gains the swallowed-write fixture for contracts' `unit` and `policy` projects, an allowance fixture under Vitest, and a check of the deep project's deadline and flag.

Mutation: with `validationIssues` compiling its diagnostic validator afresh instead of taking the cached one, the converted spy test in `validation-compile-once.test.ts` fails (two compiles where it expects one). Restored from a backup copy and compared byte for byte.

Speed report, simulated locally as the packages job runs it: with both of contracts' Vitest reports it passes, and without the deep report it fails and names the deep file. `test:unit` took 17.4 s locally against its 67 s gate.

#### Adversarial pass before round 1 (PR-B)

2026-12-15T21:49:47+11:00, PR-B, task 2. Made on the working tree that became the PR's first commit.

- **A file routed differently by the list and by Vitest.** The project globs use an extended pattern to leave deep files out of `contract`. Asked the ownership list about nested, deep and oddly named paths, and put a nested plain file and a nested deep file in the package for `vitest list`: both gave the same project each time. The collection check also compares its list with what Vitest collects.
- **A deep file outside `tests/contract/local/`.** The built-in runner's globs took a `*.deep.test.ts` of any kind into `test:deep`. The projects take one only from `tests/contract/local/`; elsewhere it would run with its kind in `test`. No such file exists, none is lost if one is added, and `pnpm lint:tests` refuses one (`wrong-tier-script`), as a probe file showed. `contracts/TESTING.md` now says where a deep file goes. Left as it is.
- **The deep report missing in CI.** The speed report fails and names the deep file when only the normal run's report is given.
- **An empty policy run.** `test:policy` exits 0 with no file; `test` names the empty project beside the others and passes.
- **The guard after the move.** A swallowed write still fails a file in contracts' `unit` and `policy` projects, and a file with an allowance in its leading comment passes. Contract and integration files were not guarded under the built-in runner and are not now.
- **The three tooling tests moved off contracts.** The allowance fixtures still run under the built-in runner, through the test kit's command, so that path keeps its coverage.
- **A frozen install** succeeds with the lockfile after `tsx` left `contracts`.

Found and fixed during the pass: nothing beyond the items above.

#### Round 1 (PR-B, commit 30f64233d, 2026-12-15)

2026-12-15T21:54:17+11:00, PR-B, task 2. Reviewer: gpt-6.2-sol, read-only, with the scope, the bar and the checks already run. No blocking finding. It read the converted diffs for a change of meaning and found none: the assertions, the captured original methods and the explicit restores are as they were, and the four spies that the test context used to undo are undone by the shared runner.

Two non-blocking notes, both fixed in the commit that adds this entry, which changes docs only and was not reviewed again:

- `contracts/TESTING.md` said a deep file of another kind would run in `test`, without saying that `pnpm lint:tests` refuses it. It now says both.
- `contracts/README.md` read as if dropping the flag slowed the other tests. They were slower with it, and it says so.

#### CI timing and the re-based gate (PR-B, commit d9d8aa316)

2026-12-15T22:03:36+11:00, PR-B, task 2.2. From CI run 49523768800 on `d9d8aa316`, against `main`'s run 49505141886 on the built-in runner: `Test contracts` took 35 s (42 s), `Test contracts at depth` 117 s (117 s), and the timed `test:unit` run 29.7 s. The speed report read all 50 files from the two Vitest reports. The `contracts test:unit` elapsed gate moves from 67 s to 60 s, twice the measured run. The per-file unit budget is shared by every package and is not re-based from contracts' one unit file, which stays in the allow list under #643 at 3.2 s.

A correction to the check behind `50f031ea6`: the impact note for that commit says the speed report passed over this PR's CI reports with the new gate. The run made before the commit had exited 1, because CI's reports name files by the runner's absolute paths, which a local checkout cannot match, so every file read as missing. Run again with those paths rewritten to the checkout, it passes: 29.67 s against 60 s, with the one unit file over its budget allowed under #643.

### PR-C: intake unit and policy

2026-12-16T00:43:26+11:00, PR-C, task 3. Base `5d4106922`. BI-052, BI-055 and BI-063 are archived on `main`. The sessions that own bi-055-inject-the-clock, bi-065-log-through-pino, the import sorting in #886, the intake query organisation and the folder grouping were told the PR is opening. bi-055-inject-the-clock answered that it has no open branch on intake tests, that draft #901 is superseded by #903 and left for Mitch to close, and asked that its three `TODO(#931)` and `TODO(#902)` comments survive; the two in unit files are unchanged.

The codemod converted all 150 files: 143 unit and 7 policy. By hand afterwards:

- Four files with subtests, below.
- 17 test callbacks lost a context parameter nothing reads once `t.mock` became `vi`, in `credential-command-channel.test.ts`, `shared-vm-startup.test.ts`, `connection-status.test.ts`, `clock.test.ts`, `clocks.test.ts` and `startup-owner.test.ts`.
- `claude-transcripts.test.ts` types its helper's context as `TestHooks`, since the Vitest context has no `after`.

Case lists, base against converted, under the `quick` profile. Policy is equal at 62 cases in 7 files. Unit is equal with the mapping at 1,329 cases in 143 files, 466 entries applied; the base has 2,356 rows. Before round 1 it was 1,334: the clock file then had five cases that only checked the case before them. The 139 files without subtests are equal with no mapping.

| File                                                                   | Old rows | New rows | What the mapping says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/inventory/transport.test.ts`                                      | 36       | 35       | One parent dropped. It bound a listener, looped over its subtests and closed the listener. The subtests are cases of a `describe` with its name; the listener is bound in `beforeAll` and closed in `afterAll`.                                                                                                                                                                                                                                                                                                                                              |
| `src/research/research-protocol.test.ts`                               | 18       | 16       | Two parents dropped. Each only looped over its subtests, which are cases of a `describe` with its name.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/agents/shared-vm/credentials/shared-vm-credential-intent.test.ts` | 119      | 26       | One looping parent dropped, as above. 92 `stopped after step N` rows dropped: `everyStop` started one subtest per step until the change finished. Each step now runs in a `cleanupScope` inside its parent case, which keeps the step's own guest directory and its removal, and a failed step throws `the invariants failed after a stop at step N` with the assertion as its cause. The four rollback parents become `stopped at every step of the import`, beside `stopped before the import started`, and keep the parent's check of how many steps ran. |
| `tests/app/clocks.test.ts`                                             | 1,145    | 214      | Four `inside` rows dropped: each parent ran one subtest and then asserted what its end put back. The parent is now one case with the subtest's body, and it makes that assertion in the last cleanup it registers, which runs after the helpers' own. The sequence parent is dropped: it started the seeds and checked each one's end, and each seed is now a case that makes that check in its last cleanup. 926 `sub` rows dropped, in 361 entries: a nested stretch is a `cleanupScope` inside its seed, checked by the same `endSub` step.               |

Departures from the plan:

- **`cleanupScope` is new in `test-kit`.** The plan folded every subtest into a case. A subtest started while its parent runs cannot be one, because Vitest collects before it runs. Two files need the same thing, so it is one helper with its own tests. `design.md` now says so.
- **A mapping entry can drop several rows of one name.** The seeded clock sequence lists `sub` up to nine times under one path. An entry with `"rows": n` drops exactly `n`; any other count is an error, and so is `rows` on an entry that does not drop. The comparator's tests cover each.
- **The clock helpers' nesting test no longer nests real tests.** Its top level is still a real test, whose end its own last cleanup checks. Below that, a stretch ends when its cleanup scope does. `testCleanup` is what turns either into the helper's `after`, and it has its own tests under both runners.
- **`ui-events-channel.test.ts` needed no change.** Its suite's 5-second timeout is each case's deadline under Vitest, which is what the suite relied on.
- **The collection check needed no change.** PR-A already follows intake's scripts by owner. Three mutations show it: the unit project taking policy files (`runs a file more than once`), the policy project without `tests/` (`none of ... runs`), and `test:unit` naming the policy project (`more than one of ... runs`).
- **The fast baseline sets two pairs of report names**, as `design.md` now says. `reporting()` reads `TEST_VITEST_JUNIT` for Vitest's JUnit reporter. Run locally with all four set, the aggregate `test` wrote a JUnit file of 150 suites and 1,411 cases and a case list of 150 files, 7 of them policy, with no invalid row.
- **Six tooling tests read intake's unit scripts as built-in-runner scripts.** `intake-suites.test.mjs` drives the suite reporter through `test:pg`, which is still on that runner. `intake-placement.test.mjs` expects three built-in scripts and checks the two projects' deadline, guard and one-suite rule. `test-scripts.test.mjs` reads the unit and policy scripts through their projects. `test-placement.test.mjs` runs every built-in guard control through the test kit's command, the one package script that still runs unit files under that runner. `node-packages-vitest.test.mjs` and `run-test-files.test.mjs` expect the new owners, and the first gains a run of intake's real projects over one file of each kind.
- **Two workflow script tests read the same scripts.** `test_ci_paths.py` finds the files a Vitest script collects by asking the ownership list which project owns each test file, so the check that `test:policy` keeps the three required source audits still reads real files, and it now also shows a script on the wrong project missing all three. `test_shard_rollups.py` expects the JUnit names only on the built-in-runner scripts.

Launcher, on converted files: three files give three `test-file pass ... runner=vitest` lines. With a name pattern that matches one case of one file, the other file still gets its line with `passed=0`, and the run passes. A pattern that matches nothing fails with `the name pattern ran no case`. One integration file through `pnpm db:intake test:files` still passes under `runner=node:test`.

Mutations, each restored from a backup copy and compared byte for byte:

- Mock: with ordinary reads given the extended deadline in `src/inventory/transport.ts`, `only the active credential health reads receive the extended transport deadline` fails on the values its `AbortSignal.timeout` spy recorded.
- Fake timers: with the probe deadline doubled in `src/header/connection.ts`, the two cases that advance a fake `setTimeout` by the deadline time out.

Coverage: `pnpm coverage intake-server` passes and its covered-file list equals `main`'s, 494 files (the `coverage-intake` artifact of run 49531160620 on `5d4106922`).

Timing, locally on a busy machine: the unit tier took 45 s under the built-in runner and 34 s under Vitest with the `quick` profile, and 55 s under Vitest with the `ci` profile against a 168 s gate. The speed report on the `ci` run names two files over the 2.6 s file budget, `credential-versions.test.ts` and `credential-command.claude-versions.test.ts`. Both are slower still in the base run's JUnit on this machine, so CI's own run decides. The executed-tuple lines the deep workflow reads from the log come through Vitest unchanged: 15 lines before and after.

Deep profile, locally: 1,508 of 1,511 unit cases pass in 539 s. The three that fail are the `fast-check: sequences of Review events` cases of `synthetic-lead.sequence.test.ts`, each stopped at the 60-second deadline. The deadline is the one the built-in runner had, and `main`'s deep run passes them in 38 to 46 s (run 49534968447). On this machine, at a load of 11 to 33 from other work, one of them took 59.7 s under the built-in runner alone. A profile of the file's seeded cases under each runner, guard included, shows the worker busy for 9.1 s under Vitest and 13.2 s under the built-in runner, so the conversion does not slow them. Most of that time is the placement guard resolving the real path of each file call. The pull request changes `test-kit`, so the Deep workflow runs on it and decides.

#### Adversarial pass before round 1 (PR-C)

2026-12-16T00:43:26+11:00, PR-C, task 3. Made on the working tree that became the PR's first commit.

- **A clock helper that never restores.** With `useClock` registering nothing, 177 of the rewritten file's 219 cases fail, three of the four `after it ends` cases among them. The fourth passes, rightly: its clock ended with the `withClock` around it, which is what it tests.
- **A cleanup scope that runs nothing.** 174 clock cases fail at `endSub`, and the helper's own four tests fail.
- **A file under two projects, under none, or a script on the wrong project.** The three collection mutations above; each fails the check.
- **A unit or policy file that writes beside itself, in intake's real projects.** Refused in both, and neither project collects an integration or functional file.
- **A failed step that hides its assertion.** A probe file shows Vitest printing the step's error and `Caused by:` the assertion.
- **A pair run alone.** An `after it ends` case selected by a name filter fails with `clock_not_installed`, since nothing installed a clock before it. It cannot pass wrongly. Left as it is, as `test-kit`'s pairs are.
- **A mapping that hides a lost case.** `rows` drops only rows of one exact name, and only that many.
- **An old commit measured by the new fast job.** A commit whose fast suite is on the built-in runner reads only its own two names.

Found and fixed during the pass: nothing beyond the items above.

#### Round 1 (PR-C)

2026-12-16T01:33:21+11:00, PR-C, task 3. gpt-6.2-sol, read-only, on `903b2727e`. One blocking finding and three others. All four are fixed.

1. **Blocking: a seed of the clock test selected alone passed without its end check.** Each seed left its `endTest` check for the next case, so `--name-pattern='seed 1$'` ran the seed and skipped the check, and the last case alone passed on nothing. Fixed: a seed registers the check as its last cleanup. The clock helpers register through `testCleanup`, which runs cleanup in registration order, so the check runs after theirs, in the same case. The four `inside` and `after it ends` pairs became single cases the same way, which also removes the pair that failed when its second half was selected alone. With `useClock` registering nothing, one seed selected by name fails, and the whole file fails 203 of 214: every seed and three of the four single cases. The fourth passes, rightly, as before.
2. **The codemod faked a timer's setter and left its clear function real.** The built-in runner fakes `clearTimeout` with `setTimeout`; Vitest fakes only what `toFake` lists. A cleared fake timer therefore still fired. No assertion depended on it today. Fixed in the codemod, which adds each faked setter's clear function, with a test, and in the eight calls it had converted, in four files.
3. **`cleanupScope` lost the work's error when its cleanup also failed.** It now throws an `AggregateError` of both, with the work's error as its cause, and has a test.
4. **The codemod renamed a file's own `after` helper to `afterAll`**, in `synthetic-lead-state.test.ts`. It now renames `before` and `after` only when the file imports them from the runner, with a test, and the helper has its name back. A search of every converted file in the four packages for `beforeAll(` or `afterAll(` without the import found only that file.

Found by my own rerun, not the review: `903b2727e` fails one tooling test. The assertion I added to `test_shard_rollups.py` spelled a runner command in a string, which `direct-runner-calls.test.mjs` reads as a call outside the launcher. I had run the tooling suite before that edit and not after. The assertion now checks the script's first word. Every check was rerun on the final tree before the fix commit.

Impact check of the fixes, before round 2:

- **Readers.** `cleanupScope` is used by the credential-intent file's `everyStop`, which wraps a failed step's error as a cause, and by the clock file's nested stretches. Both still get the work's error alone when cleanup succeeds. The codemod's readers are its tests and PR-D and PR-E, which run it next.
- **Siblings, by search.** `git grep -n -i "after it ends\|the next case\|second asserts\|consecutive cases"` over tests and guides: the clock file (fixed), and `test-kit/tests/unit/local/owned-cleanup.test.ts`, whose pairs come from PR-A. There the second case of a pair asserts on what the first left, so alone it fails; no check can be skipped silently, and it stays. `git grep -n toFake` outside the frontend: eleven calls, the eight with a setter fixed and three that fake only `Date`.
- **Order.** The end check must be registered after every `useClock` call of its case; each case registers it as its last statement. Registered earlier, it would run before a later helper's cleanup and fail, not pass.
- **Case list.** Rebuilt: the mapping drops the four `inside` rows and the sequence parent in place of renaming five parents. Equal at 1,329 cases, 466 entries.

#### Round 2 (PR-C)

2026-12-16T01:54:01+11:00, PR-C, task 3. gpt-6.2-sol, read-only, on `f655409d0`. No blocking finding. It confirmed the four fixes of round 1 in the files and that the reworded assertion passes the direct-runner rule.

Two low notes, both limits of the codemod on input that no file has, and both more cases of round 1's two codemod classes:

- The clearer check compares quoted text. A comment naming `'clearTimeout'` inside the list stops the insertion, and a clearer already listed in the other quote style is added twice.
- In a file that imports `after` from the runner, an object method declared as `after() {}` is renamed with the hook.

Neither is fixed. The five timer lists and every `before` and `after` in the integration and functional files still to convert were searched: none has a comment or mixed quotes in a timer list, and none declares such a method. Task 6.1 removes the codemod once those files are converted, so the limits end with it and are not known issues. PR-D and PR-E read the converted timer lists and hook names in their diffs, as this PR's review did.

#### CI timing and the deep comparison (PR-C)

2026-12-16T02:14:15+11:00, PR-C, task 3.5. From CI on `eb028782d` (runs 49569025982 and 49569025595), against `main`'s runs on `5d4106922` under the built-in runner (49531160669 and 49534968447). Every check passed.

| Run                                                              | Built-in runner       | Vitest                           |
| ---------------------------------------------------------------- | --------------------- | -------------------------------- |
| `test:unit`, timed whole, `ci` profile                           | 127.2 s               | 65.0 s                           |
| `Intake Tests / Unit` job                                        | 2 min 36 s            | 1 min 35 s                       |
| `Intake Tests / Policy` job                                      | 34 s                  | 27 s                             |
| Deep `Intake unit` job                                           | 7 min 39 s            | 5 min 18 s; the run itself 290 s |
| The three `fast-check: sequences of Review events` cases, `deep` | 44.4, 46.4 and 38.2 s | 32.4, 33.8 and 29.0 s            |

- **Gate.** `intake-server test:unit` is re-based from 168 s to 130 s, twice the measured run. CI's own report replayed against the new gate passes at 64.95 s. The two files over the 2.6 s file budget in that report, `projection-gate.service.test.ts` at 3.02 s and `dispatcher-client.test.ts` at 2.71 s, are the ones already allowed under #643. The two credential files that were over it locally are not over it in CI.
- **Deep.** The three seeded cases that stopped at the deadline on the loaded machine pass in CI with about half the deadline to spare, faster than under the built-in runner. The deep unit run has 143 files and 1,506 cases.
- **Executed tuples.** The deep unit log carries the same 15 harness and variant pairs as `main`'s, each on the `deep` profile with the same count. The ten seeded ones have the same tuples. The five fast-check ones differ, as they do between any two runs: fast-check draws a new seed each time and prints it for replay.

#### The deep unit run's case deadline (PR-C)

2026-12-16T02:29:25+11:00, PR-C, task 3. On `75b6956c6`, whose only changes since the green `eb028782d` are the notes, a task box and the gate value, the Deep workflow's `Intake unit` job failed (run 49573804771): the three `fast-check: sequences of Review events` cases stopped at 60 s, and the run took 500 s against 290 s.

- **Cause.** That runner's disk was slow. Between the two runs, the cases that compute ran at the same speed (the child lifecycle sequence 47.4 and 49.9 s, the raw-output properties within 8 percent), and the ones that write files ran 1.7 to 3.4 times slower: `synthetic-lead.resume.test.ts` 21.7 and 36.0 s, the credential-intent file 5.2 and 9.2 s. The three cases write a checkpoint at every step, ten times as many steps as under `ci`.
- **Not new with Vitest.** The 60-second deadline is the built-in runner's, and those cases took 38 to 46 s under it on `main`. A disk this slow would have stopped them there too. I had read the first green run as settling it; one run does not.
- **Fix.** `deep.yml` gives the intake unit run a five-minute case deadline, as it gives the frontend run a longer one for the same reason. The collection check refused any argument after a script's name in a workflow. It now reads `--testTimeout` after a script that is a single Vitest run, since pnpm hands the argument to a script's last command, and still refuses it elsewhere and refuses anything after it. A 1 ms deadline passed the same way fails 627 cases, which shows the argument reaches Vitest and overrides the project's deadline.
- **Not done.** The projects' own deadline stays 60 s, so the `ci` and `quick` runs are unchanged.

Adversarial pass on it, before round 3: the deadline followed by `--project policy` or `-t name`, written with a space or with a word for its value, and passed to a script that ends in the kept file's built-in-runner command are each refused by the check, with tests. With the check reading the deadline for any script, the last of those tests fails; the file was restored from a copy. The intake `test` script is also a single Vitest run, so the check would read a deadline there too, which pnpm would hand to Vitest. Nothing found.

#### Round 3 (PR-C)

2026-12-16T02:36:27+11:00, PR-C, task 3. gpt-6.2-sol, read-only, on `79873095f`, covering the three commits since round 2. No blocking finding. It confirmed that the only workflow call read differently is the deep intake unit one, whose script is a direct Vitest run.

One low note, fixed: a quoted word after a script call passed the check, which took its opening quote for the end of a quoted command around the call. A file filter written as `"x.test.ts"` after the call, or after the deadline, was therefore read as no argument. That is older than this PR: the check has accepted a quote there since PR-A. A quote now ends the call only when the text before the call, on its line, leaves that quote open, as `time-runs.cjs "…" "name=pnpm … test:unit"` does. Tests cover a double- and a single-quoted filter, one after the deadline, and a line with a closed quote earlier on it. The real workflows still pass the check.

This fix landed after round 3 and was not reviewed again; the loop is capped here, at three rounds, with nothing blocking in the last two.

### PR-D: intake integration

2026-12-16T03:30:11+11:00, PR-D, task 4. Base `3a694927a`, whose tier reports `pnpm tier:reports` took from `main`'s own run (49583187265): 1,052 cases in 121 integration files.

The codemod converted all 121 files. By hand afterwards:

- `session-continuation-groups.integration.test.ts`, the one file with subtests. Its parent case looped over seeded subtests, counted the ones that started and reported the count in `finally`. It is now a `describe` with that name: the seeded cases are generated as the file loads, from the same generator in the same order, and the count and its report moved to `afterAll`. The mapping drops the parent's one row. The parent's 300-second deadline (3,000 under `deep`) covered every case together; each case now has the project's 60 seconds, or none where the deep workflow passes `--timeout=none`.
- `server.refusal.integration.test.ts`: one `t.mock.method` whose target is a cast, which the codemod does not read, became `vi.spyOn(...).mockImplementation(...)`.
- Five `t.diagnostic` lines in three files write the same text to standard output. Three test callbacks lost the context parameter nothing else read.
- `agent-settings.integration.test.ts` typed a helper's context inline as the built-in runner's; it takes `TestHooks`.

Departures from the plan:

- **`TestHooks.after` takes async hooks.** Eight call sites pass `{ after: own }`, the `own` of `ownedResources`, as a context, to `formedBatch` and `matchFixture`. Both helpers now take `TestHooks`, since a functional file still passes the built-in runner's context and an integration file Vitest's. `own` takes only functions that return a promise, so `TestHooks.after` is typed that way; `testCleanup` passes a hook on unchanged, and either taker awaits what it returns. `ownedResources` takes `TestHooks` itself and drops its cast. No runtime change: the test kit's own tests pass as they were.
- **The no-sweep switch is read by the project list, not by the setup.** A test of the setup itself must import the database support, which the placement check refuses in a unit file. `vitestProjects` leaves the project's `globalSetup` out when `INTAKE_TEST_NO_SWEEP` is set, and a tooling probe runs the real `integration` project both ways. `design.md` says so.
- **The shard report reads Vitest's JUnit as it is.** The plan expected a change. It labels a case by `classname` and `name`, which Vitest fills with the file and the `>`-joined path. A fixture holds it.
- **`--maxWorkers` is in the script.** `test:pg` passes `--maxWorkers=${INTAKE_TEST_CONCURRENCY:-4}`, as it passed `--test-concurrency`. The collection check reads that argument as one that selects no file.
- **The suite-reporter probe moved to the serial functional script**, the nearest script still on the built-in runner. Each probe starts a process, as a functional file must.

Run locally through the launcher, against the disposable test server: 24 of the converted files, every one changed by hand among them, 290 cases, all passing, with a functional file (7 cases) beside them in two of the selections. One selection used the media runner's own arguments (`--no-sweep --concurrency=1`) and swept nothing. The shared development server is not running here, so `run-media-pg.cjs` itself was not run.

The new rollup, run on the base's real shard reports with the current collection list beside each: both tiers reconcile, 121 integration files in four shards and 118 functional files in five.

#### Adversarial pass before round 1 (PR-D)

2026-12-16T03:30:11+11:00, PR-D, task 4. What the change does: moves 121 files to Vitest; adds the `integration` project with the sweep as its global setup; moves `test:pg`; names each shard report for both runners and uploads the collection list; makes the rollup hold the shards to the tier's files; reads the integration speed input from Vitest's JSON.

- **A child process in an integration file.** A probe in the real `integration` project writes beside itself (allowed) and starts a child inside a `try` (refused, and the file fails). Passes.
- **The sweep.** The same probe shows the setup runs before the file, and does not with the switch set. With `vitestProjects` ignoring the switch the probe fails; restored from a copy and compared.
- **A shard run twice, a shard left out, another tier's file, no case list, no collection list, lists that differ between shards, unreadable lists.** Each fails the rollup, with a test. With the duplicate check off, and separately with the missing-file check off, the tests fail; restored from a copy and compared.
- **A commit from before `--list`.** The shard step skips the list, and the rollup then failed with "No shard uploaded a collection list". I took that as acceptable for a tier baseline of an old commit. Round 1 did not: see below.
- **Both report names set on every shard.** A built-in tier reads `INTAKE_TEST_*` and a Vitest tier `TEST_*`. Nothing in either tier starts the other runner, so neither writes the file twice.
- **The seeded group cases.** Labels come from the generator at load, so a name filter still finds one case; a filtered run reports the cases that started, as before (#727). A failing case no longer stops at a shared parent deadline.
- **`{ after: own }`.** `testCleanup` gives `own` the hook unchanged; `own` awaits it. `match.integration.test.ts`, which uses it six times, passes.
- **Speed report.** Four Vitest reports for one package add up in one table; tried with two.

Found and fixed in the pass: my first version of the `TestHooks` change wrapped each hook in an async function, which the test kit's own test of the built-in path refuses (it holds that each hook is registered itself). It is now a type change only.

Not covered: the full tier, which runs in CI only; the shard split, which the rollup's new check proves in CI; the deep workflow's integration jobs, dispatched on the PR's head under task 4.5.

#### Round 1 (PR-D)

2026-12-16T03:43:40+11:00, PR-D, task 4. gpt-6.2-sol on `211a72a52`. One blocking finding, two low ones. All three fixed.

1. **Blocking: a tier baseline of an older commit went red though every shard passed.** I had seen this in the pass and wrongly accepted it; `TESTING.md` promises a baseline run that succeeds when its tests do. Each shard now records `collection: uploaded` or `unsupported` in `shard.json`. The rollup skips the file check, and says so in the summary, only for a baseline run in which every shard says `unsupported` and none uploaded a list. Outside a baseline the workflow measures its own commit, which has the list, so a missing one still fails.
2. Low: a case-list row holding only a file counted as evidence the file ran. A row must now have the reporters' shape: a file, a name path, a type and an outcome. Anything else makes the shard's list unreadable.
3. Low: a baseline of a commit whose integration tier wrote JUnit alone lost its speed table. The speed step takes each shard's Vitest JSON, or its JUnit when there is none.

Impact check of the fixes:

- **Readers of `shard.json`**, by `grep -rn "shard.json" .github tooling`: `shard_report.py` (name, and now `collection`), `tier_baseline.py` (`sha` only) and `tier_reports.py` (copies the file). A new key breaks none.
- **Siblings.** Both rollups get `BASELINE`; the functional one has the same exemption through the same function. The speed step exists only for the integration tier; the functional tier has none.
- **What the exemption lets through.** Tried: a baseline in which one shard says `uploaded` and lost its list (fails), a baseline in which a shard says `unsupported` and a list is there (held to the list), a shard with no `shard.json` (already an error of its own, and not counted as unsupported), a non-baseline run with every shard `unsupported` (fails). Each has a test except the third, which the existing missing-metadata test covers.
- **Row validation.** The real base reports for both tiers still reconcile, so the built-in reporter's rows pass it; the Vitest reporter's rows are held by the launcher runs. Skipped rows count, as before: a file whose cases all skip was still run.
- **Order.** The list is now written before `shard.json`, so the metadata can say whether it was. Nothing reads either between the two.

Mutations of the exemption (applied outside a baseline; one unsupported shard enough) each fail a test. On real reports: the base's four integration shards with the list removed and marked unsupported pass as a baseline and fail otherwise.

#### Round 2 (PR-D)

2026-12-16T03:53:43+11:00, PR-D, task 4. gpt-6.2-sol on `cefba5d44`. One finding it called blocking, two low ones.

1. **Not fixed, and not blocking: `pnpm tier:reports <head>` with no `--workflow-ref` cannot collect this PR's head before it merges.** A head commit is measured by a baseline run, which uses `main`'s workflow unless told otherwise. `main`'s workflow names the integration reports for the built-in runner only, so the converted tier would pass and write none. The reviewer proposed reading the old names in the Vitest configuration too. I left it: `--workflow-ref <branch>` is the documented way to measure with a branch's own workflow and task 4.4 uses it; the gap closes when this PR merges, since `main`'s workflow then sets both pairs, and it reopens for no later commit. A fallback would be code to remove again in PR-E, and it would make any Vitest run started under a functional shard append to that shard's case list. PR-E has the same window for the functional names, and task 5.4 says to pass `--workflow-ref` there too.
2. Low, fixed: a shard with reports and no `shard.json` was left out of the "every shard says unsupported" test, so three declarations could exempt four shards. Every report directory must now say so.
3. Low, fixed: the case-list reader split rows with `splitlines()`, which also splits inside a name that holds U+2028. It splits on the line feed the reporters write.

Impact check of the fixes: `predates_collection_list` and `inventory_files` are each called from one place, by `grep -n "predates_collection_list\|inventory_files(" .github/scripts`. A last line without a line feed, an empty file and blank lines still read as before: the blank-line skip is unchanged. A Windows line ending cannot occur, since both reporters write `\n`; if one did, `json.loads` accepts the trailing carriage return as whitespace.

#### Round 3 (PR-D)

2026-12-16T03:58:29+11:00, PR-D, task 4. gpt-6.2-sol on `b1980b565`. No blocking finding. The loop stops here, at its cap of three rounds. Two low notes, both fixed in a commit no round has read:

1. `tier_baseline.py` reads case lists with the same `splitlines()` round 2 removed from the rollup. This is the sibling I should have found then: my search covered the two functions I changed and not the other readers of the format. `grep -rn "splitlines()" .github/scripts` now finds only a docstring split in `tier_reports.py`. The baseline reader splits on the line feed and skips the empty last piece.
2. A list or `shard.json` that is not UTF-8 raised before the rollup could publish. The three readers treat it as unreadable, so the rollup names the shard and a baseline gets no exemption from it.

#### In CI, and the merge of `main` (PR-D)

2026-12-16T04:34:28+11:00, PR-D, tasks 4.4 and 4.5.

**Case lists.** `pnpm tier:reports 317c21ef2 --workflow-ref test/node-tests-on-vitest-intake-integration` ran a baseline (run 49596759211). Integration, base `3a694927a` against `317c21ef2`: equal with the mapping, 1,051 cases in 121 files, one entry applied, the group file's parent. All four shards passed, each uploaded the collection list, and the rollup reconciled their files: 31, 30, 30 and 30.

**Timing.** Shard jobs, base then converted, in seconds: 423, 376, 198, 454 (1,451 in all) against 165, 381, 403, 432 (1,381). Summed test time in the JUnit files: 3,635 against 3,515. No real change; Vitest splits the files differently, so single shards moved.

**Functional, same run.** Unconverted. One case failed in shard 1/4 with `write EPIPE`: `media.functional.test.ts`, "opaque input handle locks digests…". It passed in the base's run on the same functional code. Filed as #952, Low. Every other functional case has the base's outcome.

**Deep.** Dispatched on the branch at `317c21ef2` (run 49600109858): all ten jobs passed, among them the three integration files it runs at depth under `--timeout=none`: the group continuations (941 s), session continuation (1,075 s) and match (443 s).

**Selections.** `run-media-pg.cjs` on the shared development server, which was running after all: `capacity` in `inputs` ran 2 of the file's 7 cases, so the name filter reaches Vitest; `research` ran 8; `startup`, a functional file, ran 1. None swept. Mixed selections through `test:files` are in the local runs above.

**The merge of `main`.** `main` gained #947 (logging through Pino) after round 3. It conflicted in five files. Resolved by hand:

- `intake-server/package.json`: `test:pg` stays the Vitest run. #947 added `--import ./tests/support/quiet-logs.ts` to the built-in scripts; under Vitest that file is a project setup file.
- `node-projects.cjs`: `projectConfig` takes both `globalSetup` and #947's `setupFiles`, and the `integration` project gets `INTAKE_SETUP`, as `unit` and `policy` did, so an integration file that captures no logging writes none.
- Three integration files #947 changed, and two it added (`worker.log-context`, `log-contract`), still on the built-in runner there: taken from `main` and converted again by the codemod. By hand: the same `vi.spyOn` in `server.refusal`, and `TestContext` to `TestHooks` in `log-contract`.
- The sweep probe's stand-in package gained an empty `quiet-logs.ts`, since the project now loads one.

The tier is 123 files. On the merged tree: typecheck, format, every lint, Python 146, tooling 53 of 53, the collection check (275 intake files on Vitest, 118 on the built-in runner), the fast suite (1,471 intake cases), and those five files with a logging functional file through the launcher: 98 integration cases and 5 functional, all passing. No review round has read the merge.

### PR-E: intake functional

2026-12-16T05:42:39+11:00, PR-E, task 5. Base `3c1f73726`, whose tier reports `pnpm tier:reports` took from `main`'s own run (49609483605): 1,245 cases in 118 functional files, 19 of them skipped.

The codemod converted 109 files: 105 functional and the 4 serial ones. The nine `vm-mounted` files are unchanged. By hand afterwards:

- **Subtests, in six files.** Five parents only looped over a fixed table. Each is now a `describe` with the parent's name, and its subtests are cases with their own names: two in `shared-vm-credential-command` (52 cases), one in `shared-vm-lanes` (12), one in `shared-vm-policy` (2) and one in `child.lifecycle` (5). The lanes parent imported the keeper's container specs once; each case imports them. The policy parent's 60-second deadline is on each case. Three parents did work their subtests shared (a paired bridge, a held key, a retained manifest), so each subtest is a `testStep` of the case: four in `credential-process` (5 rows), two in `shared-vm/model-catalog` (5) and one in `shared-vm-policy` (4). The mapping has 19 entries: the five parents, and the 14 step rows.
- **Conditional skips.** The built-in runner takes `skip: 'reason'`; Vitest takes a boolean. Fourteen options and five skip variables in twelve files keep their condition, with the reason in a comment beside it.
- **Mocks and diagnostics.** `t.mock.reset()` in `child-differential` and `child.lifecycle` (nine places) became `vi.restoreAllMocks()` with `vi.useRealTimers()`. Three `t.diagnostic` lines write the same text to standard output. `stale-slots` reads a spy's first result from `mock.results`.
- **Types.** Helpers that took the built-in runner's context take `TestHooks`. Test callbacks and four helpers lost a context parameter nothing else read.

Departures from the plan:

- **`testStep` is new in `test-kit`.** It is a named `cleanupScope` given the test's context: the error of a failed step names the step and carries the assertion as its cause. Three parents need it, at seven places, so it is one helper with its own two tests. A case stops at its first failed step, where the built-in runner ran the later subtests too.
- **The shard job joins the mounted report, not `test:process:serial`.** The plan had the script run the mounted files and then join the two reports. A script is `a && b && c`, so a failed mounted run would skip the join and leave its failed cases out of the report. `test:process:mounted` writes its case list and JUnit beside the job's own, with `.mounted` added to each name, and a step of the shard job that runs whatever the tests did joins them with `tooling/test-placement/merge-reports.cjs` before the upload. The step is skipped on a measured commit from before the tool. `design.md` says so.
- **The static placement check gives the nine files to `test:process:serial`.** The plan added `test:process:mounted` to the check's owner list. That list is the scripts a workflow names, and no workflow names the mounted script. The check now follows `pnpm run` from an owning script into the script it calls, takes the kept files out of the Vitest globs, and expects the serial script for them. Its fixture shows a mounted file owned once, by no script when the call is removed or the file is left out, and by two when a second script names it.
- **The baseline verifier reads the runner from the tier scripts.** It asked whether the measured `package.json` named `INTAKE_TEST_INVENTORY`. The mounted script still does, so nothing changes today, but a commit whose tier scripts all run Vitest now counts as writing the case list whether or not any script names the variable.

The functional rule under Vitest: the shared runner counts a file's cases that ran to a pass or a failure and hands the count to the intake policy, which fails a functional file that ran a case and started no process or worker. A file asked for a verdict with no count still fails, so the rule cannot pass unchecked. Fixtures run through the real `functional` and `functional-serial` projects: a case starting nothing fails its file while the case itself passes; one starting a process passes; a file whose cases skip, by `test.skip`, by option or as they run, passes; a failing case does not hide the verdict; and a name filter lifts it.

Local runs, on the working tree before the commit, against `bench-intake-test-pg`: 32 files through the launcher in one selection (every hand-converted file, the four serial files and two mounted ones). 31 passed. `dev-environment.functional.serial.test.ts` failed one case once, its dev API child exiting 1 on `SIGTERM`; the child runs with an environment of its own, and the file passed 3 of 3 alone, twice. `decoder-runner.resources` skipped its four cases because the probe image does not build on this machine. The four files whose parents became `describe` groups then ran again: 36, 68, 48 and 26 cases, which is the base's count less the dropped rows.

**The merge of `main`.** `main` gained #953 (media and processing log through Pino) after the first commit. It conflicted in `decoder-admission.functional.test.ts` and `lot-groups.functional.test.ts`, where it swapped `recordingLog` for `capturedLog(t)`. Each took `main`'s file and the codemod ran on it again; the result differs from the first conversion only by `main`'s own lines. Two more functional files merged cleanly. All four pass through the launcher (10, 20, 45 and 4 cases), and the format check, lint, typecheck, tooling suite, Python tests, collection check and fast suite were run again on the merge.

**Adversarial pass before round 1 (PR-E).** Made on the working tree before the first commit. What was tried, and what it found:

- **The verdict's count.** A case counts when it ends in a pass or a failure. Tried: every case skipped three ways, a `todo`, a case failing before it starts anything, cases a `beforeAll` failure never ran, three files in one run, and a name filter. A skipped or unrun case is not counted; a failing one is, and its file has failed already. The policy is made per file, so one file's process cannot cover the next. Nothing to fix.
- **Children of a functional test.** Vitest sets `NODE_ENV` and `VITEST` in the worker, and a child that inherits the environment sees them. Searched `intake-server/src` for both names outside tests: no reader. `execArgv` is not inherited by `spawn`, so no child loads the guard.
- **The mounted files' report.** The rollup takes the tier's files from the collection list by suffix, so the nine are functional files and must be in exactly one shard's case list. They are in the serial shard's once the join runs, and the rollup fails if it did not. A file whose cases all skip is still listed, as the base's lists show. The join removes the `.mounted` file, so a second call adds nothing; with no report of the job's own it becomes the report. The join adds the mounted suites' counts to the counts on the Vitest report's root.
- **A failed serial file.** `test:process:serial` stops at the first command that fails, so the mounted files do not run and the rollup names them as missing, beside the failure. They ran regardless when the parallel shards owned them. Left as it is: the job has failed either way, and the script parser reads no other way to chain commands.
- **Who else starts these files.** Searched the workflows, `intake-server/scripts`, `tooling/dev`, `tooling/deployment` and `tests/qualification` for a direct `--test` call. The launcher's two steps, and the smoke scripts, which name only mounted files.
- **The static check following `pnpm run`.** A package whose aggregate calls its other owners would gain their files under two names. The repository's own check passes, and the fixture shows a file named in two scripts is reported. Found: the kept-file rule first applied to every package and sent `test-kit`'s kept file to a script it does not have; it is now intake's alone.
- **The no-sweep assignment.** Read only as the first word and only with the value `1`; any other assignment stops the check, and the same word later in the command is an argument it refuses.
- **Sharding.** Vitest splits files by its own order, not by duration, so a functional shard may run longer than the built-in runner's did. CI's timing will show it; the job limit is 20 minutes.

2026-12-16T07:24:52+11:00, PR-E, task 5.4. The case lists from CI, base against head. The base is `main` at `d77690e4b`, from its own CI run (49628737202); the head is `ecaf16c5d`, from a baseline run on this branch's workflow (49635721874).

- **Functional.** Equal with the 19 reviewed mapping entries: the base's 1,248 cases in 118 files are the head's 1,229, the difference being the 5 looping parents that became `describe` groups and the 14 subtests that became steps. 19 cases skip on both sides. Every file is in exactly one shard. The nine mounted files were spread over the four parallel shards on the base and are all in the serial job on the head, joined to its report.
- **Integration.** The same 1,134 cases in 123 files. One outcome differs: `provider-status.service.integration.test.ts` failed its deadline case in shard 3, which is [#659](https://github.com/MitchReyno/InvenTree-Importer/issues/659). This PR does not touch that file.
- **Timing**, job wall time in seconds. Parallel shards 1 to 4: 571, 389, 667, 576 on the base and 387, 446, 620, 337 on the head. Serial: 248 on the base and 278 on the head, now with the nine mounted files, against a 20-minute limit.

2026-12-16T07:24:52+11:00, PR-E, task 5.5.

- **Deep** on `ecaf16c5d` (run 49635705190): all ten jobs passed, the two functional ones through the launcher on Vitest.
- **Contention check**, this checkout at `ecaf16c5d` against a checkout of `9f6d56d63`. `inbox.functional.test.ts` ran on Vitest here and `media-executor.functional.test.ts` on the built-in runner there; each case arrived on its own socket and the check exited 0.
- **Replay** of `3c1f73726`, from before the conversion, through this branch's baseline workflow (run 49627145789): passed, with 1,245 cases in 118 files, the same list its own run on `main` gave, and each of the nine files in exactly one shard. The head's replay is the run under task 5.4.

**Round 1 (PR-E, commit `897115c47`).** 2026-12-16T06:19:01+11:00. gpt-6.2-sol, read-only. One blocking finding, two not.

1. Blocking, fixed. A `testStep` whose test times out never returns, so `cleanupScope` never ran the step's cleanup; the built-in runner ran a cancelled subtest's. Reached when a step stalls past its case's deadline, as the malformed-opening case in `shared-vm-policy` would with its listener and two sockets. `cleanupScope` now takes the test's context and registers the step's cleanup with the runner as well. The cleanup takes its hooks as it starts, so it runs once whichever end comes first. Under Vitest the hook goes straight to `onTestFinished`, which runs last-registered first, so it runs before what the test registered earlier, as a subtest's cleanup ran before its parent's. `testStep` takes the context first: `testStep(t, name, work)`.
2. Not blocking, fixed. The Functional speed report read each shard's JUnit only, and Vitest's JUnit has no `file` attribute, so the 109 converted files would have had no timing. The step now passes each shard's Vitest report and its JUnit. On the base's four integration shards the report is byte-identical with and without the JUnit beside the Vitest report, so nothing is counted twice.
3. Not blocking, fixed. A mounted JUnit report cut short lost its cases in the join, which then deleted it. The join now fails and leaves that file as it was written, to be uploaded.

Impact check of the fixes, before round 2:

- **Readers.** Search: `grep -rn "cleanupScope(\|testStep(" --include=*.ts` over the four packages. Ten matches. The seven `testStep` calls (four in `credential-process`, two in `shared-vm/model-catalog`, one in `shared-vm-policy`) now pass their test's context. `everyStop` in `shared-vm-credential-intent.test.ts` is the same case, a step owning a guest directory, so it takes its test's context and its eight callers pass it. The nested stretch in `tests/app/clocks.test.ts` does not: it holds no resource outside memory, and the file checks the exact order cleanup runs in. The tenth is `testStep`'s own call.
- **Order.** A step's hook is registered when the step starts. At a normal end it finds no hooks left. At a timeout it runs before the test's earlier `testCleanup` hooks.
- **State.** The hook list is emptied by whichever end runs first; a hook that throws still stops the rest, as before.
- **The join.** The case list joins before the JUnit is read, so a cut JUnit leaves the case list joined and the JUnit pair untouched; the step fails the job.
- **The speed step.** A shard with no JUnit is passed over, as the old glob did. A commit from before Vitest has JUnit alone.

**Adversarial pass before round 2 (PR-E).** Tried: a step that never returns, under a Vitest-shaped context and a built-in-shaped one, and on the real runner in a case that times out; a step whose cleanup already ran; a context with neither registration (refused); the fix removed (three tests fail; restored from a copy and compared); a cut and an empty mounted JUnit; the speed report fed both reports of real shards. Found: the speed step named each shard's JUnit whether or not it existed, where the old glob skipped a shard without one; it now checks. Nothing else.

**The second merge of `main` (PR-E).** 2026-12-16T06:47:16+11:00. `main` gained `d77690e4b` (bi-065-log-through-pino PR-D), which changed twelve functional files. Nine conflicted, each in its import lines, and one also in a helper's context type; the resolutions keep `main`'s imports with the Vitest ones. Each of the twelve was compared with the codemod applied to `main`'s copy: the only differences are this PR's hand conversions (the `TestHooks` type, the steps, the two `describe` groups, one mock's parameter types). All twelve pass through the launcher.

**Round 2 (PR-E, commit `42d6a9411`).** 2026-12-16T06:33:16+11:00. gpt-6.2-sol, read-only. One blocking finding, one not.

1. Blocking, fixed. Round 1's fix still lost cleanup in two orders: a step that registers a hook after its test has ended (the hook stayed queued for ever), and a test that ends while the step's own cleanup is part-way through (the end returned at once, before the rest had run).
2. Not blocking, fixed. With no JUnit of the job's own, the join copied a mounted report cut short without reading it, then deleted it. It is now read as a whole document before either path.

Rounds 1 and 2 found the same class: the order of a step's events against its test's end. So the scope's rule is written down and tested as a rule, not one order at a time. **Once a scope has ended, by its step settling or its test ending, every hook registered with it runs exactly once, one at a time, in the order registered, and neither end is answered during a run.** `cleanupScope` keeps one run that both ends share; a hook that arrives during a run joins it, and one that arrives after starts another. `test-kit/cleanup-scope` in `CI_COUNTS` (300) generates sequences of registering quick and slow hooks, a slow hook finishing, the test ending and the step returning or throwing, and checks the rule. Against round 1's implementation it fails in the first 12 sequences, shrunk to a slow hook then a throw; so do the two hand-written orders.

Impact check of the fixes, before round 3:

- **Readers.** The same ten call sites as round 1; none depends on cleanup starting in the same turn the work returns, which now takes one turn more. `tests/app/clocks.test.ts` checks cleanup order through a scope and passes.
- **Siblings.** `testCleanup` hands hooks straight to the runner, which owns their order and its own end; it has no list of its own to lose.
- **State.** The hook list, `ended` and the run in progress. The run is cleared in the turn the list empties, so no hook can arrive between the last hook and the clearing. A hook that fails still empties the list. A hook that arrives after the end and fails is an unhandled rejection, which either runner reports.
- **The join.** `mergeJunit` reads the mounted report before it looks at the job's own, so both paths refuse a cut one.

**Adversarial pass before round 3 (PR-E).** Tried: 3,000 generated sequences under the deep profile; the two orders from the finding; a hook that registers another during a run; both ends waiting on a run whose hook fails; the round-1 implementation under the new tests (three fail; restored from a copy and compared); a cut mounted JUnit with and without the job's own. Found: an earlier draft cleared the run a turn after the list emptied, which left a gap a late hook could fall into; cleared in the same turn now. The generator registers no failing hooks; the scenario tests cover a failing hook.

**Round 3 (PR-E, commit `77c5de1cd`).** 2026-12-16T06:56:35+11:00. gpt-6.2-sol, read-only. No blocking finding; the loop stops here. Two that do not block:

1. Fixed after the round. An end could be answered while a late hook ran: a hook that arrived in the turn after a run cleared itself started a second run, which the end, already waiting on the first, did not see. No caller reaches it. Each end now waits until no run is left. A regression registers the late hook at each of eight microtask depths; it fails on the round-2 code at depth 1.
2. Left open as [#957](https://github.com/MitchReyno/InvenTree-Importer/issues/957), Low. The join finds the mounted report's closing tag as text, so a cut report with that text inside a comment passes for whole. The rollup still refuses the result.

The fix to 1 was made after the last round and is not read by one. Checked by the new regression, the sequence test under the deep profile (3,000 sequences) and the suites listed in the PR.

### PR-F: clean up and guides

2026-12-16T07:53:20+11:00, PR-F, task 6. A search of every file and export under `tooling/test-placement`, the intake support modules and scripts, the package scripts, the workflows and their Python, the coverage and budget tools, the lint rules and the guides found no whole module left without a user beyond the codemod. The reporters, the guard's built-in path and the launcher's built-in step still serve the nine mounted files, the test kit's kept file, an older checkout in the contention check, and replays of commits from before the conversion.

Removed:

- `tooling/vitest-codemod/` and its test.
- From the collection check's allowed arguments of a built-in command: `--test-global-setup`, `--experimental-test-coverage`, `--test-coverage-include` and `-exclude`, and a `--test-shard` set from the environment. No script carries them, and a script that did would now be refused; the check's test says so for each.
- Three exports of `node-projects.cjs` nothing imports: `KEPT_ON_NODE_TEST`, `projectConfig` and `projectsOf`.
- The coverage test's acceptance of the built-in runner's lcov destination.
- A placement test whose condition no package meets (a script naming `tests/policy/`).

Reworded: comments that described the move as under way, and the guides' sentences that gave the built-in runner as a package's runner (fake timers, the guard's loading, coverage, cleanup order).

Left, on purpose:

- `case-list.cjs` and its tests. Nothing in the repository runs it, but it is the only tool that compares case lists across runners, and the nine mounted files may yet move.
- The collection check's handling of a package with no projects and of unquoted recursive globs, and `test_ci_paths.py`'s reading of a built-in policy script: reached only by fixtures today, but each is a correct reading of a script shape, not a leftover of the move.
- Three names in `guard.mjs` that nothing uses (`VITEST_GUARDED`, `isGuardedVitestFile`, the `CAPABILITIES` export). They predate this change.

**Adversarial pass before round 1 (PR-F).** Tried: each removed export searched by whole word across the repository outside `openspec/`; each removed flag searched in every `package.json`; a script carrying each removed flag given to the collection check (refused); the mounted script and the test kit's script through the collection check and the static placement check (both pass); `git grep` for the codemod's path. Found nothing.

**Round 1 (PR-F, commit `003e20398`).** 2026-12-16T08:06:11+11:00. gpt-6.2-sol, read-only. No blocking finding. Three that do not block, all fixed after the round: the two coverage-filter flags had no refusal case of their own; BI-064's description still gave the old runner split in the present tense; and the comment in `quiet-logs.ts` claimed every test file, where a deployment script starts a mounted test without it.

**Round 1 (PR-Z, commit `ce52dcfbe`).** 2026-12-16T08:46:24+11:00. gpt-6.2-sol, read-only. One blocking finding, fixed: `bi-065-log-through-pino`'s proposal linked to this change by a path relative to its own directory, which the search for the old path (`changes/bi-064-node-tests-on-vitest`) did not match. The wider search, `bi-064-node-tests-on-vitest/` outside the archive directory, finds no other. One wording point fixed: BI-064's entry said every case-list comparison came from CI, where PR-C's was local.

## Plan review

### Adversarial pass before round 1 (2026-12-15)

Tried the plan against the tree at `8270c6df7` and the trial branch:

- The guard. `intake-server/TESTING.md` applies it to all six scripts, including the functional rule; the first draft wired it for unit and policy only. Fixed in the design.
- Concurrency. The shared runner fails a file with a concurrent case, and 27 files set `concurrency`. The conversion table now removes the option instead of leaving it open.
- App images. The image installs with `--prod`, so the nine mounted tests cannot run Vitest; they stay, and support modules import nothing from `vitest`.
- A mixed-runner period. Kinds are selected by suffix in both runners, so task 3.3's collection check can show each file runs once.
- Other changes in flight. Prerequisites name BI-052, BI-055 and BI-063.

Nothing else found.

### Round 1 (commit 47f0844ff, 2026-12-15)

Five blocking findings, fixed in the plan:

1. `deep.yml` and `run-media-pg.cjs` call the built-in runner on named files and had no owner. PR-D and PR-E now move their entries and dispatch the deep workflow.
2. The functional rule's verdict comes from a `node:test` hook and the exit path, so loading the policy under Vitest would not enforce it. The shared runner now gives the verdict, with three fixtures.
3. The budget report takes one Vitest report and labels it `frontend`. PR-A extends it to several labelled reports beside JUnit, with fixtures for an over-budget file and a missing report.
4. The mounted script added a sixth functional report that the rollup and verifier do not expect. It now runs inside the serial job and merges into that job's report.
5. Folding subtests could lose a parent's own assertions. Each subtest file gets a reviewed mapping, the comparison is structured, and the comparator is tested. `test-kit`'s cleanup tests keep a real test boundary.

Non-blocking, fixed: the collection check and checks that quote old flags move with the first script change; the conversion table gains skip reasons, timer reset, mock call APIs and suite timeouts; teardown order is characterised; the coverage provider is named and verified.

These findings share one cause: consumers of the built-in runner outside the package scripts. Search used to list them: `git grep -lE "tsx --test|--test-reporter|--test-shard|--test-name-pattern|node:test" -- .github tooling intake-server/scripts '*/package.json'`. Every match is now named in the design or is one of the kept `node:test` users (`tooling` tests, `e2e`, and the smoke scripts `smoke.sh` and `live-tools.sh`, which run mounted files).

### Adversarial pass before round 2

Tried each fix: the merge into the serial report against a serial job that fails before the mounted step (the job fails, so the rollup fails, as now); the functional verdict against a file whose only case skips at run time (counts as skipped, passes); the labelled budget inputs against a package with both runners in one job during the change (intake has, by kind: its JUnit and Vitest inputs carry different files, checked by the collection check); the kept `test-kit` `node:test` file against the collection check's allowed list (listed). Nothing new found.

### Round 2 (commit a43f47e13, 2026-12-15)

Three blocking findings: `test:files` and `run-media-pg.cjs` can select files owned by different runners; the host-decoder contention check runs named cases with the built-in runner and reads its output; and a baseline replay of an older commit would call a script that commit lacks.

All three, and round 1's first finding, are one class: callers that start a runner on named files outside the package scripts. Patching each was not converging, so the design changed instead. One launcher routes each named file to its owning runner and every such caller uses it; a policy test refuses a direct runner call anywhere else; and the mounted run and merge sit inside `test:process:serial`, so the workflow's shape does not depend on the commit it measures.

Searches for the class: `git grep -lE "tsx --test|node --test|--import tsx --test|vitest run"` and, for calls written as argument lists, `git grep -lE "'--test'|ℹ pass"`, both over `.github`, `tooling`, `intake-server/scripts`, `intake-server/tests/support` and `intake-server/tests/qualification`. Matches outside the package scripts and tooling tests: `deep.yml`, `ci.yml` (only `tooling`'s own tests, out of scope), `run-media-pg.cjs`, `dev-services.cjs` (`test:files`), `tests/qualification/host-decoder-contention.ts`, and the smoke scripts `smoke.sh` and `live-tools.sh`. The first four move to the launcher; the smoke scripts are the named exception.

### Adversarial pass before round 3

Tried the launcher against each caller's contract: `test:files` with a serial file (one at a time, last), `run-media-pg.cjs` (no sweep), the contention check (a name filter, one case per side, either runner), the deep workflow (timeouts passed through), and a replay of an old commit (its own scripts run; no launcher is required of it, because the workflow calls only package scripts). Tried the policy test against the kind commands in package scripts and the smoke scripts (allowed) and a new helper script (refused). Nothing new found.

### Round 3 (commit 06593984e, 2026-12-15)

The reviewer confirmed the launcher accounts for the existing named-file callers and that the serial-job merge keeps the five-report shape. Four blocking findings in the fixes themselves:

1. The mounted script was called from both `test:process` and `test:process:serial`, so the aggregate ran nine files twice.
2. A filtered media run selects a case that starts no process and would fail the whole-file functional verdict.
3. The contention check can pair with a checkout from before the launcher.
4. The kept `node:test` file in `test-kit` had no script running it.

Findings 1 and 4 share a rule, now stated in the design and enforced by the collection check from PR-A: one owning script per file, each reached once from every aggregate and CI entry point. Findings 2 and 3 are fixed in the launcher's design: a filtered mode without the whole-file verdict, and a path for a checkout with no launcher.

Three rounds have each found new blocking points (5, 3, 4). The later ones are narrower and sit in the fixes rather than the original plan, but the count is not falling. One more round is run on this commit's successor. If it again finds only defects in new fix text, the remaining ones are recorded under the design's risks for the PR that builds the piece, since each of the seven PRs is reviewed on its own.

### Adversarial pass before round 4

Tried the one-owner rule on each package's aggregate (`test`, `test:process`, root `test:intake`) and on the kept `test-kit` file; tried the filtered mode with a filter matching nothing (fails), one case that starts nothing (passes) and a whole-file run through the kind script (verdict kept); tried the contention pairing with an older checkout on either side. Nothing new found.

### Round 4 (commit 3412a4c1e, 2026-12-15)

Two blocking findings, both fixed in the plan:

1. `test-kit`'s kept `node:test` file could run with no row in the budget inputs. The budget step now reconciles its inputs against the collection check's file list.
2. The intake `process.execve` wrapper is installed only on the built-in runner's startup path. The shared guard setup installs it under both runners, with a fixture.

Notes for the delivery PRs, folded in: the ESLint rule covers both runners; the suite-timeout proof uses two short cases that exceed it in sum; deep runs compare executed tuples, not just a green dispatch; the stale sentence about the mounted run's order is gone.

Blocking counts by round: 5, 3, 4, 2.

### Adversarial pass before round 5

Tried the reconciliation against a package with one runner (one report, every file has a row) and with both (the kept file's row required); tried the `execve` wrapper's install on a Vitest fork and on the built-in runner (installed once in each, not twice). Searched `tooling/test-placement/guard.mjs` and `intake-guard.mjs` for other set-up done only on the built-in runner's path: the case counter and the exit verdict (both already in the design) and the `execve` wrapper. Nothing else found.

### Round 5 (commit a9842034b, 2026-12-15)

No blocking finding. Three notes for delivery PRs, folded into the plan: keep the exit-listener guard fixture on the Vitest path (PR-A), map a one-shot mock to `mockImplementationOnce` (conversion table), and show the fast baseline's aggregate run keeps both suites' reports (PR-C).
