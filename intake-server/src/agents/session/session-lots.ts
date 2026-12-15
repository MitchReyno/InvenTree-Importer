import { and, eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import type { SessionGroupLotDto } from '@invimport/contracts'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { ProcessingConfig } from '#/processing/attempts.service.ts'
import { matchHolds } from '#/processing/match/held.repository.ts'
import { processingAttemptLots, processingJobs } from '#/processing/schema.ts'

import { readContinuations, viewKey } from './continuation.ts'
import { groupMembers } from './group-members.ts'

/**
 * The lots each lot group's attempt serves, its anchor lot first and the rest in the order they
 * joined, each with its own job's state, whether Match holds it, and how the session continues
 * from it. Attempts that aren't lot groups have no entry.
 */
export async function readSessionLots(
  client: PoolClient,
  config: ProcessingConfig,
  attemptIds: readonly string[],
) {
  const lots = new Map<string, SessionGroupLotDto[]>()
  const members = await groupMembers(client, attemptIds)
  const views = [...members].flatMap(([attemptId, group]) =>
    group.map((member) => ({ attemptId, jobId: member.jobId })),
  )
  const continuations = await readContinuations(client, config, views)
  for (const [attemptId, group] of members) {
    const projected = group.map((member): SessionGroupLotDto => {
      const continuation = continuations.get(viewKey({ attemptId, jobId: member.jobId }))
      return {
        job_id: member.jobId,
        lot_id: member.lotId,
        state: member.state,
        membership: member.membership,
        held: member.held,
        ...(continuation ? { continuation } : {}),
      }
    })
    lots.set(attemptId, projected)
  }
  return lots
}

/**
 * The lot jobs Match holds in the live lot groups of the caller's account (one batch, or all), so a
 * group's row routes through a lot still working in it.
 */
export async function heldGroupLots(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string | null,
) {
  const db = queryDatabase(client)
  const rows = await executeDatabaseQuery(
    db
      .select({ jobId: processingAttemptLots.jobId })
      .from(processingAttemptLots)
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttemptLots.jobId))
      .where(
        and(
          eq(processingAttemptLots.state, 'active'),
          sql`EXISTS (SELECT 1 FROM public.processing_lot_group g
                       WHERE g.attempt_id = ${processingAttemptLots.attemptId})`,
          sql`EXISTS (SELECT 1 FROM public.capture_batch b
                       WHERE b.id = ${processingJobs.batchId} AND b.actor_id = ${config.actorId}
                         AND b.target_id = ${config.targetId}
                         AND b.target_context_id = ${config.targetContextId}
                         AND (${batchId}::uuid IS NULL OR b.id = ${batchId}::uuid))`,
          matchHolds(db),
        ),
      ),
  )
  return rows.map((row) => row.jobId)
}
