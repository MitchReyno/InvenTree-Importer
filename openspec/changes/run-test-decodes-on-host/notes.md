# Implementation notes

## 2026-12-07T00:23+11:00 — Task 1: host decoder

- **One deadline, in the supervisor.** The design makes the supervisor's 25-second deadline the only one, so `runDecoderChild` keeps no timer of its own: it waits for the supervisor's process group to close and then ends the group in `finally` in case anything is left. The supervisor clears its deadline timer and parent check when the decoder exits.
- **`installHostDecoder(launch?)`.** The helper takes an optional launcher in place of the host one, so tests can record requests, fail every decode (`hostLauncher({ program })`) or hold requests for the contention check. With no argument it is the `installHostDecoder()` of the design.
- **A foreign image is refused with its own error,** `host_decoder_image_refused`, before any child starts, not `decoder_interrupted`.
- **The child's stderr is discarded,** as `launchDecoder` does.
- **Files the plan did not name.** `tests/support/decoder-samples.ts` holds the samples (the decoder package's bench photo and the Research PDF) and the summary of what tests rely on (readiness, page count, dimensions, rendition and view sizes), so the fast test and the qualification compare the same facts. `tests/qualification/host-decoder-parity.ts` is the 1.3.1 qualification, kept so a reviewer can rerun it, and `tests/fixtures/host-decoder-parent.ts` is the stand-in test process the serial supervisor test kills.
- **Expected values.** The fast test's literal expectations come from the Docker run of the qualification, not from the host decoder.
- **RED proof for the socket case.** The 502 and `decoder_dispatch_refused` come from the unchanged production dispatcher and client, so there is no runner check to disable for them; the exit-check mutation made the 502 case fail as well.
