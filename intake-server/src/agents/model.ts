import type { QueryResult, QueryResultRow } from 'pg'
import type {
  AgentCatalogFailure,
  AgentCatalogModelDto,
  AgentProviderId,
  AgentProviderSettingsDto,
  SessionFailureDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { CatalogAuthentication, CatalogProvider } from './model-catalog/readers.ts'

export const OUTBOX_STREAM = 1

export const INBOX_STREAM = 0

/** A stored inbox or outbox row as the history queries select it. */
export interface StoredHistoryRow {
  stream: number
  attempt_id: string | null
  attempt_number: string | null
  seq: string
  kind: string
  payload: unknown
  created_at: Date
  item_id: string | null
  actor_id: string | null
  idempotency_key: string | null
  /** The inbox row's lineage, when the query spans more than the job's own. */
  lineage_id?: string | null
}

export interface RawRow {
  provider: CatalogProvider
  authentication: CatalogAuthentication
  models: AgentCatalogModelDto[] | null
  cli_version: string | null
  source: 'cli' | 'api' | null
  read_in: 'vm' | 'host' | null
  attempt_in: 'vm' | 'host' | null
  reading_in: 'vm' | 'host' | null
  read_at: Date | null
  attempted_at: Date | null
  failure: AgentCatalogFailure | null
  refresh_requested_at: Date | null
  reading_since: Date | null
  sign_in_generation: string | null
  latest_generation: string | null
  stale_sign_in: boolean
}

export type Scope = Pick<ProcessingConfig, 'actorId' | 'targetId' | 'targetContextId'>

/** A stored row's columns other than its text, as the list and the turn read select them. */
export interface RecordRow {
  turn: string
  provider: string
  settled_state: string
  /** A `Date`, or a number for PostgreSQL's `infinity`, which the column accepts. */
  captured_at: unknown
  meta: string
}

export type ProviderRow = {
  provider: AgentProviderId
  enabled: boolean
  authentication: AgentProviderSettingsDto['authentication']
  default_model: string
  default_effort: string | null
}

export interface LatestSessionRow {
  attempt_id: string
  provider: string
  manifest_bytes: Buffer
  manifest_digest: Buffer
  failure_id: string | null
  diagnostic: SessionFailureDto | null
}

/** Which child set the fence. */
export type FenceSetter = 'api' | 'worker'

/** Why a queued `/3` attempt was parked (`agent_session_parked.reason`). */
export type ParkReason = 'paused' | 'archived' | 'inventory_gate' | 'unstarted' | 'startup_timeout'

/** A queued, unparked `/3` attempt that may be stranded: its batch, lot and stage. */
export interface StrandedCandidate {
  attempt_id: string
  batch_id: string
  subject_id: string | null
  stage: string
}

/** The only way raw-output work reaches its connection: one statement at a time, each one guarded. */
export interface Statements {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>
}

/** The session job a history page belongs to. */
export interface HistoryJob {
  id: string
  batchId: string
  stage: 'examine' | 'research' | 'images' | 'inventory'
  subjectId: string | null
  currentAttemptId: string
}

/** Inbox rows sort as if their attempt were this, below every real attempt ID. */
export const INBOX_ORDER_ATTEMPT = '00000000-0000-0000-0000-000000000000'
