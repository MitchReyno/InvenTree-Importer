import { and, eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import type { InventoryModelDto } from '@invimport/contracts'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import type { PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'
import type { JournalResponse } from '#/execution/journal-response.ts'

import {
  manualReadIntents,
  manualReadResults,
  transferReadIntents,
  transferReadResults,
} from './schema.ts'

export function insertReadIntent(
  client: PoolClient,
  intentId: string,
  context: { commandId: string; capture: { snapshot: { id: string } } },
  request: { model: InventoryModelDto; pk: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualReadIntents).values({
      id: intentId,
      batchId: context.capture.snapshot.id,
      prepareCommandId: context.commandId,
      model: request.model,
      pk: request.pk,
    }),
  )
}

export function insertReadResult(
  client: PoolClient,
  intentId: string,
  outcome: 'found' | 'unavailable',
  receipt: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualReadResults)
      .values({ intentId, outcome, receiptBytes: receipt, receiptDigest: sha256(receipt) }),
  )
}

export function selectPreparationReads(
  client: PoolClient,
  row: { batch_id: string; prepare_command_id: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        model: manualReadIntents.model,
        pk: manualReadIntents.pk,
        outcome: manualReadResults.outcome,
        receipt_bytes: manualReadResults.receiptBytes,
        receipt_digest: manualReadResults.receiptDigest,
      })
      .from(manualReadIntents)
      .leftJoin(manualReadResults, eq(manualReadResults.intentId, manualReadIntents.id))
      .where(
        and(
          eq(manualReadIntents.batchId, row.batch_id),
          eq(manualReadIntents.prepareCommandId, row.prepare_command_id),
        ),
      ),
  )
}

export function insertTransferReadIntent(
  client: PoolClient,
  intentId: string,
  input: {
    batchId: string
    commandId: string
    targetId: string
    contextId: string
    originalSourceKey: string
  },
  transferKey: string,
  transfer: Pick<PartTransfer, 'partSubjectId' | 'destinationKey' | 'version'>,
  prior: { runId: string; operationKey: string; intentId: string },
  kind: 'metadata' | 'file',
  metadataParentId: string | null,
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(transferReadIntents)
      .values({
        id: intentId,
        batchId: input.batchId,
        prepareCommandId: input.commandId,
        transferKey,
        targetId: input.targetId,
        contextId: input.contextId,
        originalKey: input.originalSourceKey,
        partSubjectId: transfer.partSubjectId,
        destinationKey: transfer.destinationKey,
        versionId: transfer.version.versionId,
        blobDigest: Buffer.from(transfer.version.blobDigest, 'hex'),
        originalRunId: prior.runId,
        originalOperationKey: prior.operationKey,
        originalIntentId: prior.intentId,
        kind,
        metadataParentId,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
      }),
  )
}

export function insertTransferReadResult(
  client: PoolClient,
  intentId: string,
  outcome: 'verified' | 'unavailable',
  status: number | null,
  response: JournalResponse,
  receipt: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(transferReadResults)
      .values({
        intentId,
        outcome,
        status,
        ...response,
        receiptBytes: receipt,
        receiptDigest: sha256(receipt),
      }),
  )
}

export function selectTransferReads(client: PoolClient, batchId: string, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        intent: transferReadIntents,
        outcome: transferReadResults.outcome,
        receiptBytes: transferReadResults.receiptBytes,
        receiptDigest: transferReadResults.receiptDigest,
        responseDigest: transferReadResults.responseDigest,
        responseSize: transferReadResults.responseSize,
      })
      .from(transferReadIntents)
      .leftJoin(transferReadResults, eq(transferReadResults.intentId, transferReadIntents.id))
      .where(
        and(
          eq(transferReadIntents.batchId, batchId),
          eq(transferReadIntents.prepareCommandId, commandId),
        ),
      ),
  )
}
