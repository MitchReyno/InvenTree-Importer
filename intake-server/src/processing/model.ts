import {
  type CaptureSnapshotDto,
  type ProcessingBlockerDto,
  type ProcessingJobDto,
  type SealedMatchDto,
  type SessionStateDto,
} from '@invimport/contracts'
import { canonical, canonicalRecord, strictJson } from '@invimport/contracts/json'
import {
  automationIntentNotes,
  captureContextNotes,
  isAutomationIntentNote,
} from '#/capture/context-input.ts'
import { sha256, verifyBytes } from '#/db/authority.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import { MAX_PROCESSING_INPUT_BYTES } from './limits.ts'
import { Refusal, type RefusalOptions } from '#/errors/refusal.ts'

/** A generous upper bound for the read-model fields around one proposal or question. */
export const RESULT_PROJECTION_BYTES = 512

/** The read's extra fields around one question figure: its state, label and page size. */
export const FIGURE_PROJECTION_BYTES = 384

export interface GuideRow {
  section: string
  title: string
  text_bytes: Buffer
  text_digest: Buffer
}

export interface StoredAnswerRow {
  id: string
  question_id: string
  value_bytes: Buffer
  created_at: Date
}

export interface DeliveryRow {
  question_id: string
  seq: string
  acked_seq: string | null
  acked_at: Date | null
}

/** Why a proposal stopped being current; mirrors `processing_proposal_stale.reason`. */
export type StaleReason =
  | 'answer_received'
  | 'operator_correction'
  | 'evidence_removed'
  | 'lot_regrouped'
  | 'source_superseded'

export interface Candidate {
  batch_id: string
  stream_id: string
  lead_job_id: string | null
  /** Changes when evidence becomes ready, or the batch, its media or the agent settings change, so a skipped batch retries. */
  signature: string
}

export interface ImagesProposalRow {
  id: string
  job_id: string
  attempt_id: string
  value_bytes: Buffer
  value_digest: Buffer
  created_at: Date
}

export interface CropRow {
  proposal_id: string
  image_index: number
  render_state: 'queued' | 'ready' | 'failed' | null
  removed: boolean
  document: boolean
  evidence_id: string
  label: string
}

export interface QueuedLot {
  id: string
  subject_id: string
  generation: string
  retry_match: SealedMatchDto | null
  /** The step's instructions saved when the lot was queued; null for none. */
  step_instructions: string | null
  /** How long it has waited since it was last queued, by the database's clock. */
  waited_ms: number
}

/** The stages whose sessions serve a lot group. */
export const LOT_GROUP_STAGES = ['research', 'images'] as const

export type LotGroupStage = (typeof LOT_GROUP_STAGES)[number]

/** Why a lot's part in a group ended while the group goes on. */
export type MembershipEnd = 'released' | 'finished' | 'cancelled' | 'failed'

export interface LotMember {
  jobId: string
  lotId: string
  inputId: string
  state: 'active' | MembershipEnd
}

/** How a lot's unclaimed queue entry ends without running. */
export type UnclaimedEnd = 'superseded' | 'cancelled' | 'failed'

export type FigureRow = {
  question_id: string
  figure_index: number
  render_state: 'queued' | 'ready' | 'failed' | null
  removed: boolean
  document: boolean
  label: string
  page_width: number
  page_height: number
}

export type Currentness = NonNullable<ProcessingJobDto['proposals'][number]['currentness']>

/** A session proposal's staleness and the open questions that make it provisional. */
export interface ProposalCurrentnessFacts {
  stale: Extract<Currentness, { state: 'stale' }>['reason'] | null
  /** Open questions of current attempts on the same subject sharing one of its fields. */
  provisionalQuestionIds: string[]
}

export type JobStage = Stage | 'examine'

export interface CurrentJob {
  id: string
  batch_id: string
  subject_id: string | null
  stage: JobStage
  session_state: SessionStateDto | null
  attempt_id: string | null
  job_state: string
  retry_match: SealedMatchDto | null
  grouped: boolean
  membership_state: string | null
  manifest_bytes: Buffer | null
  manifest_digest: Buffer | null
}

export const stageOrder = ['research', 'images'] as const

export type Stage = (typeof stageOrder)[number]

export class ProcessingError extends Refusal {
  constructor(
    code: string,
    statusCode = 409,
    /** The question step an `invalid_answer` is about, when it is about one. */
    public readonly stepId?: string,
    options?: RefusalOptions,
  ) {
    super(statusCode, code, { details: { step_id: stepId }, ...options })
  }
}

export function fail(code: string, status = 409): never {
  throw new ProcessingError(code, status)
}

/** Throws that stored data is damaged: the refusal's class, so readers that go on without it still can. */
export function failDamaged(code: string): never {
  throw new ProcessingError(code, 409, undefined, { damaged: true })
}

/** Refuses an answer because of one of its question's steps, which the response names. */
export function failStep(stepId: string): never {
  throw new ProcessingError('invalid_answer', 422, stepId)
}

/**
 * Canonical bytes and their digest. Safe integers are kept, as question figures need; documents
 * without numbers seal to the same bytes as before.
 */
export function sealed(value: unknown) {
  const bytes = Buffer.from(canonicalRecord(value))
  return { bytes, digest: sha256(bytes) }
}

/** The canonical text of a parsed document, or null when it holds a fraction or unsafe number. */
function resealedText(value: unknown) {
  try {
    return canonicalRecord(value)
  } catch {
    return null
  }
}

/** `maxBytes` raises the parser's default bound for a retained document known to be larger. */
export function unseal(bytes: Buffer, digest: Buffer, maxBytes?: number): unknown {
  verifyBytes(bytes, digest)
  const value: unknown = strictJson(bytes.toString('utf8'), maxBytes)
  if (resealedText(value) !== bytes.toString('utf8')) {
    failDamaged('noncanonical_retained_input')
  }
  return value
}

const MAX_PROCESSING_HUMAN_NOTES = 1000

/** An input takes this many notes; more would fail its contract. */
export function requireNoteCapacity(notes: readonly unknown[]) {
  if (notes.length > MAX_PROCESSING_HUMAN_NOTES) {
    fail('processing_input_capacity', 422)
  }
}

/** An input holds its media manifest whole, so one over the input's own cap can never be sealed. */
export function requireMediaRoom(media: RetainedMediaDescriptor) {
  if (Buffer.byteLength(media.manifest) > MAX_PROCESSING_INPUT_BYTES) {
    fail('processing_input_capacity', 422)
  }
}

/**
 * Processing never consumes locations, so a Part location's value stays out of every sealed input
 * version. The Part edit still bumps the Part revision, making earlier attempts stale as any edit does.
 */
function withoutAssignedLocation<T extends object>(subject: T): T {
  if ('choice' in subject && 'location' in subject) {
    const { location: _location, ...rest } = subject
    return rest as T
  }
  return subject
}

function captureInputFields(snapshot: CaptureSnapshotDto, subjectId: string) {
  const lot = snapshot.lots.find((item) => item.id === subjectId)
  const part = snapshot.parts.find((item) => item.id === subjectId)
  if (!lot && !part) {
    fail('subject_not_found', 404)
  }
  const linkedPart = lot ? snapshot.parts.find((item) => item.id === lot.part_subject_id) : part
  const notes = snapshot.notes.filter(
    (note) =>
      note.subject_id === null ||
      note.subject_id === subjectId ||
      note.subject_id === linkedPart?.id,
  )
  const contextNotes = [
    ...captureContextNotes(snapshot, subjectId),
    ...automationIntentNotes(snapshot),
  ]
  requireNoteCapacity([...notes, ...contextNotes])
  return {
    batch_id: snapshot.id,
    source_id: snapshot.source_id,
    capture_revision: snapshot.revision,
    defaults: snapshot.defaults,
    subject: withoutAssignedLocation((lot ?? part)!),
    linked_part: linkedPart ? withoutAssignedLocation(linkedPart) : null,
    notes: [...notes, ...contextNotes],
    // Newer observation models and mapping fields stay out of the sealed document.
    observations: snapshot.observations.flatMap((observation) => {
      if (observation.model !== 'part' && observation.model !== 'location') {
        return []
      }
      const { mapping: _mapping, ...frozen } = observation
      return [frozen]
    }),
  }
}

export interface RetainedMediaDescriptor {
  manifest: string
  sha256: string
}

/** A lot consumes its linked Part's evidence as well as its own. */
export function processingSubjectScope(snapshot: CaptureSnapshotDto, subjectId: string): string[] {
  const lot = snapshot.lots.find((subject) => subject.id === subjectId)
  const part = snapshot.parts.find((subject) => subject.id === subjectId)
  if (!lot && !part) {
    fail('subject_not_found', 404)
  }

  const subjectIds = new Set([subjectId])
  if (lot?.part_subject_id) {
    subjectIds.add(lot.part_subject_id)
  }

  return [...subjectIds].sort()
}

/**
 * What a lot session's input seals from Capture and its retained media: the lot, its linked Part,
 * the batch defaults, the notes and the Part and location observations. No clock, stream cursor
 * or browser value contributes authority to an input.
 */
export function sessionCaptureFields(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  media: RetainedMediaDescriptor,
) {
  const decodedMedia = decodeMediaInputs(
    Buffer.from(media.manifest, 'utf8'),
    Buffer.from(media.sha256, 'hex'),
  )
  // Before any limit: a limit fails the lot, and an attachment only holds it until it is cleared.
  if (decodedMedia.attachments.some((attachment) => attachment.destination === 'part_attachment')) {
    fail('unsupported_processing_input')
  }
  requireMediaRoom(media)
  const fields = captureInputFields(snapshot, subjectId)
  const expectedSubjectIds = processingSubjectScope(snapshot, subjectId)
  const subjectScopeMatches = canonical(decodedMedia.subjectIds) === canonical(expectedSubjectIds)
  if (decodedMedia.batchId !== snapshot.id || !subjectScopeMatches) {
    failDamaged('processing_media_binding_invalid')
  }

  const mediaNotes = [
    ...decodedMedia.context.groups.flatMap((group) => (group.note ? [group.note] : [])),
    ...decodedMedia.context.evidenceNotes.map((item) => item.note),
  ]
    .filter((note) => note.text.trim().length > 0)
    .map((note) => ({
      id: note.id,
      subject_id: null,
      producer: 'human' as const,
      actor_id: note.actor_id,
      created_at: note.created_at,
      text: note.text,
    }))
  const notes = [...fields.notes, ...mediaNotes]
  requireNoteCapacity(notes)
  const meaningfulNote = notes.some(
    (note) => note.text.trim().length > 0 && !isAutomationIntentNote(note, snapshot.id),
  )
  if (!meaningfulNote && decodedMedia.versions.length === 0) {
    fail('retained_evidence_required', 422)
  }

  return { ...fields, notes }
}

/** What a waiting lot's own inputs can hold it back for, until the operator changes them. */
const WAITING_INPUT_BLOCKERS = [
  'unsupported_processing_input',
  'retained_evidence_required',
] as const satisfies readonly ProcessingBlockerDto[]

export type WaitingInputBlocker = (typeof WAITING_INPUT_BLOCKERS)[number]

/**
 * Why no session can take the lot's inputs as they are, or undefined. The claim leaves such a lot
 * waiting and the Processing read says why. Any other refusal is left to sealing.
 */
export function waitingInputBlocker(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  media: RetainedMediaDescriptor,
): WaitingInputBlocker | undefined {
  try {
    sessionCaptureFields(snapshot, subjectId, media)
    return undefined
  } catch (error) {
    if (!(error instanceof ProcessingError)) {
      throw error
    }
    return WAITING_INPUT_BLOCKERS.find((code) => code === error.code)
  }
}
