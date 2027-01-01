import { and, eq, isNull } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import type { MatchIdentityDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingMatchSearches } from './schema.ts'

export function selectRequestBytes(client: PoolClient, lotId: string, generation: string) {
  return client.query<{ request_bytes: Buffer }>(
    'SELECT request_bytes FROM public.processing_match_search WHERE lot_id=$1 AND generation=$2',
    [lotId, generation],
  )
}

/** The lot's latest request for this identity with no amendment, whatever notes it carried. */
/**
 * The lot's latest request for this identity that says what its own keys are: one with none of
 * Research's amendments, or one that records the operator's apart from them.
 */
export function selectRequestOf(client: PoolClient, lotId: string, identity: MatchIdentityDto) {
  return client.query<{ request_bytes: Buffer }>(
    `SELECT request_bytes FROM public.processing_match_search
     CROSS JOIN LATERAL (SELECT convert_from(request_bytes,'UTF8')::jsonb AS value) request
     WHERE lot_id=$1 AND (request.value->'identity')-'notes'-'amendments'=$2::jsonb
       AND (NOT request.value->'identity' ? 'amendments' OR request.value ? 'operator_keys')
     ORDER BY generation DESC LIMIT 1`,
    [lotId, JSON.stringify(identity)],
  )
}

/**
 * Whether lot `m` has been searched from search `s` on for an identity on another base than its own.
 * Comparing two identities can't say: an operator's revisions start again after Examine's was in
 * force.
 */
const BASE_REPLACED = `EXISTS (
         SELECT 1 FROM public.processing_match_search other
         WHERE other.lot_id=m.lot_id AND other.generation>=s.generation
           AND (convert_from(other.request_bytes,'UTF8')::jsonb->'identity') - 'amendments' - 'notes'
             <>convert_from(m.identity_bytes,'UTF8')::jsonb - 'amendments' - 'notes')`

/** Whether the lot's identity has changed base since this search. */
export async function baseReplacedSince(client: PoolClient, lotId: string, generation: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.processing_match m
     JOIN public.processing_match_search s ON s.lot_id=m.lot_id
     WHERE m.lot_id=$1 AND s.generation=$2 AND ${BASE_REPLACED}`,
    [lotId, generation],
  )
  return (rows.rowCount ?? 0) > 0
}

/**
 * Each lot's amendments that its requests have searched since its identity last changed base, in the
 * order they were merged.
 */
export function selectSearchedAmendments(client: PoolClient, lotIds: readonly string[]) {
  return client.query<{ lot_id: string; id: string }>(
    `SELECT m.lot_id, merged.id FROM public.processing_match m
     JOIN public.processing_match_search s ON s.lot_id=m.lot_id
     CROSS JOIN LATERAL (SELECT convert_from(s.request_bytes,'UTF8')::jsonb->'identity' AS value) i
     CROSS JOIN LATERAL jsonb_array_elements_text(i.value->'amendments')
       WITH ORDINALITY AS merged(id, place)
     WHERE m.lot_id=ANY($1::uuid[])
       AND NOT ${BASE_REPLACED}
     GROUP BY m.lot_id, merged.id ORDER BY m.lot_id, min(s.generation), min(merged.place)`,
    [[...lotIds]],
  )
}

/** Whether any search of the lot was for an identity this proposal is part of. */
export async function searchedIdentityCited(client: PoolClient, lotId: string, proposalId: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.processing_match_search s
     CROSS JOIN LATERAL (SELECT convert_from(s.request_bytes,'UTF8')::jsonb->'identity' AS value) i
     WHERE s.lot_id=$1 AND (i.value->>'proposal_id'=$2 OR i.value->'amendments' ? $2) LIMIT 1`,
    [lotId, proposalId],
  )
  return (rows.rowCount ?? 0) > 0
}

/** Whether the lot has ever been searched under an identity of Examine's. */
export async function searchedForExamine(client: PoolClient, lotId: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.processing_match_search
     WHERE lot_id=$1 AND convert_from(request_bytes,'UTF8')::jsonb->'identity'->>'kind'='examine' LIMIT 1`,
    [lotId],
  )
  return rows.rows.length > 0
}

export function selectSearchResult(client: PoolClient, lotId: string, generation: string) {
  return client.query<{ result_bytes: Buffer | null; result_digest: Buffer | null }>(
    'SELECT result_bytes,result_digest FROM public.processing_match_search WHERE lot_id=$1 AND generation=$2',
    [lotId, generation],
  )
}

export function selectSearch(client: PoolClient, lotId: string, generation: bigint) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchSearches)
      .where(
        and(
          eq(processingMatchSearches.lotId, lotId),
          eq(processingMatchSearches.generation, generation),
        ),
      ),
  )
}

export function updateSearchSettled(
  client: PoolClient,
  settlement: 'unavailable' | 'settled' | 'discarded',
  resultBytes: Buffer | null,
  resultDigest: Buffer | null,
  lotId: string,
  generation: bigint,
  settledAt: Date,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingMatchSearches)
      .set({
        settlement,
        resultBytes: resultBytes,
        resultDigest: resultDigest,
        settledAt,
      })
      .where(
        and(
          eq(processingMatchSearches.lotId, lotId),
          eq(processingMatchSearches.generation, generation),
          // A generation settles once; a duplicate sweep's later result never replaces it.
          isNull(processingMatchSearches.settlement),
        ),
      ),
  )
}

export function selectPendingRequests(
  pool: Pool,
  configActorId: string,
  configTargetId: string,
  configTargetContextId: string,
  limit: number,
) {
  return pool.query<{
    lot_id: string
    generation: string
    request_bytes: Buffer
    request_digest: Buffer
  }>(
    `SELECT s.lot_id, s.generation::text AS generation, s.request_bytes, s.request_digest
     FROM public.processing_match_search s
     JOIN public.capture_batch b ON b.id=s.batch_id
     WHERE s.settlement IS NULL AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
       AND (s.retry_after IS NULL OR s.retry_after <= now())
     ORDER BY s.requested_at, s.lot_id, s.generation
     LIMIT $4`,
    [configActorId, configTargetId, configTargetContextId, limit],
  )
}

export function updateRequestDeferred(
  pool: Pool,
  lotId: string,
  generation: string,
  maxSeconds: number,
  growth: number,
) {
  return pool.query(
    `UPDATE public.processing_match_search
     SET attempts=attempts+1,
         retry_after=now() + make_interval(secs => least(power($4::integer, attempts+1), $3))
     WHERE lot_id=$1 AND generation=$2 AND settlement IS NULL`,
    [lotId, generation, maxSeconds, growth],
  )
}

export function selectDepartedRequests(pool: Pool, lotIds: string[]) {
  return pool.query<{ lot_id: string; generation: string; settlement: string | null }>(
    `SELECT lot_id::text AS lot_id, generation::text AS generation, settlement
     FROM public.processing_match_search
     WHERE lot_id::text = ANY($1::text[])`,
    [lotIds],
  )
}

export function insertSearch(client: PoolClient, row: typeof processingMatchSearches.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingMatchSearches).values(row))
}

export function selectKeysDigest(client: PoolClient, lotId: string, generation: string) {
  return client.query<{ keys_digest: Buffer | null }>(
    'SELECT keys_digest FROM public.processing_match_search WHERE lot_id=$1 AND generation=$2',
    [lotId, generation],
  )
}
