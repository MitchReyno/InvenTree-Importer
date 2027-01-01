import {
  STAGE_TOOL_PROFILE,
  validate,
  type AgentSelectionDto,
  type CaptureSnapshotDto,
  type ProcessingInputV7Dto,
  type SealedBriefDto,
  type SealedMatchDto,
} from '@invimport/contracts'
import type { BriefScope } from './brief/brief.service.ts'
import { automationIntentNotes } from '#/capture/context-input.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import {
  failDamaged,
  requireMediaRoom,
  requireNoteCapacity,
  sessionCaptureFields,
  unseal,
  type RetainedMediaDescriptor,
} from './model.ts'
import { sessionProfiles, vmAgentProfile } from './sessions/session-policy.ts'

/** The profile, selection and sealed settings a session input records. */
export type SessionInputProfile =
  | {
      id: 'native-agent/3' | 'shared-vm-agent/4'
      agent: AgentSelectionDto
      settingsRevision: string
      /** Sealed with the attempt, so a later save can't change what a queued session reads. */
      partDescriptionStyle?: string
      /** The operator's instructions for the attempt's own step, sealed with it the same way. */
      stageInstructions?: string
      /** Sealed with the attempt; both off for a profile without web access. */
      web: SealedWeb
    }
  | { id: 'synthetic-session/1'; web: SealedWeb }

type SealedWeb = ProcessingInputV7Dto['web']

export type SessionLotStage = 'research' | 'images'

type WithoutSeal<T> = T extends unknown
  ? Omit<
      T,
      | 'schema_version'
      | 'session_route'
      | 'tool_profile_version'
      | 'stage_instructions_sha256'
      | 'brief'
      | 'match'
      | 'group'
      | keyof ReturnType<typeof profileFields>
    >
  : never

/** A session input before its brief is sealed, checked only as part of the whole input. */
export type SessionInputFields = WithoutSeal<ProcessingInputV7Dto> &
  ReturnType<typeof profileFields>

/** What an input seals of its profile: the instructions, the selection and the saved settings. */
function profileFields(profile: SessionInputProfile) {
  const policy = sessionProfiles[profile.id]
  const saved = profile.id === 'synthetic-session/1' ? undefined : profile
  return {
    profile_id: profile.id,
    instruction_version: policy.instructionVersion,
    instruction_sha256: policy.instructionDigest,
    agent: saved?.agent ?? null,
    settings_revision: saved?.settingsRevision ?? null,
    ...(saved?.partDescriptionStyle ? { part_description_style: saved.partDescriptionStyle } : {}),
    ...(saved?.stageInstructions ? { stage_instructions: saved.stageInstructions } : {}),
    web: { ...profile.web },
  }
}

/**
 * A per-lot session's input fields. It checks subject scope, evidence notes and retained
 * evidence, and gives what the session may cite at start.
 */
export function sessionLotInputManifest(
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  stage: SessionLotStage,
  media: RetainedMediaDescriptor,
  profile: SessionInputProfile,
  pinnedProposalIds: readonly string[] = [],
): SessionInputFields {
  const fields = sessionCaptureFields(snapshot, subjectId, media)
  return {
    batch_id: fields.batch_id,
    source_id: fields.source_id,
    capture_revision: fields.capture_revision,
    stage,
    subject_id: subjectId,
    subject: fields.subject,
    linked_part: fields.linked_part,
    defaults: fields.defaults,
    notes: fields.notes,
    observations: fields.observations,
    media: { ...media },
    ...profileFields(profile),
    pinned_proposal_ids: [...pinnedProposalIds].sort(),
  }
}

/** Checks a stored session input against its digest and its contract. */
export function decodeSessionInput(bytes: Buffer, digest: Buffer): ProcessingInputV7Dto {
  const value = unseal(bytes, digest)
  validate('ProcessingInputV7', value)
  return value as ProcessingInputV7Dto
}

/** A lot group as each of its lots' inputs seals it: its lots in claim order and the stage's cap. */
export interface SealedLotGroup {
  lot_ids: string[]
  lots_per_session: number
}

/** A session's sealed input: its fields, its stage pack's digest and the sealed brief. */
export function stageInputManifest(
  base: SessionInputFields,
  stagePackDigest: string,
  brief: SealedBriefDto,
  /** A lot's Match outcome and stage mode; the lead has none. */
  match: SealedMatchDto | undefined,
  /** The lot group a lot input is sealed for at claim. */
  group?: SealedLotGroup,
): ProcessingInputV7Dto {
  const manifest = {
    ...base,
    schema_version: 'bench-intake-input/7',
    session_route: vmAgentProfile(base.profile_id) ? 'bridge' : 'local',
    tool_profile_version: STAGE_TOOL_PROFILE,
    stage_instructions_sha256: stagePackDigest,
    brief,
    ...(match ? { match } : {}),
    ...(group ? { group } : {}),
  }
  validate('ProcessingInputV7', manifest)
  return manifest as ProcessingInputV7Dto
}

/**
 * What a session's brief draws on from its input: the versions it may fetch (originals only for
 * the Examine lead), the media notes, its pinned identities, its web policy and its step's
 * instructions, so the current view of a brief keeps the guidance its input sealed.
 */
export function briefScope(
  input: Pick<
    SessionInputFields,
    'stage' | 'subject_id' | 'media' | 'pinned_proposal_ids' | 'web' | 'stage_instructions'
  >,
): BriefScope {
  const media = decodeMediaInputs(
    Buffer.from(input.media.manifest, 'utf8'),
    Buffer.from(input.media.sha256, 'hex'),
  )
  const lead = input.stage === 'examine'
  return {
    stage: input.stage,
    lotId: input.subject_id,
    versions: media.versions
      .filter((version) => !lead || version.kind === 'original')
      .map((version) => ({
        evidenceId: version.evidenceId,
        versionId: version.versionId,
        digest: version.digest,
        mediaType: version.mediaType,
      })),
    mediaContext: media.context,
    pinnedProposalIds: input.pinned_proposal_ids,
    web: input.web,
    stepGuidance: input.stage_instructions,
  }
}

/**
 * The batch-level Examine lead session's input fields: every human note and evidence or group note
 * as hints, the whole batch's ready evidence, and no subject.
 */
export function sessionLeadInputManifest(
  snapshot: CaptureSnapshotDto,
  media: RetainedMediaDescriptor,
  profile: SessionInputProfile,
): SessionInputFields {
  const decoded = decodeMediaInputs(
    Buffer.from(media.manifest, 'utf8'),
    Buffer.from(media.sha256, 'hex'),
  )
  if (decoded.batchId !== snapshot.id || decoded.subjectIds.length > 0) {
    failDamaged('processing_media_binding_invalid')
  }
  requireMediaRoom(media)
  const mediaNotes = [
    ...decoded.context.groups.flatMap((group) => (group.note ? [group.note] : [])),
    ...decoded.context.evidenceNotes.map((item) => item.note),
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
  const notes = [...snapshot.notes, ...automationIntentNotes(snapshot), ...mediaNotes]
  requireNoteCapacity(notes)
  return {
    batch_id: snapshot.id,
    source_id: snapshot.source_id,
    capture_revision: snapshot.revision,
    stage: 'examine',
    subject_id: null,
    subject: null,
    linked_part: null,
    defaults: snapshot.defaults,
    notes,
    observations: snapshot.observations.flatMap((observation) => {
      if (observation.model !== 'part' && observation.model !== 'location') {
        return []
      }
      const { mapping: _mapping, ...frozen } = observation
      return [frozen]
    }),
    media: { ...media },
    ...profileFields(profile),
    pinned_proposal_ids: [],
  }
}
