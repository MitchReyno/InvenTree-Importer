import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { StaleReason } from './model.ts'
import { processingProposalStale } from './schema.ts'

export function selectAnyFreshProposal(client: PoolClient, broken: string[]) {
  return client.query(
    `SELECT 1 FROM unnest($1::uuid[]) pin WHERE NOT EXISTS
       (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=pin) LIMIT 1`,
    [broken],
  )
}

export function selectProposalStaleRow(client: PoolClient, proposalId: string) {
  return client.query('SELECT 1 FROM public.processing_proposal_stale WHERE proposal_id=$1', [
    proposalId,
  ])
}

export function insertStaleProposals(
  client: PoolClient,
  ids: string[],
  inputReason: 'source_superseded' | 'answer_received' | 'operator_correction',
) {
  return client.query(
    `INSERT INTO public.processing_proposal_stale(proposal_id,reason)
       SELECT unnest($1::uuid[]),$2 ON CONFLICT DO NOTHING`,
    [ids, inputReason],
  )
}

export function insertObservationRemovedStale(client: PoolClient, map: string[]) {
  return client.query(
    `INSERT INTO public.processing_proposal_stale(proposal_id,reason)
       SELECT unnest($1::uuid[]),'evidence_removed' ON CONFLICT DO NOTHING`,
    [map],
  )
}

export function insertCascadedStale(client: PoolClient, map: string[], reason: StaleReason) {
  return client.query(
    `INSERT INTO public.processing_proposal_stale(proposal_id,reason)
       SELECT unnest($1::uuid[]),$2 ON CONFLICT DO NOTHING`,
    [map, reason],
  )
}

export function insertCorrectedStale(
  client: PoolClient,
  ids: string[],
  reason: 'source_superseded' | 'operator_correction',
) {
  return client.query(
    `INSERT INTO public.processing_proposal_stale(proposal_id,reason)
       SELECT unnest($1::uuid[]),$2 ON CONFLICT DO NOTHING`,
    [ids, reason],
  )
}

export function insertSupersededStale(
  client: PoolClient,
  proposalId: string,
  reason: 'source_superseded',
) {
  return client.query(
    `INSERT INTO public.processing_proposal_stale(proposal_id,reason) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`,
    [proposalId, reason],
  )
}

export function insertRegroupedStale(
  client: PoolClient,
  map: { proposalId: string; reason: 'lot_regrouped' }[],
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(processingProposalStale).values(map).onConflictDoNothing(),
  )
}

export function insertSuccessorStale(
  client: PoolClient,
  map: { proposalId: string; reason: 'source_superseded' }[],
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(processingProposalStale).values(map).onConflictDoNothing(),
  )
}

export function insertBrokenPinsStale(client: PoolClient, broken: string[]) {
  return client.query<{ id: string }>(
    `INSERT INTO public.processing_proposal_stale(proposal_id,reason)
     SELECT unnest($1::uuid[]),'source_superseded' ON CONFLICT DO NOTHING RETURNING proposal_id AS id`,
    [broken],
  )
}
