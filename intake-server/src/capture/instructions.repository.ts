import { randomUUID } from 'node:crypto'

import { asc, desc, eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { captureInstructions, captureIssueDispositions } from './schema.ts'

export function insertInstruction(
  client: PoolClient,
  instruction: {
    batchId: string
    groupId: string | null
    version: bigint
    text: string
    actorId: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureInstructions)
      .values({ id: randomUUID(), ...instruction }),
  )
}

/** The latest instruction of the batch (null group) and of each evidence group. */
export function selectLatestInstructions(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureInstructions.groupId], {
        id: captureInstructions.id,
        groupId: captureInstructions.groupId,
        version: captureInstructions.version,
        text: captureInstructions.text,
        actorId: captureInstructions.actorId,
        createdAt: captureInstructions.createdAt,
      })
      .from(captureInstructions)
      .where(eq(captureInstructions.batchId, batchId))
      .orderBy(
        sql`${captureInstructions.groupId} ASC NULLS FIRST`,
        desc(captureInstructions.version),
      ),
  )
}

export function insertDisposition(
  client: PoolClient,
  disposition: {
    batchId: string
    subjectId: string
    code: string
    dependencyDigest: string
    reason: string
    revision: bigint
    actorId: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureIssueDispositions)
      .values({
        id: randomUUID(),
        ...disposition,
        dependencyDigest: Buffer.from(disposition.dependencyDigest, 'hex'),
      }),
  )
}

/** The batch's warning dispositions, newest first within each subject and code. */
export function selectDispositions(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureIssueDispositions.id,
        subjectId: captureIssueDispositions.subjectId,
        code: captureIssueDispositions.code,
        dependencyDigest: captureIssueDispositions.dependencyDigest,
        reason: captureIssueDispositions.reason,
        actorId: captureIssueDispositions.actorId,
        createdAt: captureIssueDispositions.createdAt,
      })
      .from(captureIssueDispositions)
      .where(eq(captureIssueDispositions.batchId, batchId))
      .orderBy(
        captureIssueDispositions.subjectId,
        captureIssueDispositions.code,
        desc(captureIssueDispositions.createdAt),
        desc(captureIssueDispositions.id),
      ),
  )
}

/** The batch's latest saved instructions, by group then newest version. */
export function selectCurrentInstructions(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureInstructions.groupId], {
        id: captureInstructions.id,
        groupId: captureInstructions.groupId,
        text: captureInstructions.text,
      })
      .from(captureInstructions)
      .where(eq(captureInstructions.batchId, batchId))
      .orderBy(
        asc(captureInstructions.groupId),
        desc(captureInstructions.version),
        desc(captureInstructions.createdAt),
      ),
  )
}

/** The scope's live batches that have an instruction, in ID order. */
export function selectInstructedBatchIds(
  client: PoolClient,
  config: { actorId: string; targetId: string; targetContextId: string },
) {
  return client.query<{ id: string }>(
    `SELECT DISTINCT b.id FROM capture_batch b
         JOIN capture_instruction i ON i.batch_id=b.id
        WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
        ORDER BY b.id`,
    [config.actorId, config.targetId, config.targetContextId],
  )
}

/** When each of these instruction versions was saved. */
export function selectInstructionTimes(client: PoolClient, batchId: string, ids: Set<string>) {
  return client.query<{ id: string; created_at: Date }>(
    'SELECT id, created_at FROM public.capture_instruction WHERE batch_id=$1 AND id = ANY($2::uuid[])',
    [batchId, [...ids]],
  )
}
