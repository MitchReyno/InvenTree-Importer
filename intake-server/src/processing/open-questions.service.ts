import type { PoolClient } from 'pg'
import type { BatchMatchDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import type { FieldQuestionMemory } from './field-question-memory.ts'
import { batchFieldQuestions } from './field-questions.service.ts'
import { batchMatchIn } from './match/read.service.ts'
import { openMatchQuestions } from './match/work.service.ts'
import { processingSnapshot } from './read.service.ts'

/** A batch's capture and Match, read in one snapshot. */
export interface MatchedBatch {
  capture: CaptureSnapshotDto
  match: BatchMatchDto
}

/** How many fields a batch asks about, worked out from a session-free Processing read and kept. */
export async function workOutFieldQuestions(
  client: PoolClient,
  config: ProcessingConfig,
  { capture, match }: MatchedBatch,
  memory: FieldQuestionMemory,
) {
  const processing = await processingSnapshot(client, config, capture, { sessions: false })
  const count = (await batchFieldQuestions(client, config, capture, processing, match)).length
  memory.record(capture.id, capture.cursor.sequence, count)
  return count
}

/** How many fields a batch asks about, as last worked out unless that is due again. */
export async function fieldQuestionCount(
  client: PoolClient,
  config: ProcessingConfig,
  batch: MatchedBatch,
  memory: FieldQuestionMemory,
) {
  const known = memory.recall(batch.capture.id, batch.capture.cursor.sequence)
  return known?.count !== undefined && !known.due
    ? known.count
    : workOutFieldQuestions(client, config, batch, memory)
}

/**
 * How many questions the app itself asks about a batch: which match to use for a lot, and the
 * fields Examine was unsure of. An archived batch takes no answer to either, so it asks none.
 */
export async function appQuestionCount(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  /** Whether a current Examine record leaves a value in doubt; without one, no field asks. */
  doubtful: boolean,
  memory: FieldQuestionMemory,
) {
  if (capture.archived) {
    return 0
  }
  const match = await batchMatchIn(client, capture)
  const fields = doubtful ? await fieldQuestionCount(client, config, { capture, match }, memory) : 0
  return openMatchQuestions(match).length + fields
}
