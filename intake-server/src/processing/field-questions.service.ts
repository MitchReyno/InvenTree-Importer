import type { Pool, PoolClient } from 'pg'
import {
  fieldQuestions,
  acceptedPartSpec,
  lotFields,
  lotOutcomes,
  partLeadLot,
  operatorGiven,
  valueOutcome,
  type AgentDecisionSettingsDto,
  type AskedField,
  type AskingField,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type FieldAnswerDto,
  type FieldBasisDto,
  type FieldOutcome,
  type FillConfirmation,
  type MediaKinds,
  type FieldQuestionDto,
  type FieldQuestionsDto,
  type LotField,
  type FieldQuestionFigureDto,
  type ProcessingSnapshotDto,
  type AcceptedPartSpec,
  type AgentValueUse,
  partAgentValues,
} from '@invimport/contracts'
import { viewSizes } from '@invimport/contracts/media'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { claimsReader } from '#/execution/claims.service.ts'
import { FieldQuestionChangedError } from '#/capture/model.ts'
import { fieldAnswerChange } from './field-answer.ts'
import { MAX_FIELD_QUESTIONS_BYTES } from './limits.ts'
import { fail } from './model.ts'
import { processingSnapshot } from './read.service.ts'
import { selectBatchProposalFigures, selectDoubtfulIdentityBatch } from './proposals.repository.ts'
import { figureState, type FigureState } from './questions/question-figures.service.ts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { batchSessionBlocks } from './flags/session-blocks.service.ts'
import type { SessionBlocks } from './flags/session-blocks.ts'
import { batchMatchIn } from './match/read.service.ts'
import { batchInputProfile } from './stage-policy.service.ts'

/**
 * Every asked field's question in a batch, worked out from the field model over this read's
 * capture, Processing and Match, under the settings read once for the whole batch. Fill
 * confirmations and media kinds are left out: they change only Research's parameter fields, which
 * never ask.
 */
export function questionsOf(
  capture: CaptureSnapshotDto,
  processing: ProcessingSnapshotDto,
  match: BatchMatchDto,
  settings: AgentDecisionSettingsDto,
  figures: ProposalFigureStates = new Map(),
): FieldQuestionDto[] {
  return capture.lots
    .filter((lot) => !lot.retired && !lot.excluded)
    .flatMap((lot) => {
      const fields = lotFields({ capture, processing, match }, lot.id)
      return fieldQuestions(lot.id, fields, settings, shownFigures(fields, figures)).map(
        ({ question }) => question,
      )
    })
}

/** Each stored field-question figure's state, keyed `<proposal id>:<field>:<index>`. */
export type ProposalFigureStates = ReadonlyMap<string, FigureState>

/** A batch's stored field-question figures and the state of each. */
export async function proposalFigureStates(
  client: Pool | PoolClient,
  batchId: string,
): Promise<ProposalFigureStates> {
  const rows = await selectBatchProposalFigures(client as PoolClient, batchId)
  return new Map(
    rows.rows.map((row) => [
      `${row.proposal_id}:${row.field}:${row.figure_index}`,
      {
        state: figureState(row.removed, row.render_state),
        ...(row.label ? { evidence_label: row.label } : {}),
        document: row.document,
        page_width: row.page_width,
        page_height: row.page_height,
      },
    ]),
  )
}

/**
 * A field's question figures as its record gives them, each with its stored render's state. A
 * figure whose photo was removed, or with no stored row, is left out.
 */
function shownFigures(fields: readonly LotField[], states: ProposalFigureStates) {
  return (name: AskingField): FieldQuestionFigureDto[] | undefined => {
    const field = fields.find((item) => item.field === name && item.question?.figures?.length)
    return field?.question?.figures?.flatMap((figure, index) => {
      const state = states.get(`${field.proposal_id}:${name}:${index + 1}`)
      return state && state.state !== 'removed'
        ? [
            {
              ...figure,
              ...state,
              sizes: viewSizes({ ...state, view: figure.view }),
              proposal_id: field.proposal_id,
              index: index + 1,
            },
          ]
        : []
    })
  }
}

/**
 * Which of these lots an approved round has claimed: an answer can no longer change what it
 * imports, so they ask nothing. One the round is over without adding is no longer claimed.
 */
async function approvedLots(
  client: Pool | PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
  lotIds: ReadonlySet<string>,
) {
  const lots = capture.lots.filter((lot) => lotIds.has(lot.id))
  const claims = await claimsReader(client).lots(
    binding.targetId,
    lots.map((lot) => lot.contribution_key),
  )
  return new Set(lots.filter((lot) => claims.get(lot.contribution_key)?.live).map((lot) => lot.id))
}

/** Every question asked of the batch's unapproved lots; none without its Match read. */
export async function batchFieldQuestions(
  client: Pool | PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
  processing: ProcessingSnapshotDto,
  match: BatchMatchDto | undefined,
  /** Settings the caller already read in this transaction, so both reads use one row. */
  read?: AgentDecisionSettingsDto,
): Promise<FieldQuestionDto[]> {
  if (!match) {
    return []
  }
  const settings = read ?? (await readAgentSettings(client, binding))
  const figures = await proposalFigureStates(client, capture.id)
  const questions = questionsOf(capture, processing, match, settings, figures)
  const asking = new Set(questions.map((question) => question.lot_id))
  const approved = await approvedLots(client, binding, capture, asking)
  return questions.filter((question) => !approved.has(question.lot_id))
}

/** The field-questions read, within its own size limit. */
export async function fieldQuestionsRead(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
): Promise<FieldQuestionsDto> {
  const processing = await processingSnapshot(client, config, capture, { sessions: false })
  const match = await batchMatchIn(client, capture)
  const read = {
    batch_id: capture.id,
    capture_revision: capture.revision,
    questions: await batchFieldQuestions(client, config, capture, processing, match),
  }
  if (Buffer.byteLength(JSON.stringify(read)) > MAX_FIELD_QUESTIONS_BYTES) {
    fail('processing_capacity')
  }
  return read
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

/**
 * One lot's asked fields, with the values their options stand for, from a fresh read; none once it
 * is approved.
 */
async function lotQuestions(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  lotId: string,
) {
  const { asked } = await lotFieldState(client, config, capture, lotId)
  const asking = new Set(asked.map(({ question }) => question.lot_id))
  const approved = await approvedLots(client, config, capture, asking)
  return approved.has(lotId) ? [] : asked
}

/**
 * What the operator gave of one active lot and the fields it asks about, from a fresh read;
 * nothing for another lot or batch.
 */
export async function lotFieldState(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  lotId: string,
): Promise<{
  given: ReturnType<typeof operatorGiven>
  fields: LotField[]
  asked: AskedField[]
  settings?: AgentDecisionSettingsDto
}> {
  const none = { given: { identity: false, quantity: false }, fields: [], asked: [] }
  const lot = capture.lots.find((item) => item.id === lotId)
  if (!lot || lot.retired || lot.excluded) {
    return none
  }
  const read = await batchFields(client, config, capture)
  if (!read) {
    return none
  }
  const { input, settings } = read
  const fields = lotFields(input, lotId)
  return {
    given: operatorGiven(input, lotId),
    fields,
    asked: fieldQuestions(lotId, fields, settings),
    settings,
  }
}

/** What a batch's field models are worked out from, with the settings. */
async function batchFields(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
) {
  const processing = await processingSnapshot(client, config, capture, { sessions: false })
  const match = await batchMatchIn(client, capture)
  return {
    input: { capture, processing, match },
    settings: await readAgentSettings(client, config),
  }
}

/** Whether a lot's MPN or manufacturer holds its Research and Images. */
export type StageHolds = (lotId: string) => Promise<boolean>

/**
 * The holds for one read, which asks about many lots and more than once each: a batch is read the
 * first time one of its lots needs it, and each lot's answer is kept. Only for a transaction that
 * writes nothing, since a later answer comes from the first read.
 */
export function readStageHolds(client: PoolClient): StageHolds {
  const batches = new Map<string, ReturnType<typeof batchFields>>()
  const lots = new Map<string, Promise<boolean>>()

  const once = (config: ProcessingConfig, batchId: string) => {
    const read =
      batches.get(batchId) ??
      captureInTransaction(client, config, batchId).then(({ snapshot }) =>
        batchFields(client, config, snapshot),
      )
    batches.set(batchId, read)
    return read
  }

  return (lotId) => {
    const holds = lots.get(lotId) ?? identityHoldsStages(client, lotId, once)
    lots.set(lotId, holds)
    return holds
  }
}

/**
 * Whether the lot's MPN or manufacturer holds its Research and Images (design D8): its outcome
 * is held. Only an undetermined value, or a Low one while Low values hold, can be, so the field
 * model is read only for a lot an Examine identity gave one.
 */
export async function identityHoldsStages(
  client: PoolClient,
  lotId: string,
  readBatch = async (config: ProcessingConfig, batchId: string) => {
    const { snapshot } = await captureInTransaction(client, config, batchId)
    return batchFields(client, config, snapshot)
  },
): Promise<boolean> {
  const doubtful = (await selectDoubtfulIdentityBatch(client, lotId)).rows[0]
  if (!doubtful || !(doubtful.undetermined || doubtful.low)) {
    return false
  }
  const binding = {
    actorId: doubtful.actor_id,
    targetId: doubtful.target_id,
    targetContextId: doubtful.target_context_id,
  }
  if (
    !doubtful.undetermined &&
    (await readAgentSettings(client, binding)).low_confidence !== 'holding'
  ) {
    return false
  }
  const config = await batchReadConfig(client, binding, doubtful.batch_id)
  const read = config && (await readBatch(config, doubtful.batch_id))
  const lot = read?.input.capture.lots.find((item) => item.id === lotId)
  if (!read || !lot || lot.retired || lot.excluded) {
    return false
  }
  return lotFields(read.input, lotId).some(
    (field) => valueOutcome(field, read.settings).holds?.stages === true,
  )
}

/**
 * A batch's Processing read config: its binding and its sessions' profile; none for a batch no
 * session has worked on, which has no agent values. The read uses the runner channel's secret only
 * to report the runner's status, which these reads don't look at.
 */
export async function batchReadConfig(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
): Promise<ProcessingConfig | undefined> {
  const profileId = await batchInputProfile(client, batchId)
  return profileId ? { ...binding, profileId, channelSecret: '' } : undefined
}

/** What a Part's review and plan take from its first active lot's agent values (design D9). */
export interface PartAgentUse {
  values: AgentValueUse[]
  /** For a created Part, its spec with the accepted values it lacks; absent when it lacks none. */
  filled?: AcceptedPartSpec
}

/** What a batch's agent values are worked out from, read once for all its lots. */
export interface BatchAgentState {
  /** What sessions raised on any lot of the batch that blocks its approval, by lot. */
  blocks: Map<string, SessionBlocks>
  /** Absent for a batch no session has worked on, which has no agent values. */
  values?: { input: Parameters<typeof lotOutcomes>[0]; settings: AgentDecisionSettingsDto }
}

/**
 * Reads what `lotAgentOutcomes` needs, as Records reads it: the batch's current outputs, Match,
 * the confirmed fills and the settings. `lock` takes the settings row first, so a save waits for
 * the transaction that plans with it.
 */
export async function batchAgentState(
  client: PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
  options: {
    lock: boolean
    fillConfirmations: readonly FillConfirmation[]
    mediaKinds?: MediaKinds
  },
): Promise<BatchAgentState> {
  const blocks = await batchSessionBlocks(client, binding, capture)
  const config = await batchReadConfig(client, binding, capture.id)
  if (!config) {
    return { blocks }
  }
  const processing = await processingSnapshot(client, config, capture, { sessions: false })
  const match = await batchMatchIn(client, capture)
  const settings = await readAgentSettings(client, binding, options.lock)
  const input = {
    capture,
    processing,
    match,
    fillConfirmations: options.fillConfirmations,
    ...(options.mediaKinds ? { mediaKinds: options.mediaKinds } : {}),
  }
  return { blocks, values: { input, settings } }
}

/** Each lot's agent values with their outcomes, and what each lot's Part takes from them. */
export function lotAgentOutcomes(
  { values }: BatchAgentState,
  capture: CaptureSnapshotDto,
  lotIds: readonly string[],
): {
  outcomes: Map<string, FieldOutcome[]>
  /** What each selected lot's Part takes from its agent values, by Part. */
  parts: Map<string, PartAgentUse>
} {
  const outcomes = new Map<string, FieldOutcome[]>()
  const parts = new Map<string, PartAgentUse>()
  if (!values) {
    return { outcomes, parts }
  }
  const { input, settings } = values
  for (const lotId of lotIds) {
    outcomes.set(lotId, lotOutcomes(input, lotId, settings))
  }
  // A Part takes its values from its first active lot, as its record does, selected or not.
  const partIds = new Set(
    lotIds.flatMap((lotId) => {
      const partId = capture.lots.find((lot) => lot.id === lotId)?.part_subject_id
      return partId ? [partId] : []
    }),
  )
  for (const partId of [...partIds].sort()) {
    const lead = partLeadLot(capture, partId)
    if (!lead) {
      continue
    }
    const leadOutcomes = outcomes.get(lead) ?? lotOutcomes(input, lead, settings)
    const filled = acceptedPartSpec(input, lead, leadOutcomes)
    const used = partAgentValues(leadOutcomes)
    if (filled || used.length) {
      parts.set(partId, { values: used, ...(filled ? { filled } : {}) })
    }
  }
  return { outcomes, parts }
}
