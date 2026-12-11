# Implementation notes

UI and API on-demand reads (tasks 1–7) were merged on `feat/load-inventory-details-on-demand` (#309); server read optimizations (tasks 8–11) are delivered on `perf/load-inventory-details-on-demand-server-reads` off `interactive-app`.

## Changes to the plan

None.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-01T12:25+11:00, task 1:** Tracked open-menu demand inside `useCatalogue` using a scope-keyed open counter (`{ key, count }`) rather than caller-managed booleans or a reset Effect. This lets Default location and Parent location share one counter and drops open state immediately on scope/model changes without extra renders.
- **2026-12-01T12:40+11:00, task 4:** Added `include_display=true` query parameter on `GET /api/v1/agent-sessions` with optional display fields (`title`, `batch_title`, `subject_label`, `subject_live_lot`) rather than a separate endpoint, preserving legacy closed-schema responses verbatim when omitted and resolving titles/subjects in at most 2 bulk queries inside the existing `REPEATABLE READ READ ONLY` transaction.
- **2026-12-01T12:54+11:00, task 6:** Split `Settings`, `AgentSessions`, and `Batch` via `React.lazy` + `RouteChunkBoundary` while keeping `Batches` eager. Production cold inbox initial JS dropped from 2,067.14 kB raw (629.33 kB gzip) to ~900 kB raw (~266 kB gzip), deferring `Batch` (884.01 kB / 272.41 kB gzip), `Settings` (84.58 kB / 27.69 kB gzip + 162.57 kB / 56.07 kB gzip react-select/form), and `AgentSessions` (10.74 kB / 4.01 kB gzip).
- **2026-12-01T12:57+11:00, task 7.2:** Exposed the ten-row identity-only inbox response as additive `GET /api/v1/inbox/identities` returning the existing `CaptureList` schema rather than overloading `GET /api/v1/inbox`, because the OpenAPI generator enforces one 200 response schema per method+path.

- **2026-12-01T14:55+11:00, tasks 8–11:** Implemented PR 2 on `perf/load-inventory-details-on-demand-server-reads` off `interactive-app` (`98098564`):
  - Task 8: `attentionReader` shares one request-local `processing.read(batchId)` promise with `recordsReader` (PG test verifies 1 Processing snapshot read per attention request instead of 2, standalone Records happy-path read, and concurrent batch isolation; standalone `ProcessingError` fallback and Processing-failure propagation retain existing code paths).
  - Task 9: Added `processingSummary` in `intake-server/src/processing/read.ts` and switched `inboxProcessing` and `processingHeaderWork` to it (PG tests verify paused/active/open-question parity with `processingSnapshot` and 0 `processing_proposal`, `processing_answer`, or `processing_question_figure` queries; existing `header-stage-counts` tests pass).
  - Task 10: Batched `proposalsByAttempt`, `questionsByJob` (50-ID chunks with `ROW_NUMBER() <= MAX_JOB_RESULTS + 1` in SQL), `questionFigureStatesForQuestions` (0 queries when no questions exist), and lazy per-batch `mediaVersions` in `processingSnapshot` (PG test verifies 1 batched proposal query, 1 batched question query, and 0→1 figure queries across 6 jobs).
  - Task 11: `mediaContent.previewMeta` returns an authorized handle (`verify` / `readBytes` closed over the verified digest, preserving the no-raw-digest capability boundary) backed by stat-fingerprinted `BlobStore.verify` (`dev`, `ino`, `size`, `mtimeNs`, `ctimeNs` checked on an `O_NOFOLLOW` open fd) so warm matching-ETag `304` preview revalidations read 0 disk bytes and compute 0 hashes while failing closed on missing, corrupt, or unsafe files.

## Open items

- Task 6.1 real-browser first-navigation/waterfall capture and Task 7.4 throttled real-browser arrival capture remain unexecuted in this headless sandbox run; Vite production bundle sizes are measured and synthetic delayed-promise tests verify regional arrival and recovery.
- Tasks 9.1, 10.1, and 11.1 remain unchecked: full-scale 10-batch/5-header timing benchmarks, 100-job/overflow matrix instrumentation, and decoder-container HTTP route 304 parity (`tests/integration/pg/media/media-renditions.test.ts`, which requires an explicit isolated decoder image) were not executed in this run; core PG parity/query-count tests (`tests/functional/pg/attention/attention.test.ts`, `tests/integration/pg/processing/server-read-optimizations.test.ts`, `tests/integration/pg/header/header-stage-counts.test.ts`) and `tests/integration/local/media/blob-verify.test.ts` are verified.
