import { randomUUID } from 'node:crypto'

import { and, eq, inArray } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { captureLotLineages, captureLotRetirements } from './schema.ts'

export function selectRetiredLotIds(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ lot_id: captureLotRetirements.lotId })
      .from(captureLotRetirements)
      .where(eq(captureLotRetirements.batchId, batchId)),
  )
}

/** Which of these lots are retired. */
export function selectRetiredAmong(client: PoolClient, batchId: string, lotIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ lotId: captureLotRetirements.lotId })
      .from(captureLotRetirements)
      .where(
        and(
          eq(captureLotRetirements.batchId, batchId),
          inArray(captureLotRetirements.lotId, [...lotIds]),
        ),
      ),
  )
}

/** The batch's retirements with the revision of each, by lot. */
export function selectRetirements(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        lotId: captureLotRetirements.lotId,
        revision: captureLotRetirements.revision,
      })
      .from(captureLotRetirements)
      .where(eq(captureLotRetirements.batchId, batchId))
      .orderBy(captureLotRetirements.lotId),
  )
}

export function insertRetirement(
  client: PoolClient,
  retirement: { batchId: string; lotId: string; revision: bigint; actorId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(captureLotRetirements).values(retirement),
  )
}

/** The batch's lineage edges, by successor then predecessor. */
export function selectLineage(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        predecessorLotId: captureLotLineages.predecessorLotId,
        successorLotId: captureLotLineages.successorLotId,
        action: captureLotLineages.action,
      })
      .from(captureLotLineages)
      .where(eq(captureLotLineages.batchId, batchId))
      .orderBy(captureLotLineages.successorLotId, captureLotLineages.predecessorLotId),
  )
}

export function insertLineage(
  client: PoolClient,
  edge: {
    batchId: string
    predecessorLotId: string
    successorLotId: string
    action: 'split' | 'merge'
    revision: bigint
    actorId: string
  },
) {
  return executeDatabaseQuery(queryDatabase(client).insert(captureLotLineages).values(edge))
}

/** Why a lot was flagged to look at again, or that the lead looked again. */
export function insertReexamine(
  client: PoolClient,
  record: {
    batchId: string
    lotId: string
    revision: bigint
    event: string
    observationId: string | null
  },
) {
  return client.query(
    `INSERT INTO public.capture_lot_reexamine(id,batch_id,lot_id,revision,event,observation_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      randomUUID(),
      record.batchId,
      record.lotId,
      record.revision.toString(),
      record.event,
      record.observationId,
    ],
  )
}

/** Any retirement of these lots. */
export function selectAnyRetirement(client: PoolClient, lotIds: string[]) {
  return client.query(
    'SELECT 1 FROM public.capture_lot_retirement WHERE lot_id = ANY($1::uuid[]) LIMIT 1',
    [lotIds],
  )
}

/** The lot's retirement, if any. */
export function selectLotRetirement(client: PoolClient, lotId: string) {
  return client.query('SELECT 1 FROM public.capture_lot_retirement WHERE lot_id=$1', [lotId])
}

/** Each lot's flagging edits since the lead last looked at it, oldest first. */
export function selectReexamineReasons<Event extends string>(client: PoolClient, batchId: string) {
  return client.query<{
    lot_id: string
    event: Event
    observation_id: string
    revision: string
  }>(
    `SELECT r.lot_id,r.event,r.observation_id,r.revision::text AS revision
     FROM public.capture_lot_reexamine r
     WHERE r.batch_id=$1 AND r.event<>'looked_again'
       AND NOT EXISTS (SELECT 1 FROM public.capture_lot_reexamine l
         WHERE l.lot_id=r.lot_id AND l.event='looked_again' AND l.recorded_at>=r.recorded_at)
     ORDER BY r.recorded_at,r.id`,
    [batchId],
  )
}
