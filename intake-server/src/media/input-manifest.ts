import type { MediaDerivedRecipeDto, MediaSnapshotDto } from '@invimport/contracts'
import { assertMediaInputManifest, type MediaInputContextDto } from '@invimport/contracts/media'
import { canonical, strictJson } from '@invimport/contracts/json'
import { verifyBytes } from '#/digest.ts'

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
  context?: MediaInputContextDto
  bytes: Buffer
  digest: Buffer
}

/**
 * Media-v1 adds bounded integer pixels/pages without changing stock-v1 canonical bytes. A view's
 * straightening angle may be negative; safe integers keep the same text either way.
 */
export function canonicalMedia(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('media_requires_safe_integer_scalars')
    }
    return String(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalMedia).join(',')}]`
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const object = value as Record<string, unknown>
    const members = Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalMedia(object[key])}`)
    return `{${members.join(',')}}`
  }
  return canonical(value)
}

/** Integrity plus the complete interpreted schema, never a generic hash-and-cast. */
export function decodeMediaInputs(bytes: Buffer, expectedDigest: Buffer): MediaInputs {
  verifyBytes(bytes, expectedDigest)
  const manifest = strictJson(bytes.toString('utf8'))
  assertMediaInputManifest(manifest)
  if (canonicalMedia(manifest) !== bytes.toString('utf8')) {
    throw new Error('noncanonical_media_input_manifest')
  }
  return {
    batchId: manifest.batchId,
    ...(manifest.version === 'media-inputs/3' ? { context: manifest.context } : {}),
    subjectIds: manifest.subjectIds,
    versions: manifest.versions,
    attachments: manifest.attachments,
    bytes,
    digest: expectedDigest,
  }
}
