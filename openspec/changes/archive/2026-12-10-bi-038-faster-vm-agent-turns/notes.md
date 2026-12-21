# Implementation notes

Planned in PR-0. PR-1 (#549) delivered prebuilt guest bundles and PR-2 (#555) kept the database layer out of them; PR-Z archived the change. Implementation and archive notes come first, followed by the plan review and the remaining open items.

## Changes to the plan

- Option 2 (prepared guests) moved to `bi-036-prepared-vm-guests` (BI-036) during planning; see the decision under "Plan review".

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-10T00:47+11:00, PR-1 overlap check (task 1.1).** `gh pr list --state open` on `MitchReyno/InvenTree-Importer` returned no open PRs, so no BI-022 or other open PR touches PR-1's files. PR-1 branches from `main` at 001f5551.
- **2026-12-10T00:55+11:00, PR-1 RED (task 1.2).** On b61d49c8 plus the test edits:
  - `test_tool_turn.py`: every turn test errors, because the fake engine binds the worker socket only for the bundle command, so the launcher's socket wait fails. The four new cases (bundle commands, launch records matching the captured arguments, stdout carrying only the guest's bytes with exact `worker_id` cleanup, and record escaping) fail with them. The launcher now runs with `PATH` limited to the fakes and a stock VM's tools, and the fake gets its interpreter from `FAKE_PYTHON`.
  - `test_operator_key.py`: the two new cases fail for both providers (commands still `tsx`, no records).
  - `dev-runner-digest.test.cjs`: `intake-server/scripts/build-guest.cjs` is not yet an input. The `--from` build-stage case passes already: it guards the digest's existing stage-copy handling.
  - `relay-turns.test.cjs`: the tool-route record has no `role: dispatch`, and the new plain-route case finds no `role: supervisor`.
  - Launch records also carry the container `name`, which the design does not list; it is in `args` already, but lets an operator find a leftover container without parsing them.
- **2026-12-10T01:40+11:00, PR-1 build and launch decisions (tasks 1.3.1–1.3.3).**
  - **Lockfile.** Adding `esbuild` 0.28.2, `@sinclair/typebox` 0.34.52, `ajv` 8.20.0 and `jsonc-parser` 3.3.1 to `intake-server` adds no package version. The one other lockfile change: `ajv-formats` 3.0.1's optional `ajv` peer now resolves, to the `ajv` 8.20.0 already locked, so its snapshot key gains `(ajv@8.20.0)`.
  - **Knip.** It counts `require.resolve` only with a literal name, so the script resolves the three contract externals with three literal calls rather than a loop.
  - **Build script interface.** The design names one `--entry` option; the fixture build also needs the output basename and directory, so a single-entry build takes `--entry <file> --name <basename> --outdir <dir>`, all three required. The fixture stage is `lifecycle-build` (`FROM guest-build`), writing `dist/lifecycle`, whose `tool-worker.mjs` and map `controlled-lifecycle` copies over the production pair. `intake-server/tests/build-guest.test.ts` covers a named fixture build run without type stripping, an unresolvable package and malformed options. `intake-server/dist/` is git-ignored.
  - **Source-map check.** The build bundles a three-line probe through stdin under the same settings and runs it with `--enable-source-maps`; the build fails unless the thrown error is reported at `src/agents/shared-vm/source-map-probe.ts:3`.
  - **One encoder for launch records.** `tooling/deployment/bridge/launch-record.sh` defines `launch_record`, with only shell built-ins: five parameter-expansion passes escape backslash, quote, newline, tab and carriage return, so a launch forks nothing. The provider scripts source it; `relay.mjs` sends it in front of `tool-turn.sh` in the one `sh -c` script, and `test_tool_turn.py` runs that same combined text. Checked identical under macOS `sh` and Alpine busybox `ash`. A tool turn's records are about 0.8–1.1 KB, under the relay's 4,096-character forwarded-line limit, so they reach the relay log whole.
  - **Provider run ID.** `personal-claude.sh` and `personal-codex.sh` take one run ID per provisioning run from `node -p 'crypto.randomUUID()'`: the host always has Node, and `uuidgen` is not in every Linux base install.
  - **Relay record.** The plain route's `docker` arguments come from one function, `supervisorRun`, used by both the launch and its record.
  - **Smoke matchers.** `smoke.sh` takes the run ID from the `tool-turn` argument position, which is unchanged, so it needs no edit. `relayLaunches` in `vm-smoke-world.ts` now keeps the first record of each run ID, the relay's own, because the relay forwards `tool-turn.sh`'s per-container records under the same run ID.
  - **Image default.** A static test asserts the runner and personal stages' only `CMD` is the bundle command and that no `ENTRYPOINT` follows it. The live `docker image inspect` of `Config.Cmd` runs in the 1.4 qualification, on the image `pnpm vm:setup` built.
- **2026-12-10T02:20+11:00, PR-1 timing events, relay wait and docs (tasks 1.3.4, 1.5).**
  - **Timing module.** The event writer and start attribution live in `shared-vm/turn-timing.ts`, so `coordinator.ts` gains only the calls and the launch map. The launch ID is a UUID assigned at `go` rather than a counter, so it stays unique across coordinator restarts in one log. `vm_guest_go` and `vm_guest_greeted` also carry the asking turn's `sample_id`, so a turn's own cold start can be read from the go line too. `vm_turn_admitted` also fires at the synthetic profile's `started` frame, its first validated provider frame. `was_idle` is whether the claimed connection was in the idle pool when the sample began, not whether any was.
  - **Regressions.** In `shared-vm-turn-capacity.test.ts`: a failed acquisition (no admission), a retry with a removal probe in between (a new sample, admitted once under the retry's ID), an effort frame before the session frame (one admission, at the effort frame), a turn claiming a probe-started guest after the probe gave up (`started_by: probe`, launch IDs joined through greeting and admission), and a turn on the guest it asked for (`this_attempt`).
  - **Baseline order.** The design measures the baseline with the events before the bundles are switched on. The events commit (b30a150a) follows the launch switch on this branch, so the baseline runs from a scratch branch of 66dded6a with b30a150a cherry-picked, which has the events and the `tsx` launches; 1.3.4 is checked when that baseline is recorded.
  - **Stale-image warning.** Checked: `tooling/dev/vm-setup.cjs` warns "The runner image … is older than this checkout; run pnpm vm:setup to refresh it.", which names the refresh as the design needs. Unchanged.
  - **`live-tools.sh`.** Its exit trap now signals the relay, waits up to 90 s for it to exit (checked with `kill -0`; bash reaps the background child, so an exited relay no longer answers), and fails the case if it is still running.
  - **Peer reuse.** A launch is dropped on its connection's close only if it is still the one stored for that peer, so a newer offer reusing the address keeps its own.
- **2026-12-10T01:18+11:00, PR-1 review round 1 (GPT-6.2 Sol, 2ca8c8fa).** Four findings, all fixed:
  - **Blocking: the build accepted imports only esbuild resolves.** esbuild finds `ajv/dist/2020` as `2020.js`; Node's ESM loader doesn't, so the guest would exit before greeting. The build now resolves every external the outputs import in a child Node process run from the output directory: `require.resolve` for a `require`, and `import.meta.resolve` for an import, then a `stat` of the result, since `import.meta.resolve` returns a URL for a file that doesn't exist. Regression: an entry importing `ajv/dist/2020`, built into a directory inside the package so `ajv` itself resolves.
  - **A partial record could abort an O3 run.** The smoke world parsed every line of a relay log that `tee` is still appending to. The parser moved to `tests/support/relay-launches.ts`, skips the unterminated last line and keeps only the relay's own records (no role, `dispatch`, or the plain route's `supervisor` named `bench-turn-<run>`), so it no longer depends on the relay's record coming first. Fast-suite tests cover both.
  - **The encoder passed other control characters through.** `launch-record.sh` now escapes U+0001–U+001F as `\u00XX`, making each character with `printf` only when an argument holds one. Checked under busybox `ash`; the tool-turn escaping test now includes U+0001 and U+001B.
  - **The metafile wasn't saved.** The build writes `metafile.json` beside the bundles after its checks pass (191 KB in `dist/guest`), for PR-2's import-graph work.
  - **Impact check (round 1).** Readers of `guest_launch` lines (searched for `guest_launch` in shell, TypeScript, JavaScript and Python files): `vm-smoke-world.ts` (now through the new parser), `relay-turns.test.cjs` and `test_tool_turn.py`/`test_operator_key.py` (test-only, read complete stderr after exit; unchanged). The smoke world's `launchBase` count only grows as complete lines arrive, so slicing by it stays correct. `metafile.json` lands in `dist/guest`, which the runner copies whole; `dist/lifecycle`'s copy is not copied into `controlled-lifecycle`. The resolution check's temporary `.resolve-check.mjs` is removed in a `finally`, so it never reaches an image.
- **2026-12-10T01:26+11:00, PR-1 review round 2 (GPT-6.2 Sol, d05886b6).** Round 1's fixes confirmed; three new findings, all fixed:
  - **Blocking: no harness checked the launch commands.** O1–O3 and L2 passed on their own assertions whatever command the containers ran, and `controlled-provider` keeps the TypeScript source, so a `tsx` regression could pass. New `tooling/deployment/tests/dispatch/check-launches.mjs <relay log> [role…]` fails unless every Node container record (`supervisor`, `worker`, `credential`, `catalog`) ends in its bundle command with no `tsx`, and each named role appears. A launcher that writes no records fails that second check. `smoke.sh` now keeps the default and controlled modes' relay output in `relay.log` too, as the scenario modes already did, and checks `supervisor` after the default mode's sessions, `supervisor worker` after `controlled` and after each scenario mode. `live-tools.sh` keeps its relay's output in a temporary file and checks `supervisor worker` after the turn. Roles stay per harness, not per run, since a cancelled case can stop a launch partway. L1 (a manual relay) and L3 (container inspection) are documented in the README. Fast tests in `tooling/tests/check-launches.test.mjs`, registered in `test:dev`.
  - **External `require` passed the build.** The resolution check resolved a `require` with `createRequire`, but the ESM bundle has no `require`, and esbuild's shim throws when the call runs. The build now refuses any external `require` (`guest_bundle_external_require`), so the check only resolves imports. None of the four bundles has one. Regression: an entry requiring `ajv`.
  - **A long launch record could be split.** The relay forwards a guest's error output by line but flushes a partial line past 4096 characters, so a long pairing path could split a worker record and let another lane's line land inside it. The relay now holds a line that starts as a launch record up to 64 KiB. Regression in `relay-turns.test.cjs`: a 6 KB record written in two parts a second apart while the next lane logs its launch; it fails with the old limit (checked by setting the limit back to 4096, restored from a copy).
  - **Impact check (round 2).**
    - `relay.log` readers: `vm-smoke-world.ts`, which gets the path only in scenario modes, so its parsing is unchanged, and the new checker. The added `tee` processes are in `run_body`'s process group, which cleanup's tree kill already covers. `smoke-guard.test.cjs` passes.
    - The relay's larger hold applies only to lines that start as a launch record. The claim-marker check and the `midLine` handling for other lines are unchanged.
    - The resolution check's callers: only `main`. Its script no longer creates a `require`.
    - `live-tools.sh` runs the check before `inspect_fixture`; a failure exits through the same cleanup trap, which now also removes the log.
- **2026-12-10T01:35+11:00, PR-1 review round 3 (GPT-6.2 Sol, f7da8c01).** Four findings, all fixed. Three repeat classes from round 2, so each fix applies the class's rule instead of the single case:
  - **Blocking: the launch check pooled roles across runs.** A worker recorded for one run and a supervisor for another passed. *Rule: a record proves only what its writer launched, for its own run.* `check-launches.mjs` now groups records by `run_id`. Every run with a `dispatch` record must have `tool-turn.sh`'s records as a non-empty in-order prefix of egress, worker and supervisor (a cancelled or failed turn stops partway). A plain-route run is the relay's own `supervisor` record. At least one run must be complete. The harnesses no longer pass role lists.
  - **Launch commands matched by suffix and a `tsx` scan.** *Rule: compare the exact command.* Each container's arguments after its recorded image must equal its role's command, egress included, and no option may set `NODE_OPTIONS`. An image tag containing `tsx` no longer fails.
  - **An overlong diagnostic could still hide a launch record.** *Rule: every line the relay forwards ends with a newline, so no other lane's line can land inside it.* The relay now ends a flushed fragment with a newline. The rest of that line is forwarded as its own line(s), and `midLine` still keeps it from counting as a claim. Regression: the next lane starts once the first part of a diagnostic has been forwarded, and its launch must still start a line. The first draft started the lane too early and passed against the old relay; a mutation check caught that, and the fixed test fails against it. The overlong-marker test now expects the newline.
  - **`require('node:fs')` passed the build.** *Rule: an ESM bundle runs no `require` at all.* The build checks for a `require` before skipping built-ins. Regression: an entry requiring `ajv` and `node:fs` names both.
  - **Impact check (round 3).**
    - Callers of `check-launches.mjs`: `smoke.sh` (three calls) and `live-tools.sh`, all now without arguments; extra arguments are refused.
    - A dispatch with no records at all fails the check. This can happen only if a relay stops between writing the record and `tool-turn.sh` writing its first one, before any container starts. The harnesses stop relays only after their cases finish.
    - Readers of the relay's forwarded output: `vm-smoke-world.ts` and the checker both read only lines that start a record, so the inserted newline can only help them. The pairing and smoke-guard tests in `test:dev` pass.
- **2026-12-10T13:55+11:00, PR-1 review round 4 (GPT-6.2 Sol, e719c7f0).** The loop was not converging: rounds 2, 3 and 4 each found a new way the launch check could pass without proving what ran, because it inferred from the records alone which containers a run had started. The design changed rather than adding a fourth case:
  - **Blocking: a missing supervisor record read as an early stop.** *Design change: Docker is the independent witness.* Each harness now collects `docker events --since <start> --filter type=container --filter event=start` from the VM for the whole run, replaying from its start time so the stream's own start-up is covered. `check-launches.cjs <relay log> <started log>` requires every guest container Docker started (`bench-tool-*`, `bench-turn-*`) to have its own record under that name, for its own run (the name carries the run ID), with its role's exact command after the image and no `NODE_OPTIONS`. Docker seeing no guest start at all fails too. The prefix rule and the "one complete run" rule are gone: whatever started is checked, and whatever didn't needs nothing. Regressions cover both supervisors started with only one recorded, a record under another run's name, `tsx` and `NODE_OPTIONS` workers, the plain route, and an empty witness.
  - **Computed `require` passed the build.** A `require(name)` leaves no import in the metafile, but esbuild still emits its shim, which throws when called from ESM. The build now also refuses any output that defines the shim (`guest_bundle_require_shim`). None of the four bundles has it. Regression: a computed `require`.
  - **Checker renamed to `.cjs`.** `CODE_GUIDELINES.md` "Standalone Node tools" asks for `.cjs` on new qualification commands. Its test is `tooling/tests/check-launches.test.cjs`, registered in `test:dev`.
  - **Impact check (round 4).**
    - Callers of the checker: `smoke.sh`'s `check_launches` (three calls) and `live-tools.sh`; both now collect the started log. No reference to `check-launches.mjs` remains outside these notes.
    - The witness is `limactl shell … docker events`, which `smoke.sh`'s guard allows: it names no personal container and isn't `docker exec`. It runs in `run_body`'s process group, which cleanup's tree kill covers, and `live-tools.sh`'s cleanup kills it.
    - The personal provider services don't start during a harness run, and the witness ignores any name outside `bench-tool-*` and `bench-turn-*`.
    - The shim check reads only the run's own outputs, after the resolution check. The `lifecycle-build` stage's fixture worker is ESM with no `require`; the image rebuild for 1.4 confirms it.
- **2026-12-10T15:10+11:00, PR-1 baseline measurement (task 1.3.4).**
  - **Baseline tree.** `main` at 001f5551, the pre-bundle launchers, with this branch's `coordinator.ts` and `turn-timing.ts` copied in. Those are the only branch changes under `intake-server/src`, so the tree differs from `main` only by the timing events. Its runner (`personal` target) was built on host Docker and loaded into the VM under its own tag, leaving the personal services and `personal-dev` alone.
  - **Turns came from the L1 and L2 harnesses, not `pnpm dev`.** The plan's 1.6 measures through two `pnpm dev` configurations. These harnesses make the same subscription turns on the same routes (plain is `INTAKE_VM_AGENT_TOOLS` off, tools is on) with the same coordinator code, and run identically before and after with the matching launchers, which `pnpm dev` on a pre-bundle checkout could not do from this branch. L1's test buffers its session worker's output, so a temporary copy (`zz-timing-shared-vm.test.ts`, deleted after each run) also forwards it, to keep the events; L2's coordinator runs in the test process. Web off for the tool routes.
  - **Cold-validation probe.** A fresh process in the runner image times `import('@invimport/contracts')` and the first `ProcessingInputV6` validation separately: `node --import tsx` on the source before, and a bundle built with `build-guest.cjs --entry` and the bundle flags after.
  - **Results** (every run passed; all admissions `started_by: this_attempt`):
    - Claude plain, 3 runs: go→greeted 2.3–3.7 s, acquiring→admitted 4.7–6.2 s.
    - Codex plain, 3 runs: 2.7–3.0 s, 5.2–6.8 s.
    - Claude tools, 2 runs: 4.4–4.9 s, 7.4–8.4 s.
    - Codex tools, 2 runs: 3.8–4.4 s, 6.5–7.5 s.
    - Probe, 5 runs: contracts load 249–327 ms, first validation 483–550 ms.
      The PR body carries the full table with the after numbers.
- **2026-12-10T14:20+11:00, PR-1 review round 5 (GPT-6.2 Sol, 94eb95c0).** The reviewer confirmed Docker's start events are the right witness. Four findings, all fixed:
  - **Blocking: a partial witness passed.** If the event stream dropped partway, later unrecorded guests were never seen. *Rule: a witness proves absence only over an interval it is shown to cover.* Both harnesses now stop and wait for their relays, check that the collector is still alive, and start a throwaway `--rm` container named `bench-witness-end-<id>` from the runner image. They wait up to 30 s for that name to reach the log, then stop the collector. `check-launches.cjs` now takes the marker and fails without it. Regression: a capture that stopped after one run's events.
  - **Blocking: the checker trusted the record's role.** A supervisor container recorded as egress with the egress command passed. *Rule: the identity comes from the witness, not the record.* The run and role now come from the exact container name Docker reported (`bench-turn-<run>` plain supervisor, `bench-tool-<run>` worker, `-peer` supervisor, `-egress` egress). The record must have that run and role, name that container with `--name`, and run that role's exact command. Regressions: a role mismatch, another run, and a record starting a different name.
  - **Blocking: a bare import resolving to TypeScript passed the build.** The resolution check now also refuses a resolved `.ts`/`.mts`/`.cts`/`.tsx` file. Regression: a fixture package in the output's `node_modules` that exports `./index.ts`; it fails with the check removed (mutation-checked, restored from a copy).
  - **Blocking: the README's provider-refresh paragraph gave an unsafe order.** It loaded the image and reprovisioned before restarting the relays. It now points to the version-switch order: drain and stop the relays first. A search of the Markdown docs for the old wording found no other copy.
  - **Impact check (round 5).**
    - `stop_relay` moved ahead of the check in both harnesses. In `smoke.sh`, the scenario modes already stopped their relays there. The default and controlled modes now stop `relay` and `sibling` before checking, after their tests have finished; cleanup still handles a run that fails earlier. In `live-tools.sh`, cleanup now calls the same `stop_relay` only if the relay is still set, so the 90 s wait and its failure apply once.
    - The marker container uses the runner image the row already loaded, with `--network=none` and `--entrypoint true`. Its name is neither a personal service nor `docker exec`, so `smoke.sh`'s guard allows it, and `--rm` leaves nothing for the cleanup checks. `run_body` initialises `witness` under `set -u`.
    - Every caller of `check-launches.cjs` (three in `smoke.sh` through `check_launches`, one in `live-tools.sh`) passes the marker; a call without it is refused.
- **2026-12-10T16:40+11:00, qualification interrupted by another checkout.** A `smoke.sh` run from another worktree drove `bench-agent-m1-local` from 14:16 while O3 ran here. The launch check failed O3 gate-cancel and greeting-cancel on one `bench-turn-*` container each: a plain-route guest, which those tool-route modes never start. Their assertions all passed. Greeting-cancel also ran after gate-cancel had failed, because the chained command didn't stop there. Every O row reruns on the round-5 harness once the VM is free.
- **2026-12-10T15:10+11:00, L3 found leaked witness sessions; the collector is now stopped in the VM.** L3's first attempt showed both providers `unknown` / `vm_unreachable` for eight minutes. The cause was the round-5 harnesses. Killing the local `limactl` (and in `live-tools.sh`, `$!` was the subshell running `guest`) left `ssh` and the VM-side `sudo docker events` running. Thirteen such sessions from the L1 and L2 runs filled the VM's SSH connection, so Lima printed a multiplexing warning before each new command. The relay takes that warning as a failed status pump and retries forever ([#540](https://github.com/MitchReyno/InvenTree-Importer/issues/540), which predates this change). Killing the guest-side collectors brought status back within seconds, and L3 then passed. *Rule: a process the harness starts in the VM is stopped in the VM.*
  - **Fix.** New `tests/dispatch/witness.sh`, sourced by both harnesses: one place for starting, finishing and stopping the witness. The collector writes its PID to a root-written file in the VM, outside the pairing directory guests can see. `witness_start` waits for that file. `witness_finish` checks the collector is alive, starts the end marker and waits for it. `witness_stop` kills the PID in the VM, only if that process is still `docker`, then waits for the local stream to end, which also shows the log drained. `smoke.sh`'s cleanup runs in another process from its body, so it stops the collector through the same file, worked out from the run ID. It also reports a PID file still present as left behind. Checked on the VM: no collector or PID file is left after a finish, after a second stop, or after a stop through the file alone.
  - **Impact check.** Readers of the witness state: `check_launches` in both harnesses (now `witness_finish`), `live-tools.sh`'s cleanup (`witness_stop`), and `smoke.sh`'s cleanup (the PID file, before the pairing directory is removed, and the leftover check). A search for `docker events` in `tooling` finds only `witness.sh` and the README. A search for `witness` finds only these call sites. `smoke.sh`'s guard compares each argument with container names, and the collector's `sh -c` script is one argument, so the guard lets it through. A start that fails now fails the row, instead of leaving an empty log the checker would refuse later.
- **2026-12-10T15:10+11:00, relay stop hang during L2.** One L2 case (Claude, web on) left its relay running 90 s after `SIGTERM`, with no guest child left. The rerun passed. Filed as [#539](https://github.com/MitchReyno/InvenTree-Importer/issues/539). The session exhaustion above was under way at the time, so it may be involved.
- **2026-12-10T15:10+11:00, L3 departures.** L3 ran `pnpm dev` with `INTAKE_USE_MOCK_INVENTREE=true`, because the local InvenTree belongs to the main checkout. The inventory doesn't take part in the L3 checks. The catalogue rows were read from the development database, because `refresh_seq` isn't in the API.
- **2026-12-10T15:09+11:00, PR-1 review round 6 (GPT-6.2 Sol, 1102036b).** Four findings were reported as blocking, plus one non-blocking.
  - **Fixed: one record could cover two starts.** The checker collapsed repeated start names and kept the last record for each name. It now fails a name Docker started twice, and a name with more than one record. *Rule: each start needs its own record.* Regression added. The six kept L1 logs from 1102036b pass the stricter check.
  - **Fixed (non-blocking): `design.md` left `--no-experimental-strip-types` out of the launch command at one place.**
  - **Recorded, not fixed: three harness interruption races.** These are a start/stop race on the collector's PID file, the README's hand-run L1 steps leaving the collector after an early exit, and an interrupted end-marker launch leaving a `Created` container. Rounds 2–6 kept finding cases in the harness's launch evidence and cleanup, so this class wasn't converging. Mitch agreed to hold these interruption-only cases to the test-tooling bar (AGENTS.md "Known issues"). They are filed as [#546](https://github.com/MitchReyno/InvenTree-Importer/issues/546), with the design-level direction: collectors under `timeout`, and cleanup by run ID. They need an interruption or a failed hand-run row, and the real-VM rows on 1102036b left nothing behind.
- **2026-12-10T16:20+11:00, qualification and timings (tasks 1.4 and 1.6).** Run on 1102036b's harnesses, with checks after every row that no container, relay or collector was left on the host or in the VM. The first image, built by `pnpm vm:setup`, passed. `pnpm dev` then rebuilt `personal-dev` (c97eda45) from 7dad3748; the guest code is the same since.
  - **O1, O2, O3** (capacity, admission, gate-cancel, greeting-cancel) **and L1** (three runs per provider): all passed, launch checks included.

  - **L2** (both providers, web on and off): all passed. The first web-off Claude case failed once: the turn launched, greeted and was admitted normally, but in 19 s the agent's answers matched none of the expected outcomes, with no provider error. The rerun and every other case passed.

  - **L3** (on 7dad3748, the same launch code): passed, as recorded above.

  - **Timings** (go→greeted; acquiring→admitted). The before figures are the baseline entry above.

    | Route        | go→greeted before | after       | acquiring→admitted before | after     |
    | ------------ | ----------------- | ----------- | ------------------------- | --------- |
    | Claude plain | 2.3–3.7 s         | 0.77–0.88 s | 4.7–6.2 s                 | 3.1–3.5 s |
    | Codex plain  | 2.7–3.0 s         | 0.76–0.82 s | 5.2–6.8 s                 | 2.8–3.2 s |
    | Claude tools | 4.4–4.9 s         | 1.8–2.0 s   | 7.4–8.4 s                 | 4.8–5.2 s |
    | Codex tools  | 3.8–4.4 s         | 1.6–2.1 s   | 6.5–7.5 s                 | 4.2–4.8 s |

  - **Cold-validation probe**, five fresh processes on each path in the VM: contracts load 249–327 ms on the tsx path, 16–18 ms on the bundle path. The first `ProcessingInputV6` validation is 483–550 ms before and 487–520 ms after, unchanged as expected.

  - **Departure:** as at the baseline, the timings come from the L1 and L2 harnesses rather than two `pnpm dev` configurations. The after runs taken while sessions were exhausted (7dad3748) are left out: Lima's fallback connections added set-up time to each launch.
- **2026-12-10T19:05+11:00, PR-1 review round 7 (GPT-6.2 Sol, 59ad3f6d).** Two blocking and two low findings, all fixed:
  - **The checker passed a container that replaced its entrypoint** while keeping the right arguments after the image. No launcher uses `--entrypoint`, so a record that sets one now fails. Regressions cover both spellings.
  - **A failed stop in the VM was ignored.** `live-tools.sh` discarded a failed `witness_stop`, and the stop returned before ending the local stream. The VM-side stop now fails unless the collector has exited, and removes the PID file only then. `witness_stop` tries it three times, always ends the local stream, and on failure names the PID file and returns failure. `live-tools.sh` fails the row on that, and `smoke.sh`'s existing leftover check reports the kept PID file. Checked on the VM, where the normal stop leaves nothing, and with a stub `guest` that always fails: it gives up after three tries, reports the PID file and still ends the local stream.
  - **Low:** an image named `run` was mistaken for the subcommand; the image is now looked for after it.
  - **Low:** `tasks.md` 1.6 and the design's latency row now say PR-1 measured through the L1 and L2 harnesses.
  - **Impact check.** Callers of `witness_stop`: `witness_finish` (both harnesses) and `live-tools.sh`'s cleanup. Callers of `WITNESS_STOP`: `witness_stop` and `smoke.sh`'s cleanup, whose leftover check already treats a kept PID file as left behind. Only `launchProblems` reads the checker change. The six kept L1 logs pass the stricter checker. O1 and an L2 case (Codex, web on) passed on the VM on this harness, with nothing left behind.
- **2026-12-10T19:15+11:00, PR-1 review round 8 (GPT-6.2 Sol, 887a5fad), the last round.** The round found three issues reported as blocking and one low. None is a defect in a launch path that runs today, and the stopping rule ends the loop here, after eight rounds; the remaining findings are recorded.
  - **Fixed: an environment file could carry `NODE_OPTIONS` past the check.** No launcher uses `--env-file`, so a record with one now fails. Regression added for both spellings.
  - **Fixed (low):** the design said the launch ID is assigned when the offer arrives; the code assigns it when the coordinator asks the relay to start the guest. `tasks.md`'s verification list now names the L1/L2 harness measurement too.
  - **Recorded:** `witness_stop` waits on the shell running `guest`, not the transport it starts, and `smoke.sh`'s cleanup tries the VM-side stop once. Both are more cases of the cleanup class in [#546](https://github.com/MitchReyno/InvenTree-Importer/issues/546), added there. Neither was seen in any row.
  - **Recorded:** a computed dynamic `import(path)` isn't in esbuild's metafile, so a `.ts` target would pass the build ([#548](https://github.com/MitchReyno/InvenTree-Importer/issues/548), Low, `TODO(#548)` in `build-guest.cjs`). No current entry has one, and detecting them in dependency code needs its own allowlist design.
- **2026-12-10T18:45+11:00, PR-2 started (tasks 2.1 and 2.2).** Guidelines re-read: `CODE_GUIDELINES.md` and `intake-server/CODE_GUIDELINES.md`. Of the open PRs, only [#547](https://github.com/MitchReyno/InvenTree-Importer/pull/547) (`bi-029-capture-agent-raw-output`) touches files on these edges: `shared-vm/guest-turn.ts` and `shared-vm/native-turn.ts`. None touches `session-runner.ts` or `tool-worker.ts`. The move stays mechanical and is rebased on whichever lands first.
  - **Edges, from PR-1's metafile.** `guest-main` and `tool-worker` each take four `src/db/` sources and `pg`/`drizzle-orm`. `credential-main` and `catalog-main` take none. Every edge from the guest's own code into the database layer:
    - `shared-vm/native-turn.ts` → `session/session-runner.ts`, for `nativeDriver` (its `SessionDriverContext` import is type-only). The runner pulls in most of the server.
    - `session/synthetic-turn.ts` and `session/synthetic-lead.ts` → `db/authority.ts`, for `sha256` only.
    - The same two → `media/inputs.ts`, for `decodeMediaInputs`. That module imports `sha256` and `verifyBytes` from `db/authority.ts`, the capture repository and media commands.
  - **RED.** `tests/guest-bundle-imports.test.ts` builds each entry with `build-guest.cjs` and reads its metafile. It fails for `guest-main` and `tool-worker`, naming `drizzle-orm`, `drizzle-orm/node-postgres`, `drizzle-orm/pg-core`, `pg` and `src/db/{authority,database,schema,storable-text}.ts`.
- **2026-12-10T19:42+11:00, PR-2 move (task 2.3).** One pure-move commit. No body changed; only imports and the new modules' headers.
  - **Moved helpers:**
    - `nativeDriver`: `session/session-runner.ts` → new `session/turn-runtime.ts`. The runner's `builtInDriver` imports it from there, and `session-runner.ts` re-exports nothing new, as the design says. Its unused `agentEnvironment`, `runClaudeSession` and `runCodexSession` imports are gone.
    - `sha256` and `verifyBytes`: `db/authority.ts` → new `src/digest.ts`.
    - `decodeMediaInputs`, `canonicalMedia` and the `MediaInputs`, `MediaInputVersion` and `MediaAttachmentSelection` types: `media/inputs.ts` and `media/encoding.ts` → new `media/input-manifest.ts`. `idempotentMedia` and the input readers stay where they were and import the moved helpers.
  - **Repointed:** `native-turn.ts` (to `turn-runtime.ts`), `synthetic-turn.ts` and `synthetic-lead.ts` (to `digest.ts` and `input-manifest.ts`).
  - **Decision: the old modules re-export the moved helpers.** `db/authority.ts` re-exports `sha256` and `verifyBytes`, `media/inputs.ts` re-exports `decodeMediaInputs` and the two types other files import, and `media/encoding.ts` re-exports `canonicalMedia`. About 100 files import them from the old paths, many of them BI-022's. Repointing them all would turn a mechanical move into a wide diff that conflicts on every rebase, and the guard test stops a guest file from taking the old path back. The design's "re-exports nothing new" rule is about `session-runner.ts`, which keeps it.
  - **GREEN.** The guard test passes for all four entries. The bundles are now built from 83 inputs (`guest-main`), 70 (`tool-worker`), 59 (`credential-main`) and 52 (`catalog-main`); the plan's probe counted 165 for the worker before.
  - `src/agents/ARCHITECTURE.md` says the guest bundles load no database code and names the three modules and the guard.
- **2026-12-10T20:22+11:00, PR-2 verification and timings (tasks 2.4 and 2.5).** On ffbbe47f.
  - **Local:** the fast intake suite (1271), `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:markdown` and `pnpm format:check` pass. The PostgreSQL files `media-input-scopes`, `processing-media` and `agent-effort`, and the process file `sessions` (native-agent turns through `builtInDriver`), pass: 63 tests. The full tiers are left to CI.
  - **Images:** a "before" runner from `main` at bf35adf0 (`git archive`, so only the guest image differs), and this branch's runner and fixture targets, loaded into the VM. Relays and tests ran from this checkout for both.
  - **O rows:** O1, O2, O3-capacity, O3-admission and O3-greeting-cancel passed on this branch's fixtures. O3-gate-cancel passed its normal half, then failed its control half once: the cancel landed just after the bypassed guest started, both probes for the turn's end answered `guest_turn_refused`, and the turn failed with `research_reap_unconfirmed`. The row passed on rerun. PR-2 touches neither path, so this is filed as [#554](https://github.com/MitchReyno/InvenTree-Importer/issues/554) (Medium), linked to #441 and #443.
  - **L1 and L2:** each case ran on main's image and then on this branch's, alternately, so both saw the same VM load. All passed with launch checks and no leftovers. One L2 Codex web-off case on main's image got a wrong image answer from the model; the pair was rerun and both passed, and the failed run is left out of the timings.
  - **L3 not rerun (departure).** The management and catalogue services run `credential-main` and `catalog-main`. Their bundles' code is identical before and after PR-2: only path comments differ, from the local copy's linked `node_modules`. So L3 would retest PR-1's services. `guest-main` and `tool-worker`, the bundles that changed, are what L1 and L2 run.
  - **Timings:** both intervals, before and after, for all four routes go in the PR description. Guest start-up (go→greeted) fell by about 1 s on most runs; admission moved less and the ranges overlap, because it also includes the provider CLI's own start.
- **2026-12-10T20:27+11:00, PR-2 review round 1 (GPT-6.2 Sol, bde42191).** One blocking and three non-blocking findings, all fixed:
  - **Blocking: `encoding.ts` now ran contract registration at import.** Its `canonicalMedia` re-export loaded `input-manifest.ts`, which imports `@invimport/contracts/media` and so registers the `int64` format. `canonicalMedia` now has its own module, `media/canonical.ts`, which imports only `@invimport/contracts/json`. `encoding.ts`, `inputs.ts` and `input-manifest.ts` import it from there.
  - **The guard copied the build's entry list.** `build-guest.cjs` now accepts `--outdir` alone, building the entries the image ships into that directory. The guard runs that build once and checks every bundle it produces, so a new or renamed entry is covered. The usage test refuses `--outdir` with only `--name`, and a bare `--outdir`. Mutation check: pointing `synthetic-turn.ts`'s `sha256` back at `db/authority.ts` fails the guard on `guest-main.mjs`.
  - **Task 2.4 claimed every matrix row.** It now names L3's exception, which the notes already gave.
  - **The timing table was evidence in the notes.** It is on the PR now.
  - **Impact check.**
    - The other re-exports: `db/authority.ts` re-exports from `src/digest.ts`, which imports only `node:crypto`. `inputs.ts` re-exports from `input-manifest.ts` but already imported `@invimport/contracts/media` itself, so its import-time work is unchanged.
    - Every module that imports a moved helper compiles against its new path (`pnpm typecheck:intake`), and no test mocks any of the moved modules (searched for `mock.module` and `mock.method`).
    - `build-guest.cjs` callers: the runner image's `guest-build` stage and the `controlled-lifecycle` fixture both pass the arguments they did before, and the no-argument and `--entry` forms are unchanged.
  - **Checks after the fixes:** the fast suite passed 1267 of 1268. The one failure is the known intermittent [#392](https://github.com/MitchReyno/InvenTree-Importer/issues/392) in `shared-vm-codex-catalog.test.ts`, which passed three times alone. `pnpm typecheck:intake`, `pnpm lint:readability` and `pnpm lint:unused` pass.
- **2026-12-10T20:36+11:00, PR-2 review round 2 (GPT-6.2 Sol, 705e5b6b).** Nothing blocking. Three non-blocking findings, all fixed:
  - **The guard read only each bundle's contributing inputs.** A database file the build resolved but tree-shook out of the output passed, though the design says "any resolved input". The guard now reads the build-wide `inputs` for `src/db/` sources and keeps the per-bundle check for emitted `pg`/`drizzle-orm` imports. A negative control builds an entry that imports `src/db/storable-text.ts` without using it and expects the guard to see it.
  - **`--outdir --entry` was accepted,** with `--entry` taken as the directory. The parser now refuses an option whose value starts with `--`; the usage test covers `--outdir --entry` and `--outdir --name`.
  - **The task's verification list still said every row ran,** and left the VM evidence's commit implicit. Both places now name L3's exception, and 2.4 says the VM rows ran on ffbbe47f and the review fixes were not requalified there.
  - **Impact check.** `databaseImports` has one caller, the guard; the shipped-build test still checks every bundle's emitted imports. The value check applies to all three flags; the runner image and fixture pass ordinary values. Checks: `guest-bundle-imports` and `build-guest` (9 passed), `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tooling`.
- **2026-12-10T20:39+11:00, PR-2 review round 3 (GPT-6.2 Sol, 8b11ec51), the last round.** Nothing blocking. Three non-blocking findings, all fixed:
  - The negative control now also asserts that the control bundle's own inputs leave out `src/db/storable-text.ts`, so it keeps testing a source that tree-shaking dropped.
  - Task 2.5 stays unchecked until the timings are attached at publication; the note now says they go in the PR description.
  - Round 1's entry had a time later than round 2's; this round gave it the round 1 fix commit's time, and the archive later set the verified review dates from their receipts.
  - Checks: `guest-bundle-imports` and `build-guest` pass, and Prettier. The stopping rule ends the loop here; the round 3 fixes were not reviewed again.
- **2026-12-10T20:57+11:00, archive (task 3).** PR-1 merged as [#549](https://github.com/MitchReyno/InvenTree-Importer/pull/549) and PR-2 as [#555](https://github.com/MitchReyno/InvenTree-Importer/pull/555), each after green CI including the full PostgreSQL and process tiers. Their timing evidence is in each PR description's Evidence section, and `bi-036-prepared-vm-guests` (BI-036) links both as its starting point. `bi-036-prepared-vm-guests`, `bi-037-automatic-qualification-cleanup` (BI-037) and `bi-039-vm-checkout-ownership` (BI-039) now link to the archived change. Every open item below is a filed known issue or is owned by one of those three changes. Neither PR's last review round covered its final head, so a post-merge review (GPT-6.2 Sol, receipt written 2026-12-10T21:07+11:00) covered both tails: PR-1's 887a5fad to 27b3b8cc and PR-2's 8b11ec51 to f1f8e761, each including its merge of `main`. It found nothing blocking. Both merges kept both parents' edits, and none of the four guest entries has a runtime path to `session-runner.ts`, `src/db/`, `pg` or `drizzle-orm`. Its two findings were the wording of tasks 1.7 and 2.6, which now record both reviews as sub-tasks. The gate those tasks set, a clean round on the exact head before publication, was missed for both PRs, and the post-merge review was offered as the substitute. Decision (Mitch, 2026-12-11): accepted; 1.7, 2.6 and 3.1 are checked. PR-1 was opened from 89290ea4 and PR-2 from b702ce6a; each then gained a task-update commit before merging. The dates of plan review rounds 22–34 and of every PR-1 and PR-2 review entry are the times each round's receipt was written, each checked to be later than the commit it reviewed; earlier plan-review dates are as written at the time. PR-2's timings, like PR-1's, came from the L1 and L2 harnesses rather than two `pnpm dev` configurations, alternating `main`'s and the branch's guest image with everything else the same (task 2.5).

## Plan review

Scope and bar for plan review: the plan must deliver option 1 before option 2, keep turn isolation and the guest's authority unchanged, and say how each PR is verified. A finding is blocking if following the plan would ship a defect a real VM turn can reach, break an existing spec requirement, or leave a task unverifiable.

- **2026-12-08T14:40+11:00, round 1 (GPT-6.2 Sol): 8 blocking findings, all fixed in the plan.**

  1. **Build inputs.** The build script was outside the runner build context, and the image has no `.node-version`. Fix: a dockerignore exception, and the target taken from the build's own Node.
  2. **TypeScript at run time.** Workspace packages export `.ts`, so leaving them external still loads TypeScript. Fix: bundle `@invimport/*`, and add a smoke check under `--no-experimental-strip-types`.
  3. **Spec coverage.** "Relays carry concurrent turns" also forbids idle guests, and replenishment ignored capacity. Fix: modify both requirements and add the last-free-lane scenario. Its sync order with `bi-034-catch-version-skew-early` is recorded.
  4. **Readiness.** A live launcher is not a ready guest. Fix: *preparing*, *ready* and *claimed* states, a `ready` line, a `docker wait` watch and a safe fallback window.
  5. **Teardown and orphans.** Fix: lanes stay reserved until the launcher exits, plus a lock and `started` marker sweep for hard deaths.
  6. **Stale image or profile.** A refresh could leave an old image or seccomp profile in a prepared guest. Fix: a generation check at handover.
  7. **VM-wide memory.** Fix: a reserve added to the always-on allowance, qualified at 2 GiB and 4 GiB under load.
  8. **Checks that miss the bundles.** Fix: a smoke script that runs every entry point and real guest path, and timing from `go`.

  Two minor findings (index wording, `.cjs` script) were also fixed.

- **Impact check before round 2.**
  - **Lock, marker and sweep.** Read every launcher path that the lock, the `started` marker and the sweep touch: `tool-turn.sh` cleanup, and the reap receipt in `$turn/reap/turn`. The plain route has no turn directory, so prepared guests are now limited to tool-capable relays; the spec and design say so.
  - **Search.** `grep plain` over the change found one other mention (task 3's launcher list), now fixed.
  - **Unaffected readers.** The coordinator's readers of the always-on allowance are `turn-capacity.ts` and its tests only.

- **2026-12-08T15:20+11:00, round 2 (GPT-6.2 Sol): 7 blocking findings; the loop was not converging, so the design changed.**
  - **Same class as round 1.** Five findings repeated round 1's class: teardown before confirmed removal, the sweep mistaking claimed turns, an unpinned image and profile, a fallback outliving the coordinator's wait, and memory not covering real configurations. The shared rule is now stated once in the design ("One rule") and checked as an invariant by the sequence test.
  - **Design changes that remove cases instead of patching them:**
    - the age limit is dropped;
    - each guest pins its image ID and profile copy;
    - one periodic sweep owns every unconfirmed removal, and only prepared launches are labelled for it;
    - a lane is released only on confirmed removal;
    - the fallback has a single deadline inside the coordinator's 45 s;
    - preparation is gated on real `MemTotal`.
  - **Bundling.** Inlined contracts code resolves its packages from `intake-server`, so those become direct dependencies, the build checks that every external resolves, and the lifecycle fixture is bundled.
  - **Evidence.** The latency evidence gained `guest_go`, `guest_claimed` and `vm_turn_admitted`, and the real-VM harness is named apart from the fake-Lima tests.
  - **Minor.** The tool-capable qualifier is now used throughout.

- **Impact check before round 3.**
  - **Age limit.** A search for age-limit wording (`age limit`, `expire`, `backstop`, `10 minutes`) found two stale mentions of the old state names; both are fixed.
  - **Launcher exit code.** The relay reads no launcher exit code today (`relay.mjs` has no `code` checks), so exit code 3 is new and only PR-3's code reads it. The cold path's ignored removal failure is pre-existing; task 4 records it in the register unless it is fixed alongside.
  - **Lock and sweep ordering.** The sweep must never see a labelled container before its lock exists, so the launcher now takes its lock before its first container.

- **2026-12-08T15:55+11:00, round 3 (GPT-6.2 Sol): 6 blocking findings; plan review paused for a design decision.**
  - **Option 1 finding, fixed.** The lifecycle fixture can't be bundled from `tests/fixtures`. It now gets its own build stage beside `frames.ts`, and the cancellation qualification checks it. The index wording minor is also fixed.
  - **Option 2 findings, the same class for a third round:**

    - a superseded guest holds the only lane at capacity 1;
    - the relay can't know the coordinator's real remaining wait, which starts before `go`, and a refusal before greeting can read as `agent_vm_unavailable`;
    - a lost removal acknowledgement leaves a lane held forever;
    - `started` doesn't mean the coordinator dispatched anything;
    - guests in *removing* are outside the memory reserve, and 448 MiB holds only at a reported 4096 MiB.

    The cause is the one the reviewer named: the socket, the launcher and the sweep each hold part of one run's state. The rule in the design doesn't converge while the relay owns that state. The design must change so the class can't occur, and that choice changes what an idle guest holds, so it goes to Mitch (design "Risks and open decisions").

- **2026-12-08T16:30+11:00, decision (Mitch): option A.** The coordinator owns prepared guests as idle connections. The relay-owned design, its start line, VM sweep and launcher changes are dropped; design, spec, proposal and tasks 3–4 were rewritten for option A.

- **Impact check before round 4.**
  - **Coordinator readers.** Every reader of the coordinator's idle and admitted connections: `idlePeer` (a prepared connection is taken like any idle one), `busyConnection` and `routeConnected` (both count it as admitted, which only shows the relay is running), `probeTerminal` (a probe that takes it destroys it after; the route is prepared again), `closeIfUnclaimed` (exempted), and `MAX_TURN_PEERS` (unchanged: prepared guests use relay lanes).
  - **`LaneOffers`.** In `next()`, a prepared start counts as starting. In `wait()`'s release, it is excluded from the starts a leaving waiter stops. `holdUntil` is respected by `prepare()`.
  - **Search.** `grep -n "carryTurn\|startLane\|sweep\|start line"` over the change found one stale relay-design line, now fixed.

- **2026-12-08T17:10+11:00, round 4 (GPT-6.2 Sol): 6 blocking findings, all fixed in the plan; 2 minors fixed.** This was the first round on option A.

  1. **Memory released before Docker releases it.** Fix:
     - a 90 s draining wait (the relay's own teardown bound) before a route is prepared again;
     - probes no longer take prepared connections;
     - the reserve is sized on the start-up peak;
     - the reserve applies only while prepared guests are on.
  2. **Capacity-1 relays.** Fix: the spec keeps the 30 s unclaimed window and says "one open offer while below capacity". A turn finding its route draining is requeued, not failed; this has a new scenario.
  3. **Refreshed runner or seccomp profile.** Fix: `vm:setup` writes a generation stamp (VM first, then host). The coordinator records it at the prepare call and re-reads it at claim, closing a stale prepared guest. This has a new scenario.
  4. **New launcher with an old image (PR-1).** Fix: an image label selects the bundle launch, falling back to `tsx`. The image keeps `src` and `tsx`, so the reverse order works too. Removing the fallback is a follow-up in task 5.3.
  5. **Smoke script would hang.** Fix: the script builds and loads both test targets itself and runs each entry point with fixture peers, time limits and teardown. The build also rejects TypeScript imports in its output.
  6. **Latency measure.** Fix: one coordinator clock, from `vm_turn_acquiring` to `vm_turn_admitted` by turn ID, for cold and prepared turns alike. Probes are excluded, and `go` to greeting is reported separately.

  Minors:

  - the credential test is now characterization;
  - the delivery map names the coordinator;
  - PR-1's coordinator log lines are in its overlap check.

- **Impact check before round 5.**
  - **Readers of the new draining state.** `prepareRoutes()`, and `noConnection`'s classification, which now requeues a draining route's turn. The startup reap check uses `probeTerminal`, which skips prepared connections, so it starts its own guest as today.
  - **`idlePeer` callers** (search `idlePeer(`): `turnConnection`, which may take a prepared connection after the stamp check, and `probeTerminal` via `available(true)`, which skips it.
  - **`ALWAYS_ON_MIB` readers** (search `ALWAYS_ON_MIB`): `turn-capacity.ts` and its test only. The reserve is now conditional on the setting, so the capacity tests cover both values.
  - **Launch commands** (search `import tsx` in `tooling/deployment`): `tool-turn.sh`, `relay.mjs`, `personal-claude.sh` and `personal-codex.sh`. All four get the label check; smoke scripts that run tests through `tsx` are unchanged.

- **2026-12-08T17:45+11:00, round 5 (GPT-6.2 Sol): 6 blocking findings.**
  - **Option 1, fixed in the plan:**
    - each launcher resolves the image ID and the bundle label in one inspect and launches the whole set by that ID;
    - the `go`-to-greeting time moves to the coordinator's clock (`vm_guest_go`, `vm_guest_greeted`), because the relay sees only TLS. Gate releases by failure are not samples.
  - **Option 2, open:**

    1. at relay capacity 1, a recovery probe can't get a lane while the prepared guest holds it;
    2. the generation stamp races with the refresh and with dispatch, and the pairing certificate's expiry isn't capped;
    3. a worker or egress container that dies while the supervisor waits leaves a broken prepared set;
    4. the 90 s drain bounds the relay's removal attempt, not confirmed removal, and a coordinator restart forgets it.

    Finding 4 is the same class as rounds 1–4 (removal treated as done before it is confirmed). The stopping rule applies: five plan rounds have run, and option 2's findings still block. Option 2 goes back to Mitch for a decision.

- **2026-12-08T18:05+11:00, decision (Mitch): option 2 moves out.** This change delivers option 1 only. The option 2 design, spec draft, round 5 findings and tasks 3–4 moved unchanged to `bi-036-prepared-vm-guests` (BI-036), which is not reviewed again until it is picked up. With no spec delta left, the `bi-034-catch-version-skew-early` overlap moves with it. BI-038 is now size S.

- **2026-12-08T18:40+11:00, round 6 (GPT-6.2 Sol), option 1 only: 3 blocking findings, all fixed in the plan; 2 minors fixed.** `skip_specs` was confirmed as justified.

  1. **Timing samples.** Each `runTurn` invocation now gets its own sample ID. `vm_turn_admitted` is logged once from the first validated provider-session frame, with the route and peer. Go and greeting events say whether a turn or a probe asked for the guest. A regression covers retry and probe interleaving.
  2. **Smoke proof.** Each case asserts the command its containers actually ran. The real paired process tests run with their settings and fail on a skip.
  3. **Lifecycle target.** It keeps the source-path fixture beside the bundled one, so an old launcher still runs the fixture. The smoke script runs both launches there.

  Minors:

  - the README and PR-1 row are corrected;
  - task 3 repoints BI-036's links and checks overlap before archive;
  - the Codex lock source is now `child.ts`.

- **Impact check before round 7.**
  - **Sample ID.** Search `context.identity.turn`: the sample ID is new and only the log lines read it, so requeue and retry behaviour is unchanged.
  - **Lifecycle target.** It now carries the fixture at both paths. Only `controlled-lifecycle` builds it; the personal target is unaffected.

- **2026-12-08T19:20+11:00, round 7 (GPT-6.2 Sol), option 1 only: 3 blocking findings, all fixed; 2 minors fixed.**
  - **Not converging.** Two of the three findings (the admission end marker, and the smoke test's skip rule) repeat round 6's classes. The shared cause was that the plan invented its own evidence mechanics instead of reusing what the code already has.
  - **Design change, not another patch:**
    - admission is logged where the startup gate already admits the provider, including Claude's effort frame, and only for that admission;
    - the smoke gate selects named offline cases and fails if a selected case doesn't run;
    - live subscription and tool cases use the existing `live-tools.sh` qualification.
  - **Image pruned mid-launch.** The launcher re-inspects once if its image ID disappears before any container is created.
  - **Minors.** PR-2 owns the database guard; the Ajv decision is left to BI-036; the PR-Z subject is the standard one; BI-036 links to the evidence rather than copying it.

- **2026-12-08T19:55+11:00, round 8 (GPT-6.2 Sol), option 1 only: 2 blocking findings and 1 minor, all fixed.** Both blockers were about which real cases the qualification can actually run; the round 7 design itself held.
  1. **Offline tool turns can't pass.** Tool-route admission needs subscription state. The offline gate now selects the `claude` and `codex` plain cases plus the lifecycle cancellation case, and completed native tool turns move to the live gate.
  2. **Live plain subscription cases weren't selected.** They now have named, must-run commands with their `INTAKE_TEST_LIVE_*` opt-ins, beside `live-tools.sh`.
  - **Minor.** The refresh regression asserts every container's image ID, egress included.

- **2026-12-08T20:30+11:00, round 9 (GPT-6.2 Sol), option 1 only: 3 blocking findings.** Rounds 7, 8 and 9 all found the same class: a check whose image, launcher, relay settings or expected command didn't match the cases it named. The shared rule is that every qualification case must state all four.
  - **Design change.** The scattered smoke and live rules became one qualification matrix in the design. Each row names its image, launcher (relay and `tool-turn.sh` from one checkout), relay settings, named cases and expected container command.
  - **The three findings are rows in it:**
    - the production worker is proven by live tool turns (L2), with command assertions;
    - old launcher on the new lifecycle image expects `tsx` (O3);
    - live plain cases get one paired plain subscription relay each, with built-in tools unset (L1).

- **2026-12-08T21:10+11:00, round 10 (GPT-6.2 Sol), option 1 only: 5 blocking findings; review paused for a decision.**

  1. The matrix expects `--no-experimental-strip-types`, which the launch commands don't pass, and the containers are removed before they can be inspected.
  2. Row O6 would call the real `claude` and `codex` CLIs, because `controlled-provider` doesn't shim the catalogue and credential paths.
  3. Restricting the plain dispatch smoke drops the synthetic ask/resume case, which PR-2 needs, because `synthetic-turn.ts` reaches `db/authority.ts`.
  4. Row O5 tests only `tool-turn.sh`'s retry, not the relay's or the personal launchers', or a change of label state.
  5. The relay's awaited image inspect opens a gap before `carryTurn` installs its close handler.

  Findings 4 and 5 come from the mixed-version launcher fallback added in round 4. Findings 1–3 are the qualification class again. The fixed BI-038 wording was the one minor.

  Ten rounds in, the loop is not converging, so the choice goes to Mitch: drop mixed-version support, or keep patching.

- **2026-12-08T21:40+11:00, decision (Mitch): drop mixed-version launcher support.** Launchers and runner come from one version; `pnpm dev` already keeps them matched.
  - **Removed:** the image label, the inspect-and-retry, the `tsx` fallback, the source-path lifecycle fixture, and matrix rows O3–O6. That removes round 10's findings 4 and 5.
  - **Round 10's other findings, on the simpler footing:**
    1. every launch now passes `--no-experimental-strip-types`, and each launcher logs a `guest_launch` line with its arguments before it starts a container, so nothing depends on inspecting removed containers;
    2. the credential and catalogue entry points are proven live (L3, the Settings page with linked accounts), with `test_operator_key.py` for their arguments, instead of an offline row that would hit the real CLIs;
    3. O1 reuses `tests/dispatch/smoke.sh` unchanged, synthetic case and four-journal check included, and task 2 names both database edges.

- **Impact check before round 11.** A search for label, fallback, either-order, O3–O6 and `guest-bundle-smoke` wording over the change: every match was removed or rewritten. The `tsx` follow-up line in task 3.2 is gone, since there is no fallback.

- **2026-12-08T22:15+11:00, round 11 (GPT-6.2 Sol), option 1 only: 3 blocking findings and 2 minors, all fixed.** None asked for mixed-version support back.
  1. **L3** now needs a fresh status and catalogue result from the VM after a service restart: Claude `not_listed`, Codex a fresh list. Cached lists or `unavailable` fail it.
  2. **L1** names its owned PostgreSQL setup, the two database settings, and each provider's test-name pattern.
  3. **Rollout** is scoped: a managed VM refreshes automatically; an unmanaged VM needs `pnpm vm:setup`; a standalone launcher needs the matching image loaded first. The stale `tsx` fallback sentence is removed from the proposal.
  - **Minors.** O2's pass condition is the cancellation test's own assertions. The PR-2 guard also checks resolved inputs under `src/db/`.

- **2026-12-08T22:45+11:00, round 12 (GPT-6.2 Sol), option 1 only: 2 blocking findings and 1 minor, all fixed.**
  1. **A third database edge.** It runs through `media/inputs.ts` (`decodeMediaInputs`). PR-2 now moves the decoder, encoding and integrity helpers to a database-free module, with validation and bytes unchanged.
  2. **L3 now names the owning boundary.**
     - Status: Claude `saved`, Codex `signed_in`, with Codex polled past `checking`.
     - Catalogue: Claude is recorded `not_listed` by the host after a refresh request. Codex has a fresh `source=cli`, `read_in=vm` list.
     - Launch lines come from a reprovision, not a container restart.
  - **Minor.** PR-2 measures both end-to-end intervals; the events carry a monotonic `at_ms` field.

- **Impact check before round 13.** A search for `decodeMediaInputs` callers and for the importers of `media/inputs.ts` shows that the move must keep the transaction code's import path working; task 2's pure-move commit covers both sides.

- **2026-12-08T23:15+11:00, round 13 (GPT-6.2 Sol), option 1 only: 3 blocking findings and 2 minors, all fixed.** All were about how the evidence is gathered; none about guest behaviour.
  1. `vm_turn_admitted` records who started the peer (this attempt, another attempt, a probe, an older relay) separately from whether it was idle, with a regression for a probe-started peer.
  2. L3 waits for each provider's refresh request to be consumed before reading, and Claude's check uses the attempt fields (`attempt_in=vm`).
  3. Each matrix row runs in its own environment, clearing the route, tools, lifecycle and live-test variables first.
  - **Minors.** L3's launch records come from the reprovision that loaded the image, or a rerun of the provider launchers. The stale-image warning already exists, so it's verified, not changed.

- **2026-12-08T23:45+11:00, round 14 (GPT-6.2 Sol), option 1 only: 1 blocking finding and 2 minors, all fixed.** Blocking findings fell from three per round (rounds 11–13) to one.
  1. **L3's freshness check is executable.** It uses a real profile with subscription authentication for both providers, a read-only baseline of each subscription row's `refresh_seq`, request time and result timestamp, and polling until all three have moved.
  - **Minors.**
    - The bundles use linked source maps, and the build checks one mapped stack frame.
    - The proposal no longer lists `ProcessingCommandV5` as a guest validator; the host validates it.

- **2026-12-09T00:20+11:00, round 15 (GPT-6.2 Sol), option 1 only: 3 blocking findings and 1 minor, all fixed.** Two of them follow from requiring matched versions, and are now part of the rollout rules.
  1. **One version per VM at a time.** Relays keep a mutable tag, so drain and stop them before another checkout refreshes the VM, or use a separate VM, and run one turn after each switch.
  2. **Packaged rollback** keeps the matching launcher checkout with each image pair, and reprovisions the provider services before restarting.
  3. **L1** runs on the already-linked personal installation; only the database and the coordinator port are disposable.
  - **Minor.** The lifecycle fixture ships with its own linked map.

- **2026-12-09T00:55+11:00, round 16 (GPT-6.2 Sol), option 1 only: 2 blocking findings and 1 minor, all fixed.**
  1. **One order for every version switch.** A pull, a rollback in place, or another checkout all follow the same steps: drain, stop the relays, refresh or restore the image and the provider services, start the matching launchers, then confirm one turn. The unmanaged instructions now point to that order.
  2. **Deadlines.** Every matrix row has an outer deadline and bounded cleanup that confirms the relay exited. A timeout or an unconfirmed cleanup fails the row.
  - **Minor.** On a repeat run, L3 reuses its launch records when they name the same image ID, or else reruns the provider scripts.

- **2026-12-09T01:30+11:00, round 17 (GPT-6.2 Sol), option 1 only: 2 blocking findings and 1 minor, all fixed.**
  1. **L3's Codex check** also requires a final state of `current` with `failure` unset, since a failed requested read keeps the earlier list and timestamps.
  2. **Cleanup** must confirm that the relay exited and that none of the row's run-ID containers remain before the next row starts; otherwise qualification on that VM stops.
  - **Minor.** The Codex lock citation now points to `session-adapters.ts` (`runCodexSession`).

- **2026-12-09T02:00+11:00, round 18 (GPT-6.2 Sol), option 1 only: 1 blocking finding and 2 minors, all fixed.**
  1. **L2** runs `live-tools.sh` with web `off` and with web `on` for each provider, so a policy the bundled supervisor fails to publish is caught by the public-PDF check.
  - **Minors.**
    - The unmanaged warning compares the host-local image only, so the plan doesn't treat silence as proof.
    - The runner's default `Config.Cmd` is asserted after the build.

- **2026-12-09T02:30+11:00, round 19 (GPT-6.2 Sol), option 1 only: 1 blocking finding and 1 minor, both fixed.**
  1. **L2's fixture containers** in `live-tools.sh` get a row-owned label before launch, and cleanup confirms none with that label remain.
  - **Minor.** The helper list for PR-2 comes from the metafile's edges plus the source imports on each edge.

- **2026-12-09T03:00+11:00, round 20 (GPT-6.2 Sol), option 1 only: 1 blocking finding and 1 minor, both fixed.**
  1. **Cleanup finds containers by label, not by launch line.** Every qualification container carries a row-owned label from creation (`INTAKE_QUALIFICATION_ROW`), and cleanup queries that label. A killed relay that never forwarded its `guest_launch` line can no longer hide a container. A regression drops the launch stderr to check this.
  - **Minor.** The dispatch command assertions are marked new, and a `relay-turns.test.cjs` case covers the plain relay's arguments.

- **2026-12-09T03:30+11:00, round 21 (GPT-6.2 Sol), option 1 only: 2 blocking findings and 1 minor; review paused for a decision.**

  1. L3's reprovisioned provider services are long-lived (`--restart=unless-stopped`). With the row label they can never pass an empty-label check, and without it they're invisible to cleanup.
  2. The row label doesn't cross the relay's `limactl shell` / `sudo sh -c` hop to `tool-turn.sh`, so tool containers would be unlabelled.

  Rounds 17, 19, 20 and 21 found the same class: automatic proof that a failed or timed-out row left nothing behind. Each fix added plumbing (labels, an environment variable in production launchers) that opened a new gap. The proposal to Mitch is to drop automatic cleanup confirmation in favour of a manual stop-and-inspect rule.

  - **Minor, fixed.** BI-038 no longer says every turn starts from cold.

- **2026-12-09T09:00+11:00, decision (Mitch): manual cleanup check; automatic cleanup deferred to BI-037.** A failed or timed-out row stops qualification on that VM until the operator checks it by hand. The row-label scheme, the `INTAKE_QUALIFICATION_ROW` setting and the dropped-log regression moved unbuilt to `bi-037-automatic-qualification-cleanup` (BI-037), together with round 21's two open findings. The production launchers change only their launch command.

- **2026-12-09T11:41+11:00, plan review round 22 (GPT-6.2 Sol, on 48e3c779): 1 blocker, 1 minor, both fixed.**
  - **Blocker:** a row that times out during `pnpm vm:setup` can leave a detached provider script running, so the manual check could pass just before it starts another service. Fix: the operator first confirms setup and provisioning have finished, stays stopped while they run or their outcome is unknown, and after L3 checks the provider services run on the candidate image. Impact check: only the matrix preamble and task 1.4 describe the check (`grep -n "by hand" design.md tasks.md`); both updated.
  - **Minor:** archive task 3.2 now also repoints BI-037's links.

- **2026-12-09T11:45+11:00, plan review round 23 (GPT-6.2 Sol, on e9846ca5): 2 blockers, 1 minor, all fixed.**
  - **Timing routes:** `pnpm dev` starts only the Claude and Codex subscription relays, both in one mode set by `INTAKE_VM_AGENT_TOOLS` (default on, `tooling/dev/settings.cjs`). Timing now names the four subscription routes and two matched configurations per revision; `none:plain` stays O1's functional coverage. Impact check: `grep -n "each route\|every route\|per route" design.md tasks.md` matched the latency row, the live-turn and timing bullets and 1.6; all updated, and 2.5 points at 1.6.
  - **L3 image identity:** a tag-only launch line can't prove the build, so L3 inspects the running management and catalogue containers' `.Image` and command. Launch lines are supporting evidence. No other row reuses old launch lines (`grep -n "reuse" design.md tasks.md`).
  - **Minor:** repository rollback reverts PR-2 before PR-1, or restores the last matched release.

- **2026-12-09T11:49+11:00, plan review round 24 (GPT-6.2 Sol, on 24eef62f): 1 blocker, 2 minor, all fixed.**
  - **Blocker (source accuracy):** the proposal named `NativeAgentResult` and `SessionFailure` as guest validations; on the VM session paths the guest validates only the `ProcessingInputV6` manifest. Corrected, and the \~0.75 s is described as the first manifest validation including the contracts import. Impact check: `grep -n "NativeAgentResult\|SessionFailure\|Validator compile" *.md` found no other claim.
  - **Minor:** L3's Codex poll now waits for `signed_in` with a newer `checked_at` and `refreshing` false (`intake-server/src/agents/provider-status.ts`), so a running service's previous result can't pass.
  - **Minor:** the coordinator change is four timing events plus connection-scoped start attribution, dropped on close and never used for lane or gate decisions. Impact check: `grep -n "log lines" *.md` matched design (two places), the proposal (two) and the PR table in tasks; all updated.

- **2026-12-09T11:53+11:00, plan review round 25 (GPT-6.2 Sol, on 61d77dad): 1 blocker, 2 minor, all fixed.**
  - **Blocker:** L3's Codex check could still pass on a cached result: `CodexAccount.checkDue()` can skip a refresh, and `checked_at` is receipt time minus a reported age. Rounds 24 and 25 both found freshness gaps in this one check, so instead of another comparison rule the design removes the earlier result: after verifying the container's image and command, restart that Codex management container and poll for `signed_in` with `refreshing` false. Impact check: `grep -n "checked_at\|refresh" design.md tasks.md` matched only this status bullet and the separate catalogue freshness check, which is unchanged; the restart keeps the verified image and command.
  - **Minor:** PR-1 makes `live-tools.sh` wait up to 30 s for its relay after signalling it, so the next L2 case can't start beside it.
  - **Minor:** rounds 22 to 24 now carry the review files' completion times with offsets.

- **2026-12-09T11:57+11:00, plan review round 26 (GPT-6.2 Sol, on b74e0c46): 1 blocker, 1 minor, both fixed; loop paused.**
  - **Blocker:** L3's first host poll after the Codex restart could return a status cached for 5 s from before it. Third freshness gap in this check (rounds 24 to 26), each at a different layer. Rule now stated once: every status read L3 counts is a forced `?refresh=true` read started after any restart, which bypasses the host cache and never joins an earlier read (`provider-status.ts` `PROVIDER_STATUS_CACHE_MS` and the refresh branch; `coordinator.ts` `sharedRead`). Applied to both providers. Impact check: `grep -n "status read\|poll" design.md tasks.md` matched only the L3 row (its status bullet and its catalogue poll, which reads database rows, not the status cache).
  - **Minor:** the promised remeasure of the first validation now has a task: 1.6 times a cold `ProcessingInputV6` validation with a separately labelled probe.
  - **Loop paused for Mitch:** rounds 22 to 26 each found one blocker in the live qualification steps, not in the design. Asked whether to run another round or mark #373 ready.

- **2026-12-09, merged `main` (46569808) into the plan branch.** Main moved under the plan: `relay.mjs` now writes a `guest_launch` line (`run_id`, `lane_port`); the runner image gained the `controlled-greeting` target, whose `held-guest-main.sh` matches the source path `src/agents/shared-vm/guest-main.ts`; `smoke.sh` gained four scenario modes (`capacity`, `admission`, `gate-cancel`, `greeting-cancel`); and `relay.mjs` gained `INTAKE_VM_STATUS_FORWARDING`. Updated the plan: PR-1 extends the existing launch line, retargets the greeting fixture at the bundle path (otherwise the hold would be skipped silently), the matrix gains O3 for the scenario modes, and rows clear the forwarding setting. Impact check: a script listing every backticked path in the plan against `git ls-files` found only files the plan creates (`build-guest.cjs`, the `.mjs` bundles, `turn-runtime.ts`, the guard test); `grep -n "O1, O2\|O1 and O2" *.md` matched the README task, 1.4 and the PR-1 checks, all updated except the deadline sentence, which keeps O1 and O2's 20 minutes. `synthetic-lead-state.ts`, split out of `synthetic-lead.ts`, imports only `node:fs` and contracts, so PR-2's database edges are unchanged.

- **2026-12-09T16:25+11:00, plan review round 27 (GPT-6.2 Sol, on 0d7c470f): 3 blockers, 2 non-blocking, all fixed.**
  - **ID collision:** the merge brought main's BI-035 (Route the app through the intake API). This change is renumbered BI-038, the next unused ID on any branch (`git log --remotes -S "BI-038"` found none); BI-036 and BI-037 keep their IDs, and their prerequisite links now name BI-038. Earlier entries in these notes are updated to BI-038 as well, so the notes name one item throughout.
  - **O2 forwarding:** forwarding is on by default and the smoke guard refuses the status relays' calls (issue #477), so O2 sets `INTAKE_VM_STATUS_FORWARDING=0`. O3's modes turn it off themselves; L3 keeps it on.
  - **O3 capacity:** `capacity` needs the README's 4 GiB VM (turn capacity 3); the row records the warm-up capacity and stops on any other value.
  - **L3 Codex status:** forced reads can start a new check, so `refreshing` may never read false; after the verified restart the row accepts the first `signed_in`. The no-join claim is narrowed to Codex; Claude's forced read may join an in-flight coordinator read, acceptable because `saved` reflects the saved credential.
  - **Cold-validation probe:** same manifest and a fresh process on both launch paths, contracts load and first validation reported separately.
  - **Impact check:** `grep -rn "BI-035" openspec/changes/{bi-038-faster-vm-agent-turns,bi-036-prepared-vm-guests,bi-037-automatic-qualification-cleanup} docs/PLANNED_FUNCTIONALITY.md` leaves only main's entry and `bi-035-route-frontend-through-intake-api`; `grep -n "FORWARDING" design.md tasks.md` matches O2, O3 and the README task, consistent.

- **2026-12-09T16:43+11:00, plan review round 28 (GPT-6.2 Sol, on 9f3ce133): 1 blocker, 2 minor, all fixed.**
  - **Blocker:** task 1.4 required provider services on the candidate image after any failed row, which a dedicated offline VM (O1–O3) can't satisfy. The provider-service check now applies only after a failed L3; offline rows check processes and containers only. The design's matrix preamble says the same.
  - **Minor:** the BI-038 links in the proposal and task context now use `#bi-038--faster-vm-agent-turns`.
  - **Minor:** `runner.Dockerfile.dockerignore` already admits `intake-server/scripts/build-guest.cjs` through `!intake-server/` (as it admits `held-guest-main.sh`), so the planned ignore exception is dropped; the digest regression stays.
  - **Impact check:** `grep -n "dockerignore" design.md tasks.md` now matches only the design's two explanations and the fixture note, and the proposal's affected-file list drops the ignore file; `grep -n "bi-035" *.md` matches only notes history; `grep -n "candidate image" design.md tasks.md` matches L3 and the two cleanup statements, consistent.

- **2026-12-09T17:37+11:00, plan review round 29 (GPT-6.2 Sol, on 38b062d0): 2 blockers, 1 minor, all fixed.**
  - **Blocker:** after a failed L3 the rule asked both that no container the row started remains and that the reprovisioned provider services run on the candidate image. The named long-lived services are now exempt from the no-container check and verified by image instead; every other container must be gone. Task 1.4 says the same.
  - **Blocker:** the design said offline rows never complete a native tool turn, but `smoke.sh` turns the Claude tool route on for `controlled` and every target mode with a sentinel token (lines 386–397). O3's expected launches now require the worker bundle in every mode, naming the production worker for `admission` and `gate-cancel` (`controlled-provider`) and the fixture worker for `capacity` and `greeting-cancel`; L2 is the production worker's proof with real subscriptions.
  - **Minor:** Codex's `current` is derived by `model-catalog/api.ts`, not stored, so L3 reads it from `GET /api/v1/agents/models` after the database poll; Claude's check names `failure='not_listed'`.
  - **Impact check:** `grep -n "offline\|fixture worker\|production worker" design.md tasks.md` matched the O2 and O3 rows and the corrected paragraph, consistent; `grep -n "current" design.md` in L3 matches only the corrected Codex bullet.

- **2026-12-09T17:44+11:00, plan review round 30 (GPT-6.2 Sol, on 8fe85187): 2 blockers, 1 minor, all fixed.**
  - **Blocker:** `@sinclair/typebox`, `ajv` and `jsonc-parser` become direct `intake-server` dependencies, but no intake-server source imports them, so `pnpm lint:unused` (run by `lint.yml`) would reject them. `build-guest.cjs` sits under Knip's `scripts/**` entry (`knip.json`), so it resolves each by name; PR-1's verification now lists `pnpm lint:unused`.
  - **Blocker (source accuracy):** `smoke.sh` seeds the sentinel token only for `admission` and `gate-cancel`; the paragraph now says so.
  - **Minor:** `relay.mjs` may already have armed its 60 s guest-exit timer (`GUEST_EXIT_MS`) before the signal, then spends up to 10 s removing (`GUEST_REMOVE_MS`), so the `live-tools.sh` wait is 90 s, within L2's 30-minute deadline.
  - **Impact check:** `grep -n "typebox\|jsonc-parser\|lint:unused" design.md tasks.md` matches the resolver bullet, the dependencies task, and PR-1's and PR-2's verification lists, consistent; `grep -n "sentinel" design.md` matches only the corrected paragraph.

- **2026-12-09T17:49+11:00, plan review round 31 (GPT-6.2 Sol, on ef3bc20f): 1 blocker, 1 minor, both fixed.**
  - **Blocker:** on a tool route the relay's `guest_launch` line marks the `limactl … tool-turn` dispatch, not a container launch, and the O3 tests read its `lane_port` to find the run (`vm-smoke-world.ts`). The record is kept and marked `role: dispatch` with no command; the plain route's record names the supervisor it starts; tool-turn container commands come from `tool-turn.sh`'s per-container records joined by `run_id`. Egress is `python3 /opt/guest-tools/guest-egress.py`, as every launcher runs it. Same evidence-boundary class as earlier rounds; rule stated once: each record proves only what its writer launches.
  - **Minor:** the old-launcher claim is limited to the personal runner; controlled targets need matched launchers to exercise their fixtures.
  - **Impact check:** `grep -n "guest_launch" design.md tasks.md` matches the launch-evidence bullet, the fixture note, the tests task, the README task and 1.4; each now refers to records by writer, consistent.

- **2026-12-09T17:56+11:00, plan review round 32 (GPT-6.2 Sol, on 65216405): 1 blocker, 2 minor, all fixed.**
  - **Blocker:** the plan named each record's writer but not its stream. `tool-turn.sh`'s stdout is the TLS stream to the coordinator, and `worker_id=$(isolated -d …)` captures the worker ID from stdout (line 50), so a record there would break the greeting or corrupt the removal receipt. Records are JSON lines on stderr only, built from the `docker run` argument array; `test_tool_turn.py` checks clean stdout and exact-ID cleanup.
  - **Minor:** the design's per-row reset list now includes `INTAKE_VM_STATUS_FORWARDING`, matching the task, with L3 leaving it at its default of on.
  - **Minor:** rounds 27 to 31 now carry the review files' completion times with offsets. The merge-of-main entry has no recorded time and keeps its date.
  - **Impact check:** `grep -n "stderr\|stdout" design.md tasks.md` matches the stream rule, the tests task and the plain relay (which already writes to stderr), consistent; `grep -n "STATUS_FORWARDING" design.md tasks.md` matches the reset list, O2, O3 and the README task.

- **2026-12-09T18:25+11:00, plan review round 33 (GPT-6.2 Sol, on 3ee1d6c7): 1 blocker, 1 minor; minor fixed, blocker deferred by decision.**
  - **Blocker:** two checkouts share the VM's runner tag, so a second checkout's refresh can replace the image under the first one's running bundle relays, and its next guest fails before greeting. The design claimed managed startup "always" matches. The supervisor lock covers one checkout only (`tooling/dev/supervisor-lock.cjs`).
  - **Decision (Mitch): state the limit and defer enforcement.** The managed-VM claim is corrected, the README task adds the one-checkout rule, the design records it under "Risks and open decisions", and enforcement moves to `bi-039-vm-checkout-ownership` (BI-039).
  - **Minor:** the VM-side launchers serialize JSON with shell built-ins and `sed` only, since the VM has no Python, Node or `jq`; tests run with a stock VM's `PATH` and an argument with quotes, a backslash and a newline.
  - **Impact check:** `grep -n "always match\|one checkout" design.md tasks.md` matches the corrected managed-VM bullet, the new risk and the README task, consistent.

- **2026-12-09T18:44+11:00, plan review round 34 (GPT-6.2 Sol, on 8a4ec064): 1 blocker, 2 minor, all fixed.**
  - **Blocker:** `test_tool_turn.py`'s fake `docker` calls `python3` by name (lines 15–24) to record arguments and bind the worker socket, so a stock-VM `PATH` would break the fixture, not test the launcher. The harness passes the fake an absolute interpreter path; records are compared with the fake's independently captured argument list.
  - **Minor:** a peer address and port is unique only while its connection is open, so the timing events carry a coordinator-local launch ID and joins use it; the peer stays for troubleshooting.
  - **Minor:** the two-checkout failure is described precisely: a second checkout that passes the existing checks can retag the image, and the clear failure is bundle launchers left on a pre-bundle image. The operator rule and the BI-039 deferral are unchanged.
  - **Impact check:** `grep -n "peer" design.md tasks.md` matches the latency row, coordinator-events bullet, timing task and PR-1 timing check, all now keyed by launch ID; `grep -n "PATH" design.md tasks.md` matches the serializer bullet and the launch-log task, consistent.

## Open items

- **Automatic qualification cleanup:** deferred to [`bi-037-automatic-qualification-cleanup`](../../bi-037-automatic-qualification-cleanup/) (BI-037) with round 21's open findings.
- **Two checkouts on one VM:** deferred limit; enforcement owned by [`bi-039-vm-checkout-ownership`](../../bi-039-vm-checkout-ownership/) (BI-039).
- **Known issues from PR-Z review:** [#561](https://github.com/MitchReyno/InvenTree-Importer/issues/561) (the "Unexpected challenges" section still says none) and [#562](https://github.com/MitchReyno/InvenTree-Importer/issues/562) (PR-Z's review rounds are recorded in #556, not here), both Low.
- **Known issue from PR-2:** [#554](https://github.com/MitchReyno/InvenTree-Importer/issues/554) (a turn cancelled just after its guest starts can end as an unconfirmed reap; no `TODO`, since the cause is not yet located at one code site).
- **Known issues from PR-1:** [#539](https://github.com/MitchReyno/InvenTree-Importer/issues/539) (a relay once stayed running after `SIGTERM`), [#540](https://github.com/MitchReyno/InvenTree-Importer/issues/540) (the status pump treats a Lima multiplexing warning as a failed start; `TODO(#540)` in `relay.mjs`), [#546](https://github.com/MitchReyno/InvenTree-Importer/issues/546) (qualification witness or marker left after an interrupted row; `TODO(#546)` in `witness.sh`), [#548](https://github.com/MitchReyno/InvenTree-Importer/issues/548) (a computed dynamic import of a `.ts` file passes the bundle build; `TODO(#548)` in `build-guest.cjs`).
- **Prepared guests:** moved to [`bi-036-prepared-vm-guests`](../../bi-036-prepared-vm-guests/) (BI-036) with round 5's four open findings; not reviewed until it is picked up.
