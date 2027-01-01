import { canonical, DecodeError } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import type { MediaInputVersion, MediaInputs } from '#/media/inputs.service.ts'
import type { MediaPlanEvidence, AttachmentOperation } from '#/execution/media-plan.ts'
import type { ManualMaterial } from '#/review/model.ts'

export function evidenceVersion(
  version: MediaInputVersion,
  versions: readonly MediaInputVersion[],
): MediaPlanEvidence {
  const originalId = version.recipe?.source_version_id ?? version.versionId
  const original = versions.find((candidate) => candidate.versionId === originalId)
  if (!original || original.kind !== 'original') {
    throw new DecodeError('media_original_authority_missing')
  }
  if (!['image/jpeg', 'image/png', 'application/pdf'].includes(version.mediaType)) {
    throw new DecodeError('unsupported_media_evidence_type')
  }
  return {
    versionId: version.versionId,
    evidenceId: version.evidenceId,
    blobDigest: version.digest,
    byteSize: version.byteSize,
    mediaType: version.mediaType as MediaPlanEvidence['mediaType'],
    kind: version.kind,
    originalVersionId: original.versionId,
    originalDigest: original.digest,
    recipeDigest: version.recipe ? sha256(canonicalMedia(version.recipe)).toString('hex') : null,
  }
}

export function retainedEvidence(
  inputsBySubject: ReadonlyMap<string, MediaInputs>,
  extra: readonly MediaInputVersion[] = [],
) {
  const allVersions = new Map<string, MediaInputVersion>()
  for (const inputs of [...inputsBySubject.values(), { versions: extra }]) {
    for (const version of inputs.versions) {
      const existing = allVersions.get(version.versionId)
      if (existing && canonicalMedia(existing) !== canonicalMedia(version)) {
        throw new DecodeError('conflicting_media_version_authority')
      }
      allVersions.set(version.versionId, version)
    }
  }
  const versions = [...allVersions.values()]
  return versions
    .map((version) => evidenceVersion(version, versions))
    .sort((left, right) => left.versionId.localeCompare(right.versionId))
}

export function selectedAttachments(
  material: ManualMaterial,
  evidence: readonly MediaPlanEvidence[],
) {
  const attachments: AttachmentOperation[] = []
  for (const effect of material.effects) {
    const inputs = material.mediaInputs?.get(effect.lot_id)
    const selection = inputs?.attachments.find((item) => item.subject_id === effect.lot_id)
    if (selection?.mode === 'selected') {
      const selected = evidence.find((version) => version.versionId === selection.version_id)
      if (!selected) {
        throw new Error('selected_media_authority_missing')
      }
      attachments.push({
        ...selected,
        artifactKey: selection.id,
        stockOperationKey: effect.lot_id,
        destination: 'stock_attachment',
      })
    }
  }
  return attachments.sort((left, right) => left.artifactKey.localeCompare(right.artifactKey))
}

export function mediaManifestDigest(inputsBySubject: ReadonlyMap<string, MediaInputs>) {
  const manifest = [...inputsBySubject.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([subjectId, input]) => ({
      subjectId,
      bytes: input.bytes.toString('utf8'),
      digest: input.digest.toString('hex'),
    }))
  return sha256(canonical(manifest)).toString('hex')
}
