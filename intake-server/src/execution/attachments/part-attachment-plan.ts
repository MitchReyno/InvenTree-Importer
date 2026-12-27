import { canonical } from '@invimport/contracts/json'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { wholeDocument } from '#/execution/effects/manufacturer-datasheets.ts'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import {
  logicalEffectKey,
  type EffectOperation,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'

export interface PartTransfer {
  artifactKey: string
  partSubjectId: string
  destinationKey: string
  part: string | null
  partOperationKey: string | null
  version: MediaPlanEvidence
  /** `/5` only: what a new Part's PDF is attached as; null for a file with no such role. */
  comment?: string | null
  prior: null | {
    runId: string
    operationKey: string
    intentId: string
    pk: string
    artifactKey: string
  }
}

export function partTransferKey(
  transfer: Pick<PartTransfer, 'partSubjectId' | 'destinationKey' | 'version'>,
) {
  return logicalEffectKey(
    transfer.partSubjectId,
    'part_attachment',
    canonical({
      destinationKey: transfer.destinationKey,
      versionId: transfer.version.versionId,
      digest: transfer.version.blobDigest,
    }),
  )
}

export function partTransferEffects(transfers: readonly PartTransfer[]): EffectOperation[] {
  return transfers
    .filter((transfer) => transfer.prior === null)
    .map((transfer) => ({
      operationKey: partTransferKey(transfer),
      partSubjectId: transfer.partSubjectId,
      kind: 'part_attachment',
      dependencies: transfer.partOperationKey ? [transfer.partOperationKey] : [],
      input: {
        artifact_key: transfer.artifactKey,
        version_id: transfer.version.versionId,
        blob_sha256: transfer.version.blobDigest,
        byte_size: transfer.version.byteSize,
        media_type: transfer.version.mediaType,
        destination_key: transfer.destinationKey,
        ...(transfer.comment ? { comment: transfer.comment } : {}),
      },
    }))
}

/** The whole document beside a Part's extract is a second file, with its own artifact. */
export function fullDocumentArtifactKey(selectionId: string) {
  return logicalEffectKey(selectionId, 'full_document')
}

/**
 * Whether each of a `/5` plan's files is attached as what it is: a new Part's PDF as its datasheet,
 * the whole document as such beside the pages cut from it, unless it is too large, and any other
 * file with no role.
 */
export function transferCommentsHold(
  transfers: readonly PartTransfer[],
  bound: (subjectId: string) => boolean,
  evidence: ReadonlyMap<string, MediaPlanEvidence>,
) {
  return transfers.every((transfer) => {
    const { comment, version, partSubjectId } = transfer
    if (!bound(partSubjectId) || version.mediaType !== 'application/pdf') {
      return comment === null
    }
    const others = transfers.filter(
      (item) => item !== transfer && item.destinationKey === transfer.destinationKey,
    )
    if (comment === FULL_DATASHEET_COMMENT) {
      return others.some(
        (item) =>
          item.comment === DATASHEET_COMMENT &&
          item.version.originalVersionId === version.versionId,
      )
    }
    const wholes = others.filter((item) => item.comment === FULL_DATASHEET_COMMENT)
    return (
      comment === DATASHEET_COMMENT &&
      !others.some((item) => item.comment === DATASHEET_COMMENT) &&
      wholes.length === (wholeDocument(version, evidence.values()) === 'beside' ? 1 : 0)
    )
  })
}

export function partDestinationKey(
  subjectId: string,
  part: string | null,
  binding: PartBinding | undefined,
) {
  if (binding) {
    return `created:${subjectId}:${binding.specDigest}`
  }
  if (part === null) {
    throw new Error('part_attachment_destination_missing')
  }
  return `existing:${part}`
}
