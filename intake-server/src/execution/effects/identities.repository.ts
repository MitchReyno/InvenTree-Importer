import type { Pool, PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { sha256 } from '#/digest.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  partIdentities,
  partTransfers,
  recordIdentities,
  supportedEffects,
  supportedIntents,
  supportedOperations,
} from '#/execution/schema.ts'
import type { PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'
import { logicalEffectKey, type EffectsPlan } from './effects-plan.ts'

type SourceKey = Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>

export function insertSupportedOperation(
  client: PoolClient,
  runId: string,
  operation: { key: string; subject: string | null; kind: string },
  bytes: Buffer,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.insert(supportedOperations).values({
      runId,
      operationKey: operation.key,
      partSubjectId: operation.subject,
      kind: operation.kind,
      specBytes: bytes,
      specDigest: sha256(bytes),
    }),
  )
}

export function insertRecordIdentity(
  client: PoolClient,
  plan: SourceKey,
  binding: { draftId: string; kind: 'location' | 'company'; key: string; specDigest: string },
  runId: string,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.insert(recordIdentities).values({
      targetId: plan.targetId,
      originalKey: plan.originalSourceKey,
      draftId: binding.draftId,
      kind: binding.kind,
      runId,
      operationKey: binding.key,
      specDigest: Buffer.from(binding.specDigest, 'hex'),
    }),
  )
}

export function insertPartIdentity(
  client: PoolClient,
  plan: SourceKey,
  binding: { subjectId: string; specDigest: string },
  runId: string,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.insert(partIdentities).values({
      targetId: plan.targetId,
      originalKey: plan.originalSourceKey,
      partSubjectId: binding.subjectId,
      runId,
      operationKey: logicalEffectKey(binding.subjectId, 'create_part'),
      specDigest: Buffer.from(binding.specDigest, 'hex'),
    }),
  )
}

export function selectCreatedPart(
  client: Pool | PoolClient,
  plan: SourceKey,
  subjectId: string,
  prior: { runId: string; intentId: string },
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        operationKey: partIdentities.operationKey,
        specDigest: partIdentities.specDigest,
        remotePks: supportedEffects.remotePks,
        certainty: supportedEffects.certainty,
      })
      .from(partIdentities)
      .innerJoin(
        supportedIntents,
        and(
          eq(supportedIntents.runId, partIdentities.runId),
          eq(supportedIntents.operationKey, partIdentities.operationKey),
          eq(supportedIntents.kind, 'create'),
        ),
      )
      .innerJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .where(
        and(
          eq(partIdentities.targetId, plan.targetId),
          eq(partIdentities.originalKey, plan.originalSourceKey),
          eq(partIdentities.partSubjectId, subjectId),
          eq(partIdentities.runId, prior.runId),
          eq(supportedIntents.id, prior.intentId),
        ),
      ),
  )
}

export function selectSupportedOperations(client: Pool | PoolClient, runId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.select().from(supportedOperations).where(eq(supportedOperations.runId, runId)),
  )
}

export function selectPartIdentity(
  client: Pool | PoolClient,
  plan: SourceKey,
  binding: { subjectId: string },
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        runId: partIdentities.runId,
        operationKey: partIdentities.operationKey,
        specDigest: partIdentities.specDigest,
      })
      .from(partIdentities)
      .where(
        and(
          eq(partIdentities.targetId, plan.targetId),
          eq(partIdentities.originalKey, plan.originalSourceKey),
          eq(partIdentities.partSubjectId, binding.subjectId),
        ),
      ),
  )
}

export function selectPriorRecordIdentity(
  client: Pool | PoolClient,
  plan: SourceKey,
  draftId: string,
  prior: { runId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        specDigest: recordIdentities.specDigest,
        operationKey: recordIdentities.operationKey,
      })
      .from(recordIdentities)
      .where(
        and(
          eq(recordIdentities.targetId, plan.targetId),
          eq(recordIdentities.originalKey, plan.originalSourceKey),
          eq(recordIdentities.draftId, draftId),
          eq(recordIdentities.runId, prior.runId),
        ),
      ),
  )
}

export function selectRecordIdentity(
  client: Pool | PoolClient,
  plan: SourceKey,
  binding: { draftId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        runId: recordIdentities.runId,
        kind: recordIdentities.kind,
        operationKey: recordIdentities.operationKey,
        specDigest: recordIdentities.specDigest,
      })
      .from(recordIdentities)
      .where(
        and(
          eq(recordIdentities.targetId, plan.targetId),
          eq(recordIdentities.originalKey, plan.originalSourceKey),
          eq(recordIdentities.draftId, binding.draftId),
        ),
      ),
  )
}

export function selectPriorOperationKind(
  client: Pool | PoolClient,
  prior: NonNullable<PartTransfer['prior']>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ kind: supportedOperations.kind })
      .from(supportedOperations)
      .where(
        and(
          eq(supportedOperations.runId, prior.runId),
          eq(supportedOperations.operationKey, prior.operationKey),
        ),
      ),
  )
}

function retainedTransfer(plan: SourceKey, transfer: PartTransfer) {
  return and(
    eq(partTransfers.targetId, plan.targetId),
    eq(partTransfers.originalKey, plan.originalSourceKey),

    eq(partTransfers.blobDigest, Buffer.from(transfer.version.blobDigest, 'hex')),
  )
}

export function selectPartTransfers(
  client: Pool | PoolClient,
  plan: SourceKey,
  transfer: PartTransfer,
) {
  return executeDatabaseQuery(
    queryDatabase(client).select().from(partTransfers).where(retainedTransfer(plan, transfer)),
  )
}

export function insertPartTransfer(
  client: PoolClient,
  plan: SourceKey,
  transfer: PartTransfer,
  runId: string,
  operationKey: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(partTransfers)
      .values({
        targetId: plan.targetId,
        originalKey: plan.originalSourceKey,
        partSubjectId: transfer.partSubjectId,
        destinationKey: transfer.destinationKey,
        versionId: transfer.version.versionId,
        blobDigest: Buffer.from(transfer.version.blobDigest, 'hex'),
        runId,
        operationKey,
        artifactKey: transfer.artifactKey,
      }),
  )
}

export function selectRetainedPartTransfer(
  client: Pool | PoolClient,
  plan: SourceKey,
  transfer: PartTransfer,
  runId: string,
  operationKey: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        runId: partTransfers.runId,
        operationKey: partTransfers.operationKey,
        artifactKey: partTransfers.artifactKey,
      })
      .from(partTransfers)
      .where(
        and(
          retainedTransfer(plan, transfer),
          eq(partTransfers.versionId, transfer.version.versionId),
          eq(partTransfers.destinationKey, transfer.destinationKey),
          eq(partTransfers.partSubjectId, transfer.partSubjectId),
          eq(partTransfers.runId, runId),
          eq(partTransfers.operationKey, operationKey),
        ),
      ),
  )
}

export function selectSourcePartIdentity(
  client: PoolClient,
  source: { targetId: string; originalSourceKey: string },
  part: { subjectId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(partIdentities)
      .where(
        and(
          eq(partIdentities.targetId, source.targetId),
          eq(partIdentities.originalKey, source.originalSourceKey),
          eq(partIdentities.partSubjectId, part.subjectId),
        ),
      ),
  )
}

export function selectSourceRecordIdentity(
  client: PoolClient,
  source: { targetId: string; originalSourceKey: string },
  draftId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(recordIdentities)
      .where(
        and(
          eq(recordIdentities.targetId, source.targetId),
          eq(recordIdentities.originalKey, source.originalSourceKey),
          eq(recordIdentities.draftId, draftId),
        ),
      ),
  )
}
