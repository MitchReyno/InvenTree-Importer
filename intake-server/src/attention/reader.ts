import type { Pool } from 'pg'
import type { BatchAttentionDto } from '@invimport/contracts'
import { operatorRepository } from '#/operator-review/repository.ts'
import type { recordsReader } from '#/records/reader.ts'
import { manualRepository } from '#/review/repository.ts'
import type { ManualConfig } from '#/review/authority.ts'
import { projectAttention } from './projection.ts'

/**
 * Reads the same processing, review, manual and records projections the batch screens use. Each is its
 * own snapshot; the client refetches when the batch revision moves, so a mixed read is brief.
 */
export function attentionReader(
  pool: Pool,
  manualConfig: ManualConfig,
  readRecords: ReturnType<typeof recordsReader>['withProcessing'],
) {
  const review = operatorRepository(pool, manualConfig)
  const manual = manualRepository(pool, manualConfig)

  return async (batchId: string): Promise<BatchAttentionDto> => {
    const [operatorReview, workspace, { records, processing, match, matchWork, stageWork }] =
      await Promise.all([review.read(batchId), manual.workspace(batchId), readRecords(batchId)])

    return projectAttention({
      batchId,
      processing,
      review: operatorReview,
      manual: workspace,
      records,
      match,
      ...(matchWork ? { matchWork } : {}),
      ...(stageWork ? { stageWork } : {}),
    })
  }
}
