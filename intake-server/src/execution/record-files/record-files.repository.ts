import type { Pool, PoolClient } from 'pg'
import { and, asc, desc, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import {
  executorRuns,
  recordFileChecks,
  recordFileIntents,
  recordFileResults,
  recordFiles,
  type RecordFileRequestKind,
} from '#/execution/schema.ts'
import type { JournalResponse } from '#/execution/journal-response.ts'

/** A run's files in the order they were made, without their bytes. */
export function selectRunFiles(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: recordFiles.id,
        purpose: recordFiles.purpose,
        recordModel: recordFiles.recordModel,
        recordPk: recordFiles.recordPk,
        outcomesDigest: recordFiles.outcomesDigest,
        name: recordFiles.name,
        comment: recordFiles.comment,
        fileDigest: recordFiles.fileDigest,
      })
      .from(recordFiles)
      .where(eq(recordFiles.runId, runId))
      .orderBy(asc(recordFiles.sequence)),
  )
}

export function selectFileBytes(client: Pool | PoolClient, fileId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ fileBytes: recordFiles.fileBytes, fileDigest: recordFiles.fileDigest })
      .from(recordFiles)
      .where(eq(recordFiles.id, fileId)),
  )
}

export function selectRunFileAttempts(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        fileId: recordFileIntents.fileId,
        sequence: recordFileIntents.sequence,
        kind: recordFileIntents.kind,
        outcome: recordFileResults.outcome,
        status: recordFileResults.status,
        checked: recordFileChecks.outcome,
      })
      .from(recordFileIntents)
      .leftJoin(recordFileResults, eq(recordFileResults.intentId, recordFileIntents.id))
      .leftJoin(recordFileChecks, eq(recordFileChecks.intentId, recordFileIntents.id))
      .where(eq(recordFileIntents.runId, runId))
      .orderBy(asc(recordFileIntents.sequence)),
  )
}

/** The list of the archive last confirmed on an order, by any round on the order's target. */
export function selectConfirmedArchive(
  client: Pool | PoolClient,
  targetId: string,
  orderPk: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ listDigest: recordFiles.outcomesDigest })
      .from(recordFiles)
      .innerJoin(executorRuns, eq(executorRuns.id, recordFiles.runId))
      .innerJoin(recordFileChecks, eq(recordFileChecks.fileId, recordFiles.id))
      .innerJoin(recordFileIntents, eq(recordFileIntents.id, recordFileChecks.intentId))
      .where(
        and(
          eq(recordFiles.purpose, 'archive'),
          eq(recordFiles.recordPk, orderPk),
          eq(executorRuns.targetId, targetId),
          eq(recordFileChecks.outcome, 'attached'),
        ),
      )
      .orderBy(desc(recordFileIntents.sequence))
      .limit(1),
  )
}

/** What each of a run's reads of a file's record was answered, in order. */
export function selectRecordReads(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        requestBytes: recordFileIntents.requestBytes,
        status: recordFileResults.status,
        responseBytes: recordFileResults.responseBytes,
        createdAt: recordFileIntents.createdAt,
      })
      .from(recordFileIntents)
      .leftJoin(recordFileResults, eq(recordFileResults.intentId, recordFileIntents.id))
      .where(and(eq(recordFileIntents.runId, runId), eq(recordFileIntents.kind, 'read')))
      .orderBy(asc(recordFileIntents.sequence)),
  )
}

export function insertRecordFile(
  client: PoolClient,
  file: Omit<typeof recordFiles.$inferInsert, 'sequence' | 'createdAt'>,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(recordFiles).values(file))
}

export function insertFileIntent(
  client: PoolClient,
  intent: {
    id: string
    fileId: string
    runId: string
    kind: RecordFileRequestKind
    requestBytes: Buffer
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(recordFileIntents)
      .values({ ...intent, requestDigest: sha256(intent.requestBytes) }),
  )
}

export function insertFileResult(
  client: PoolClient,
  intentId: string,
  outcome: 'response' | 'transport_loss' | 'proven_not_sent',
  status: number | null,
  response: JournalResponse,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(recordFileResults)
      .values({ intentId, outcome, status, ...response }),
  )
}

export function insertFileCheck(client: PoolClient, check: typeof recordFileChecks.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(recordFileChecks).values(check))
}
