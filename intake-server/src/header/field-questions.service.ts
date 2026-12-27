import type { PoolClient } from 'pg'
import type { BatchMatchDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { FieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { batchFieldQuestions } from '#/processing/field-questions.service.ts'
import { processingSnapshot } from '#/processing/read.service.ts'

/**
 * How many other batches one header read works questions out for only to learn whether they ask.
 * Each costs a whole Processing and Match read; the rest wait for the next read.
 */
export const MAX_FIELD_QUESTION_CHECKS = 5

/** A batch's capture and Match in the header's snapshot. */
export interface HeaderBatch {
  capture: CaptureSnapshotDto
  match: BatchMatchDto
}

/** A batch with a doubtful Examine value, and its stream's head in the header's snapshot. */
export interface DoubtfulBatch {
  batch_id: string
  head: string
}

/** A `/7` batch's asked fields, worked out from a session-free Processing read. */
async function workedOut(
  client: PoolClient,
  config: ProcessingConfig,
  { capture, match }: HeaderBatch,
  memory: FieldQuestionMemory,
) {
  const processing = await processingSnapshot(client, config, capture, { sessions: false })
  const count = (await batchFieldQuestions(client, config, capture, processing, match)).length
  memory.record(capture.id, capture.cursor.sequence, count)
  return count
}

/** How many fields a counted batch asks about. */
export async function fieldQuestionCount(
  client: PoolClient,
  config: ProcessingConfig,
  batch: HeaderBatch,
  memory: FieldQuestionMemory,
) {
  if (batch.match.pipeline !== 'match') {
    return 0
  }
  const known = memory.recall(batch.capture.id, batch.capture.cursor.sequence)
  return known && !known.due ? known.count : workedOut(client, config, batch, memory)
}

/**
 * The first `wanted` of these batches with an open field question, and those this read had no
 * room to work out. A doubtful value may no longer be asked about, so only its count decides.
 */
export async function fieldQuestionBatches(
  client: PoolClient,
  config: ProcessingConfig,
  doubtful: readonly DoubtfulBatch[],
  wanted: number,
  readBatch: (id: string) => Promise<HeaderBatch>,
  memory: FieldQuestionMemory,
) {
  const asking: string[] = []
  const unchecked: string[] = []
  let checks = 0
  for (const { batch_id: id, head } of doubtful) {
    if (asking.length >= wanted) {
      break
    }
    const known = memory.recall(id, head)
    let count = known?.count
    if ((!known || known.due) && checks < MAX_FIELD_QUESTION_CHECKS) {
      checks += 1
      // TODO(#1461): a batch whose records can't be read fails the header for every batch.
      count = await workedOut(client, config, await readBatch(id), memory)
    }
    if (count === undefined) {
      unchecked.push(id)
    } else if (count > 0) {
      asking.push(id)
    }
  }
  return { asking, unchecked }
}
