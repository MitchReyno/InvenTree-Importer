import type { Pool, PoolClient } from 'pg'
import { asc, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  supportedAssessments,
  supportedConflicts,
  supportedIntents,
  supportedResults,
  type SupportedConflictReason,
} from '#/execution/schema.ts'

export function insertSupportedAssessment(
  client: PoolClient,
  id: string,
  intentId: string,
  createIntentId: string,
  runId: string,
  operationKey: string,
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
  remotePk: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(supportedAssessments).values({
      id,
      intentId,
      createIntentId,
      runId,
      operationKey,
      outcome,
      remotePk,
    }),
  )
}

export function insertPartAttachmentAssessment(
  client: PoolClient,
  id: string,
  verification: {
    outcome: 'matches' | 'missing_or_changed' | 'unavailable'
    resultIntentId: string
    metadataIntentId: string
    verifiedDigest: Buffer | null
  },
  createIntentId: string,
  runId: string,
  operationKey: string,
  remotePk: string,
  partPk: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(supportedAssessments).values({
      id,
      intentId: verification.resultIntentId,
      createIntentId,
      runId,
      operationKey,
      outcome: verification.outcome,
      remotePk,
      metadataIntentId: verification.metadataIntentId,
      verifiedDigest: verification.verifiedDigest,
      observedModelId: partPk,
    }),
  )
}

export function insertSupportedConflict(
  client: PoolClient,
  readIntentId: string,
  runId: string,
  operationKey: string,
  reason: SupportedConflictReason,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(supportedConflicts).values({
      intentId: readIntentId,
      runId,
      operationKey,
      reason,
    }),
  )
}

export function selectSupportedConflicts(client: Pool | PoolClient, runId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        operationKey: supportedConflicts.operationKey,
        intentId: supportedConflicts.intentId,
        reason: supportedConflicts.reason,
        createdAt: supportedConflicts.createdAt,
        responseBytes: supportedResults.responseBytes,
        intentKind: supportedIntents.kind,
      })
      .from(supportedConflicts)
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedConflicts.intentId))
      .leftJoin(supportedIntents, eq(supportedIntents.id, supportedConflicts.intentId))
      .where(eq(supportedConflicts.runId, runId)),
  )
}

export function selectSupportedAssessments(client: Pool | PoolClient, runId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select()
      .from(supportedAssessments)
      .where(eq(supportedAssessments.runId, runId))
      .orderBy(asc(supportedAssessments.createdAt), asc(supportedAssessments.id)),
  )
}

export function selectRunReceipts(client: Pool | PoolClient, runId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        operationKey: supportedAssessments.operationKey,
        intentId: supportedAssessments.intentId,
        outcome: supportedAssessments.outcome,
        sequence: supportedIntents.sequence,
      })
      .from(supportedAssessments)
      .innerJoin(supportedIntents, eq(supportedIntents.id, supportedAssessments.intentId))
      .where(eq(supportedAssessments.runId, runId))
      .orderBy(asc(supportedIntents.sequence)),
  )
}
