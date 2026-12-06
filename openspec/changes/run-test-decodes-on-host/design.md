# Design assessment

## Context and grounding

The change is test support only. It reuses three existing pieces without changing them:

- **The dispatcher.** `createDecoderDispatcher(image, capacity, launch)` in `intake-server/src/media/decoder-dispatcher.ts` serves the decoder protocol on a Unix socket, enforces its pinned image and capacity, and calls `launch(image, packet)` for each admitted request. `tests/process/image-tools.test.ts` and `tests/pg/media-admission.test.ts` already start private ones.
- **The client side.** `runIsolated` (`src/media/decoder-runner.ts`) sends every decode, rendition and view through `INTAKE_MEDIA_DISPATCH_SOCKET` when it is set, after `withDecoderAdmission` reserves a slot on the same socket. `runMediaCommand`, `backfillRenditions` and the figure consumer all reach the decoder this way.
- **The decoder program on the host.** `tests/support/decoder-child.ts` spawns `media-decoder/src/decoder-main.ts` with the test's own Node and the packet on stdin, and the production parsers read its stdout. `media-decoder/tests/decoder-main.test.ts` runs the program the same way.

The complexity is low: the new code is one launcher and one install helper, and the rest is moving test files onto them. No architectural decision changes.

## Goals and constraints

From the [proposal](proposal.md):

- Setup-only tests decode with the real decoder program and parsers, so the stored media state is what production would store.
- They need no decoder container, no decoder image and no host-wide dispatcher, and each test file's decodes are isolated from other runs.
- Tests about the decoder, isolation, limits, admission, dispatching and the media pipeline are unchanged.
- No production module changes.

## Decisions and alternatives

### A per-file dispatcher with a host launcher

New `intake-server/tests/support/host-decoder.ts` exports:

- `HOST_TEST_DECODER_IMAGE`, a fixed digest in the form `runIsolated` requires: `sha256:` followed by `7e57` repeated sixteen times. Rows record it in `decoder_build`, which shows the decode came from the host test decoder.
- `installHostDecoder()`, which starts `createDecoderDispatcher(HOST_TEST_DECODER_IMAGE, 2, hostLaunch)` on a socket in an owned temporary directory, sets `INTAKE_MEDIA_DISPATCH_SOCKET`, and returns the image and a `restore()` that puts the previous value back, closes the dispatcher and removes the directory. Its shape follows `installPrivateDispatcher` in `tests/support/stand-in-dispatcher.ts`.

Each test file runs in its own process under `node --test`, so a file that installs the decoder in a `before` hook affects only itself. The process-wide environment variable is the existing seam every decoding path reads; a function parameter would mean changing production signatures.

Rejected, as in the proposal: canned output, which can drift from the decoder and needs a production seam; and a global setup switch, which would change what the media and isolation tests exercise.

### The host launcher's failure contract

`hostLaunch(image, packet)` refuses any image other than `HOST_TEST_DECODER_IMAGE`, then runs the decoder program through the shared child runner in `decoder-child.ts`, generalised from its current header-and-bytes form to take a whole packet.

The runner follows `launchDecoder` (`src/media/docker-decoder.ts`) where it matters to the tests that move, and differs on purpose where noted:

- The child gets the in-process limits the container passes to Node: `--max-old-space-size=256` and `--disallow-code-generation-from-strings`.
- Its stdout is capped at the same output bound `launchDecoder` uses; output past it kills the child.
- A non-zero exit, output past the cap, or 25 seconds without exit makes the launcher throw `decoder_interrupted`. Unlike `launchDecoder`, which ignores stdin errors and relies on the exit, the host runner also fails on a stdin error, so a write failure is reported as itself rather than as whatever exit follows. The runner clears its timer and waits for the child to close before it returns or throws, so no child outlives its request.
- The deadline does not depend on the test process. The decoder runs under a small supervisor process (`tests/support/host-decoder-supervisor.ts`) in its own process group, which kills the decoder at the deadline and also within about a second of its parent being gone. Docker's two limits (25 seconds inside the container, a 30-second outer watchdog) become this single supervised 25-second deadline. A test process killed mid-decode therefore leaves no decoder running beyond the deadline, which a timer in the test process could not promise.
- The child gets an explicit minimal environment (`PATH` and nothing else, so no `NODE_OPTIONS` and none of the test's database settings).

The launcher's error does not reach the test as `decoder_interrupted`: the dispatcher answers 502, the client reports `decoder_dispatch_refused`, and the worker records the decode as `interrupted`. Tests check each of those boundaries.

The memory, CPU, PID, network and filesystem limits of the container are not reproduced. The host child is an ordinary process with the test user's permissions, given fixture bytes the test controls; it is not an isolation boundary, and the tests that move rely on none of those limits.

The existing grid, preview and logo operations move onto the same runner, so there is one way to run the decoder on the host.

### Which tests move

The setup-only tests in the proposal move: `pg/inbox`, `pg/supported-effects`, `pg/media-executor`, `pg/record-effects`, `pg/batch-settings-journey`, `process/research-processing`, `process/manual`, and the users of `tests/support/processing-media.ts` (`pg/processing-suggestions`, `pg/processing-media`, `process/agents`, `process/processing`).

Each drops its `INTAKE_MEDIA_DECODER_IMAGE` read and its skip or failure without it. Shared helpers keep taking the image from their caller:

- `tests/support/processing-media.ts` `decodeNext` takes the image as an argument instead of reading the environment, so callers that only upload need no decoder. `pg/agent-session-rows` builds the fixture but leaves its media queued, and needs no change.
- `tests/fixtures/processing-browser.ts` already reads and validates a real image; it passes that digest to `decodeNext` and keeps the Docker route.
- `tests/support/part-attachment.ts` `seedPartAttachment` already takes an explicit digest.

Both `pg/media-executor` cases use decoded media as setup and assert attachment effects or recovery. If a case in `process/processing` turns out to assert something about the Docker decoder itself, it stays on Docker in the same file.

These keep the Docker decoder, unchanged: `pg/media.test.ts`, `pg/media-renditions`, `pg/media-backfill`, `pg/media-image-selection`, `pg/media-admission`, `pg/media-busy-decoder`, `process/media-decoder`, `process/figure-renders`, `process/image-tools`, `process/serial/media-resources`, the dev-stack serial tests and the isolation case in `process/provider-status`, which uses the decoder image as a plain Node container. `pg/image-tools` and `pg/lot-groups` already use the host-run decoder through `decoder-child.ts`.

## State, authority and failure behavior

```text
test file ──installHostDecoder()──▶ private dispatcher (pinned HOST_TEST_DECODER_IMAGE, capacity 2)
    │                                         │ launch(image, packet)
    ▼                                         ▼
runMediaCommand ─admission + decode─▶ socket ─▶ node decoder-main.ts (host child, 25 s, 256 MiB heap)
    │                                                     │ stdout
    ▼                                                     ▼
publishDecoded ◀──────────── parseDecoderOutput (production parser)
```

- Authority and identity: the dispatcher's existing pinned-image check refuses a request for any other image, and the launcher refuses one too, so a test cannot silently decode with the host decoder under a real image's name.
- Failure: a launcher failure becomes a 502 from the dispatcher and `decoder_dispatch_refused` at the client, and the worker records the decode as `interrupted`, as with Docker behind a dispatcher. A dispatcher that is busy answers 503 and `decodeQueuedMedia` retries, unchanged.
- Cleanup: `restore()` runs in an `after` hook. If the test process is killed, the supervisor ends any running decoder within the deadline, and only the temporary socket directory is left under the system temporary directory.
- Security: the host child receives only `PATH` in its environment and fixture bytes on stdin. It still runs with the test user's filesystem and network permissions, as `decoder-child.ts` does today; it is not an isolation boundary.

## Verification strategy

| Outcome or risk                                | Check                                                                                                                                                                                                                                                                                                                                                                        | Boundary it establishes                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Host output is what the parsers expect         | New fast test with the host decoder installed: `decodeIsolated`, `renderIsolated` and `renderViewIsolated` once unreserved, and again under `decode`, `backfill` and `figure` reservations from `withDecoderAdmission`; fixtures include an image and the Research PDF; the launcher records each request                                                                    | Client, both admission paths, dispatcher, launcher and parsers end to end                     |
| Launcher failure contract | Fast cases calling the launcher directly: foreign image refused; malformed packet, early child exit, a stdin write error, output past the cap and a deadline overrun each throw `decoder_interrupted` and leave no child running. A serial process-tier case (it measures wall-clock time) gives the decoder a long deadline, kills only the test process, and checks the decoder is gone within a much shorter parent-loss window, under an independent outer timeout that reaps the process group in `finally` | The launcher's own contract, including prompt cleanup when the parent dies |
| Failures surface as with Docker                | Fast case at the socket: a launcher failure is a 502 and `decoder_dispatch_refused`. PG case: a decode that fails on the host decoder is stored as `interrupted`                                                                                                                                                                                                             | The dispatcher and worker boundaries                                                          |
| Host results match the container's | A local qualification run, not part of the Docker-free fast suite, before any test moves: the same PNG and Research PDF decode through Docker and through the host decoder; readiness, page count, dimensions and rendition sizes must agree, while image bytes may differ. The host tests also assert those expected values directly | The host route gives the data the moved tests rely on |
| Moved tests still pass | Each moved file's pass and skip counts on Docker before the move, compared with the host decoder after. This shows no test was lost or newly skipped; the row above, not this one, covers what the decoded data contains | No test dropped or skipped |
| Moved tests need no decoder container or image | Run the moved files directly (`tsx --test` with the tier's global setup) against an explicitly allocated disposable loopback PostgreSQL (`INTAKE_TEST_ADMIN_URL`, `INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox`), with `INTAKE_MEDIA_DECODER_IMAGE` unset and the decoder launch unavailable                                                                             | The decoder dependency is gone; the tier wrappers still use Docker for PostgreSQL             |
| Media tests are untouched                      | The full PG and process tiers with the real decoder and resource-probe images configured, reporting any skips                                                                                                                                                                                                                                                                | Retained Docker coverage still runs                                                           |
| Contention is gone                             | From two worktrees, one moved case each, run together with the launcher holding each request open until both arrive; each completes through its own socket; the rendezvous has its own timeout that rejects the launch when the other run does not arrive, and the whole check runs under an outer bound whose `finally` stops both runs and reaps their process groups                                                                                                                                                                                                                   | Each file has its own dispatcher; unrelated Docker contention does not affect the moved files |
| Speed and concurrency                          | Full PG and process tier durations at their default concurrency, before and after, on the same host and PostgreSQL allocation under comparable load; per-file durations for diagnosis                                                                                                                                                                                        | The tiers do not get slower and no test hits a deadline when files decode concurrently        |

The fast tests run in `pnpm test:intake`. The full tiers run through `pnpm db:intake test` and `test:process`, which provision PostgreSQL in Docker. The contention check and the timings are recorded on the PR. The launcher's output cap, deadline and child command are parameters with production-like defaults, so failure cases can use test-sized limits and controlled child scripts.

## Migration, rollout and recovery

Not applicable beyond test code: no schema, deployment or retained data changes. Rolling back is reverting the PR. The CI PG and process job stays disabled, so the moved files are verified locally, as today.

## Risks and open decisions

- A host Node or `sharp` build differing from the container's could make a host decode differ from production for some inputs. The fixtures are small PNGs and PDFs that the decoder package's own tests already decode on the host; the media tests that stay on Docker keep covering the container build.
- Concurrency budget: the PG tier runs four files at once and the process tier two, so with a capacity of 2 per dispatcher up to eight host decoders can run together, where the shared dispatcher admitted two. If the full-tier timings regress or a deadline is hit, the per-file capacity drops to 1 (at most four concurrent decoders); the chosen value and the measurements go in `notes.md`.
- Host decode cost replaces container start-up; if it is slower for any moved file, record it in `notes.md` and keep that file's decodes as they are.
- None requiring the user.
