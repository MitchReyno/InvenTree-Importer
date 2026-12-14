import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, asc, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  supportedAssessments,
  supportedConflicts,
  supportedIntents,
  supportedResults,
  type SupportedConflictReason,
} from '#/execution/schema.ts'
import type { verifyPartAttachment } from '#/execution/attachments/part-attachment-apply.service.ts'

export function insertSupportedAssessment(
  client: PoolClient,
  intentId: string,
  createIntentId: string,
  runId: string,
  operationKey: string,
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
  remotePk: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(supportedAssessments).values({
      id: randomUUID(),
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
  verification: NonNullable<Awaited<ReturnType<typeof verifyPartAttachment>>>,
  createIntentId: string,
  runId: string,
  operationKey: string,
  remotePk: string,
  partPk: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(supportedAssessments).values({
      id: randomUUID(),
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
        reason: supportedConflicts.reason,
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

export function selectLinkReceipts(client: Pool | PoolClient, runId: string) {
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

export function selectMatchingAssessment(
  client: Pool | PoolClient,
  prior: { runId: string; intentId: string; pk: string },
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({ id: supportedAssessments.id })
      .from(supportedAssessments)
      .where(
        and(
          eq(supportedAssessments.runId, prior.runId),
          eq(supportedAssessments.createIntentId, prior.intentId),
          eq(supportedAssessments.remotePk, prior.pk),
          eq(supportedAssessments.outcome, 'matches'),
        ),
      ),
  )
}
