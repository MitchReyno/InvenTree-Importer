import type { Pool, PoolClient } from 'pg'
import {
  possibleDuplicates,
  validate,
  type CaptureListDto,
  type CaptureListQueryDto,
  type InboxListDto,
  type InboxWorkflowDto,
} from '@invimport/contracts'
import { captureInTransaction, listCaptureBatches } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { operatorReview } from '#/operator-review/projection.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { FieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { appQuestionCount } from '#/processing/open-questions.service.ts'
import { inboxProcessing } from '#/processing/read.service.ts'
import { doubtfulBatches } from '#/processing/reads.service.ts'
import { unreadableBatches, type UnreadableBatches } from '#/processing/unreadable-batches.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { inboxEvidenceCounts, inboxThumbnail } from '#/media/read.service.ts'
import { latestInboxRound } from '#/review/manual.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'

const INBOX_PAGE_SIZE = 10

/** Ten-row inbox batch identities and titles without expensive workflow enrichment. */
export async function inboxIdentityProjection(
  pool: Pool,
  config: ManualConfig,
  query: CaptureListQueryDto,
): Promise<CaptureListDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const listed = await listCaptureBatches(client, config, query, INBOX_PAGE_SIZE)
    validate('CaptureList', listed)
    return listed
  })
}

/**
 * One bounded observation, with all module projections sharing a read-only snapshot. A batch whose
 * own records can't be read is listed with no workflow, so it neither hides the others nor vanishes.
 */
export async function inboxProjection(
  pool: Pool,
  config: ManualConfig,
  query: CaptureListQueryDto,
  processingConfig: ProcessingConfig,
  /** Each batch's field questions as last worked out, shared with the header. */
  memory: FieldQuestionMemory,
  unreadable: UnreadableBatches = unreadableBatches(),
): Promise<InboxListDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await prepareMediaTransaction(client)
    const listed = await listCaptureBatches(client, config, query, INBOX_PAGE_SIZE)
    let doubtful: Set<string> | undefined

    const inDoubt = async (batchId: string) => {
      doubtful ??= new Set(
        (await doubtfulBatches(client, processingConfig, undefined)).map((row) => row.batch_id),
      )
      return doubtful.has(batchId)
    }

    const batches: InboxListDto['batches'] = []
    for (const batch of listed.batches) {
      const workflow = await unreadable.readable(batch.id, 'inbox', () =>
        inboxWorkflow(client, config, processingConfig, batch.id, memory, inDoubt),
      )
      batches.push({ ...batch, workflow: workflow ?? null })
    }
    const result = { batches, truncated: listed.truncated }
    validate('InboxList', result)
    return result
  })
}

/** What the Batches page says of a batch's work. */
async function inboxWorkflow(
  client: PoolClient,
  config: ManualConfig,
  processingConfig: ProcessingConfig,
  batchId: string,
  memory: FieldQuestionMemory,
  inDoubt: (batchId: string) => Promise<boolean>,
): Promise<InboxWorkflowDto> {
  const capture = await captureInTransaction(client, config, batchId)
  const review = await operatorReview(client, config, batchId)
  const pending = review.lots.filter((lot) => !lot.approved)
  const blocked = pending.filter((lot) =>
    lot.issues.some((issue) => issue.severity === 'blocking' || !issue.disposition),
  )
  const ready = pending.filter((lot) => lot.review_state === 'reviewed' && !blocked.includes(lot))
  const processing = await inboxProcessing(client, processingConfig, capture.snapshot)
  const appQuestions = await appQuestionCount(
    client,
    processingConfig,
    capture.snapshot,
    // Only a batch with an Examine job can have a value in doubt.
    processing.steps?.examine.jobs ? await inDoubt(batchId) : false,
    memory,
  )
  return {
    lots: review.lots.length,
    ready: ready.length,
    needs_review: pending.filter((lot) => lot.review_state !== 'reviewed').length,
    blocked: blocked.length,
    approved: review.lots.filter((lot) => lot.approved).length,
    ...processing,
    open_questions: processing.open_questions + appQuestions,
    latest_round: await latestInboxRound(client, config, batchId),
    thumbnail: config.mediaEnabled ? await inboxThumbnail(client, batchId) : null,
    ...(config.mediaEnabled ? { evidence: await inboxEvidenceCounts(client, batchId) } : {}),
    possible_duplicates: possibleDuplicates(capture.snapshot.evidence_observations),
  }
}
