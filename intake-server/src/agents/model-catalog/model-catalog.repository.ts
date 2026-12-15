import type { AgentCatalogFailure } from '@invimport/contracts'
import type { Pool, PoolClient } from 'pg'
import type { RawRow } from '#/agents/model.ts'

const KEY_SQL = `actor_id=$1 AND target_id=$2 AND target_context_id=$3 AND provider=$4 AND authentication=$5`

/**
 * A request made before the read started is answered by it; a later one stays. Its statements
 * pass the read's starting `refresh_seq` as `$6`, after the five key parameters.
 */
const CLEAR_ANSWERED_REQUEST = `refresh_requested_at=CASE WHEN refresh_seq=$6 THEN NULL ELSE refresh_requested_at END`

export function selectCatalogRows(
  client: PoolClient | Pool,
  scopeActorId: string,
  scopeTargetId: string,
  scopeTargetContextId: string,
) {
  return client.query<RawRow>(
    `SELECT provider, authentication, models, cli_version, source, read_in, attempt_in, reading_in,
        read_at,
        attempted_at,
        failure, refresh_requested_at, reading_since, sign_in_generation, latest_generation,
        stale_sign_in
      FROM agent_model_catalog
      WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3`,
    [scopeActorId, scopeTargetId, scopeTargetContextId],
  )
}

export function selectCatalogRefreshRequest(pool: Pool, keyParams: string[], invalidate: boolean) {
  return pool.query<{ stale: boolean }>(
    'SELECT request_model_catalog_refresh($1,$2,$3,$4,$5,$6) AS stale',
    [...keyParams, invalidate],
  )
}

export function upsertCatalogReading(
  pool: Pool,
  keyParams: string[],
  now: Date,
  readIn: 'host' | 'vm',
) {
  return pool.query<{
    refresh_seq: string
    invalidation_seq: string
    generation_seq: string
  }>(
    `INSERT INTO agent_model_catalog AS c
        (actor_id,target_id,target_context_id,provider,authentication,reading_since,reading_in)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (actor_id,target_id,target_context_id,provider,authentication)
        DO UPDATE SET reading_since=$6, reading_in=$7
      RETURNING c.refresh_seq, c.invalidation_seq, c.generation_seq`,
    [...keyParams, now, readIn],
  )
}

export function insertCatalogRow(client: PoolClient, keyParams: string[]) {
  return client.query(
    `INSERT INTO agent_model_catalog (actor_id,target_id,target_context_id,provider,authentication)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    keyParams,
  )
}

export function lockCatalogGenerations(client: PoolClient, keyParams: string[]) {
  return client.query<{
    latest_generation: string | null
    sign_in_generation: string | null
    stale_sign_in: boolean
  }>(
    `SELECT latest_generation, sign_in_generation, stale_sign_in FROM agent_model_catalog
      WHERE ${KEY_SQL} FOR UPDATE`,
    keyParams,
  )
}

export function updateCatalogGeneration(
  client: PoolClient,
  keyParams: string[],
  generation: string,
  staleSignIn: boolean,
  refreshRequestedAt: Date | null,
  refreshStep: 0 | 1,
  generationStep: 0 | 1,
) {
  return client.query(
    `UPDATE agent_model_catalog SET
        latest_generation=$6,
        stale_sign_in=$7,
        refresh_requested_at=coalesce(refresh_requested_at,$8::timestamptz),
        refresh_seq=refresh_seq + $9::bigint,
        generation_seq=generation_seq + $10::bigint
      WHERE ${KEY_SQL}`,
    [...keyParams, generation, staleSignIn, refreshRequestedAt, refreshStep, generationStep],
  )
}

export function lockCatalogSeqs(client: PoolClient, keyParams: string[]) {
  return client.query<{ invalidation_seq: string; generation_seq: string }>(
    `SELECT invalidation_seq, generation_seq FROM agent_model_catalog WHERE ${KEY_SQL} FOR UPDATE`,
    keyParams,
  )
}

export function updateCatalogNotListed(
  client: PoolClient,
  keyParams: string[],
  startedRefreshSeq: string,
  now: Date,
  readIn: 'host' | 'vm',
  generation: string | null,
  startedInvalidationSeq: string,
  failure: AgentCatalogFailure,
) {
  return client.query(
    `UPDATE agent_model_catalog SET attempted_at=$7, failure=$11, attempt_in=$8,
            reading_in=NULL, reading_since=NULL, latest_generation=coalesce($9, latest_generation),
            ${CLEAR_ANSWERED_REQUEST}
          WHERE ${KEY_SQL} AND invalidation_seq=$10
            AND latest_generation IS NOT DISTINCT FROM coalesce($9, latest_generation)`,
    [...keyParams, startedRefreshSeq, now, readIn, generation, startedInvalidationSeq, failure],
  )
}

export function updateCatalogRead(
  client: PoolClient,
  keyParams: string[],
  startedRefreshSeq: string,
  modelsJson: string,
  cliVersion: string | null,
  source: 'cli' | 'api',
  readIn: 'host' | 'vm',
  now: Date,
  generation: string | null,
  startedInvalidationSeq: string,
  staleSignIn: boolean,
) {
  return client.query(
    `UPDATE agent_model_catalog SET
          models=$7::jsonb, cli_version=$8, source=$9, read_in=$10, read_at=$11, attempted_at=$11,
          failure=NULL, attempt_in=$10, reading_in=NULL, sign_in_generation=$12, latest_generation=coalesce($12, latest_generation),
          stale_sign_in=$14, reading_since=NULL, ${CLEAR_ANSWERED_REQUEST}
        WHERE ${KEY_SQL} AND invalidation_seq=$13
          AND latest_generation IS NOT DISTINCT FROM coalesce($12, latest_generation)`,
    [
      ...keyParams,
      startedRefreshSeq,
      modelsJson,
      cliVersion,
      source,
      readIn,
      now,
      generation,
      startedInvalidationSeq,
      staleSignIn,
    ],
  )
}

export function updateCatalogFailure(
  pool: Pool,
  keyParams: string[],
  startedRefreshSeq: string,
  now: Date,
  failure:
    | 'unavailable'
    | 'timeout'
    | 'malformed'
    | 'vm_unreachable'
    | 'guest_outdated'
    | 'signed_out'
    | 'not_listed',
) {
  return pool.query(
    `UPDATE agent_model_catalog SET attempted_at=$7, failure=$8, attempt_in=reading_in,
        reading_since=NULL, reading_in=NULL,
        ${CLEAR_ANSWERED_REQUEST}
      WHERE ${KEY_SQL}`,
    [...keyParams, startedRefreshSeq, now, failure],
  )
}

/**
 * Ends a read that stored nothing and did not fail. It answers only the request it started from,
 * and settles the sign-in mark only when no invalidation came after it started.
 */
export function updateCatalogReadEnded(
  pool: Pool,
  keyParams: string[],
  started: { refreshSeq: string; invalidationSeq: string },
  staleSignIn: boolean,
) {
  return pool.query(
    `UPDATE agent_model_catalog SET reading_since=NULL, reading_in=NULL, failure=NULL,
        stale_sign_in=CASE WHEN invalidation_seq=$7 THEN $8 ELSE stale_sign_in END,
        ${CLEAR_ANSWERED_REQUEST}
      WHERE ${KEY_SQL}`,
    [...keyParams, started.refreshSeq, started.invalidationSeq, staleSignIn],
  )
}

/** Ends a read that could not be made yet, leaving its request for the next round. */
export function updateCatalogReadDeferred(pool: Pool, keyParams: string[]) {
  return pool.query(
    `UPDATE agent_model_catalog SET reading_since=NULL, reading_in=NULL WHERE ${KEY_SQL}`,
    keyParams,
  )
}

export function updateCatalogRequestCleared(pool: Pool, keyParams: string[]) {
  return pool.query(
    `UPDATE agent_model_catalog SET refresh_requested_at=NULL, reading_since=NULL, reading_in=NULL
      WHERE ${KEY_SQL}`,
    keyParams,
  )
}

export function updateStaleReadsCleared(
  pool: Pool,
  scopeActorId: string,
  scopeTargetId: string,
  scopeTargetContextId: string,
) {
  return pool.query(
    `UPDATE agent_model_catalog SET reading_since=NULL, reading_in=NULL
      WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3 AND reading_since IS NOT NULL`,
    [scopeActorId, scopeTargetId, scopeTargetContextId],
  )
}

export function updateCatalogRefreshRequested(
  pool: Pool,
  scopeActorId: string,
  scopeTargetId: string,
  scopeTargetContextId: string,
  provider: 'codex' | 'claude',
  authentication: 'api_key' | 'subscription',
  now: Date,
) {
  return pool.query(
    `UPDATE agent_model_catalog SET refresh_requested_at=coalesce(refresh_requested_at,$6),
          refresh_seq=refresh_seq+1
        WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3 AND provider=$4
          AND authentication=$5`,
    [scopeActorId, scopeTargetId, scopeTargetContextId, provider, authentication, now],
  )
}
