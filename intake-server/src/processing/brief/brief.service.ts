import { evidenceLabelRows } from '#/media/reads.service.ts'
import type { PoolClient } from 'pg'
import type { MatchLotDto } from '@invimport/contracts'
import { amendedFields, pinsOf } from '#/processing/match/identity.service.ts'
import { readMatchLots } from '#/processing/match/read.service.ts'
import {
  droppedAmendments,
  type DroppedAmendment,
} from '#/processing/match/stale-amendments.service.ts'
import { notCurrent } from '#/processing/identity-basis.service.ts'
import { currentLotFacts } from '#/processing/stable-identity.service.ts'
import {
  BRIEF_SHARED_SECTIONS,
  BRIEF_STAGE_SECTIONS,
  questionView,
  validate,
  type BriefAnswerEntryDto,
  type BriefEntryDto,
  type BriefQuestionEntryDto,
  type BriefSectionNameDto,
  type BriefStageDto,
  type CaptureEvidenceObservationDto,
  type CaptureSnapshotDto,
  type EvidenceReadingsDto,
  type ProcessingFieldDto,
  type QuestionView,
  type SessionBriefDto,
  type ExamineFactsV1Dto,
} from '@invimport/contracts'
import type { MediaInputContextDto } from '@invimport/contracts/media'
import { sha256 } from '#/db/authority.ts'
import { captureContextNotes } from '#/capture/context-input.ts'
import { currentInstructions } from '#/agents/instructions.service.ts'
import { activeMediaGroups } from '#/media/context.service.ts'
import {
  answerValueText,
  answeredValues,
  decodeStoredAnswer,
} from '#/processing/questions/answer-summary.ts'
import { isSessionMessage, retainedSessionQuestion } from '#/processing/retained.service.ts'
import { fail, failDamaged, sealed, unseal } from '#/processing/model.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { effectiveJobStates, staleOpenQuestion } from '#/processing/jobs/job-state.service.ts'
import { catalogueVocabulary } from '#/processing/vocabulary.ts'
import { factsProposal, identityProposal, type IdentityProposal } from './brief-proposals.ts'
import { briefValues, type BriefValuesEntry } from './brief-values.service.ts'
import {
  readingCorrections,
  reexamineReasons as captureReexamineReasons,
  unkeptCorrections,
} from '#/capture/reads.service.ts'
import { selectBatchQuestions } from '#/processing/attempts/attempts.repository.ts'
import { selectAnswersOfQuestions } from '#/processing/questions/answers.repository.ts'
import { selectProposalsWithStale } from '#/processing/proposals.repository.ts'

/** A lot edit's id carries this many hex digits of its facts' digest: enough to tell states apart. */
const LOT_EDIT_ID_HEX = 16

/** The fields each stage works on; a question is in its brief when it names one of them. */
const STAGE_FIELDS: Record<BriefStageDto, readonly ProcessingFieldDto[]> = {
  examine: ['markings', 'identity', 'quantity'],
  research: ['markings', 'identity', 'research'],
  images: ['identity', 'images'],
}

/** An evidence version a session may fetch, as its media manifest lists it. */
export interface BriefVersion {
  evidenceId: string
  versionId: string
  digest: string
  mediaType: string
}

/** Who the brief is for and what it may draw on; everything else comes from retained state. */
export interface BriefScope {
  stage: BriefStageDto
  /** The lot of a Research or Images session; null for the batch's Examine lead. */
  lotId: string | null
  versions: readonly BriefVersion[]
  /** The group and evidence notes of the session's media manifest. */
  mediaContext: MediaInputContextDto
  /** The identity proposals the session was sealed with. */
  pinnedProposalIds: readonly string[]
  web: { public_pages: boolean; prefer_datasheets: boolean }
  /** The operator's instructions for this step, as the session's input sealed them. */
  stepGuidance?: string
  /**
   * A job whose attempts the caller supersedes in the same transaction after sealing, as a
   * replacement does: its open questions are sealed as the supersession leaves them.
   */
  supersedingJobId?: string
}

export interface StoredQuestion {
  id: string
  jobId: string
  subjectId: string | null
  fields: ProcessingFieldDto[]
  state: 'open' | 'answered' | 'superseded'
  view: QuestionView
}

export interface StoredAnswer {
  questionId: string
  answerId: string
  actorId: string
  answeredAt: string
  steps: { step_id: string; prompt: string; value: string }[]
}

interface StoredCorrection {
  observationId: string
  revision: string
  before: EvidenceReadingsDto
  after: EvidenceReadingsDto
  actorId: string
  correctedAt: string
  /** Examine revising its own observation, rather than the operator correcting it. */
  byAgent: boolean
}

interface StoredProposal<P> {
  proposalId: string
  proposal: P
  stale: boolean
}

interface ReexamineReason {
  lotId: string
  reason: 'observation_edited' | 'same_item_changed'
  observationId: string
  revision: string
}

/** Retained facts a brief draws on besides the capture snapshot, read in the caller's transaction. */
export interface BriefFacts {
  instructions: { id: string; groupId: string | null; text: string }[]
  questions: StoredQuestion[]
  answers: Map<string, StoredAnswer>
  corrections: StoredCorrection[]
  /** Agent observations edited before earlier readings were kept. */
  unkeptCorrections: Set<string>
  /** Why each lot is flagged, since the lead last looked at it. */
  reexamineReasons: ReexamineReason[]
  labels: Map<string, string>
  identities: StoredProposal<IdentityProposal>[]
  /** Research's lot's current facts record, read now rather than pinned. */
  facts?: StoredProposal<ExamineFactsV1Dto>
  /** Research's lot's facts in force, the operator's included. */
  values?: BriefValuesEntry
  /** The Match state of the brief's lot, or of every lot for Examine. */
  matches: MatchLotDto[]
  /** For Examine and Research, the stale amendments that left those lots' identities. */
  dropped: DroppedAmendment[]
  /** The target context whose catalogue observations a proposal can cite. */
  targetContextId: string
}

/**
 * The batch's questions, each in its stored version's shape, oldest first, with the state the
 * Processing read shows: an open question its job has moved past reads as superseded.
 */
export async function readQuestions(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  supersedingJobId: string | undefined,
) {
  const jobStates = await effectiveJobStates(client, config, snapshot)
  const rows = await selectBatchQuestions(client, snapshot.id)
  const subjects = new Set([...snapshot.lots, ...snapshot.parts].map((subject) => subject.id))
  return rows.rows.map((row): StoredQuestion => {
    const seal = {
      attemptId: row.attempt_id,
      jobId: row.job_id,
      commandId: row.command_id,
      manifestDigest: row.manifest_digest,
      envelopeBytes: row.envelope_bytes,
      envelopeDigest: row.envelope_digest,
      disposition: row.disposition,
      specBytes: row.spec_bytes,
      specDigest: row.spec_digest,
    }
    const job = jobStates.get(row.job_id)
    const superseding = row.state === 'open' && row.job_id === supersedingJobId
    const stale =
      superseding ||
      (job !== undefined && staleOpenQuestion({ state: row.state, attemptId: row.attempt_id }, job))
    const state = row.replaced || stale ? 'superseded' : row.state
    if (!isSessionMessage(seal)) {
      return failDamaged('retained_question_binding_invalid')
    }
    const ask = retainedSessionQuestion(seal, row.job_subject_id, subjects)
    return {
      id: row.id,
      jobId: row.job_id,
      subjectId: ask.subject_id ?? row.job_subject_id,
      fields: [...ask.fields],
      state,
      view: questionView(ask),
    }
  })
}

/** Each answered question's answer, by question, with every step's prompt and value text. */
export async function readAnswers(client: PoolClient, questions: readonly StoredQuestion[]) {
  const answered = questions.filter((question) => question.state !== 'open')
  const answers = new Map<string, StoredAnswer>()
  if (!answered.length) {
    return answers
  }
  const rows = await selectAnswersOfQuestions(
    client,
    answered.map((question) => question.id),
  )
  const views = new Map(answered.map((question) => [question.id, question.view]))
  for (const row of rows.rows) {
    const values = answeredValues(views.get(row.question_id)!, decodeStoredAnswer(row.value_bytes))
    answers.set(row.question_id, {
      questionId: row.question_id,
      answerId: row.id,
      actorId: row.actor_id,
      answeredAt: row.created_at.toISOString(),
      steps: values.map((value) => ({
        step_id: value.stepId,
        prompt: value.prompt,
        value: answerValueText(value.value),
      })),
    })
  }
  return answers
}

/** Every kept correction of the batch, with its author and time from its capture revision. */
async function readCorrections(client: PoolClient, batchId: string) {
  const rows = await readingCorrections(client, batchId)
  return rows.rows.map((row) => {
    validate('EvidenceReadings', row.before_readings)
    validate('EvidenceReadings', row.after_readings)
    return {
      observationId: row.observation_id,
      revision: row.revision,
      before: row.before_readings,
      after: row.after_readings,
      actorId: row.actor_id,
      correctedAt: row.created_at.toISOString(),
      byAgent: row.by_agent,
    }
  })
}

/** Agent observations the operator edited before corrections kept the earlier reading. */
async function readUnkeptCorrections(client: PoolClient, batchId: string) {
  const rows = await unkeptCorrections(client, batchId)
  return new Set(rows.rows.map((row) => row.observation_id))
}

/** Each lot's flagging edits since the lead last looked at it, oldest first. */
async function readReexamineReasons(client: PoolClient, batchId: string) {
  const rows = await captureReexamineReasons<ReexamineReason['reason']>(client, batchId)
  return rows.rows.map((row) => ({
    lotId: row.lot_id,
    reason: row.event,
    observationId: row.observation_id,
    revision: row.revision,
  }))
}

/** The labels of the evidence the session may fetch. */
async function readLabels(client: PoolClient, batchId: string, evidenceIds: readonly string[]) {
  if (!evidenceIds.length) {
    return new Map<string, string>()
  }
  const rows = await evidenceLabelRows(client, batchId, [...new Set(evidenceIds)])
  return new Map(rows.rows.map((row) => [row.id, row.label]))
}

/** Proposals of the given kinds, as published, with whether each went stale. */
async function readBriefProposals<P>(
  client: PoolClient,
  proposalIds: readonly string[],
  decode: (value: unknown) => P,
): Promise<StoredProposal<P>[]> {
  if (!proposalIds.length) {
    return []
  }
  const rows = await selectProposalsWithStale(client, proposalIds)
  // Stale too when it rests on an identity whose lot no longer matches Capture.
  const failing = await notCurrent(client, proposalIds)
  return rows.rows.map((row) => ({
    proposalId: row.id,
    proposal: decode(unseal(row.value_bytes, row.value_digest)),
    stale: row.stale || failing.has(row.id),
  }))
}

/** Reads the retained facts a brief needs, in the caller's transaction. */
export async function readBriefFacts(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  scope: BriefScope,
): Promise<BriefFacts> {
  // A retired group's instruction no longer applies; the batch's own always does.
  const groups = new Set((await activeMediaGroups(client, snapshot.id)).map((group) => group.id))
  const instructions = (await currentInstructions(client, snapshot.id)).filter(
    (instruction) => instruction.groupId === null || groups.has(instruction.groupId),
  )
  const questions = await readQuestions(client, config, snapshot, scope.supersedingJobId)
  const answers = await readAnswers(client, questions)
  const corrections = await readCorrections(client, snapshot.id)
  const unkeptCorrections = await readUnkeptCorrections(client, snapshot.id)
  const reexamineReasons = await readReexamineReasons(client, snapshot.id)
  const labels = await readLabels(
    client,
    snapshot.id,
    scope.versions.map((version) => version.evidenceId),
  )
  const matches = await readMatchLots(client, snapshot.id, scope.lotId, snapshot)
  // The identity as it is now, which may have changed since the session was sealed.
  const lotIdentity = matches.find((match) => match.lot_id === scope.lotId)?.identity
  const identityIds = lotIdentity ? pinsOf(lotIdentity).sort() : scope.pinnedProposalIds
  const identities =
    scope.stage === 'research'
      ? await readBriefProposals(client, identityIds, identityProposal)
      : []
  const factsId =
    scope.stage === 'research' && scope.lotId
      ? await currentLotFacts(client, snapshot.id, scope.lotId)
      : undefined
  const [facts] = factsId ? await readBriefProposals(client, [factsId], factsProposal) : []
  const values =
    scope.stage === 'research' && scope.lotId
      ? await briefValues(client, config, snapshot, scope.lotId)
      : undefined
  // Images proposes no identity.
  const dropped =
    scope.stage === 'images'
      ? []
      : await droppedAmendments(
          client,
          snapshot.id,
          matches.map((match) => match.lot_id),
        )
  return {
    matches,
    dropped,
    instructions,
    questions,
    answers,
    corrections,
    unkeptCorrections,
    reexamineReasons,
    labels,
    targetContextId: config.targetContextId,
    identities,
    ...(facts ? { facts } : {}),
    ...(values ? { values } : {}),
  }
}

/** The subjects a brief's human facts and questions are about, besides the whole batch. */
function scopedSubjects(snapshot: CaptureSnapshotDto, lotId: string | null) {
  if (lotId === null) {
    return null
  }
  const lot = snapshot.lots.find((item) => item.id === lotId) ?? fail('subject_not_found', 404)
  return new Set([lotId, ...(lot.part_subject_id ? [lot.part_subject_id] : [])])
}

function inScope(subjects: ReadonlySet<string> | null, subjectId: string | null) {
  return subjects === null || subjectId === null || subjects.has(subjectId)
}

/** The operator's guidance for this step, first among their facts, when the input sealed any. */
function stepGuidanceEntries(scope: BriefScope): BriefEntryDto[] {
  if (!scope.stepGuidance) {
    return []
  }
  return [{ kind: 'step_guidance', source: 'human', stage: scope.stage, text: scope.stepGuidance }]
}

/** Notes the operator wrote: on the batch, the lot or its Part, and on its evidence and groups. */
function noteEntries(
  snapshot: CaptureSnapshotDto,
  scope: BriefScope,
  subjects: ReadonlySet<string> | null,
): BriefEntryDto[] {
  const unscoped = { evidence_id: null, group_id: null }
  const captureNotes = snapshot.notes
    .filter((note) => inScope(subjects, note.subject_id))
    .map((note) => ({ ...note, ...unscoped }))
  const contextNotes = (scope.lotId ? captureContextNotes(snapshot, scope.lotId) : []).map(
    (note) => ({ ...note, ...unscoped }),
  )
  // Group and evidence notes keep what they are about.
  const groupNotes = scope.mediaContext.groups.flatMap((group) =>
    group.note ? [{ ...group.note, subject_id: null, evidence_id: null, group_id: group.id }] : [],
  )
  const evidenceNotes = scope.mediaContext.evidenceNotes.map((item) => ({
    ...item.note,
    subject_id: null,
    evidence_id: item.evidenceId,
    group_id: null,
  }))
  const mediaNotes = [...groupNotes, ...evidenceNotes].filter((note) => note.text.trim().length > 0)
  const settingNotes: BriefEntryDto[] = snapshot.setting_notes.flatMap((note) =>
    note.text === null
      ? []
      : [
          {
            kind: 'setting_note',
            source: 'human',
            scope: note.scope,
            version: note.version,
            text: note.text,
            text_sha256: sha256(Buffer.from(note.text, 'utf8')).toString('hex'),
            actor_id: note.actor_id,
            created_at: note.created_at,
          },
        ],
  )
  const ordinary: BriefEntryDto[] = [...captureNotes, ...contextNotes, ...mediaNotes].map(
    (note) => ({
      kind: 'note',
      source: 'human',
      note_id: note.id,
      subject_id: note.subject_id,
      evidence_id: note.evidence_id,
      group_id: note.group_id,
      text: note.text,
      text_sha256: sha256(Buffer.from(note.text, 'utf8')).toString('hex'),
      actor_id: note.actor_id,
      created_at: note.created_at,
    }),
  )
  return [...settingNotes, ...ordinary]
}

/**
 * Corrections of the observations in scope. A kept correction shows the reading before and after;
 * an agent observation the operator edited before readings were kept shows its current reading,
 * marked as corrected with the earlier reading not known. A later edit that kept no reading (a
 * move, a same-item mark, a region or count) is not a reading correction.
 */
function correctionEntries(
  observations: readonly CaptureEvidenceObservationDto[],
  corrections: readonly StoredCorrection[],
  unkept: ReadonlySet<string>,
): BriefEntryDto[] {
  const byId = new Map(observations.map((observation) => [observation.id, observation]))
  const kept = corrections.filter((correction) => byId.has(correction.observationId))
  const withKept = new Set(kept.map((correction) => correction.observationId))
  const entries: BriefEntryDto[] = kept.map((correction) => ({
    kind: 'correction',
    source: correction.byAgent ? 'agent' : 'human',
    observation_id: correction.observationId,
    lot_id: byId.get(correction.observationId)!.lot_id,
    before: correction.before,
    after: correction.after,
    earlier_known: true,
    actor_id: correction.actorId,
    corrected_at: correction.correctedAt,
    revision: correction.revision,
  }))
  for (const observation of observations) {
    const earlierUnknown =
      unkept.has(observation.id) && observation.status === 'active' && !withKept.has(observation.id)
    if (earlierUnknown) {
      entries.push({
        kind: 'correction',
        source: 'human',
        observation_id: observation.id,
        lot_id: observation.lot_id,
        before: null,
        after: observation.readings,
        earlier_known: false,
        actor_id: null,
        corrected_at: null,
        revision: null,
      })
    }
  }
  return entries
}

/**
 * Lots the operator made, edited or left out of the batch, as they stand now. Each state has its
 * own id, derived from what it says, so an exclusion (which advances no lot revision) gets one.
 */
function lotEditEntries(
  snapshot: CaptureSnapshotDto,
  subjects: ReadonlySet<string> | null,
): BriefEntryDto[] {
  return snapshot.lots
    .filter((lot) => {
      const human = lot.origin !== 'agent' || lot.operator_edited || lot.excluded !== undefined
      return human && inScope(subjects, lot.id)
    })
    .map((lot) => {
      const facts = {
        lot_id: lot.id,
        lot_revision: lot.revision,
        label: lot.label,
        quantity: lot.quantity,
        part_subject_id: lot.part_subject_id,
        excluded: lot.excluded ?? null,
      }
      const digest = sealed(facts).digest.toString('hex').slice(0, LOT_EDIT_ID_HEX)
      return { kind: 'lot_edit', source: 'human', edit_id: `lot:${lot.id}:${digest}`, ...facts }
    })
}

/** A question's answer as a brief, or an ask it covers, shows it. */
export function answerEntry(question: StoredQuestion, answer: StoredAnswer): BriefAnswerEntryDto {
  return {
    kind: 'answer',
    source: 'human',
    question_id: question.id,
    answer_id: answer.answerId,
    subject_id: question.subjectId,
    actor_id: answer.actorId,
    answered_at: answer.answeredAt,
    steps: answer.steps,
  }
}

function answerEntries(
  questions: readonly StoredQuestion[],
  answers: ReadonlyMap<string, StoredAnswer>,
): BriefEntryDto[] {
  return questions.flatMap((question): BriefEntryDto[] => {
    const answer = answers.get(question.id)
    return answer ? [answerEntry(question, answer)] : []
  })
}

/** A question already asked, with its state and assumptions, as a brief or an ask shows it. */
export function questionEntry(
  question: StoredQuestion,
  answers: ReadonlyMap<string, StoredAnswer>,
): BriefQuestionEntryDto {
  return {
    kind: 'question',
    question_id: question.id,
    job_id: question.jobId,
    subject_id: question.subjectId,
    fields: question.fields,
    state: question.state,
    title: question.view.title,
    steps: question.view.steps.map((step) => ({
      id: step.id,
      prompt: step.prompt,
      assumption: step.assumption,
    })),
    answer_id: answers.get(question.id)?.answerId ?? null,
  }
}

/** Questions on the subject, its Part or the batch whose fields overlap the stage's. */
function askedEntries(
  questions: readonly StoredQuestion[],
  answers: ReadonlyMap<string, StoredAnswer>,
  stage: BriefStageDto,
): BriefEntryDto[] {
  return questions
    .filter(
      (question) =>
        question.fields.length === 0 ||
        question.fields.some((field) => STAGE_FIELDS[stage].includes(field)),
    )
    .map((question) => questionEntry(question, answers))
}

/** The versions the session may fetch, with every region an earlier stage read in each. */
function evidenceEntries(
  scope: BriefScope,
  observations: readonly CaptureEvidenceObservationDto[],
  labels: ReadonlyMap<string, string>,
): BriefEntryDto[] {
  return scope.versions.map((version) => ({
    kind: 'evidence',
    evidence_id: version.evidenceId,
    version_id: version.versionId,
    sha256: version.digest,
    media_type: version.mediaType,
    label: labels.get(version.evidenceId) ?? null,
    regions: observations
      .filter(
        (observation) =>
          observation.status === 'active' && observation.evidence_version_id === version.versionId,
      )
      .map((observation) => ({
        observation_id: observation.id,
        page: observation.page,
        region: observation.region,
        lot_id: observation.lot_id,
      })),
  }))
}

/** A flagged lot lists at most this many reasons, the most recent, and counts the rest. */
const REEXAMINE_REASONS_SHOWN = 100

function reexamineReasons(reasons: readonly ReexamineReason[]) {
  const shown = reasons.slice(-REEXAMINE_REASONS_SHOWN)
  return {
    reexamine_reasons: shown.map((reason) => ({
      reason: reason.reason,
      observation_id: reason.observationId,
      revision: reason.revision,
    })),
    reexamine_reasons_omitted: reasons.length - shown.length,
  }
}

function lotEntries(
  snapshot: CaptureSnapshotDto,
  reasons: readonly ReexamineReason[],
): BriefEntryDto[] {
  const observations = snapshot.evidence_observations
  return snapshot.lots.map((lot) => ({
    kind: 'lot',
    lot_id: lot.id,
    label: lot.label,
    origin: lot.origin,
    operator_edited: lot.operator_edited,
    retired: lot.retired,
    excluded: lot.excluded ?? null,
    reexamine: lot.reexamine,
    ...reexamineReasons(lot.reexamine ? reasons.filter((r) => r.lotId === lot.id) : []),
    part_subject_id: lot.part_subject_id,
    estimated_quantity: lot.estimated_quantity ?? null,
    quantity_basis: lot.quantity_basis ?? null,
    observation_set_version: lot.observation_set_version,
    observation_ids: lot.evidence_observation_ids,
    suggested_observation_ids: observations
      .filter((observation) => observation.suggested_lot_ids.includes(lot.id))
      .map((observation) => observation.id),
  }))
}

/** Another lot's items on the lot's evidence pages, for Images to keep out of frame. */
function keepOutEntries(
  lotId: string,
  lotObservations: readonly CaptureEvidenceObservationDto[],
  observations: readonly CaptureEvidenceObservationDto[],
): BriefEntryDto[] {
  const pages = new Set(
    lotObservations.map((observation) => `${observation.evidence_version_id}:${observation.page}`),
  )
  return observations
    .filter(
      (observation) =>
        observation.status === 'active' &&
        observation.lot_id !== lotId &&
        pages.has(`${observation.evidence_version_id}:${observation.page}`),
    )
    .map((observation) => ({
      kind: 'keep_out',
      observation_id: observation.id,
      lot_id: observation.lot_id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      markings: observation.readings.markings,
    }))
}

/**
 * The brief, projected from a capture snapshot and the retained facts; no clock or stream cursor
 * contributes. Sections come in a fixed order and each lists its entries in a stable order.
 */
export function projectBrief(
  snapshot: CaptureSnapshotDto,
  scope: BriefScope,
  facts: BriefFacts,
): SessionBriefDto {
  const subjects = scopedSubjects(snapshot, scope.lotId)
  const allObservations = snapshot.evidence_observations
  const lot = scope.lotId ? snapshot.lots.find((item) => item.id === scope.lotId) : undefined
  const lotObservationIds = new Set(lot?.evidence_observation_ids ?? [])
  const scopedObservations =
    scope.lotId === null
      ? allObservations
      : allObservations.filter((observation) => lotObservationIds.has(observation.id))
  const questions = facts.questions.filter((question) => inScope(subjects, question.subjectId))
  const corrections = correctionEntries(
    scopedObservations,
    facts.corrections,
    facts.unkeptCorrections,
  )
  const sections: Record<BriefSectionNameDto, BriefEntryDto[]> = {
    batch: [
      {
        kind: 'batch',
        batch_id: snapshot.id,
        title: snapshot.title,
        defaults: snapshot.defaults,
        web: { ...scope.web },
      },
      // Each instruction is its own entry, so many long ones page like any other entries.
      ...facts.instructions.map((instruction): BriefEntryDto => ({
        kind: 'instruction',
        instruction_id: instruction.id,
        group_id: instruction.groupId,
        text: instruction.text,
      })),
    ],
    human: [
      ...stepGuidanceEntries(scope),
      ...noteEntries(snapshot, scope, subjects),
      ...answerEntries(questions, facts.answers),
      ...corrections,
      ...lotEditEntries(snapshot, subjects),
    ],
    asked: askedEntries(questions, facts.answers, scope.stage),
    evidence: evidenceEntries(scope, allObservations, facts.labels),
    match: [
      ...facts.matches.map((match): BriefEntryDto => ({ kind: 'match', match })),
      ...facts.dropped.map((amendment): BriefEntryDto => ({
        kind: 'dropped_amendment',
        use: 'context_only',
        lot_id: amendment.lotId,
        proposal_id: amendment.proposalId,
        stale_reason: amendment.reason,
        fields: amendedFields(amendment.value),
        // `withoutRemovedMedia` takes it out where what it rests on was deleted.
        proposal: amendment.value,
        withheld: null,
      })),
    ],
    observations: scopedObservations.map((observation) => ({ kind: 'observation', observation })),
    lots: scope.stage === 'examine' ? lotEntries(snapshot, facts.reexamineReasons) : [],
    parts:
      scope.stage === 'examine'
        ? snapshot.parts.map((part) => ({
            kind: 'part',
            part_subject_id: part.id,
            label: part.label,
            revision: part.revision,
          }))
        : [],
    identity: [
      ...facts.identities.map((identity): BriefEntryDto => ({
        kind: 'identity',
        proposal_id: identity.proposalId,
        stale: identity.stale,
        proposal: identity.proposal,
      })),
      ...(facts.facts
        ? [
            {
              kind: 'facts' as const,
              proposal_id: facts.facts.proposalId,
              stale: facts.facts.stale,
              proposal: facts.facts.proposal,
            },
          ]
        : []),
      ...(facts.values ? [facts.values] : []),
    ],
    vocabulary:
      scope.stage === 'research'
        ? catalogueVocabulary(snapshot.observations, facts.targetContextId)
        : [],
    keep_out:
      scope.stage === 'images' && scope.lotId
        ? keepOutEntries(scope.lotId, scopedObservations, allObservations)
        : [],
  }
  const names = [...BRIEF_SHARED_SECTIONS, ...BRIEF_STAGE_SECTIONS[scope.stage]]
  const brief = {
    schema_version: 'bench-intake-brief/1' as const,
    stage: scope.stage,
    lot_id: scope.lotId,
    revision: snapshot.revision,
    sections: names.map((name) => ({ name, count: sections[name].length })),
    entries: names.flatMap((name) => sections[name]),
  }
  validate('SessionBrief', brief)
  return brief
}

/** Reads the facts and projects the brief, in the caller's transaction. */
export async function assembleBrief(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  scope: BriefScope,
): Promise<SessionBriefDto> {
  return projectBrief(snapshot, scope, await readBriefFacts(client, config, snapshot, scope))
}
