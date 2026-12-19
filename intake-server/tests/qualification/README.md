# Retained photo workload

**Purpose** — Help maintainers use the retained photo workload within its intended boundaries.

**Include** — Local guidance on synthetic workloads, decoder parity and contention comparisons and how to interpret the results.

**Exclude** — Read [testing policy](../../TESTING.md) for general test selection and [architecture](../../ARCHITECTURE.md) for application ownership.

Run `pnpm --filter @invimport/intake-server exec tsx tests/qualification/media-load.ts PROFILE` with a disposable PostgreSQL server, the immutable decoder image and the local Docker engine socket.
The database helper requires `INTAKE_TEST_ADMIN_URL` and `INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox`. Set `INTAKE_MEDIA_DECODER_IMAGE` to the output of the repository image build and `INTAKE_BENCH_ENGINE_SOCKET` to the Unix socket of the Docker context used by the decoder.

Each invocation uses a fresh database, restricted four-connection API and decoder roles, a private dispatcher socket and synthetic photos.
Twelve ordered uploads contain six 2400 × 1600 images twice, alternating normal and rotated orientation. One older page is missing its renditions and has a pending figure.
Four Capture reads, one HTTP liveness read and a scoped status observation are offered every 300 ms. The driver bounds outstanding groups and reports missed groups when the offered load exceeds capacity.
Preview visibility is sampled independently every 50 ms.

Use a clean checkout of the pre-drain implementation with the pinned workspace packages installed for `INTAKE_BENCH_BASELINE_ROOT`.
The `original` profile runs that checkout's worker step, pause policy and Docker launcher at one slot. The other profiles run the current supervised worker.
Use `shared` for one decoder and four shared database connections, `one` for one decoder and three ordinary connections plus one for health, and `two` for two decoders at that same allocation.
The `adverse` profile occupies the ordinary pool, fails the synthetic target, and observes its recovery.

Warm the decoder first. Rotate the profile order across five paired trials on an otherwise idle machine. Compare median time from the first upload to the last visible preview and the ordinary-request p95 against the better one-slot implementation.
Inspect the interval after final upload separately. Compare preview and rendition digests across all trials. The whole-workload duration also includes the figure and the backfill.
Queue and preparation intervals use PostgreSQL timestamps. A deferred trigger in the disposable database samples the duration of each publication transaction immediately before commit.
Decode durations use the launcher's monotonic clock. The engine sampler observes only named test containers. The original launcher chooses private random container names and reports process RSS and duration only.
For the revised profiles the engine samples are lower bounds on child peaks and CPU use. Report these with the process RSS high-water mark and the hard per-container memory and CPU limits.

## Host test decoder parity

Run `pnpm --filter @invimport/intake-server exec tsx tests/qualification/host-decoder-parity.ts` with `INTAKE_MEDIA_DECODER_IMAGE` set to the built decoder image and the local Docker engine available.
It decodes the decoder package's bench photo and the Research PDF in the decoder container and with the host test decoder (`tests/support/host-decoder.ts`), renders their renditions and a view, and prints both summaries: readiness, page count, dimensions, and rendition and view sizes.
Each route must give a ready decode with at least one page, ready renditions (a page may have none, as the PDF's does) and a ready view.
It exits non-zero when either route falls short or the summaries differ. Image bytes are not compared, because a host build may encode the same pixels differently.

## Host test decoder contention

Run `pnpm --filter @invimport/intake-server exec tsx tests/qualification/host-decoder-contention.ts OTHER_CHECKOUT` with `INTAKE_TEST_ADMIN_URL` and `INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox` naming a disposable PostgreSQL server, where `OTHER_CHECKOUT` is a second installed checkout.
This checkout's `scripts/run-test-files.cjs` starts both cases, so the other checkout may be on another commit: one with its own launcher runs its case through it, and one from before the launcher is run with the built-in runner.
It runs one moved case from each checkout at once with `INTAKE_TEST_DECODER_RENDEZVOUS` set, so each holds its decodes until the other's have arrived.
It passes when each run reports exactly one passed case and each decoded through its own socket. A request still alone after ten seconds is refused, which with the 25-second decode deadline stays inside the dispatcher client's 40-second request budget.
The whole check is bounded at ten minutes. When it ends, both runs' process groups are killed and the check waits up to ten seconds for both runs to close before it removes the rendezvous directory.
