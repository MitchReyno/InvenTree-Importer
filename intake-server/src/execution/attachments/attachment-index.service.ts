import type { PoolClient, Pool } from 'pg'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { attachmentOperations, type ExecutablePlan } from '#/execution/media-plan.ts'
import { insertAttachmentIndexEntry, selectAttachmentIndex } from './attachments.repository.ts'

export async function retainAttachmentIndex(
  client: PoolClient,
  runId: string,
  plan: ExecutablePlan,
) {
  for (const attachment of attachmentOperations(plan)) {
    const bytes = Buffer.from(canonical(attachment))
    await insertAttachmentIndexEntry(client, runId, attachment, bytes)
  }
}

export async function requireAttachmentIndex(
  client: Pool | PoolClient,
  runId: string,
  plan: ExecutablePlan,
) {
  if (plan.version === 'bench-stock-plan/1') {
    // Historical foundation/stock-only migration fixtures need no media tables.
    return
  }
  const result = await selectAttachmentIndex(client, runId)
  const attachments = attachmentOperations(plan)
  if (result.length !== attachments.length) {
    throw new DecodeError('attachment_authority_missing')
  }
  for (const attachment of attachments) {
    const indexed = result.find((row) => row.artifact_key === attachment.artifactKey)
    if (!indexed || indexed.stock_operation_key !== attachment.stockOperationKey) {
      throw new DecodeError('attachment_authority_mismatch')
    }
    verifyBytes(indexed.request_bytes, indexed.request_digest)
    if (!indexed.request_bytes.equals(Buffer.from(canonical(attachment)))) {
      throw new DecodeError('attachment_bytes_mismatch')
    }
  }
}
