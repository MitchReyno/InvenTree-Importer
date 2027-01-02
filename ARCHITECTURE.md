# Repository architecture

**Purpose** — Locate the owner of a cross-application change before choosing where to implement it.

**Include** — Trust boundaries, data ownership, coordination and external effects shared across applications.

**Exclude** — See [setup](README.md) for commands and [main specs](openspec/specs/) for required behaviour.

The repository is a root pnpm workspace containing a uv-managed Python importer in `backend/`, a React/TypeScript/Vite manual intake application in `frontend/`, and a Fastify/PostgreSQL application in `intake-server/` with runtime schemas in `contracts/`.
The browser consumes same-origin capture, review and optional media APIs; Python remains disconnected. Root pnpm scripts expose separate application/check entry points; no web import or autoreload starts an inventory executor or durable worker.

| Responsibility                                                                                       | Owner and current boundary                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Import CLI, reusable domain workflows, vendor/InvenTree integrations and durable recovery            | [Backend architecture](backend/ARCHITECTURE.md)                                                                                                                                                   |
| Retained manual batch/lot/Part capture and human evidence editing                                    | [Frontend architecture](frontend/ARCHITECTURE.md)                                                                                                                                                 |
| Loopback development bootstrap, exact SQL/command infrastructure and bounded scheduler qualification | [Intake-server architecture](intake-server/ARCHITECTURE.md), [runtime contracts](contracts/README.md)                                                                                             |
| Cross-language engineering and change review                                                         | [Shared code guidelines](CODE_GUIDELINES.md), specialized by [backend](backend/CODE_GUIDELINES.md), [frontend](frontend/CODE_GUIDELINES.md) and [intake server](intake-server/CODE_GUIDELINES.md) |
| Local development InvenTree stack and its shared `inventree-db` PostgreSQL                           | Root `tooling/inventree-dev/`, described in [local development](docs/development.md#local-development-inventree)                                                                                  |
| Runtime paths, environments and root commands                                                        | [Repository layout](docs/repository-layout.md)                                                                                                                                                    |
| Shared agent workflows, mirrors and required checks                                                  | [AGENTS.md](AGENTS.md), `.agents/`, `.claude/`, `.codex/`                                                                                                                                         |
| Import design, contracts and operator procedures                                                     | Root `docs/`, indexed by the backend architecture                                                                                                                                                 |

## Application boundaries

`backend/` owns `pyproject.toml`, `uv.lock`, `.python-version`, `src/invimport/`, importer `config/`, Python `tests/` and operational `scripts/`.
Its package name, CLI and import contracts remain `invimport`. The ordinary importer retains its legacy default; durable execution is an explicit bounded opt-in.
Detailed identity, approval, ownership, effects, recovery and release limits live in the [backend architecture](backend/ARCHITECTURE.md), not in a parallel root summary.

`frontend/` owns its package dependencies/scripts, Vite configuration, TypeScript source and component tests. It consumes validated generated capture, review and media DTOs, retains batch/subject URLs and presents human notes, exact selections, distinct physical lots/shared Part proposals, defaults/overrides and explicit revision conflicts.

PostgreSQL owns retained state. The browser requests exact server-bound approval and explicit supervised apply through the same-origin API; it holds no inventory mutation credential.
Optional retained uploads and deterministic crop versions are implemented. Native CLI integration is implemented but live provider inference remains unqualified.
The Python runtime connection and final authentication/access qualification remain future work. Built assets are served same-origin by Fastify; standalone `dev:ui` has no API proxy.
Root `pnpm dev` owns a retained development stack with a same-origin Vite HTTP/WebSocket proxy, default owned fake inventory and explicit env-file-configured external target namespaces, read-only unless designated for a [live app](docs/live-app.md); see [local development](docs/development.md).
The [frontend architecture](frontend/ARCHITECTURE.md) points layout changes at the design system and separates this manual slice from later work.

The intake API enforces strict parsing, exact actor and target attribution, Host, Origin and CSRF checks. The restricted runtime role uses reviewed SQL and the generated client uses [runtime contracts](contracts/README.md).
Capture preserves note, selection and contribution history. [Media decoding](media-decoder/README.md) runs outside the API in a pinned container. Only its protocol crosses that boundary.

Keep dependencies within these declared boundaries. Shared documentation/tooling and the explicit `contracts` runtime package are different responsibilities.
Do not make the backend import frontend or test code, or add a second importer policy implementation to the UI. Capture is not an executable import preview or authorization boundary.
Later consumers use reviewed public contracts. Within the intake server, a module reaches another module's tables only through that module's services, as its [data ownership](intake-server/ARCHITECTURE.md#data-ownership) section describes.

## Supervised stock execution

The [execution module](intake-server/src/execution/ARCHITECTURE.md) owns immutable approvals, run journals, physical exclusion, cancellation and external activation and restore witnesses. The runner delivers work. That alone cannot confer writer ownership.
The web process cannot apply a plan. Only a separately configured runner can dispatch against an explicitly designated target. Keep protected inventory read-only. See [local writer setup](docs/development.md#writing-to-the-local-development-inventree).

Designated writes exist: a real InvenTree server an operator has designated, such as the writable local stack, runs approved `bench-effects-plan/5` plans under `inventree-effects/2`.
Most of that version is qualified on the local stack's InvenTree 1.7.8. The [execution module](intake-server/src/execution/ARCHITECTURE.md#qualification-on-a-real-server) says what is and what isn't. No external server has been written to.

Bind [media](intake-server/ARCHITECTURE.md#retained-media-and-additive-attachment-execution) to exact versions and destinations. Dependent operations require attributable outputs. Repair within the approved run without recreating stock.
A later round needs fresh review and validated reuse. Reusing a Part never grants arbitrary metadata or tag replacement. Never infer live permission from a fake run or provider sign-in.

## Durable Processing coordination

Processing owns provider-neutral retained jobs, exact input attempts, proposals and application questions through the [Processing boundary](intake-server/src/processing/ARCHITECTURE.md).
Session inputs bind exact media manifest text/digests and typed note/version provenance. The public media module owns scoped reads, retention handles and immutable command pins.
Human answers reuse capture validation and commit the edit, the session's inbox item and events together.

PostgreSQL owns logical attempts and session slots, and the session worker starts turns from them. Logical cancellation or stale input does not prove a child stopped. A session's slot is released only once its turn is confirmed gone.

Processing UI exposes the approved subviews, pinned React Hook Form questions, scoped retained reads and separate global activity.
The default `synthetic-session/1` profile is fixture-only. A separately supervised native profile runs Codex or Claude Code sessions, which return validated suggestions or questions through the session tools.
Live inference, entitlement, host containment and final identity remain unqualified; application model tests use stubs until explicit authorization.

## Operator review

Review provides an evidence workspace and table over the same retained facts. The [intake-server operator review boundary](intake-server/ARCHITECTURE.md#operator-review-and-unapproved-restructuring) adds reasoned warning dismissals, atomic bulk edits, unapproved lot split/merge/move with lineage and server dry-run impact previews, and versioned human instructions.
Retired lots remain capture history.

## Native agent sessions

The [native agent boundary](intake-server/src/agents/ARCHITECTURE.md) adds Codex app-server and Claude Code headless adapters with exclusive API-key or native host subscription authentication.
The operator sets up Claude and Codex separately (on or off, sign-in method, default model), picks a default provider and may give each step its own provider and model.
Each new Processing attempt seals the selection resolved for its step at queue time; changing settings leaves queued/running work unchanged.
Settings and paginated session history are available through application routes. Existing Processing currentness, source validation, questions and cancellation remain authoritative.

A separately started worker owns native execution; web startup and settings reads/saves never launch inference. Child output and runtime are bounded, and confirmed process-group reap precedes slot release.
A restarted worker keeps a slot whose turn it cannot confirm gone and refuses to start, rather than repeating an unknown billable call.
Current tests use controlled CLIs; no live provider call, native entitlement, general host containment or actual inventory mutation is qualified.

## Workspace and data ownership

Root pnpm owns Node tooling and the shared lockfile. The backend owns its uv environment. See [workspace checks](docs/workspace-checks.md) before changing CI selection.

Root `.env`, `.local_imports/`, `.cache/`, `.temp/` and backups retain their existing meaning; relocation does not migrate or delete them.
Explicit relative arguments remain caller-cwd-relative. Omitted managed cache/scanner-export defaults from backend cwd share root local data.
Platform execution/scanner state and an explicit `INVIMPORT_STATE_DIR` keep their existing namespace. Backend source location anchors default environment/config discovery; it does not search an unrelated cwd repository.
Frontend Vite configuration neither loads root `.env` nor proxies to inventory. See the layout guide for exact rules and wheel limits.

The [backend adoption API](backend/ARCHITECTURE.md#ownership-transport-and-recovery) inspects bindings read-only. It grants no writer lease or recovery exception.

## Documentation and change ownership

Update application architecture and affected callers together. Capture context and defaults convey intent only. Retaining an original and assigning it to a group are separate acknowledged steps.
API, live transport and inventory observations expire independently. The frontend preserves dirty drafts. Personal [VM deployments](tooling/deployment/README.md) keep authority with the coordinator and restrict guest tools to one attempt.
