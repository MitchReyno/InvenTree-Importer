import type { Pool } from 'pg'
import type { BatchAttentionDto } from '@invimport/contracts'
import { operatorRepository } from '#/operator-review/repository.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import type { LockCapture } from '#/processing/capture.ts'
import { processingRepository } from '#/processing/repository.ts'
import type { RecordsRead } from '#/records/reader.ts'
import { manualRepository } from '#/review/repository.ts'
import type { ManualConfig } from '#/review/authority.ts'
import { projectAttention } from './projection.ts'
import { readBatchMatch } from '#/processing/match/read.ts'

/**
 * Reads the same processing, review, manual and records projections the batch screens use. Each is its
 * own snapshot; the client refetches when the batch revision moves, so a mixed read is brief.
 */
export function attentionReader(
  pool: Pool,
  manualConfig: ManualConfig,
  processingConfig: ProcessingConfig,
  lockCapture: LockCapture,
  readRecords: RecordsRead,
) {
  const processing = processingRepository(pool, processingConfig, lockCapture)
  const review = operatorRepository(pool, manualConfig)
  const manual = manualRepository(pool, manualConfig)

  return async (batchId: string): Promise<BatchAttentionDto> => {
    const processingPromise = processing.read(batchId)
    const [processingSnapshot, operatorReview, workspace, records, match] = await Promise.all([
      processingPromise,
      review.read(batchId),
      manual.workspace(batchId),
      readRecords(batchId, { processingSnapshot: processingPromise }),
      readBatchMatch(pool, processingConfig, batchId),
    ])

    return projectAttention({
      batchId,
      processing: processingSnapshot,
      review: operatorReview,
      manual: workspace,
      records,
      match,
    })
  }
}
