import {
  type AgentSelectionDto,
  type CaptureSnapshotDto,
  type ProcessingCommandDto,
  type ProcessingInputDto,
  type ProcessingInputV1Dto,
  type ProcessingInputV2Dto,
  type ProcessingInputV3Dto,
  type ProcessingInputV4Dto,
  type ProcessingInputV5Dto,
  type ProcessingJobDto,
  type ProcessingProposalDto,
  type ProcessingQuestionSpecDto,
  type SealedMatchDto,
  type SessionStateDto,
  validate,
} from '@invimport/contracts'
import { canonical, canonicalRecord, strictJson } from '@invimport/contracts/json'
import { nativeInstructionDigest, nativeProfileId } from '#/agents/policy.ts'
import {
  automationIntentNotes,
  captureContextNotes,
  isAutomationIntentNote,
} from '#/capture/context-input.ts'
import { sha256, verifyBytes } from '#/db/authority.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import { MAX_RESEARCH_SOURCE_URLS } from '#/research/limits.ts'
import { canonicalSourceUrl } from '#/research/source-policy.ts'
import {
  instructionDigest,
  instructionVersion,
  mediaInstructionDigest,
  mediaInstructionVersion,
  researchInstructionDigest,
  researchInstructionVersion,
  researchToolProfileVersion,
  toolProfileVersion,
} from './policy.ts'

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
}

/** The stages whose `/7` sessions serve a lot group. */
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

/**
 * The state machine of a `/7` Research or Images lot job (Mitch's decision, 2026-12-01). Every
 * transition of a lot's work goes through here:
 *
 * - queue: the job waits `unclaimed`, with no attempt, under a new queue generation;
 * - claim: a group's attempt takes the entry the claim read, by its generation;
 * - release, finish, cancel, fail: the lot leaves the group holding it, which goes on with its
 *   other lots;
 * - end: an unclaimed entry ends (superseded, cancelled or failed) without ever running;
 * - requeue: a released or failed lot waits unclaimed again, under a new generation.
 *
 * A transition that names a generation applies only while the job still has it, so an effect
 * decided on one queue entry never changes a newer one.
 */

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

export const handlerVersion = 'processing/1'

export const profileId = 'synthetic-research/1'

export const mediaHandlerVersion = 'processing/2'

export const mediaProfileId = 'synthetic-research/2'

export const researchHandlerVersion = 'processing/3'

export const researchProfileId = 'restricted-research-stub/1'

export type SelectedProcessingProfile =
  | typeof mediaProfileId
  | typeof researchProfileId
  | typeof nativeProfileId
  | 'native-agent/2'
  | 'shared-vm-agent/1'
  | 'shared-vm-agent/2'
  | 'shared-vm-agent/3'
  | 'shared-vm-agent/4'
  | 'synthetic-session/1'

export const stageOrder = ['reading', 'identifying', 'research', 'images', 'inventory'] as const

export type Stage = (typeof stageOrder)[number]
/**
 * Session profiles run one batch-level Examine lead stage, then Research and Images in parallel
 * per lot once its identity is stable, then Inventory.
 */
export const sessionStageOrder = ['examine', 'research', 'images', 'inventory'] as const

export function stageOrderFor(profileId: string | undefined) {
  return profileId === 'native-agent/2' ||
    profileId === 'shared-vm-agent/4' ||
    profileId === 'shared-vm-agent/3' ||
    profileId === 'shared-vm-agent/2' ||
    profileId === 'shared-vm-agent/1' ||
    profileId === 'synthetic-session/1'
    ? sessionStageOrder
    : stageOrder
}

export class ProcessingError extends IntakeError {
  constructor(
    public readonly code: string,
    public readonly statusCode = 409,
    /** The question step an `invalid_answer` is about, when it is about one. */
    public readonly stepId?: string,
  ) {
    super(code)
  }
}

export function fail(code: string, status = 409): never {
  throw new ProcessingError(code, status)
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
    fail('noncanonical_retained_input')
  }
  return value
}

const MAX_PROCESSING_HUMAN_NOTES = 1000

function requireNoteCapacity(notes: readonly unknown[]) {
  if (notes.length > MAX_PROCESSING_HUMAN_NOTES) {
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

function captureInputFields(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  stage: Stage,
  dependencies: string[],
  answerId: string | null,
  allowCreate = false,
) {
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
  // /1–/3 stay frozen. A create choice is scoped to this subject; newer observation
  // models and mapping fields stay out of the sealed document.
  const creates = [lot ?? part, linkedPart].some(
    (scoped) => scoped && 'choice' in scoped && scoped.choice.mode === 'create',
  )
  if (creates && !allowCreate) {
    fail('unsupported_processing_input')
  }
  return {
    creates,
    batch_id: snapshot.id,
    source_id: snapshot.source_id,
    capture_revision: snapshot.revision,
    subject_id: subjectId,
    stage,
    dependencies,
    answer_id: answerId,
    defaults: snapshot.defaults,
    subject: withoutAssignedLocation((lot ?? part)!),
    linked_part: linkedPart ? withoutAssignedLocation(linkedPart) : null,
    notes: [...notes, ...contextNotes],
    observations: snapshot.observations.flatMap((observation) => {
      if (observation.model !== 'part' && observation.model !== 'location') {
        return []
      }
      const { mapping: _mapping, ...frozen } = observation
      return [frozen]
    }),
  }
}

/** Legacy constructor preserves the original /1 fields and exact empty-media semantics. */
export function inputManifest(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  stage: Stage,
  dependencies: string[],
  answerId: string | null,
): ProcessingInputV1Dto {
  const { creates: _creates, ...fields } = captureInputFields(
    snapshot,
    subjectId,
    stage,
    dependencies,
    answerId,
  )
  if (!fields.notes.some((note) => !isAutomationIntentNote(note, snapshot.id))) {
    fail('retained_manual_evidence_required', 422)
  }

  return {
    ...fields,
    schema_version: 'bench-intake-input/1',
    profile_id: profileId,
    instruction_version: instructionVersion,
    instruction_sha256: instructionDigest,
    tool_profile_version: toolProfileVersion,
    media: [],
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

/** No clock, stream cursor or browser value contributes authority to an input. */
export function mediaInputManifest(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  stage: Stage,
  dependencies: string[],
  answerId: string | null,
  media: RetainedMediaDescriptor,
  /** Only the synthetic media handler admits a create choice, and only as input `/5`. */
  { allowCreate = false }: { allowCreate?: boolean } = {},
): ProcessingInputV2Dto | ProcessingInputV5Dto {
  const { creates, ...fields } = captureInputFields(
    snapshot,
    subjectId,
    stage,
    dependencies,
    answerId,
    allowCreate,
  )
  const decodedMedia = decodeMediaInputs(
    Buffer.from(media.manifest, 'utf8'),
    Buffer.from(media.sha256, 'hex'),
  )
  const mediaVersion = strictJson(media.manifest) as { version?: string }
  if (
    (mediaVersion.version !== 'media-inputs/1' && mediaVersion.version !== 'media-inputs/3') ||
    decodedMedia.attachments.some((attachment) => attachment.destination === 'part_attachment')
  ) {
    fail('unsupported_processing_input')
  }
  const expectedSubjectIds = processingSubjectScope(snapshot, subjectId)
  const subjectScopeMatches = canonical(decodedMedia.subjectIds) === canonical(expectedSubjectIds)
  if (decodedMedia.batchId !== snapshot.id || !subjectScopeMatches) {
    fail('processing_media_binding_invalid')
  }

  const mediaNotes = [
    ...(decodedMedia.context?.groups.flatMap((group) => (group.note ? [group.note] : [])) ?? []),
    ...(decodedMedia.context?.evidenceNotes.map((item) => item.note) ?? []),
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

  return {
    ...fields,
    notes,
    schema_version: creates ? 'bench-intake-input/5' : 'bench-intake-input/2',
    profile_id: mediaProfileId,
    instruction_version: mediaInstructionVersion,
    instruction_sha256: mediaInstructionDigest,
    tool_profile_version: toolProfileVersion,
    media: { ...media },
  }
}

export function approvedResearchSources(values: readonly string[]): string[] {
  if (values.length > MAX_RESEARCH_SOURCE_URLS) {
    fail('processing_source_policy_invalid', 503)
  }
  try {
    return [...new Set(values.map((value) => canonicalSourceUrl(value).href))].sort()
  } catch {
    return fail('processing_source_policy_invalid', 503)
  }
}

export function researchInputManifest(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  stage: Stage,
  dependencies: string[],
  answerId: string | null,
  media: RetainedMediaDescriptor,
  sourceUrls: readonly string[],
): ProcessingInputV3Dto {
  const fields = mediaInputManifest(snapshot, subjectId, stage, dependencies, answerId, media)
  return {
    ...fields,
    schema_version: 'bench-intake-input/3',
    profile_id: researchProfileId,
    instruction_version: researchInstructionVersion,
    instruction_sha256: researchInstructionDigest,
    tool_profile_version: researchToolProfileVersion,
    source_urls: approvedResearchSources(sourceUrls),
  }
}

/** Integrity and runtime shape checks are separate, both required at each retained-data boundary. */
export function decodeProcessingInput(bytes: Buffer, digest: Buffer): ProcessingInputDto {
  const value = unseal(bytes, digest)
  validate('ProcessingInput', value)
  return value as ProcessingInputDto
}

export function decodeProcessingCommand(bytes: Buffer, digest: Buffer): ProcessingCommandDto {
  const value = unseal(bytes, digest)
  validate('ProcessingCommand', value)
  return value as ProcessingCommandDto
}

export function decodeQuestionSpec(bytes: Buffer, digest: Buffer): ProcessingQuestionSpecDto {
  const value = unseal(bytes, digest)
  validate('ProcessingQuestionSpec', value)
  return value as ProcessingQuestionSpecDto
}

export function decodeProposal(bytes: Buffer, digest: Buffer): ProcessingProposalDto {
  const value = unseal(bytes, digest)
  validate('ProcessingProposal', value)
  return value as ProcessingProposalDto
}

/** The one-turn runner sends no effort, so its `/4` input never seals one. */
function oneTurnSelection({
  effort: _effort,
  ...selection
}: AgentSelectionDto): ProcessingInputV4Dto['agent'] {
  return selection
}

export function nativeInputManifest(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  stage: Stage,
  dependencies: string[],
  answerId: string | null,
  media: RetainedMediaDescriptor,
  /** The selection resolved for this stage, or the one a retained input sealed. */
  settings: { revision: string; selection: AgentSelectionDto | undefined },
): ProcessingInputV4Dto {
  if (!settings.selection || settings.revision === '0') {
    fail('agent_default_required', 422)
  }
  const fields = mediaInputManifest(snapshot, subjectId, stage, dependencies, answerId, media)
  return {
    ...fields,
    schema_version: 'bench-intake-input/4',
    profile_id: nativeProfileId,
    instruction_version: 'native-agent/1',
    instruction_sha256: nativeInstructionDigest,
    tool_profile_version: 'native-no-tools/1',
    agent: oneTurnSelection(settings.selection),
    settings_revision: settings.revision,
  }
}
