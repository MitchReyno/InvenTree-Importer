import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type {
  BulkEditDto,
  OperatorImpactDto,
  OperatorOutcomeDto,
  RestructureDto,
} from '@invimport/contracts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'

type Command<T> = Omit<T, 'preview' | 'previewed'>

/** What an apply carries when its preview was refused, so that the refusal tested is the apply's. */
const NO_IMPACT: OperatorImpactDto = {
  invalidated_review_subject_ids: [],
  affected_lot_ids: [],
  affected_part_ids: [],
  stale_preparation_ids: [],
  retired_lot_ids: [],
  created_lots: [],
  created_part: null,
}

const impactOf = (preview: Promise<OperatorOutcomeDto>) =>
  preview.then(
    ({ impact }) => impact,
    () => NO_IMPACT,
  )

/** Review's commands as the page sends them: previewed, then applied with the impact it was given. */
export function previewedCommands(pool: Pool, config: ManualConfig) {
  const service = operatorReviewService(pool, config)
  return {
    async bulkEdit(batchId: string, key: string, command: Command<BulkEditDto>) {
      const previewed = await impactOf(
        service.bulkEdit(batchId, key, { ...command, preview: true }),
      )
      return service.bulkEdit(batchId, key, { ...command, preview: false, previewed })
    },

    async restructure(batchId: string, key: string, command: Command<RestructureDto>) {
      const previewed = await impactOf(
        service.restructure(batchId, key, { ...command, preview: true }),
      )
      return service.restructure(batchId, key, { ...command, preview: false, previewed })
    },
  }
}

type Post<R> = (path: string, body: object, key?: ReturnType<typeof randomUUID>) => Promise<R>

/** The same over HTTP. */
export async function applyPreviewed<R extends { status: number; value: unknown }>(
  post: Post<R>,
  path: string,
  command: object,
  key = randomUUID(),
) {
  const preview = await post(path, { ...command, preview: true }, key)
  const previewed =
    preview.status === 200 ? (preview.value as OperatorOutcomeDto).impact : NO_IMPACT
  return post(path, { ...command, preview: false, previewed }, key)
}
