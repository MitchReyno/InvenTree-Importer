# Implementation notes

Delivering UI and API on-demand reads (tasks 1–7) on `feat/load-inventory-details-on-demand` off `interactive-app`; server read optimizations (tasks 8–11) remain for `perf/load-inventory-details-on-demand-server-reads`.

## Changes to the plan

None.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-01T12:25+11:00, task 1:** Tracked open-menu demand inside `useCatalogue` using a scope-keyed open counter (`{ key, count }`) rather than caller-managed booleans or a reset Effect. This lets Default location and Parent location share one counter and drops open state immediately on scope/model changes without extra renders.
- **2026-12-01T12:40+11:00, task 4:** Added `include_display=true` query parameter on `GET /api/v1/agent-sessions` with optional display fields (`title`, `batch_title`, `subject_label`, `subject_live_lot`) rather than a separate endpoint, preserving legacy closed-schema responses verbatim when omitted and resolving titles/subjects in at most 2 bulk queries inside the existing `REPEATABLE READ READ ONLY` transaction.
- **2026-12-01T12:54+11:00, task 6:** Split `Settings`, `AgentSessions`, and `Batch` via `React.lazy` + `RouteChunkBoundary` while keeping `Batches` eager. Production cold inbox initial JS dropped from 2,067.14 kB raw (629.33 kB gzip) to ~900 kB raw (~266 kB gzip), deferring `Batch` (884.01 kB / 272.41 kB gzip), `Settings` (84.58 kB / 27.69 kB gzip + 162.57 kB / 56.07 kB gzip react-select/form), and `AgentSessions` (10.74 kB / 4.01 kB gzip).
- **2026-12-01T12:57+11:00, task 7.2:** Exposed the ten-row identity-only inbox response as additive `GET /api/v1/inbox/identities` returning the existing `CaptureList` schema rather than overloading `GET /api/v1/inbox`, because the OpenAPI generator enforces one 200 response schema per method+path.

## Open items

- Tasks 8–11 (`perf/load-inventory-details-on-demand-server-reads`) are planned as a separate PR targeting `interactive-app`.
- Task 6.1 real-browser first-navigation/waterfall capture and Task 7.4 throttled real-browser arrival capture remain unexecuted in this headless sandbox run; Vite production bundle sizes are measured and synthetic delayed-promise tests verify regional arrival and recovery.
