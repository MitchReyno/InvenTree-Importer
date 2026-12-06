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
- **The baselines ran while the machine was loaded** (load average 22–27 on 10 cores, from other sessions), so per-file durations before and after are indicative, not a benchmark.

## 2026-12-07T00:41+11:00 — Tasks 3 and 4

- **The spawned children decode nothing.** In `research-processing`, `manual`, `agents` and `processing` the web, runner, executor and worker children get explicit environments with no decoder image or dispatcher socket, and the direct runs had a failing `docker` first on `PATH`; all four files passed.
- **The contention check is kept in the repository.** `tests/qualification/host-decoder-contention.ts` runs `inbox`'s preview case from one checkout and `media-executor`'s repair case from another. The hold is a rendezvous directory named by `INTAKE_TEST_DECODER_RENDEZVOUS`, which `installHostDecoder` reads only to wrap its launcher; the plan did not say how the launcher would be made to wait, and a moved case installs the default decoder itself. The rendezvous refuses a request still alone after two minutes.
