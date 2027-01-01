import { Digest } from '@invimport/contracts'
import { id } from './plan.ts'

export interface MediaPlanEvidence {
  versionId: string
  evidenceId: string
  blobDigest: string
  byteSize: string
  mediaType: 'image/jpeg' | 'image/png' | 'application/pdf'
  kind: 'original' | 'derived'
  originalVersionId: string
  originalDigest: string
  recipeDigest: string | null
}

export interface AttachmentOperation extends MediaPlanEvidence {
  artifactKey: string
  stockOperationKey: string
  destination: 'stock_attachment'
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_media_plan')
  }
  if (Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) {
    throw new Error('invalid_media_plan')
  }
  return value as Record<string, unknown>
}

function digest(value: unknown) {
  if (typeof value !== 'string' || !new RegExp(Digest.pattern!).test(value)) {
    throw new Error('invalid_media_plan_digest')
  }
}

const evidenceKeys = [
  'versionId',
  'evidenceId',
  'blobDigest',
  'byteSize',
  'mediaType',
  'kind',
  'originalVersionId',
  'originalDigest',
  'recipeDigest',
] as const

function validateVersionFields(version: Record<string, unknown>) {
  id(version.versionId)
  id(version.evidenceId)
  id(version.originalVersionId)
  digest(version.blobDigest)
  digest(version.originalDigest)
  const validByteSize =
    typeof version.byteSize === 'string' &&
    /^[1-9][0-9]{0,7}$/.test(version.byteSize) &&
    BigInt(version.byteSize) <= 20971520n
  if (!validByteSize) {
    throw new Error('invalid_media_plan_size')
  }
  if (!['image/jpeg', 'image/png', 'application/pdf'].includes(String(version.mediaType))) {
    throw new Error('unsupported_attachment_type')
  }
  if (version.kind === 'original') {
    const sameOriginal =
      version.versionId === version.originalVersionId &&
      version.blobDigest === version.originalDigest
    if (!sameOriginal || version.recipeDigest !== null) {
      throw new Error('invalid_original_attachment')
    }
  } else if (version.kind === 'derived') {
    digest(version.recipeDigest)
    // A crop is a PNG and a page extract is a PDF.
    const made = version.mediaType === 'image/png' || version.mediaType === 'application/pdf'
    if (!made || version.versionId === version.originalVersionId) {
      throw new Error('invalid_derived_attachment')
    }
  } else {
    throw new Error('unsupported_attachment_kind')
  }
}

export function validateEvidence(value: unknown): MediaPlanEvidence {
  const version = record(value, evidenceKeys)
  validateVersionFields(version)
  return version as unknown as MediaPlanEvidence
}
