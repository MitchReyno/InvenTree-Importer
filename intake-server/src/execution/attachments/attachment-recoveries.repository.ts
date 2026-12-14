import type { Pool, PoolClient } from 'pg'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { executorAttachmentRecoveries } from '#/execution/schema.ts'
import type { AttachmentJournalContext } from './attachment-journal.service.ts'

export const attachmentRecoveryColumns = {
  id: executorAttachmentRecoveries.id,
  run_id: executorAttachmentRecoveries.runId,
  artifact_key: executorAttachmentRecoveries.artifactKey,
  actor_id: executorAttachmentRecoveries.actorId,
  cancel_version: sql<string>`${executorAttachmentRecoveries.cancelVersion}::text`,
  kind: executorAttachmentRecoveries.kind,
  create_intent_id: executorAttachmentRecoveries.createIntentId,
}

export function selectAttachmentRecoveryVersion(
  client: PoolClient,
  context: Pick<AttachmentJournalContext, 'runId' | 'operation'> & { recoveryId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        cancel_version: sql<string>`${executorAttachmentRecoveries.cancelVersion}::text`,
        kind: executorAttachmentRecoveries.kind,
      })
      .from(executorAttachmentRecoveries)
      .where(
        and(
          eq(executorAttachmentRecoveries.id, context.recoveryId),
          eq(executorAttachmentRecoveries.runId, context.runId),
          eq(executorAttachmentRecoveries.artifactKey, context.operation.artifactKey),
        ),
      ),
  )
}

export function insertAttachmentRecovery(
  client: PoolClient,
  recoveryId: string,
  runId: string,
  artifactKey: string,
  actorId: string,
  cancelVersion: string,
  kind: 'repair_attachment' | 'verify_attachment',
  createIntentId: string | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorAttachmentRecoveries)
      .values({
        id: recoveryId,
        runId,
        artifactKey,
        actorId,
        cancelVersion: BigInt(cancelVersion),
        kind,
        createIntentId,
      }),
  )
}

export function selectRunAttachmentRecoveries(
  client: PoolClient,
  runId: string,
  recoveryIds: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(attachmentRecoveryColumns)
      .from(executorAttachmentRecoveries)
      .where(
        and(
          eq(executorAttachmentRecoveries.runId, runId),
          inArray(executorAttachmentRecoveries.id, recoveryIds),
        ),
      ),
  )
}

export function selectAttachmentRecoveriesById(pool: Pool, recoveryIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        id: executorAttachmentRecoveries.id,
        run_id: executorAttachmentRecoveries.runId,
        artifact_key: executorAttachmentRecoveries.artifactKey,
        kind: executorAttachmentRecoveries.kind,
        create_intent_id: executorAttachmentRecoveries.createIntentId,
        cancel_version: executorAttachmentRecoveries.cancelVersion,
      })
      .from(executorAttachmentRecoveries)
      .where(inArray(executorAttachmentRecoveries.id, [...recoveryIds])),
  )
}

export function selectSelectedAttachmentRecoveries(
  deps: { pool: Pool },
  recoveryIds: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(deps.pool)
      .select(attachmentRecoveryColumns)
      .from(executorAttachmentRecoveries)
      .where(inArray(executorAttachmentRecoveries.id, recoveryIds)),
  )
}

export function selectAttachmentRecoveryKinds(
  pool: Pool,
  runId: string,
  recoveryIds: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ kind: executorAttachmentRecoveries.kind })
      .from(executorAttachmentRecoveries)
      .where(
        and(
          eq(executorAttachmentRecoveries.runId, runId),
          inArray(executorAttachmentRecoveries.id, [...recoveryIds]),
        ),
      ),
  )
}
