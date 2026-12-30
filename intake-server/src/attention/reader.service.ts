import type { Pool } from 'pg'
import type { BatchAttentionDto } from '@invimport/contracts'
import { readTransaction } from '#/db/read-transaction.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { operatorReview } from '#/operator-review/projection.service.ts'
import type { recordsReader } from '#/records/reader.service.ts'
import { manualWorkspace } from '#/review/manual.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { projectAttention } from './projection.ts'

/**
 * Reads the same processing, review, manual and records projections the batch screens use, in one
 * snapshot on one connection: a page rereads this after each live change, so it must leave the
 * pool's other connections to commands. What the projections share is asked once.
 */
export function attentionReader(
  pool: Pool,
  manualConfig: ManualConfig,
  readRecords: ReturnType<typeof recordsReader>['withProcessing'],
) {
  return (batchId: string): Promise<BatchAttentionDto> =>
    readTransaction(pool, async (client) => {
      // Before the first read: later projections are given answers read under this search path.
      await prepareMediaTransaction(client)
      const review = await operatorReview(client, manualConfig, batchId)
      const manual = await manualWorkspace(client, manualConfig, batchId)
      const { records, processing, fieldQuestions, flags, match, matchWork, stageWork } =
        await readRecords(client, batchId)

      return projectAttention({
        batchId,
        processing,
        fieldQuestions,
        flags,
        review,
        manual,
        records,
        match,
        ...(matchWork ? { matchWork } : {}),
        ...(stageWork ? { stageWork } : {}),
      })
    })
}
