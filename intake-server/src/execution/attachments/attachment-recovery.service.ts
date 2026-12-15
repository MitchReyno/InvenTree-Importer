import { randomUUID } from 'node:crypto'

import type { PoolClient } from 'pg'

import { lockRun, snapshot } from '#/execution/authority.service.ts'
import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { requireEarlierWriteOpen } from '#/execution/cutover-policy.service.ts'
import { claimGuardForRun } from '#/execution/guards.repository.ts'

import {
  insertAttachmentRecovery,
  selectRunAttachmentRecoveries,
} from './attachment-recoveries.repository.ts'
import { selectLatestAttachmentCreates } from './attachments.repository.ts'

export interface AttachmentRecovery {
  id: string
  run_id: string
  artifact_key: string
  kind: 'repair_attachment' | 'verify_attachment'
  create_intent_id: string | null
  cancel_version: string
}

/** Selection binds original child and create intent; no current media pointer is consulted. */
export async function selectAttachmentRecovery(
  client: PoolClient,
  runId: string,
  artifactKey: string,
  actorId: string,
): Promise<string> {
  const authority = await lockRun(client, runId)
  if (authority.actorId !== actorId || authority.plan.version === 'bench-stock-plan/1') {
    throw new Error('attachment_recovery_scope_mismatch')
  }
  const state = await snapshot(client, runId)
  const attachment = state.attachments.find((child) => child.artifactKey === artifactKey)
  const stock = state.operations.find(
    (operation) => operation.operationKey === attachment?.stockOperationKey,
  )
  if (!attachment || stock?.certainty !== 'confirmed' || !stock.remotePk) {
    throw new Error('attachment_destination_not_confirmed')
  }
  const kind = attachment.certainty === 'none' ? 'repair_attachment' : 'verify_attachment'
  if (kind === 'repair_attachment') {
    await requireEarlierWriteOpen(client, authority.plan)
  }
  if (kind === 'repair_attachment' && state.state === 'recovery_required') {
    throw new Error('attachment_create_not_recoverable')
  }
  let createIntentId: string | null = null
  if (kind === 'verify_attachment') {
    const creates = await selectLatestAttachmentCreates(client, runId, artifactKey)
    createIntentId = creates.find((attempt) => attempt.certainty !== 'none')?.id ?? null
    if (!createIntentId) {
      throw new Error('attachment_create_authority_missing')
    }
  }
  const cancelVersion = await cancellationVersion(client, runId)
  const recoveryId = randomUUID()
  await insertAttachmentRecovery(
    client,
    recoveryId,
    runId,
    artifactKey,
    actorId,
    cancelVersion,
    kind,
    createIntentId,
  )
  await claimGuardForRun(client, runId, authority)
  return recoveryId
}

export async function attachmentVerificationOnly(
  client: PoolClient,
  runId: string,
  recoveryIds: readonly string[],
): Promise<boolean> {
  if (!recoveryIds.length) {
    return false
  }
  const selected = await selectRunAttachmentRecoveries(client, runId, recoveryIds)
  return (
    selected.length === recoveryIds.length &&
    selected.every((recovery) => recovery.kind === 'verify_attachment')
  )
}
