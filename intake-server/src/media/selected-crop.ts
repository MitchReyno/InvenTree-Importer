import type { MediaSnapshotDto } from '@invimport/contracts'
import type { CurrentImage } from './image-selections/image-selections.service.ts'
import type { MediaInputVersion } from './inputs.service.ts'
import { imageSourceInLot } from './image-selections/image-selection-edit.service.ts'

type Evidence = MediaSnapshotDto['evidence'][number]
type Version = Evidence['versions'][number]

function inputOf(evidence: Evidence, version: Version): MediaInputVersion {
  return {
    versionId: version.id,
    evidenceId: evidence.id,
    kind: version.kind,
    digest: version.digest,
    byteSize: version.byte_size,
    mediaType: version.media_type,
    recipe: version.recipe,
  }
}

/**
 * A confirmed crop as plan evidence with its original, or why it can't be used: still decoding,
 * failed, or from a photo that is no longer one of the lot's.
 */
export function croppedVersion(
  media: MediaSnapshotDto,
  image: CurrentImage,
  lotId: string,
):
  | { versions: [MediaInputVersion, MediaInputVersion] }
  | { problem: 'failed' | 'not_ready' }
  | { problem: 'outside_lot'; label: string } {
  if (image.state !== null && image.state !== 'ready') {
    return { problem: 'failed' }
  }
  const evidence = media.evidence.find((item) => item.id === image.evidenceId)
  const derived = evidence?.versions.find((version) => version.id === image.derivationId)
  if (!evidence || !derived || derived.state !== 'ready') {
    return { problem: 'not_ready' }
  }
  // The photo must still be the lot's own, as when it was confirmed.
  if (!imageSourceInLot(evidence, lotId)) {
    return { problem: 'outside_lot', label: evidence.label }
  }
  const original = evidence.versions.find(
    (version) => version.id === derived.recipe?.source_version_id,
  )
  if (!original || original.kind !== 'original' || original.state !== 'ready') {
    return { problem: 'not_ready' }
  }
  return { versions: [inputOf(evidence, derived), inputOf(evidence, original)] }
}
