# Change proposal

## Problem and intended outcome

Every VM agent turn pays for start-up before its provider is admitted. The relay starts the guest only after the coordinator asks for one. A tool turn then starts three containers: egress, worker and supervisor. The worker and supervisor each load the intake server's TypeScript through `tsx`. During the BI-022 live run, the time from container start to turn claimed was about 4.7 s. Every stage session pays this, and each stage runs several turns. The startup gate (`startup-gate.ts`) lets one VM turn start at a time, so the cost also delays every queued turn behind it.

The operator wants turns to start sooner. This change delivers the first of two steps:

1. **Prebuilt guest code (this change).** The runner image carries the guest's entry points bundled into JavaScript at build time, so no turn loads source through `tsx`. The bundles leave the database layer out, because the guest never opens a database.
2. **A prepared guest per route (moved out).** Keeping a guest started and waiting ahead of demand moved to its own change, `bi-036-prepared-vm-guests` (BI-036), on 2026-12-08. Five plan review rounds left it with open findings, and Mitch chose to deliver prebuilt code first and plan prepared guests only when they are picked up, from this change's measurements.

The outcome is a shorter time from a turn asking for its guest to its provider being admitted. Turn behaviour, isolation and the guest's authority stay the same.

## Change identity and linked items

- Change: `bi-038-faster-vm-agent-turns`, used in the change directory, every delivering branch and every commit/PR subject (`type(bi-038-faster-vm-agent-turns): description`).
- Item: [BI-038 — Faster VM agent turns](./). The index owns its status, priority, size and prerequisites.

## Current behavior and evidence

Measured on 2026-12-08 in `bench-agent-m1-local` (Alpine, 4 CPUs, 4 GiB) with `bench-intake-runner:personal-dev`, one container per probe, timed from `/proc/uptime`:

| Step                                                                                  | Time                         |
| ------------------------------------------------------------------------------------- | ---------------------------- |
| `docker run` of a trivial container                                                   | 250–340 ms                   |
| `node -e 0`                                                                           | 10–20 ms                     |
| Import `native-turn.ts`'s graph through `tsx`, empty cache (every container)          | 1,190–1,260 ms               |
| Same import, cache warm within one container                                          | 800–920 ms                   |
| Same graph bundled by esbuild 0.28.2, packages external                               | 560–680 ms                   |
| Of that, loading `drizzle-orm`, `drizzle-orm/node-postgres` and `pg` alone            | 160–340 ms each, overlapping |
| First `validate('ProcessingInputV6', …)` (Ajv compile), including importing contracts | \~750 ms                     |
| esbuild bundle of `tool-worker.ts` or `guest-main.ts`                                 | \~25 ms                      |
| `limactl shell` round trip from the Mac                                               | 80–140 ms                    |

- **Launch commands.** Every guest entry point starts as `node --import tsx src/…`: `tooling/deployment/bridge/tool-turn.sh` (worker, supervisor), `relay.mjs` `guestArgs` (plain route), `personal-claude.sh` and `personal-codex.sh` (credential and catalogue services). The image default is in `runner.Dockerfile`.
- **No cache.** Containers run with a read-only root and a tmpfs `/tmp`, so `tsx`'s transform cache never outlives a container. Every turn takes the cold figure.
- **Database code in the guest.** The tool worker's graph has 165 source files, and 59 of them import `drizzle-orm` or `pg`. The shortest path is `tool-worker.ts` → `native-turn.ts` → `agents/session/session-runner.ts`. Bundling doesn't remove them, because the code it keeps still calls them.
- **First validation.** On the Claude and Codex VM session paths, the guest validates its turn manifest (`ProcessingInputV6`) and then hands over to the session adapters. `NativeAgentResult` is validated only on the separate native research path, `SessionFailure` in host-side diagnostics, and `ProcessingCommandV5` on the host by the session executor. `@invimport/contracts` compiles each validator on its first use (`contracts/src/index.ts`). The \~0.75 s figure is the named probe's: the first manifest validation including the contracts import, not compilation alone.
- **Guests start on demand.** `relay.mjs` keeps one lane offer open and starts a guest only after the coordinator writes `go` on it (`awaitStart`, `carryTurn`). An idle relay holds no guest containers, and the main spec requires that (`shared-vm-execution`, "Relays start guests only on demand").
- **What a guest reads at start, and when.**
  - The supervisor reads the pairing identity when it connects (`guest-main.ts`).
  - The worker reads the Claude credential once its manifest arrives (`native-turn.ts`).
  - Egress loads the turn's web policy on each request (`guest-egress.py` `current_protection`).
  - Codex takes its shared lock when the app-server starts for the turn, through the shared `flock` invocation that `runCodexSession` builds (`intake-server/src/agents/session/session-adapters.ts`).
  - The relay creates the run ID before it launches the guest (`carryTurn`).
- **Not verified.** The 4.7 s figure came from one log of a live turn; it was not a controlled benchmark. How the measured savings add up across a real turn is checked in each PR's evidence.

## Scope and non-goals

In scope:

- **Prebuilt guest code (option 1).**
  - A build step in the runner image bundles each guest entry point (`guest-main`, `tool-worker`, `credential-main`, `catalog-main`) to JavaScript with source maps. The workspace packages (`@invimport/*`), which export TypeScript, go into the bundles; third-party packages stay installed.
  - Every guest launch command runs the bundles. Launchers and the runner image come from the same version.
  - The two image stages used only by tests keep working.
  - In PR-2, a guard test fails if a guest bundle imports the database layer. PR-1 still bundles those imports.
  - Every launch disables TypeScript loading, and the existing dispatch and live qualification harnesses run every entry point on the built image.
  - The runner image digest covers the new build inputs.
- **No database layer in the guest (option 1).** Move what the guest's turn code needs out of `session-runner.ts` into a module that imports no database code. The move changes no behaviour, and the host keeps its imports.
- **Docs.** Update the owning architecture and deployment docs.

Non-goals:

- **Turn isolation stays.** Running several turns in one container, a long-lived worker or a resident provider CLI would break the one-container-set-per-turn isolation, so they are out.
- **No native agents.** Running agents directly in the VM without Docker is out.
- **No change to the turn path.** The coordinator's startup gate, turn capacity, lane offer protocol, claim and probe rules stay as they are. The coordinator gains only timing events and connection-scoped start attribution, which never affects lane or gate decisions.
- **No prepared guests.** They are `bi-036-prepared-vm-guests` (BI-036).
- **No speed-up for the provider CLI.** The provider's own start-up (Claude CLI admission, about 0.6–0.9 s) is out of scope.
- **Host processes keep `tsx`.** Host services (`main.ts`, workers, compose files) keep their current launch.
- **Validator approach.** Ajv standalone code generation is not planned; see the assessment.

Compatibility and authority:

- A relay from before this change still works, because the coordinator and lane protocol don't change.
- Launchers and the runner image must come from the same version; `pnpm dev` keeps them matched (design "Launcher and image from the same version").
- The guest's authority is unchanged.

## Reuse and dependency assessment

| Option and relevant version                                                                  | Goal fit and strengths                                                                                                                                                                                                                       | Limitations, risks and total adoption cost                                                                                                                                                                                                                                | Primary evidence and date checked                                                                                                                             | Unknowns / proof of fit                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **esbuild 0.28.2**, already in the lockfile through `tsx` 4.23.15 (recommended for bundling) | Bundles an entry point in \~25 ms. Keeps packages external, so native modules and `node_modules` stay as installed. ESM output, source maps, and a metafile for the import check. Same transform `tsx` already applies, so no new semantics. | Must become a direct `intake-server` dependency at the version `tsx` uses, so the image build can call it. No new code enters the lockfile. Bundling breaks path-relative code; the only one in the graph is an eval `Worker` given a source string, which is unaffected. | `pnpm-lock.yaml` (esbuild\@0.28.2); bundles built and timed in the runner image on 2026-12-08; <https://esbuild.github.io/api/#packages> (checked 2026-12-08) | Whether the bundle's top-level await and `#/` subpath imports resolve correctly is proven by the process-tier VM tests running on the bundles.                        |
| **TypeScript `tsc` emit** (6.0.3, installed)                                                 | No new dependency. One file per module.                                                                                                                                                                                                      | Emits \~165 files per entry with relative `.ts` import specifiers that need rewriting. Doesn't remove module-resolution cost; load time is close to the warm `tsx` figure.                                                                                                | `tsconfig` `allowImportingTsExtensions`; the warm `tsx` figure above                                                                                          | Not prototyped, since it doesn't meet the load-time goal.                                                                                                             |
| **Node's built-in type stripping** (Node 24)                                                 | No build step.                                                                                                                                                                                                                               | Fails on parameter properties in `failure-model.ts` and other syntax that needs a transform, and keeps the full module graph.                                                                                                                                             | Probe in the image on 2026-12-08: `SyntaxError` at `failure-model.ts:150`                                                                                     | Would need source rewrites across the server; rejected.                                                                                                               |
| **Ajv standalone code** (ajv 8.20.0 `ajv/dist/standalone`, installed) for validators         | Removes the compile entirely, even for a cold guest.                                                                                                                                                                                         | Contracts register a custom `int64` format, compile from a shared rewritten registry and fall back to original schemas for issue lists. Standalone code would need a second generation path for all three, generated per schema version.                                  | `contracts/src/index.ts` (`contractAjv`, `SharedCompiler`); `ajv@8.20.0/dist/standalone` present                                                              | Rejected for this change: once option 2 lands, a prepared guest compiles while idle and the cost leaves the turn's path. Worth revisiting if cold starts stay common. |
| **A prepared guest per route** (custom; coordinator or relay owned)                          | Moves container start, Node start, module load and validator compile ahead of demand.                                                                                                                                                        | Five plan review rounds left open findings about teardown, refresh and readiness; moved to `bi-036-prepared-vm-guests` (BI-036).                                                                                                                                          | Plan review rounds 1–5 in `notes.md`                                                                                                                          | Planned when picked up.                                                                                                                                               |
| **Docker checkpoint/restore (CRIU)** or **VM snapshot restore**                              | Could restore a fully started guest.                                                                                                                                                                                                         | Experimental in Docker, needs CRIU in the Alpine VM, and conflicts with the read-only, capability-dropped containers.                                                                                                                                                     | Docker `checkpoint` docs (experimental flag)                                                                                                                  | Rejected: too much operational risk for the size of the saving.                                                                                                       |

**Recommendation.**

- **Bundle with esbuild.** The bundle tool is already in the lockfile, has the measured load time, and keeps the same TypeScript transform the code runs under today.
- **Split out the database layer.** The bundle alone cannot drop it.
- **No Ajv standalone code for now.** Its cost (about 0.5 s on a cold guest's first check) is measured again after this change, by a separately labelled cold `ProcessingInputV6` validation probe; `bi-036-prepared-vm-guests` decides how, if at all, to remove it.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The prebuilt bundles change no spec-level behaviour, so they add no requirement; they are verified by the qualification matrix running on the bundles.

## Impact and dependencies

- **Applications.**
  - The runner image (`tooling/deployment/images/runner.Dockerfile`).
  - The bridge scripts' launch commands (`tool-turn.sh`, `relay.mjs`, `personal-claude.sh`, `personal-codex.sh`).
  - The coordinator (`coordinator.ts`), for timing events and start attribution.
  - The guest entry points (`guest-main.ts`, `tool-worker.ts`).
  - The session runner module split.
  - `tooling/dev/runner-digest.cjs` (the runner digest; its existing stage walk picks up the new build stage).
  - Deployment tests (`test_tool_turn.py`, `test_operator_key.py` and the dispatch smoke matchers).
  - Docs: `intake-server/src/agents/ARCHITECTURE.md` and `tooling/deployment/README.md`.
- **No change to the contract or database.**
- **BI-022 (`bi-022-agent-stage-inputs-outputs`).** That work is in progress in another session. Its tasks change `native-turn.ts`, `session-runner.ts`, `tool-worker.ts`, the relay and the coordinator. This change keeps its edits to those files small and mechanical, and the module split is a pure move. Whichever change lands second rebases; see design "Coordination with BI-022".
- **Evidence.** Before-and-after timings from the VM go on each PR, not into the repository.

## Open decisions and assumptions

- **Decision: prepared guests moved out (Mitch, 2026-12-08).** This change delivers prebuilt guest code only. `bi-036-prepared-vm-guests` (BI-036) holds the option 2 draft and its open findings, and is planned when it is picked up.
- **Assumption: rollback.** Reverting PR-1 restores the `tsx` launches, with the runner refreshed to match.
