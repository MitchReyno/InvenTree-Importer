import type { Pool, PoolClient } from 'pg'
import {
  fieldQuestions,
  lotFields,
  operatorGiven,
  type AgentDecisionSettingsDto,
  type AskedField,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type FieldAnswerDto,
  type FieldBasisDto,
  type FieldQuestionDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { FieldQuestionChangedError } from '#/capture/model.ts'
import { fieldAnswerChange } from './field-answer.ts'
import { processingSnapshot } from './read.service.ts'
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

/**
 * Capture's field-answer check, run under the capture lock: the lot's questions worked out again,
 * and the answered one's change if it is still asked with the basis it was shown with.
 */
export function fieldQuestionHooks(config: ProcessingConfig) {
  return {
    async fieldAnswerChange(
      client: PoolClient,
      capture: CaptureSnapshotDto,
      input: FieldAnswerDto,
    ) {
      const asked = await lotQuestions(client, config, capture, input.lot_id)
      const current = asked.find(({ question }) => question.field === input.field)
      if (!current || current.question.basis !== input.basis) {
        throw new FieldQuestionChangedError(asked.map(({ question }) => question))
      }
      return fieldAnswerChange(capture, input, current)
    },
    /** An identity edit from a question stands only while its MPN or manufacturer is asked so. */
    async checkFieldBasis(client: PoolClient, capture: CaptureSnapshotDto, given: FieldBasisDto) {
      // TODO(#1142): an edit to a shared Part also sets its other lots' identity, unchecked here.
      const asked = await lotQuestions(client, config, capture, given.lot_id)
      const identity = asked.filter(({ question }) => IDENTITY_FIELDS.has(question.field))
      if (!identity.length || identity.some(({ question }) => question.basis !== given.basis)) {
        throw new FieldQuestionChangedError(asked.map(({ question }) => question))
      }
    },
  }
}

const IDENTITY_FIELDS: ReadonlySet<string> = new Set(['mpn', 'manufacturer'])

/** One lot's asked fields, with the values their options stand for, from a fresh read. */
async function lotQuestions(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  lotId: string,
) {
  return (await lotFieldState(client, config, capture, lotId)).asked
}

/**
 * What the operator gave of one active `/7` lot and the fields it asks about, from a fresh read;
 * nothing for another lot or batch.
 */
export async function lotFieldState(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  lotId: string,
): Promise<{ given: ReturnType<typeof operatorGiven>; asked: AskedField[] }> {
  const none = { given: { identity: false, quantity: false }, asked: [] }
  const lot = capture.lots.find((item) => item.id === lotId)
  if (!lot || lot.retired || lot.excluded) {
    return none
  }
  const processing = await processingSnapshot(client, config, capture, { sessions: false })
  const match = await matchFor(client, config, capture, processing)
  if (!match) {
    return none
  }
  const settings = await readAgentSettings(client, config)
  const input = { capture, processing, match }
  return {
    given: operatorGiven(input, lotId),
    asked: fieldQuestions(lotId, lotFields(input, lotId), settings),
  }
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
