import type { Pool, PoolClient } from 'pg'
import {
  fieldQuestions,
  lotFields,
  type AgentDecisionSettingsDto,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type FieldQuestionDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { batchMatchIn } from './match/read.service.ts'

/**
 * Every asked field's question in a `/7` batch, worked out from the field model over this read's
 * capture, Processing and Match, under the settings read once for the whole batch. Fill
 * confirmations and media kinds are left out: they change only Research's parameter fields, which
 * never ask.
 */
export function questionsOf(
  capture: CaptureSnapshotDto,
  processing: ProcessingSnapshotDto,
  match: BatchMatchDto,
  settings: AgentDecisionSettingsDto,
): FieldQuestionDto[] {
  return capture.lots
    .filter((lot) => !lot.retired && !lot.excluded)
    .flatMap((lot) => {
      const fields = lotFields({ capture, processing, match }, lot.id)
      return fieldQuestions(lot.id, fields, settings).map(({ question }) => question)
    })
}

/** The Processing read with its field questions, for a batch that follows `/7`'s pipeline. */
export async function withFieldQuestions(
  client: Pool | PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
  processing: ProcessingSnapshotDto,
  match: BatchMatchDto | undefined,
): Promise<ProcessingSnapshotDto> {
  if (processing.pipeline !== 'match' || !match) {
    return processing
  }
  const settings = await readAgentSettings(client, binding)
  return { ...processing, field_questions: questionsOf(capture, processing, match, settings) }
}

/** The batch's Match read, for a Processing read that does not already have one. */
export function matchFor(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  processing: ProcessingSnapshotDto,
) {
  return processing.pipeline === 'match' ? batchMatchIn(client, config, capture) : undefined
}
