import type { PoolClient } from 'pg'
import type { MediaVersionDto } from '@invimport/contracts'
import { selectMediaBatch } from './batches.repository.ts'
import { selectBlobPage } from './blobs/blobs.repository.ts'
import {
  selectBatchVersions,
  selectBatchEvidenceLabels,
  selectEvidenceLabels,
  selectEvidenceVersion,
} from './evidence.repository.ts'
import { selectChosenFileDigests } from './groups.repository.ts'
import { selectEvidencePreviews } from './previews.repository.ts'

import {
  selectBatchRemovedVersions,
  selectBatchVersionBlobs,
  selectBatchVersionDigests,
  selectEvidenceDescription,
  selectEvidenceLabelRows,
  selectEvidenceNotes,
  selectEvidenceVersionSource,
  selectFigureSource,
  selectToolPage,
  selectVersionDigests,
  selectVersionLabels,
} from './evidence.repository.ts'
import { selectMediaRevisionText } from './batches.repository.ts'
import { selectVersionPreviewPages } from './previews.repository.ts'

export type { FigureSourceRow, ToolPageRow } from './evidence.repository.ts'

// Media's reads for other modules, which call them on their own client.

export function evidenceVersion(client: PoolClient, batchId: string, versionId: string) {
  return selectEvidenceVersion(client, batchId, versionId)
}

export function evidencePreviews(client: PoolClient, batchId: string, versionId: string) {
  return selectEvidencePreviews(client, batchId, versionId)
}

export function labelEvidence(client: PoolClient, evidenceIds: string[]) {
  return selectEvidenceLabels(client, evidenceIds)
}

export function labelBatchEvidence(client: PoolClient, batchId: string, evidenceIds: string[]) {
  return selectBatchEvidenceLabels(client, batchId, evidenceIds)
}

/** Every version of the batch as retained, with its recipe's bytes. */
export function batchVersions(client: PoolClient, batchId: string) {
  return selectBatchVersions(client, batchId)
}

export function mediaBatch(client: PoolClient, batchId: string) {
  return selectMediaBatch(client, batchId)
}

/** A file as chosen, with the original it was cut or cropped from, if it was. */
export interface ChosenFile {
  blobDigest: string
  kind: MediaVersionDto['kind']
  mediaType: MediaVersionDto['media_type']
  originalVersionId: string
  source: { versionId: string; blobDigest: string; byteSize: string } | null
}

type ChosenFileRow = Awaited<ReturnType<typeof selectChosenFileDigests>>[number]

function chosenFile(row: ChosenFileRow): ChosenFile | null {
  const { versionId, kind, mediaType, digest, sourceId, sourceDigest, sourceSize } = row
  if (!versionId || !kind || !mediaType || !digest) {
    return null
  }
  const source =
    sourceId && sourceDigest && sourceSize !== null
      ? { versionId: sourceId, blobDigest: sourceDigest.toString('hex'), byteSize: sourceSize }
      : null
  return {
    blobDigest: digest.toString('hex'),
    kind,
    mediaType,
    originalVersionId: sourceId ?? versionId,
    source,
  }
}

/** The file each Part and lot has as its attachment, by its ID; null for none. */
export async function chosenFiles(client: PoolClient, batchId: string) {
  const latest = await selectChosenFileDigests(client, batchId)
  return new Map<string, ChosenFile | null>(
    latest.map((row) => [row.subjectId, row.mode === 'selected' ? chosenFile(row) : null]),
  )
}

/** One page of retained blobs after `after`, in digest order. */
export function blobPage(client: PoolClient, after: Buffer, limit: number) {
  return selectBlobPage(client, after, limit)
}

/** The batch's removed versions. */
export function removedBatchVersions(client: PoolClient, batchId: string) {
  return selectBatchRemovedVersions(client, batchId)
}

/** Labels of these evidence items of the batch. */
export function evidenceLabelRows(client: PoolClient, batchId: string, evidenceIds: string[]) {
  return selectEvidenceLabelRows(client, batchId, evidenceIds)
}

/** The batch's media revision as text, if the batch has media. */
export function mediaRevisionText(client: PoolClient, batchId: string) {
  return selectMediaRevisionText(client, batchId)
}

/** A figure's source version, whether it is removed, and its page's preview size. */
export function figureSourceVersion(
  client: PoolClient,
  batchId: string,
  versionId: string,
  page: number,
) {
  return selectFigureSource(client, batchId, versionId, page)
}

/** A version's page previews, by page. */
export function versionPreviewPages(client: PoolClient, batchId: string, versionId: string) {
  return selectVersionPreviewPages(client, batchId, versionId)
}

/** A version of the evidence item, with its digest and media type. */
export function evidenceVersionSource(
  client: PoolClient,
  batchId: string,
  versionId: string,
  evidenceId: string,
) {
  return selectEvidenceVersionSource(client, batchId, versionId, evidenceId)
}

/** An evidence item's label and latest note. */
export function evidenceDescription(client: PoolClient, batchId: string, evidenceId: string) {
  return selectEvidenceDescription(client, batchId, evidenceId)
}

/** These versions of the batch, with their evidence and digest. */
export function versionDigests(client: PoolClient, batchId: string, versionIds: string[]) {
  return selectVersionDigests(client, batchId, versionIds)
}

/** Every version of the batch with its evidence item's label. */
export function versionLabels(client: PoolClient, batchId: string) {
  return selectVersionLabels(client, batchId)
}

/** Every version of the batch with its evidence and digest. */
export function batchVersionDigests(client: PoolClient, batchId: string) {
  return selectBatchVersionDigests(client, batchId)
}

/** These evidence notes of the batch. */
export function evidenceNotes(client: PoolClient, batchId: string, noteIds: string[]) {
  return selectEvidenceNotes(client, batchId, noteIds)
}

/** A version's page for the image tools: its preview, preview size and whether it is removed. */
export function toolPage(client: PoolClient, batchId: string, versionId: string, page: number) {
  return selectToolPage(client, batchId, versionId, page)
}

/** Every version of the batch with its evidence and blob digest. */
export function batchVersionBlobs(client: PoolClient, batchId: string) {
  return selectBatchVersionBlobs(client, batchId)
}
