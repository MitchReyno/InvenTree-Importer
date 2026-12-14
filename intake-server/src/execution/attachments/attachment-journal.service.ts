import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import type { AttachmentWire } from '#/inventory/transport.ts'
import { executorTransaction } from '#/execution/transaction.ts'
import { journalResponse } from '#/execution/journal-response.ts'
import { lockRun, snapshot } from '#/execution/authority.service.ts'
import { attachmentOperations, type AttachmentOperation } from '#/execution/media-plan.ts'
import { selectRunGuardOwner } from '#/execution/guards.repository.ts'
import { selectAttachmentRecoveryVersion } from './attachment-recoveries.repository.ts'
import {
  insertAttachmentEffect,
  insertAttachmentIntent,
  insertAttachmentResult,
  insertAttachmentVerification,
  selectAttachmentAttempts,
} from './attachments.repository.ts'

export type AttachmentRequestKind =
  'create_attachment' | 'get_attachment' | 'download_attachment' | 'lookup_attachment' | 'get_stock'

export interface AttachmentJournalContext {
  pool: Pool
  runId: string
  operation: AttachmentOperation
  recoveryId: string | null
  health: () => Promise<void>
}

export async function authorizeAttachmentRequest(
  context: AttachmentJournalContext,
  kind: AttachmentRequestKind,
  request: unknown,
): Promise<{ id: string; bytes: Buffer } | null> {
  await context.health()
  const id = randomUUID()
  const bytes = Buffer.from(canonical(request))
  return executorTransaction(context.pool, async (client) => {
    const authority = await lockRun(client, context.runId)
    await context.health()
    const approved = attachmentOperations(authority.plan).find(
      (attachment) => attachment.artifactKey === context.operation.artifactKey,
    )
    if (!approved || canonical(approved) !== canonical(context.operation)) {
      throw new Error('attachment_approval_scope_changed')
    }
    const state = await snapshot(client, context.runId)
    const child = state.attachments.find(
      (attachment) => attachment.artifactKey === context.operation.artifactKey,
    )
    const stock = state.operations.find(
      (operation) => operation.operationKey === context.operation.stockOperationKey,
    )
    if (!child || stock?.certainty !== 'confirmed' || !stock.remotePk) {
      throw new Error('attachment_destination_not_confirmed')
    }
    const guard = await selectRunGuardOwner(client, authority)
    if (guard[0].active_run !== context.runId) {
      throw new Error('source_not_owned')
    }
    const cancelVersion = await cancellationVersion(client, context.runId)
    if (cancelVersion !== '0' && !context.recoveryId) {
      return null
    }
    if (context.recoveryId) {
      // Narrowed by the check above; the repository needs it as a string.
      const recovery = await selectAttachmentRecoveryVersion(
        client,
        context as AttachmentJournalContext & { recoveryId: string },
      )
      const selected = recovery[0]
      if (!selected) {
        throw new Error('attachment_recovery_authority_missing')
      }
      if (selected.cancel_version !== cancelVersion) {
        return null
      }
      if (selected.kind === 'verify_attachment' && kind === 'create_attachment') {
        throw new Error('attachment_verification_is_read_only')
      }
    }
    if (
      kind === 'create_attachment' &&
      (state.state === 'recovery_required' || child.certainty !== 'none')
    ) {
      throw new Error('attachment_create_not_recoverable')
    }
    const prior = await selectAttachmentAttempts(client, context, kind)
    const reusedSelection = prior.some((attempt) => attempt.recovery_id === context.recoveryId)
    if (prior.length && (!context.recoveryId || reusedSelection)) {
      throw new Error('selected_attachment_recovery_required')
    }
    if (kind === 'create_attachment' && prior.some((attempt) => attempt.certainty !== 'none')) {
      throw new Error('attachment_create_not_recoverable')
    }
    await insertAttachmentIntent(client, id, context, prior.length + 1, kind, bytes)
    return { id, bytes }
  })
}

export interface AttachmentResult {
  outcome: 'response' | 'transport_loss' | 'proven_not_sent'
  status: number | null
  bytes: Buffer | null
  certainty: 'unknown' | 'none'
  remotePk: string | null
}

/** Results remain recordable after cancellation; an already accepted effect is never erased. */
export async function checkpointAttachment(
  context: AttachmentJournalContext,
  intentId: string,
  kind: AttachmentRequestKind,
  result: AttachmentResult,
) {
  await executorTransaction(context.pool, async (client) => {
    await lockRun(client, context.runId)
    await insertAttachmentResult(client, intentId, result, journalResponse(result.bytes))
    if (kind === 'create_attachment') {
      await insertAttachmentEffect(client, intentId, context, result)
    }
  })
}

export async function recordAttachmentVerification(
  context: AttachmentJournalContext,
  intentId: string,
  createIntentId: string,
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
  remotePk: string | null,
  observed: AttachmentWire | null,
  verifiedDigest: Buffer | null,
) {
  await executorTransaction(context.pool, async (client) => {
    await lockRun(client, context.runId)
    await insertAttachmentVerification(
      client,
      randomUUID(),
      intentId,
      createIntentId,
      context,
      outcome,
      remotePk,
      verifiedDigest,
      observed,
    )
  })
}
