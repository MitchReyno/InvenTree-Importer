import type { PoolClient } from 'pg'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { FieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { workOutFieldQuestions, type MatchedBatch } from '#/processing/open-questions.service.ts'
import type { UnreadableBatches } from '#/processing/unreadable-batches.ts'

/**
 * How many other batches one header read works questions out for only to learn whether they ask.
 * Each costs a whole Processing and Match read; the rest wait for the next read.
 */
export const MAX_FIELD_QUESTION_CHECKS = 5

/** A batch with a doubtful Examine value, and its stream's head in the header's snapshot. */
export interface DoubtfulBatch {
  batch_id: string
  head: string
}

/**
 * The first `wanted` of these batches with an open field question, and those this read had no
 * room to work out or couldn't read. A doubtful value may no longer be asked about, so only its count decides.
 */
export async function fieldQuestionBatches(
  client: PoolClient,
  config: ProcessingConfig,
  doubtful: readonly DoubtfulBatch[],
  wanted: number,
  readBatch: (id: string) => Promise<MatchedBatch>,
  memory: FieldQuestionMemory,
  unreadable: UnreadableBatches,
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
      count = await unreadable.readable(id, 'field questions', async () =>
        workOutFieldQuestions(client, config, await readBatch(id), memory),
      )
      if (count === undefined) {
        // Remembered, so that batches no read can work out don't use up every read's checks.
        memory.record(id, head, undefined)
      }
    }
    if (count === undefined) {
      unchecked.push(id)
    } else if (count > 0) {
      asking.push(id)
    }
  }
  return { asking, unchecked }
}
