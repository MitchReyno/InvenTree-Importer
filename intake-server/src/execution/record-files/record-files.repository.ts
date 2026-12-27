import type { Pool, PoolClient } from 'pg'
import { asc, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import {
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
