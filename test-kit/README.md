# @invimport/test-kit

**Purpose** — Help maintainers use the shared test kit within its intended boundaries.

**Include** — Local guidance on test resource ownership and reusable fixtures and how to interpret the results.

**Exclude** — Read [testing policy](../TESTING.md) for general test selection and [architecture](../ARCHITECTURE.md) for application ownership.

Test helpers that the intake server, the media decoder and the frontend share. It is a workspace package for tests only; no application code imports it. The [root testing guide](../TESTING.md#run-profiles-and-the-test-kit) says how the profiles apply across packages.

## Exports

| Import                          | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Effects                                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `@invimport/test-kit`           | `selectedProfile`, `runs`, `seedsFrom`, `fullCorpus`, the pinned `CI_COUNTS` and `DEEP_COUNTS` tables; `executedTuples`; `sha256Hex`, `deferred`; `testCleanup(t)`, which registers a helper's cleanup under either test runner, in registration order; `cleanupScope(work, t?)`, which gives one step of a test its own cleanup, run when the step ends, or when the test does if it is given the test's context and the step never returns (a hook the step registers after that runs as it arrives); `testStep(t, name, work)`, a named `cleanupScope` whose failure names the step | None; a unit test may import it                                                                          |
| `@invimport/test-kit/sequence`  | `check`, which runs a fast-check property at the profile's count, and `fc`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | None                                                                                                     |
| `@invimport/test-kit/fake-pool` | `fakePool(routes)`: a `pg` pool stand-in that answers known statements and rejects any other                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | None                                                                                                     |
| `@invimport/test-kit/owned`     | `ownedResources(t)`, which releases a test's resources in reverse order; `ownedTask(own, start)`, which owns a task such as a session turn from its start and aborts and joins it on release; `settlesWithin(promise, ms)`, a deadline that clears its timer; `killedGroup(child)`, which kills a detached child's process group and waits for its exit; and `stoppable(child)`                                                                                                                                                                                                        | Stops processes                                                                                          |
| `@invimport/test-kit/io`        | `freePort()` and `until(what, read, done)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Opens sockets and waits on time; the placement check refuses it in a unit test outside the intake server |

## Run profiles

`TEST_PROFILE` is `quick`, `ci` or `deep`. Unset, it is `ci` when `CI` is set and `quick` otherwise. A harness is named in `CI_COUNTS` as `<package>/<harness>`; harnesses whose `ci` count was lowered because Deep carries the larger corpus keep their original `ci * 10` floor in `DEEP_COUNTS`.

- `runs(harness)` gives the count for the selected profile: a tenth of `ci` (at least 5, at most `ci`) in `quick`, `ci` in `ci`, and ten times `ci` in `deep` — unless `DEEP_COUNTS` pins a higher `deep` floor for a harness whose `ci` count was lowered.
- `seedsFrom(harness, pinned)` takes a harness's pinned seed list, whose length must equal its `ci` count. It cuts the list in `quick`, keeps it in `ci` and extends it with derived seeds in `deep`.
- `fullCorpus()` is false in `quick`. Gate checks that a run reached every case on it.

A new harness adds its row to `CI_COUNTS` and to the table test in `src/profile.test.ts`.

## Executed lines

`executedTuples(harness, variant)` collects the (seed, steps) tuples a harness ran; `.report()` prints them as one line.
Call it in a `finally`, adding each tuple as its run starts, so a failing run reports exactly the tuples it reached. A harness that runs one seed for many steps adds the steps it reached:

```text
test-kit executed {"harness":"intake/synthetic-lead","variant":"mode6","profile":"ci","count":150,"tuples":"1-150@8"}
```

The variant names every input that changes the generated scenario. `node test-kit/scripts/executed-summary.cjs [--jsonl <file>] <log>...` turns the lines in test logs into a Markdown table, with a SHA-256 of each tuple list, and with `--jsonl` writes the lines whole.
In a [deep run](../docs/test-runners.md#deep-runs-in-ci), CI puts the table in each job's summary and keeps the JSONL as an artifact. The script reads `src/executed.ts` through Node's native type stripping.

## Sequence checks with fast-check

```ts
import { check, fc } from '@invimport/test-kit/sequence'

test('a property', async () => {
  await check('intake/raw-output-property-fc', 'withheld', [tape], async (draws) => {
    // build a scenario from the draws and assert on it
  })
})
```

A failure searches for a smaller case for up to 20 s. A shrink attempt still running at that limit is waited for, then `check` fails with the smallest case found and a replay line:

```text
replay: SEQUENCE_REPLAY='{"harness":"intake/raw-output-property-fc","variant":"withheld","seed":-1748162776,"path":"0:1:…"}'
```

The cases are the same on every run, unless `SEQUENCE_NEW_SEEDS=1` asks for new ones, as CI's nightly and manual runs do.

Set `SEQUENCE_REPLAY` to run the predicate on that one case; checks for another harness or variant ignore it. Build events between a turn's calls with `fc.commands` or `fc.scheduler`, which `fc` re-exports. `fast-check` is pinned to an exact version (MIT).

## Commands

See [TESTING.md](TESTING.md).
