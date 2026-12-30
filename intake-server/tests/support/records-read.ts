import type { Pool } from 'pg'
import { readTransaction } from '#/db/read-transaction.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { recordsReader } from '#/records/reader.service.ts'

/** A batch's Records with what attention counts, read as attention reads them. */
export function recordsWithProcessing(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  { mediaEnabled = false }: { mediaEnabled?: boolean } = {},
) {
  const { withProcessing } = recordsReader(pool, config, config, mediaEnabled)
  return readTransaction(pool, (client) => withProcessing(client, batchId))
}
