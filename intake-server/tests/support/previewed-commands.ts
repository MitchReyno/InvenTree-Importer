import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type {
  BulkEditDto,
  BulkEditResultDto,
  OperatorOutcomeDto,
  RestructureDto,
} from '@invimport/contracts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'

type Command<T> = Omit<T, 'preview' | 'previewed'>

/** Review's commands as the page sends them: previewed, then applied with the impact it was given. */
export function previewedCommands(pool: Pool, config: ManualConfig) {
  const service = operatorReviewService(pool, config)
  return {
    async bulkEdit(batchId: string, key: string, command: Command<BulkEditDto>) {
      const { impact } = await service.bulkEdit(batchId, key, { ...command, preview: true })
      return service.bulkEdit(batchId, key, { ...command, preview: false, previewed: impact })
    },

    async restructure(batchId: string, key: string, command: Command<RestructureDto>) {
      const { impact } = await service.restructure(batchId, key, { ...command, preview: true })
      return service.restructure(batchId, key, { ...command, preview: false, previewed: impact })
    },
  }
}

type Post<R> = (path: string, body: object, key?: ReturnType<typeof randomUUID>) => Promise<R>

/** The same over HTTP. A preview that is refused is the answer, as the page then applies nothing. */
export async function applyPreviewed<R extends { status: number; value: unknown }>(
  post: Post<R>,
  path: string,
  command: object,
  key = randomUUID(),
) {
  const preview = await post(path, { ...command, preview: true }, key)
  if (preview.status !== 200) {
    return preview
  }
  const { impact } = preview.value as OperatorOutcomeDto | BulkEditResultDto
  return post(path, { ...command, preview: false, previewed: impact }, key)
}
