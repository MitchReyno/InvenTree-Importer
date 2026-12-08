# Change proposal

## Problem and intended outcome

Every VM agent turn pays for start-up before its provider is admitted. The relay starts the guest only after the coordinator asks for one. A tool turn then starts three containers: egress, worker and supervisor. The worker and supervisor each load the intake server's TypeScript through `tsx`. During the BI-022 live run, the time from container start to turn claimed was about 4.7 s. Every stage session pays this, and each stage runs several turns. The startup gate (`startup-gate.ts`) lets one VM turn start at a time, so the cost also delays every queued turn behind it.

The operator wants turns to start sooner, delivered in two steps, the first before the second:

1. **Prebuilt guest code.** The runner image carries the guest's entry points bundled into JavaScript at build time, so no turn loads source through `tsx`. The bundles leave the database layer out, because the guest never opens a database.
2. **A prepared guest per route.** For each tool route, the coordinator keeps one guest started, connected and waiting, with its containers up and its code loaded. A turn of that route takes it as it takes any idle connection, and its containers never run another turn.

The outcome is a shorter time from a turn asking for its guest to its provider being admitted. Turn behaviour and isolation stay the same. One thing about authority changes, and Mitch accepted it on 2026-12-08: an idle prepared guest holds its pairing session for up to 10 minutes, where an unclaimed guest holds it for up to 30 s today. It still holds no credential or policy until a turn takes it.

## Change identity and linked items

- Change: `faster-vm-agent-turns`, used in the change directory, every delivering branch and every commit/PR subject (`type(faster-vm-agent-turns): description`).
- Item: [BI-035 — Faster VM agent turns](../../../docs/PLANNED_FUNCTIONALITY.md#bi-035--faster-vm-agent-turns). The index owns its status, priority, size and prerequisites.

## Current behavior and evidence

Measured on 2026-12-08 in `bench-agent-m1-local` (Alpine, 4 CPUs, 4 GiB) with `bench-intake-runner:personal-dev`, one container per probe, timed from `/proc/uptime`:

| Step                                                                                     | Time                       |
| ---------------------------------------------------------------------------------------- | -------------------------- |
| `docker run` of a trivial container                                                      | 250–340 ms                 |
| `node -e 0`                                                                              | 10–20 ms                   |
| Import `native-turn.ts`'s graph through `tsx`, empty cache (every container)             | 1,190–1,260 ms             |
| Same import, cache warm within one container                                             | 800–920 ms                 |
| Same graph bundled by esbuild 0.28.2, packages external                                  | 560–680 ms                 |
| Of that, loading `drizzle-orm`, `drizzle-orm/node-postgres` and `pg` alone               | 160–340 ms each, overlapping |
| First `validate('ProcessingInputV6', …)` (Ajv compile), including importing contracts    | ~750 ms                    |
| esbuild bundle of `tool-worker.ts` or `guest-main.ts`                                    | ~25 ms                     |
| `limactl shell` round trip from the Mac                                                  | 80–140 ms                  |

- **Launch commands.** Every guest entry point starts as `node --import tsx src/…`: `tooling/deployment/bridge/tool-turn.sh` (worker, supervisor), `relay.mjs` `guestArgs` (plain route), `personal-claude.sh` and `personal-codex.sh` (credential and catalogue services). The image default is in `runner.Dockerfile`.
- **No cache.** Containers run with a read-only root and a tmpfs `/tmp`, so `tsx`'s transform cache never outlives a container. Every turn takes the cold figure.
- **Database code in the guest.** The tool worker's graph has 165 source files, and 59 of them import `drizzle-orm` or `pg`. The shortest path is `tool-worker.ts` → `native-turn.ts` → `agents/session/session-runner.ts`. Bundling doesn't remove them, because the code it keeps still calls them.
- **Validator compile.** The guest validates `ProcessingInputV6`, `ProcessingCommandV5`, `NativeAgentResult`, `SessionFailure` and a few others. `@invimport/contracts` compiles each validator on its first use (`contracts/src/index.ts`).
- **Guests start on demand.** `relay.mjs` keeps one lane offer open and starts a guest only after the coordinator writes `go` on it (`awaitStart`, `carryTurn`). An idle relay holds no guest containers, and the main spec requires that (`shared-vm-execution`, "Relays start guests only on demand").
- **What a guest reads at start, and when.**
  - The supervisor reads the pairing identity when it connects (`guest-main.ts`).
  - The worker reads the Claude credential once its manifest arrives (`native-turn.ts`).
  - Egress loads the turn's web policy on each request (`guest-egress.py` `current_protection`).
  - Codex takes its shared lock when the app-server starts for the turn (`codex-login.ts`).
  - The relay creates the run ID before it launches the guest (`carryTurn`).
- **Not verified.** The 4.7 s figure came from one log of a live turn; it was not a controlled benchmark. How the measured savings add up across a real turn is checked in each PR's evidence.

## Scope and non-goals

In scope:

- **Prebuilt guest code (option 1).**
  - A build step in the runner image bundles each guest entry point (`guest-main`, `tool-worker`, `credential-main`, `catalog-main`) to JavaScript with source maps. The workspace packages (`@invimport/*`), which export TypeScript, go into the bundles; third-party packages stay installed.
  - Every guest launch command runs the bundles when the image has them, and falls back to `tsx` on an older image.
  - The two image stages used only by tests keep working.
  - A check fails the build if a guest bundle imports the database layer.
  - A smoke script runs every entry point and real guest path on the built image, with TypeScript loading disabled.
  - The runner image digest covers the new build inputs.
- **No database layer in the guest (option 1).** Move what the guest's turn code needs out of `session-runner.ts` into a module that imports no database code. The move changes no behaviour, and the host keeps its imports.
- **A prepared guest per route (option 2).**
  - For each tool route, the coordinator asks a lane offer for a guest with no waiter when the route has none, when memory allows, and when no hold or backoff applies. The guest connects and waits in the idle pool.
  - A turn takes it like any idle connection, and the coordinator then prepares another. Probes don't take it.
  - `vm:setup` writes a generation stamp when it refreshes the runner or seccomp profile, and the coordinator closes a prepared guest whose stamp is out of date instead of using it.
  - A prepared guest is exempt from the 30 s unclaimed close. It is closed after 10 minutes idle instead.
  - A route whose prepared guest fails to start backs off for 5 minutes.
  - The relay and the guest launcher don't change.
  - The always-on memory allowance grows by a reserve for the two prepared guests while they are on. After a prepared guest closes, its route waits out the relay's teardown bound before preparing another.
  - Every guest compiles the contract validators it uses before it listens or greets.
- **Spec and docs.** Update the main spec's two relay requirements and the owning architecture and deployment docs. `catch-version-skew-early` modifies the same requirement, so the sync order is noted in the design.

Non-goals:

- **Turn isolation stays.** Running several turns in one container, a long-lived worker or a resident provider CLI would break the one-container-set-per-turn isolation, so they are out.
- **No native agents.** Running agents directly in the VM without Docker is out.
- **No change to the turn path.** The coordinator's startup gate, turn capacity formula, lane offer protocol, claim and probe rules stay as they are. The coordinator gains only the prepare rule, the idle exemption, and a larger always-on allowance.
- **No speed-up for the provider CLI.** The provider's own start-up (Claude CLI admission, about 0.6–0.9 s) is out of scope.
- **Host processes keep `tsx`.** Host services (`main.ts`, workers, compose files) keep their current launch.
- **Validator approach.** Ajv standalone code generation is not planned; see the assessment.

Compatibility and authority:

- A relay from before this change still works, because the coordinator and lane protocol don't change.
- A prepared guest holds the pairing session, as any admitted idle guest does, for up to 10 minutes. It holds no credential or turn policy before a turn takes it.

## Reuse and dependency assessment

| Option and relevant version | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| **esbuild 0.28.2**, already in the lockfile through `tsx` 4.23.15 (recommended for bundling) | Bundles an entry point in ~25 ms. Keeps packages external, so native modules and `node_modules` stay as installed. ESM output, source maps, and a metafile for the import check. Same transform `tsx` already applies, so no new semantics. | Must become a direct `intake-server` dependency at the version `tsx` uses, so the image build can call it. No new code enters the lockfile. Bundling breaks path-relative code; the only one in the graph is an eval `Worker` given a source string, which is unaffected. | `pnpm-lock.yaml` (esbuild@0.28.2); bundles built and timed in the runner image on 2026-12-08; <https://esbuild.github.io/api/#packages> (checked 2026-12-08) | Whether the bundle's top-level await and `#/` subpath imports resolve correctly is proven by the process-tier VM tests running on the bundles. |
| **TypeScript `tsc` emit** (6.0.3, installed) | No new dependency. One file per module. | Emits ~165 files per entry with relative `.ts` import specifiers that need rewriting. Doesn't remove module-resolution cost; load time is close to the warm `tsx` figure. | `tsconfig` `allowImportingTsExtensions`; the warm `tsx` figure above | Not prototyped, since it doesn't meet the load-time goal. |
| **Node's built-in type stripping** (Node 24) | No build step. | Fails on parameter properties in `failure-model.ts` and other syntax that needs a transform, and keeps the full module graph. | Probe in the image on 2026-12-08: `SyntaxError` at `failure-model.ts:150` | Would need source rewrites across the server; rejected. |
| **Ajv standalone code** (ajv 8.20.0 `ajv/dist/standalone`, installed) for validators | Removes the compile entirely, even for a cold guest. | Contracts register a custom `int64` format, compile from a shared rewritten registry and fall back to original schemas for issue lists. Standalone code would need a second generation path for all three, generated per schema version. | `contracts/src/index.ts` (`contractAjv`, `SharedCompiler`); `ajv@8.20.0/dist/standalone` present | Rejected for this change: once option 2 lands, a prepared guest compiles while idle and the cost leaves the turn's path. Worth revisiting if cold starts stay common. |
| **Prepared connection owned by the coordinator** (custom; extends `lane-offers.ts` and `coordinator.ts`) (chosen) | Moves container start, Node start, module load and validator compile ahead of demand without sharing a container between turns. Reuses the coordinator's idle pool, claim, deadlines, removal proofs and capacity. The relay is unchanged. | An idle guest holds its pairing session for up to 10 minutes; memory is held by idle containers; the coordinator's on-demand rule changes. | `lane-offers.ts`, `coordinator.ts` (`closeIfUnclaimed`, `turnConnection`, `idlePeer`) | Idle footprint and the latency saved are measured in PR-3. |
| **Prepared guest owned by the relay** (custom) | Same goal; no pairing session while idle. | Rejected after three plan review rounds: the relay, launcher and a VM sweep each held part of a run's state and kept disagreeing with the VM or coordinator (design, "Alternatives rejected"). | Plan review rounds 1–3 in `notes.md` | — |
| **Docker checkpoint/restore (CRIU)** or **VM snapshot restore** | Could restore a fully started guest. | Experimental in Docker, needs CRIU in the Alpine VM, and conflicts with the read-only, capability-dropped containers. | Docker `checkpoint` docs (experimental flag) | Rejected: too much operational risk for the size of the saving. |

**Recommendation.**

- **Bundle with esbuild.** The bundle tool is already in the lockfile, has the measured load time, and keeps the same TypeScript transform the code runs under today.
- **Split out the database layer.** The bundle alone cannot drop it.
- **Prepare connections in the coordinator.** This removes container and Node start-up from the turn's path while keeping one container set per turn, and the coordinator already owns everything a prepared guest's life touches.
- **No Ajv standalone code.** Prepared guests compile validators while idle, so standalone generation is not justified.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `shared-vm-execution`: "Relays carry concurrent turns" and "Relays start guests only on demand" change. The coordinator keeps one prepared guest per tool route, connected and idle, which holds no credential or policy until a turn takes it, and an idle relay may hold that guest. "VM turns fit the agent VM's memory" keeps its wording: the always-on allowance it names grows, and its scenarios still hold. The prebuilt bundles change no spec-level behaviour, so they add no requirement; they are verified by the smoke script and the process tier running on the bundles.

## Impact and dependencies

- **Applications.**
  - The runner image (`tooling/deployment/images/runner.Dockerfile`).
  - The bridge scripts' launch commands (`tool-turn.sh`, `relay.mjs`, `personal-claude.sh`, `personal-codex.sh`).
  - The coordinator (`lane-offers.ts`, `coordinator.ts`), for prepared connections.
  - `tooling/dev` (`vm-provision.cjs`, `environment.cjs`, `settings.cjs`), for the generation stamp and the new settings.
  - The guest entry points (`guest-main.ts`, `tool-worker.ts`).
  - The session runner module split.
  - `tooling/dev/runner-digest.cjs` and `runner.Dockerfile.dockerignore` (the runner digest and build context).
  - `intake-server/src/agents/shared-vm/turn-capacity.ts` (the always-on allowance).
  - Deployment tests (`tooling/deployment/tests/test_tool_turn.py` and the dispatch smoke scripts).
  - Docs: `intake-server/src/agents/ARCHITECTURE.md` and `tooling/deployment/README.md`.
- **No change to the contract or database.**
- **BI-022 (`agent-stage-inputs-outputs`).** That work is in progress in another session. Its tasks change `native-turn.ts`, `session-runner.ts`, `tool-worker.ts`, the relay and the coordinator. This change keeps its edits to those files small and mechanical, and the module split is a pure move. Whichever change lands second rebases; see design "Coordination with BI-022".
- **Evidence.** Before-and-after timings from the VM go on each PR, not into the repository.

## Open decisions and assumptions

- **Assumption: the memory reserve is small.** The reserve for two prepared guests (one per tool route) keeps a 4 GiB VM at 3 turns at the `MemTotal` it actually reports. PR-3 measures it first; if it is larger, that PR stops and the plan is amended.
- **Decision: the coordinator owns prepared guests (Mitch, 2026-12-08).** A prepared guest is an idle connection, closed after 10 minutes idle. It runs the runner image and seccomp profile from its start, which are at most 10 minutes old (design "The coordinator keeps one prepared connection per tool route").
- **Assumption: rollback.** The prepared-guest feature is on by default once PR-3 merges. `INTAKE_VM_PREPARED_GUESTS=0` turns it off, so the on-demand path stays available for rollback and tests.
