import type { Clock } from '#/time/clock.ts'
import type { EventLog } from '#/events/log.ts'
import type { Pool } from 'pg'
import type { BatchAttentionDto } from '@invimport/contracts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import type { recordsReader } from '#/records/reader.service.ts'
import { manualService } from '#/review/manual.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { projectAttention } from './projection.ts'

/**
 * Reads the same processing, review, manual and records projections the batch screens use. Each is its
 * own snapshot; the client refetches when the batch revision moves, so a mixed read is brief.
 */
export function attentionReader(
  pool: Pool,
  manualConfig: ManualConfig,
  readRecords: ReturnType<typeof recordsReader>['withProcessing'],
  log: EventLog,
  clock: Pick<Clock, 'epochMs'>,
) {
  const review = operatorReviewService(pool, manualConfig)
  const manual = manualService(pool, manualConfig, undefined, undefined, undefined, log, clock)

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
