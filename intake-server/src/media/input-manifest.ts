import type { MediaDerivedRecipeDto, MediaSnapshotDto } from '@invimport/contracts'
import { assertMediaInputManifest, type MediaInputContextDto } from '@invimport/contracts/media'
import { strictJson } from '@invimport/contracts/json'
import { canonicalMedia } from './canonical.ts'
import { decodeStored, verifyBytes } from '#/digest.ts'

export interface MediaInputVersion {
  versionId: string
  evidenceId: string
  kind: 'original' | 'derived'
  digest: string
  byteSize: string
  mediaType: string
  recipe: MediaDerivedRecipeDto | null
}

export type MediaAttachmentSelection = MediaSnapshotDto['attachments'][number]

export interface MediaInputs {
  batchId: string
  subjectIds: string[]
  versions: MediaInputVersion[]
  attachments: MediaAttachmentSelection[]
  context: MediaInputContextDto
  bytes: Buffer
  digest: Buffer
}

/** Integrity plus the complete interpreted schema, never a generic hash-and-cast. */
export function decodeMediaInputs(bytes: Buffer, expectedDigest: Buffer): MediaInputs {
  return decodeStored(() => mediaInputs(bytes, expectedDigest))
}

function mediaInputs(bytes: Buffer, expectedDigest: Buffer): MediaInputs {
  verifyBytes(bytes, expectedDigest)
  const manifest = strictJson(bytes.toString('utf8'))
  assertMediaInputManifest(manifest)
  if (canonicalMedia(manifest) !== bytes.toString('utf8')) {
    throw new Error('noncanonical_media_input_manifest')
  }
  return {
    batchId: manifest.batchId,
    context: manifest.context,
    subjectIds: manifest.subjectIds,
    versions: manifest.versions,
    attachments: manifest.attachments,
    bytes,
    digest: expectedDigest,
  }
}
