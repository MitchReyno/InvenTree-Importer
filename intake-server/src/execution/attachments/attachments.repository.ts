import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, desc, eq } from 'drizzle-orm'
import { sha256 } from '#/digest.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { AttachmentWire } from '#/inventory/transport.ts'
import {
  executorAttachments,
  executorAttachmentIntents,
  executorAttachmentResults,
  executorAttachmentEffects,
  executorAttachmentVerifications,
} from '#/execution/schema.ts'
import type { AttachmentOperation } from '#/execution/media-plan.ts'
import type {
  AttachmentJournalContext,
  AttachmentRequestKind,
  AttachmentResult,
} from './attachment-journal.service.ts'

type JournalScope = Pick<AttachmentJournalContext, 'runId' | 'operation'>

export function insertAttachmentIndexEntry(
  client: PoolClient,
  runId: string,
  attachment: Pick<AttachmentOperation, 'artifactKey' | 'stockOperationKey'>,
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorAttachments)
      .values({
        runId,
        artifactKey: attachment.artifactKey,
        stockOperationKey: attachment.stockOperationKey,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
      }),
  )
}

export function selectAttachmentIndex(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        artifact_key: executorAttachments.artifactKey,
        stock_operation_key: executorAttachments.stockOperationKey,
        request_bytes: executorAttachments.requestBytes,
        request_digest: executorAttachments.requestDigest,
      })
      .from(executorAttachments)
      .where(eq(executorAttachments.runId, runId)),
  )
}

export function selectAttachmentAttempts(
  client: PoolClient,
  context: JournalScope,
  kind: AttachmentRequestKind,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        recovery_id: executorAttachmentIntents.recoveryId,
        certainty: executorAttachmentEffects.certainty,
        outcome: executorAttachmentResults.outcome,
      })
      .from(executorAttachmentIntents)
      .leftJoin(
        executorAttachmentEffects,
        eq(executorAttachmentEffects.intentId, executorAttachmentIntents.id),
      )
      .leftJoin(
        executorAttachmentResults,
        eq(executorAttachmentResults.intentId, executorAttachmentIntents.id),
      )
      .where(
        and(
          eq(executorAttachmentIntents.runId, context.runId),
          eq(executorAttachmentIntents.artifactKey, context.operation.artifactKey),
          eq(executorAttachmentIntents.kind, kind),
        ),
      )
      .orderBy(executorAttachmentIntents.attempt),
  )
}

export function insertAttachmentIntent(
  client: PoolClient,
  id: string,
  context: JournalScope & Pick<AttachmentJournalContext, 'recoveryId'>,
  prior: readonly unknown[],
  kind: AttachmentRequestKind,
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorAttachmentIntents)
      .values({
        id,
        runId: context.runId,
        artifactKey: context.operation.artifactKey,
        attempt: prior.length + 1,
        recoveryId: context.recoveryId,
        kind,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
      }),
  )
}

export function insertAttachmentResult(
  client: PoolClient,
  intentId: string,
  result: AttachmentResult,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorAttachmentResults)
      .values({
        intentId,
        outcome: result.outcome,
        status: result.status,
        responseBytes: result.bytes && result.bytes.length <= 65536 ? result.bytes : null,
        responseDigest: result.bytes ? sha256(result.bytes) : null,
        responseSize: result.bytes ? BigInt(result.bytes.length) : null,
        remotePk: result.remotePk,
      }),
  )
}

export function insertAttachmentEffect(
  client: PoolClient,
  intentId: string,
  context: JournalScope,
  result: AttachmentResult,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(executorAttachmentEffects).values({
      intentId,
      runId: context.runId,
      artifactKey: context.operation.artifactKey,
      certainty: result.certainty,
      remotePk: result.remotePk,
    }),
  )
}

export function insertAttachmentVerification(
  client: PoolClient,
  intentId: string,
  createIntentId: string,
  context: JournalScope,
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
  remotePk: string | null,
  verifiedDigest: Buffer | null,
  observed: AttachmentWire | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorAttachmentVerifications)
      .values({
        id: randomUUID(),
        intentId,
        createIntentId,
        runId: context.runId,
        artifactKey: context.operation.artifactKey,
        outcome,
        remotePk,
        verifiedDigest,
        observedStockPk: observed?.stockPk ?? null,
        observedArtifactKey: observed?.artifactKey ?? null,
      }),
  )
}

export function selectLatestAttachmentCreates(
  client: PoolClient,
  runId: string,
  artifactKey: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: executorAttachmentIntents.id,
        certainty: executorAttachmentEffects.certainty,
      })
      .from(executorAttachmentIntents)
      .leftJoin(
        executorAttachmentEffects,
        eq(executorAttachmentEffects.intentId, executorAttachmentIntents.id),
      )
      .where(
        and(
          eq(executorAttachmentIntents.runId, runId),
          eq(executorAttachmentIntents.artifactKey, artifactKey),
          eq(executorAttachmentIntents.kind, 'create_attachment'),
        ),
      )
      .orderBy(desc(executorAttachmentIntents.attempt)),
  )
}

export function selectAttachmentCreates(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: executorAttachmentIntents.id,
        artifact_key: executorAttachmentIntents.artifactKey,
        certainty: executorAttachmentEffects.certainty,
        remote_pk: executorAttachmentEffects.remotePk,
      })
      .from(executorAttachmentIntents)
      .leftJoin(
        executorAttachmentEffects,
        eq(executorAttachmentEffects.intentId, executorAttachmentIntents.id),
      )
      .where(
        and(
          eq(executorAttachmentIntents.runId, runId),
          eq(executorAttachmentIntents.kind, 'create_attachment'),
        ),
      )
      .orderBy(executorAttachmentIntents.createdAt, executorAttachmentIntents.id),
  )
}

export function selectAttachmentVerifications(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        create_intent_id: executorAttachmentVerifications.createIntentId,
        artifact_key: executorAttachmentVerifications.artifactKey,
        outcome: executorAttachmentVerifications.outcome,
        remote_pk: executorAttachmentVerifications.remotePk,
        verified_digest: executorAttachmentVerifications.verifiedDigest,
        observed_stock_pk: executorAttachmentVerifications.observedStockPk,
        observed_artifact_key: executorAttachmentVerifications.observedArtifactKey,
      })
      .from(executorAttachmentVerifications)
      .where(eq(executorAttachmentVerifications.runId, runId))
      .orderBy(executorAttachmentVerifications.createdAt, executorAttachmentVerifications.id),
  )
}
