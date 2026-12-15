// Records the attachment journal's service and repositories share.
import type { Pool } from 'pg'

import type { AttachmentOperation } from '#/execution/media-plan.ts'

export type AttachmentRequestKind =
  'create_attachment' | 'get_attachment' | 'download_attachment' | 'lookup_attachment' | 'get_stock'

export interface AttachmentJournalContext {
  pool: Pool
  runId: string
  operation: AttachmentOperation
  recoveryId: string | null
  health: () => Promise<void>
}

export interface AttachmentResult {
  outcome: 'response' | 'transport_loss' | 'proven_not_sent'
  status: number | null
  bytes: Buffer | null
  certainty: 'unknown' | 'none'
  remotePk: string | null
}
