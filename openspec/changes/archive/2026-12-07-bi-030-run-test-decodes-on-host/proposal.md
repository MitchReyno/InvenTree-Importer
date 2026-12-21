# Change proposal

## Problem and intended outcome

Several intake-server PG and process tests need media in a decoded state only to set up what they actually test: Part attachments, supported effects, record effects, the inbox, Processing suggestions, Research and the manual workflow. They get that state by running the real decoder in Docker through the host-wide dispatcher, which every worktree's test runs share.

That makes them slow, makes them fail or hang when other test runs on the machine hold the dispatcher, and makes them skip or fail outright on a machine where the decoder image has not been built. Agents running the tiers in parallel worktrees have had to separate these failures from real regressions by hand on most PRs (technical debt register, ranked item 1, in #326).

The outcome: these tests decode with the real decoder program run directly on the host, through a dispatcher each test file owns. They no longer depend on a decoder container, the decoder image or other test runs, and they run on every machine that runs the tier. The tier wrappers still start PostgreSQL in Docker. Tests about the decoder, its container isolation, resource limits, admission or the dispatcher keep the real Docker decoder.

## Change identity and linked items

Change name: `bi-030-run-test-decodes-on-host`. Branches and commit/PR subjects use it, for example `test(run-test-decodes-on-host): decode setup media on the host`.

Linked item: BI-030 (Run test media decodes on the host), added to `docs/PLANNED_FUNCTIONALITY.md` under Maintenance by this change.

## Current behavior and evidence

- `intake-server/tests/support/media-decode.ts` `decodeQueuedMedia` runs `runMediaCommand` (`src/media/worker.ts:264`) with the image from `INTAKE_MEDIA_DECODER_IMAGE`. With no `INTAKE_MEDIA_DISPATCH_SOCKET`, admission goes through `reserveLocalDecoder` (`src/media/local-launcher.ts`), which forks one host-wide dispatcher that launches the decoder container (`src/media/docker-decoder.ts`). When it is busy, the helper keeps starting attempts for 60 seconds.
- Setup-only users of that path, with how they behave when no image is set:
  - Fail: `tests/pg/inbox.test.ts`, `tests/process/research-processing.test.ts`, `tests/process/manual.test.ts` (through `tests/support/part-attachment.ts`), and `tests/support/processing-media.ts` `decodeNext`, used by `pg/processing-suggestions`, `pg/processing-media`, `process/agents` and `process/processing`.
  - Skip: `tests/pg/supported-effects.test.ts`, `tests/pg/media-executor.test.ts`, `tests/pg/record-effects.test.ts` and `tests/pg/batch-settings-journey.test.ts`.
- In every case the decoding runs in the test file's own process; spawned `main.ts` and runner children in these tests receive no decoder settings (`tests/support/manual-process.ts`).
- The decoder program already runs on the host for tests: `media-decoder/tests/decoder-main.test.ts` spawns `media-decoder/src/decoder-main.ts` with plain Node, and `tests/support/decoder-child.ts` does so for grid, preview and logo matching, parsed by the production output parsers. It reads no environment and no container path.
- `createDecoderDispatcher(image, capacity, launch)` (`src/media/decoder-dispatcher.ts`) takes its launcher as a function, and every decoding path honours `INTAKE_MEDIA_DISPATCH_SOCKET`. Tests already start private dispatchers this way (`tests/pg/media-admission.test.ts`, `tests/process/image-tools.test.ts`), and `tests/support/stand-in-dispatcher.ts` `installPrivateDispatcher` sets and restores the socket for one file.
- `publishDecoded` records `decoder_build` as `bench-media-decoder/1;<toolchain>;<image>`, and `runIsolated` requires the image to look like `sha256:<64 hex>`. Nothing compares the recorded image with a current one.

Observed but not evidenced in the repository: under load these tests failed or hung and passed when run alone. Some PG and process failures have other causes, such as the `stage-briefs` settlement race; this change does not claim to fix those.

## Scope and non-goals

Included:

- A test helper that starts a per-file dispatcher whose launcher runs the real decoder program on the host, points `INTAKE_MEDIA_DISPATCH_SOCKET` at it, and returns a fixed, clearly synthetic test image digest.
- The decode, rendition and view operations for the host-run decoder, sharing one child runner with the existing grid, preview and logo operations.
- Moving the setup-only tests listed above to the helper, so they no longer read `INTAKE_MEDIA_DECODER_IMAGE`, skip or fail without it.
- `intake-server/TESTING.md` guidance on which decoder a new test should use.

Non-goals:

- Production code. No application module changes; the dispatcher, launchers and parsers are used as they are.
- Tests about the decoder, its isolation, limits, admission, dispatching or the media pipeline itself keep the Docker decoder: `pg/media.test.ts`, `pg/media-renditions`, `pg/media-backfill`, `pg/media-image-selection`, `pg/media-admission`, `pg/media-busy-decoder`, `process/media-decoder`, `process/figure-renders`, `process/image-tools`, `process/serial/media-resources`, the dev-stack tests, and the isolation case in `process/provider-status`. `pg/image-tools` and `pg/lot-groups` already use the host-run decoder.
- Re-enabling the CI PG and process job, which is a cost decision.
- Other causes of tier failures listed in the register.

## Reuse and dependency assessment

No external package is relevant: the work routes existing test decodes through an existing seam. The options are ways of using the stack already in the repository.

| Option                                                                                       | Goal fit and strengths                                                                                                                                                                | Limitations, risks and total adoption cost                                                                                                                                      | Primary evidence and date checked                                                                       | Unknowns / proof of fit                                                                                     |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Per-file dispatcher with a host-run decoder (recommended)                                    | Real decoder program and real output parsers, so stored state matches production; no decoder container, image or shared dispatcher; uses the production dispatcher and admission path | The host run lacks the container's memory, CPU, network and filesystem limits, so it proves no isolation; each decode spawns a Node child (cost measured during implementation) | `createDecoderDispatcher`, `decoder-child.ts`, `decoder-main.test.ts` at `e922f90c`, checked 2026-12-06 | Whether rendition and view output from a host run parse identically for the test fixtures; host decode time |
| Canned decoder output fed to the recording code                                              | Fastest; no child processes                                                                                                                                                           | Fixtures must be regenerated whenever the decoder's output changes, and can drift from it silently; needs a new injection seam in `runMediaCommand`, which is production code   | `src/media/worker.ts` `processAdmittedCommand` at `e922f90c`                                            | —                                                                                                           |
| A global setup that points every PG and process test at a host decoder                       | One change covers every test                                                                                                                                                          | Silently changes what isolation, admission and pipeline tests exercise; `pg/media.test.ts` relies on Docker refusing a missing image                                            | `tests/support/global-setup.ts`; `tests/pg/media.test.ts` at `e922f90c`                                 | —                                                                                                           |
| Keep Docker, but give each test run a private Docker dispatcher (`installPrivateDispatcher`) | Removes cross-run contention                                                                                                                                                          | Still needs Docker and a built image, and still pays container start-up per decode                                                                                              | `tests/support/stand-in-dispatcher.ts` at `e922f90c`                                                    | —                                                                                                           |

The per-file host decoder is recommended: it removes all three decoder dependencies (the container, the image and the shared dispatcher) while keeping the decoder's real output, and it is opt-in per file, so tests about isolation keep testing it. Canned output was rejected because it can drift from the decoder and needs a production seam. A global switch was rejected because it would change what the media tests prove.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`: it changes only test support and which decoder setup-only tests use, and no application behavior.

## Impact and dependencies

- Affected: `intake-server/tests/support/` (new helper, `decoder-child.ts`, `processing-media.ts`), `intake-server/tests/fixtures/processing-browser.ts`, the listed PG and process test files, `intake-server/TESTING.md`, `docs/tech-debt.md` and `docs/PLANNED_FUNCTIONALITY.md`.
- Coordination: the open effects cutover branches of `bi-022-agent-stage-inputs-outputs` edit `supported-effects`, `record-effects` and `manual` tests. Whichever lands second rebases onto the helper; the change is mechanical in those files.
- Prerequisite: the technical debt register (`docs/tech-debt.md`, #326) merged, since task 4 updates it.

## Open decisions and assumptions

- Assumption: for the fixtures these tests use, a host decode gives the same results as the container's: readiness, page count, dimensions and rendition sizes agree, though image bytes may differ. Task 1 compares the same PNG and Research PDF through both routes before any test moves.
- Assumption: decoding on the host is fast enough that the tier does not get slower overall; task 1 measures it.
- Decision: the test image digest is a fixed constant, `sha256:` followed by a recognisable hex pattern, so `decoder_build` rows show the decode came from the host test decoder.
