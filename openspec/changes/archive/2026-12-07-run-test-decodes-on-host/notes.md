# Implementation notes

## 2026-12-07T00:23+11:00 — Task 1: host decoder

- **One deadline, in the supervisor.** The design makes the supervisor's 25-second deadline the only one, so `runDecoderChild` keeps no timer of its own: it waits for the supervisor's process group to close and then ends the group in `finally` in case anything is left. The supervisor clears its deadline timer and parent check when the decoder exits.
- **`installHostDecoder(launch?)`.** The helper takes an optional launcher in place of the host one, so tests can record requests, fail every decode (`hostLauncher({ program })`) or hold requests for the contention check. With no argument it is the `installHostDecoder()` of the design.
- **A foreign image is refused with its own error,** `host_decoder_image_refused`, before any child starts, not `decoder_interrupted`.
- **The child's stderr is discarded,** as `launchDecoder` does.
- **Files the plan did not name.** `tests/support/decoder-samples.ts` holds the samples (the decoder package's bench photo and the Research PDF) and the summary of what tests rely on (readiness, page count, dimensions, rendition and view sizes), so the fast test and the qualification compare the same facts. `tests/qualification/host-decoder-parity.ts` is the 1.3.1 qualification, kept so a reviewer can rerun it, and `tests/fixtures/host-decoder-parent.ts` is the stand-in test process the serial supervisor test kills.
- **Expected values.** The fast test's literal expectations come from the Docker run of the qualification, not from the host decoder.
- **RED proof for the socket case.** The 502 and `decoder_dispatch_refused` come from the unchanged production dispatcher and client, so there is no runner check to disable for them; the exit-check mutation made the 502 case fail as well.

## 2026-12-07T00:28+11:00 — Task 2: PG files

- **The `interrupted` case has its own file,** `tests/pg/host-decoder.test.ts`, with a nearby control: the same known-good upload decoded by the working host decoder is stored `ready` and its `decoder_build` ends with `HOST_TEST_DECODER_IMAGE`. RED was the failing case run with the working launcher in place of the failing one: it read `ready`, not `interrupted`.
- **"Decoder launch unavailable" in the direct runs** means `INTAKE_MEDIA_DECODER_IMAGE`, `INTAKE_MEDIA_PROBE_IMAGE` and `INTAKE_MEDIA_DISPATCH_SOCKET` unset and a `docker` first on `PATH` that always fails, so any decode reaching the container route would be interrupted.
- **Machine load differed between runs.** The full-tier baseline and branch runs had varying, higher loads (about 12–26 and 24 falling to 6 per #342), so the full-tier comparison is unverified (KI-029). The paired per-file runs ran back to back at load 5–8, so they compare base and branch under the same load.

## 2026-12-07T00:41+11:00 — Tasks 3 and 4

- **The spawned children decode nothing.** In `research-processing`, `manual`, `agents` and `processing` the web, runner, executor and worker children get explicit environments with no decoder image or dispatcher socket, and the direct runs had a failing `docker` first on `PATH`; all four files passed.
- **The contention check is kept in the repository.** `tests/qualification/host-decoder-contention.ts` runs `inbox`'s preview case from one checkout and `media-executor`'s repair case from another. The hold is a rendezvous directory named by `INTAKE_TEST_DECODER_RENDEZVOUS`, which `installHostDecoder` reads only to wrap its launcher; the plan did not say how the launcher would be made to wait, and a moved case installs the default decoder itself. The rendezvous refuses a request still alone after two minutes.

## 2026-12-07T01:55+11:00 — Concurrency budget and slower files

- **Capacity stays at 2.** The design lowers the per-file capacity to 1 if the full tiers regress or a deadline is hit. No deadline was hit and no moved file failed in the full PG and process tiers with the host decoder. The before and after tier totals ran under different machine load, so they cannot show whether the tiers got slower or faster. The per-file comparison below, run back to back under the same load, is the evidence instead. The measurements are in the PR description.
- **Files that ran slightly slower stay on the host decoder.** The design keeps a moved file's decodes on Docker if host decoding makes it slower. In the first paired run, `record-effects`, `batch-settings-journey` and `supported-effects` were 1 to 5 seconds slower on the branch. Three more paired rounds, alternating which side ran first, did not confirm it:
  - `record-effects` was slower on whichever side ran second, and the averages were within a second of each other.
  - `batch-settings-journey` took the same time on both sides.
  - `supported-effects` stayed 0 to 2 seconds slower, about 2% of 82 seconds.

  The remaining difference is small next to the Docker route's failures and hangs under contention, which this change removes. Moving `supported-effects` back would make 15 cases depend on the decoder image again, so it stays on the host decoder.

## 2026-12-07T02:11+11:00 — Review round 1

- **The supervisor owns the decoder's process group.** The decoder now runs in a process group of its own, which the supervisor ends at the deadline, on SIGTERM, when its parent is gone, or when the decoder exits. The supervisor does not kill itself. It stays alive until it has reaped the decoder, and it exits non-zero if it had to end the decoder or a descendant was still running after the decoder exited. It reports the decoder's process ID on stderr, so the runner can kill both groups in `finally`.
- **The runner has bounds of its own.** This supersedes Task 1's single deadline. `runDecoderChild` stops waiting for the pipes 5 seconds after the deadline, or 2 seconds after the supervisor exits, so a descendant that escaped the decoder's group cannot hold a decode open. Ending a decode early (the output bound or an abort) sends the supervisor SIGTERM rather than killing it.
- **Launchers take an abort signal.** `DecoderLaunch` receives the dispatcher's teardown signal. `restore()` aborts it, closes the dispatcher and waits for every launch to settle before it removes the socket directory. `installHostDecoder` removes its directory when the dispatcher cannot listen.
- **The rendezvous waits 10 seconds,** not the two minutes of Task 4. With the 25-second decode deadline, a refused request stays inside the dispatcher client's 40-second request budget. The contention check now waits for both killed runs to close before it removes the rendezvous directory.
- **Parity requires complete results.** Both routes must give a ready decode with at least one page, ready renditions and a ready view (`completeSummary`) before their summaries are compared.
- **The reservation cases hold the dispatcher's other slot,** so a request that skipped its reservation would be refused.

## 2026-12-07T02:56+11:00 — Review round 2

- **The supervisor reports the decoder last.** It installs its deadline, parent check and exit handler before it writes the decoder's process ID. If that write fails because the caller has gone, it ends the decoder's group, and exits non-zero once it has reaped the decoder.
- **A late decode settles only after its supervisor exits.** When the runner's bounds run out, it kills the decoder's group and asks the supervisor to exit with SIGTERM. It kills the supervisor only if it has not exited within 2 seconds, then waits for that exit before the launch settles. The dispatcher's slot and `restore()` therefore wait for the process, not for signal delivery. This supersedes round 1's "kill both groups in `finally`".

## 2026-12-07T03:17+11:00 — Review round 3

- **The decoder starts only after it has been reported.** The supervisor runs the decoder through `tests/support/host-decoder-bootstrap.ts`, which leads the decoder's process group and waits for one byte on a pipe from the supervisor. The supervisor sends it only after writing the group's ID to the runner. If the supervisor stops before then and is killed, the pipe closes and the bootstrap exits without starting the decoder. If the supervisor is lost while the decoder runs, the bootstrap kills its group. This closes the window where a decoder could run with no group known to the runner.
- **The supervisor and bootstrap refill descriptors 0 and 1.** With an extra pipe to its child, a process that had closed its stdin and stdout aborted in libuv (`fd > STDERR_FILENO` in `uv__close`) when the child exited. Both reopen `/dev/null` on those descriptors straight after closing the request's pipes. The supervisor tests now require exit code 1, not just a non-zero result, so an abort fails them.
- **Process group signals go through `tests/support/process-group.ts`.** It refuses a missing ID and any group ID below 2, because group 0 is the caller's own group and `kill(-1)` signals every process the user owns. The runner, the contention check, the serial test and the fast tests all use it; the supervisor and bootstrap import only built-ins and check the ID themselves.
- **Saved environment variables are restored by deleting them when they were unset.** Assigning `undefined` sets the string `"undefined"`, which made `os.tmpdir()` a relative path.
- **The serial supervisor test bounds its cleanup.** Its stdout read, exit wait and polling stop when the case settles. Cleanup kills the stand-in's whole process group, which it now gets with `detached`, and any reported groups, then waits at most 5 seconds for the watcher and the stand-in.

## 2026-12-07T03:55+11:00 — Review round 4

- **The fast tests no longer time cleanup.** `runDecoderChild` takes an `onBoundRanOut` callback, called when its own bounds end a decode because the supervisor did not. The fast tests assert it was not called where the supervisor should end the decode, and was called for a descendant that escaped the decoder's group. The in-flight restore case gives its decode a 60-second deadline and requires `restore()` to finish within the 10-second child watchdog. The 1.5-second wall-clock checks are gone.
- **Cleanup of a decoder that should never have run is checked.** The unreported-decoder and in-flight restore tests read the decoder's recorded process ID in `finally`, kill that process directly (the bootstrap, not the decoder, leads the group), and require it to be gone within the reap window.
- **`pg/host-decoder.test.ts` disposes its fixture if the dispatcher fails.** The fixture and the dispatcher each have their own `try`/`finally`. The other moved files install the dispatcher in `before`, ahead of any fixture, and each test disposes its own fixture, so a failed install leaks nothing there.

## 2026-12-07T12:45+11:00 — Review round 5

- **`restore()` may be called more than once.** The first call puts the environment back and stops the dispatcher; later calls wait for that stop and remove the directory again, without touching the environment. Cleanup can therefore always call it, even after a test called it as the action under test.
- **Tests clean up a dispatcher from the moment it is installed.** The in-flight restore cases share a helper whose `finally` restores the dispatcher, puts the environment back and ends the decoder, whichever step failed. A new case makes the wait for the decoder fail and checks the socket directory is gone and nothing accepts connections. The rendezvous case now sets its environment and installs inside its `try`. The other installs and supervisor spawns in the change already had their cleanup in place before any later await.

## 2026-12-07T13:20+11:00 — Review round 6

- **Cleanup no longer waits on a stalled restore without a bound.** The in-flight restore helper ends the recorded decoder first, then waits at most 5 seconds for the dispatcher to shut down, and fails if it did not. The test checks that the launch settled and the decoder ended straight after the `restore()` under test, before cleanup could do either. The other cases in `tests/host-decoder.test.ts` that restore a dispatcher in `finally` or `after` also bound the wait, at the 10-second child watchdog, and fail if it runs out. The parity qualification and `tests/pg/host-decoder.test.ts` await `restore()` without that bound.

## 2026-12-07T13:45+11:00 — Review round 7

- **`restore()` closes the dispatcher before it waits for launches.** It puts the environment back, aborts every launch, drops every connection, stops listening and removes the socket directory, and only then waits for the aborted launches to settle. A launch that never settles can delay only that wait; it cannot leave the socket listening or the directory behind. `tests/fixtures/stalled-restore.ts` runs a host decoder whose launch never settles, and the fast test requires that process to exit by itself, its socket directory to be gone and its socket to refuse connections.
- **Bounded waits pass on a restore's rejection.** The helper the `after` hooks and cleanup use no longer treats a rejected restore as finished, and both restores in "restores only once" are bounded.

## 2026-12-07T14:40+11:00 — Review round 8

- **The bootstrap becomes the decoder instead of starting it.** After the go byte it replaces itself with the decoder through `process.execve`, so the decoder keeps the bootstrap's process ID and group and is the supervisor's own child. Every way the supervisor ends a decode (deadline, SIGTERM, parent loss, a failed report) now kills a group whose leader the supervisor reaps itself. Before, the group kill took the bootstrap and the decoder together, the supervisor could reap only the bootstrap, and on Linux with a PID 1 that does not reap orphans the decoder stayed a zombie. This replaces the reviewer's suggested design: there is no process between the supervisor and the decoder left to orphan it. The bootstrap still exits without starting anything if its pipe closes first. Losing the supervisor after the go byte is covered only by a live runner, which knows the group; the supervisor's parent check covers loss of the test process, not of the supervisor. A supervisor and runner lost together can leave the decoder running.
- **The supervisor accepts PID 1 as its parent.** It refused it before, so it could not run at all when the test process was PID 1.
- **Zombies count as not gone.** `processGone`, `groupsGone` and `processGroupAlive` treat a killed but unreaped process as still there.
- **Linux check, with the test process as PID 1.** The host-decoder fast file was run in a `node:24` container with a fresh install. 27 of 29 cases passed, including the deadline, abort, failed-report, in-flight restore and stalled-restore cases. Two failed because a process was orphaned to PID 1 and left a zombie, which only PID 1 can reap: the descendant that outlives a decoder that exited, and the decoder of a supervisor the runner had to kill because it stopped responding. On macOS, and in a container started with `--init`, PID 1 reaps them.
- **Accepted as a documented limit.** Local runs and the GitHub Ubuntu runners have an init that reaps orphans, so the two cases stay as they are. `intake-server/TESTING.md` says to start a container with `--init`.

## 2026-12-07T19:03+11:00 — CI runs the PG and process tiers again

- **Departure from the rollout plan.** The design's rollout says the CI PG and process job stays disabled, so the moved files are verified only locally. After this change merged, the `ci/reenable-intake-pg` PR re-enabled that job as sharded matrix jobs, so the moved files also run in CI whenever the intake checks are selected.

## 2026-12-07T15:21+11:00 — Completion review

- **Full-tier speed is unverified.** The design's speed check compares full-tier totals under comparable load. That was not achieved, so it is deferred as tasks 2.6.1 and 3.4.1. The paired per-file runs above measure each moved file but not aggregate contention at default concurrency.
- **Open item: failure-path cleanup does not confirm that the decoder's process groups have gone.** Each path waits only for something else:
  - `runControlled` in `tests/host-decoder.test.ts`, when its watchdog wins, returns without waiting for the launch to settle; `groupsGone` runs only when the launch settles first.
  - `tests/process/serial/host-decoder-supervisor.test.ts` signals the decoder and supervisor groups and waits for the watcher and the stand-in.
  - `tests/qualification/host-decoder-contention.ts` signals only its two test runs' groups and waits for those children to close; the detached decoder groups rely on the supervisor's cleanup.

  A follow-up adds a bounded check that the groups are gone on each path and fails if they remain.
- **Open item: the report-then-go order is not covered by a test.** The supervisor writes the decoder's group ID to the runner before it sends the go byte, which shipped as designed, but #342 recorded that reversing the two was not caught by any test.
- **A stale helper comment is corrected.** `tests/support/media-decode.ts` said every test process on the host shares the decoder; it now says the helper retries busy or deferred work whichever dispatcher the caller uses.
- **Register IDs.** These open items are [KI-029, KI-030 and KI-031](../../../../docs/KNOWN_ISSUES.md#medium): the deferred full-tier timing comparison, the unconfirmed process-group cleanup and the untested report-then-go order.
- **Plan review.** The five rounds on #330 ran through `125da316`; the published plan head `7ef8a207` changed the contention verification and was not reviewed again.
