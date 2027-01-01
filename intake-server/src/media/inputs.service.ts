import { prepareMediaTransaction } from './transaction.ts'
import type { PoolClient } from 'pg'
import type { MediaInputContextDto, MediaSnapshotDto } from '@invimport/contracts'
import {
  isUsableVersion,
  MEDIA_INPUT_MAX_BYTES,
  MEDIA_INPUT_MAX_SUBJECTS,
  MEDIA_INPUT_MAX_VERSIONS,
} from '@invimport/contracts/media'
import { canonicalMedia } from './canonical.ts'
import type { MediaInputs, MediaInputVersion } from './input-manifest.ts'
import { sha256 } from '#/digest.ts'
import { scopedBatchInTransaction } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { subjectIds } from '#/capture/reads.service.ts'
import { lockMediaRevision } from './batches.service.ts'
import { isLeadEvidence } from './lead-evidence.ts'
import { mediaSnapshot } from './read.service.ts'
import { MediaInputUnavailableError, type MediaInputBlockerCode } from './input-errors.ts'

export { decodeMediaInputs, type MediaInputs, type MediaInputVersion } from './input-manifest.ts'

export type MediaSubjectScope = readonly string[]

// Bound repeated closure projection independently of each retained manifest's limits.
const MAX_MEDIA_INPUT_SCOPES = 100

/** The scopes' subjects, each of which must be a Part or lot of the batch, retired ones included. */
async function validatedScopes(
  client: PoolClient,
  batchId: string,
  subjectScopes: readonly MediaSubjectScope[],
) {
  if (subjectScopes.length > MAX_MEDIA_INPUT_SCOPES) {
    throw new MediaInputUnavailableError('capacity')
  }
  const available = new Set((await subjectIds(client, batchId)).map((subject) => subject.id))
  return subjectScopes.map((scope) => {
    const selected = [...new Set(scope)].sort()
    if (selected.some((subjectId) => !available.has(subjectId))) {
      fail('not_found', 404)
    }
    return selected
  })
}

export type MediaInputScopeResult =
  | { kind: 'ready'; inputs: MediaInputs }
  /** `partAttachment` when the closure also holds a selected Part attachment. */
  | { kind: 'blocked'; code: MediaInputBlockerCode; partAttachment?: true }

async function readScopedMediaSnapshot(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  subjectScopes: readonly MediaSubjectScope[],
) {
  await prepareMediaTransaction(client)
  await scopedBatchInTransaction(client, binding, batchId)
  const selectedScopes = await validatedScopes(client, batchId, subjectScopes)
  const snapshot = await mediaSnapshot(client, binding, batchId)
  return { selectedScopes, snapshot }
}

/** Caller owns a consistent read transaction; this seam acquires no domain locks. */
export async function readMediaInputScopes(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  subjectScopes: readonly MediaSubjectScope[],
): Promise<readonly MediaInputs[]> {
  const { selectedScopes, snapshot } = await readScopedMediaSnapshot(
    client,
    binding,
    batchId,
    subjectScopes,
  )
  return Object.freeze(selectedScopes.map((subjects) => scopeMediaInputs(snapshot, subjects)))
}

/** Known blockers belong to their closure; unexpected failures never become successful absence. */
export async function readMediaInputScopeResults(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  subjectScopes: readonly MediaSubjectScope[],
): Promise<readonly MediaInputScopeResult[]> {
  const { selectedScopes, snapshot } = await readScopedMediaSnapshot(
    client,
    binding,
    batchId,
    subjectScopes,
  )
  return Object.freeze(
    selectedScopes.map((subjects): MediaInputScopeResult => {
      try {
        return { kind: 'ready', inputs: scopeMediaInputs(snapshot, subjects) }
      } catch (error) {
        if (!(error instanceof MediaInputUnavailableError)) {
          throw error
        }
        return {
          kind: 'blocked',
          code: error.reason === 'not_ready' ? 'media_not_ready' : 'media_input_capacity',
          ...(error.partAttachment ? { partAttachment: true as const } : {}),
        }
      }
    }),
  )
}

export async function readMediaInputs(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  subjectIds: MediaSubjectScope,
): Promise<MediaInputs> {
  const scopes = await readMediaInputScopes(client, binding, batchId, [subjectIds])
  return scopes[0]
}

/** Caller takes capture subject locks first; every scope shares one media exclusion/snapshot. */
export async function resolveMediaInputScopes(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  subjectScopes: readonly MediaSubjectScope[],
): Promise<readonly MediaInputs[]> {
  await prepareMediaTransaction(client)
  await scopedBatchInTransaction(client, binding, batchId, true)
  const selectedScopes = await validatedScopes(client, batchId, subjectScopes)
  await lockMediaRevision(client, batchId)
  const snapshot = await mediaSnapshot(client, binding, batchId)
  return Object.freeze(selectedScopes.map((subjects) => scopeMediaInputs(snapshot, subjects)))
}

/** The batch scope under the same media exclusion as subject scopes. */
export async function resolveBatchMediaInputs(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
): Promise<MediaInputs> {
  await prepareMediaTransaction(client)
  await scopedBatchInTransaction(client, binding, batchId, true)
  await lockMediaRevision(client, batchId)
  const snapshot = await mediaSnapshot(client, binding, batchId)
  return scopeMediaInputs(snapshot, BATCH_MEDIA_SCOPE)
}

/** The Examine lead's batch scope as a read, without the locks the command takes. */
export async function readBatchMediaInputResult(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
): Promise<MediaInputScopeResult> {
  await prepareMediaTransaction(client)
  const snapshot = await mediaSnapshot(client, binding, batchId)
  try {
    return { kind: 'ready', inputs: scopeMediaInputs(snapshot, BATCH_MEDIA_SCOPE) }
  } catch (error) {
    if (!(error instanceof MediaInputUnavailableError)) {
      throw error
    }
    return {
      kind: 'blocked',
      code: error.reason === 'not_ready' ? 'media_not_ready' : 'media_input_capacity',
    }
  }
}

/** The notes of the batch scope as a read, also when the scope is over the input limits. */
export async function readBatchMediaContext(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
): Promise<MediaInputContextDto> {
  await prepareMediaTransaction(client)
  const snapshot = await mediaSnapshot(client, binding, batchId)
  return mediaContext(snapshot, readyEvidence(snapshot))
}

/** Compatible single-scope resolver; pin-capable consumers use lockMediaInputs instead. */
export async function resolveMediaInputs(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  subjectIds: MediaSubjectScope,
): Promise<MediaInputs> {
  const scopes = await resolveMediaInputScopes(client, binding, batchId, [subjectIds])
  return scopes[0]
}

/** Every evidence item of the batch whose originals are ready, for the Examine lead session. */
export const BATCH_MEDIA_SCOPE = Symbol('batch media scope')

type Evidence = MediaSnapshotDto['evidence']

/**
 * The batch scope skips evidence still preparing; it arrives later as new evidence. It also skips
 * a PDF too long to preview, since the lead reads only page previews, and a datasheet fetched for a
 * known lot.
 */
function readyEvidence(snapshot: MediaSnapshotDto): Evidence {
  return snapshot.evidence.filter((evidence) => {
    const originals = evidence.versions.filter((version) => version.kind === 'original')
    const ready = originals.length > 0 && originals.every((version) => version.state === 'ready')
    return ready && isLeadEvidence(evidence)
  })
}

/** The evidence's notes, and the groups it is in with theirs. */
function mediaContext(snapshot: MediaSnapshotDto, evidence: Evidence): MediaInputContextDto {
  const groups = new Set(evidence.flatMap((item) => (item.group_id ? [item.group_id] : [])))
  return {
    groups: snapshot.groups.filter((group) => groups.has(group.id)),
    evidenceNotes: evidence.flatMap((item) =>
      item.note ? [{ evidenceId: item.id, note: item.note }] : [],
    ),
  }
}

type MediaScope = readonly string[] | typeof BATCH_MEDIA_SCOPE

function subjectsOf(scope: MediaScope) {
  return scope === BATCH_MEDIA_SCOPE ? [] : [...new Set(scope)].sort()
}

/** A scope's media and everything that stops it being used, so no reason hides another. */
export interface MediaScopeAssessment {
  /** All the scope's media, files still being prepared included; usable when nothing stops it. */
  inputs: MediaInputs
  /** Some of it isn't ready yet. */
  preparing: boolean
  /** It is over what one input takes, counting the files still being prepared. */
  overLimit: boolean
  /** It holds a selected Part attachment, which no session can take. */
  partAttachment: boolean
}

/** Pure selected closure over an already authorized, validated media snapshot. */
export function assessMediaInputs(
  snapshot: MediaSnapshotDto,
  scope: MediaScope,
): MediaScopeAssessment {
  const batchScope = scope === BATCH_MEDIA_SCOPE
  const selectedSubjects = subjectsOf(scope)
  // A declined or cleared Part attachment transfers nothing, so it stays out of the scope.
  const selectedAttachments = snapshot.attachments.filter(
    (attachment) =>
      selectedSubjects.includes(attachment.subject_id) &&
      (attachment.destination !== 'part_attachment' || attachment.mode === 'selected'),
  )

  const chosenVersions = new Set(
    selectedAttachments.flatMap((attachment) =>
      attachment.version_id ? [attachment.version_id] : [],
    ),
  )
  const relevantEvidence = batchScope
    ? readyEvidence(snapshot)
    : snapshot.evidence.filter(
        (evidence) =>
          evidence.linked_subject_ids.some((subjectId) => selectedSubjects.includes(subjectId)) ||
          evidence.versions.some((version) => chosenVersions.has(version.id)),
      )
  const versions: MediaInputVersion[] = []
  let preparing = false
  for (const evidence of relevantEvidence) {
    for (const version of evidence.versions) {
      const selected = chosenVersions.has(version.id)
      const original = version.kind === 'original'
      if (selected || original) {
        preparing ||= !isUsableVersion(version)
        versions.push({
          versionId: version.id,
          evidenceId: evidence.id,
          kind: version.kind,
          digest: version.digest,
          byteSize: version.byte_size,
          mediaType: version.media_type,
          recipe: version.recipe,
        })
      }
    }
  }
  versions.sort((left, right) => left.versionId.localeCompare(right.versionId))
  const context = mediaContext(snapshot, relevantEvidence)
  const bytes = Buffer.from(
    canonicalMedia({
      version: 'media-inputs/3',
      context,
      batchId: snapshot.batch_id,
      subjectIds: selectedSubjects,
      attachments: selectedAttachments,
      evidence: relevantEvidence.map((evidence) => ({
        evidenceId: evidence.id,
        groupId: evidence.group_id,
        linkedSubjectIds: evidence.linked_subject_ids.filter((subjectId) =>
          selectedSubjects.includes(subjectId),
        ),
      })),
      versions,
    }),
  )
  return {
    inputs: {
      batchId: snapshot.batch_id,
      context,
      subjectIds: selectedSubjects,
      versions,
      attachments: selectedAttachments,
      bytes,
      digest: sha256(bytes),
    },
    preparing,
    overLimit: versions.length > MEDIA_INPUT_MAX_VERSIONS || bytes.length > MEDIA_INPUT_MAX_BYTES,
    partAttachment: selectedAttachments.some(
      (attachment) => attachment.destination === 'part_attachment',
    ),
  }
}

/** The scope's media, or the reason it can't be used: the limit first, since waiting won't help. */
export function scopeMediaInputs(snapshot: MediaSnapshotDto, scope: MediaScope): MediaInputs {
  if (subjectsOf(scope).length > MEDIA_INPUT_MAX_SUBJECTS) {
    throw new MediaInputUnavailableError('capacity')
  }
  const { inputs, preparing, overLimit, partAttachment } = assessMediaInputs(snapshot, scope)
  if (overLimit || preparing) {
    throw new MediaInputUnavailableError(overLimit ? 'capacity' : 'not_ready', partAttachment)
  }
  return inputs
}
