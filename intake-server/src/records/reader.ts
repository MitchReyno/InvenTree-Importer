import type { Pool } from 'pg'
import {
  lotLocationGroups,
  projectRecords,
  type BatchRecordsDto,
  type MediaSnapshotDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { captureRepository } from '#/capture/repository.ts'
import { type CaptureBinding } from '#/capture/model.ts'
import { currentImageSelections } from '#/media/image-selections.ts'
import { mediaSnapshot } from '#/media/read.ts'
import { readBatchMatch } from '#/processing/match/read.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import type { LockCapture } from '#/processing/capture.ts'
import { ProcessingError } from '#/processing/model.ts'
import { processingRepository } from '#/processing/repository.ts'

/**
 * Reads capture state, Processing (for each field's proposing step) and media (for group
 * locations). Processing that cannot be read leaves origins as the operator's, not a failure.
 */
export function recordsReader(
  pool: Pool,
  binding: CaptureBinding,
  processingConfig: ProcessingConfig | undefined,
  lockCapture: LockCapture,
  mediaEnabled: boolean,
) {
  const capture = captureRepository(pool, binding)
  const processing = processingConfig
    ? processingRepository(pool, processingConfig, lockCapture)
    : undefined

  return async (batchId: string): Promise<BatchRecordsDto> => {
    const snapshot = await capture.read(batchId)
    const [processingSnapshot, media] = await Promise.all([
      processing?.read(batchId).catch(unreadProcessing),
      mediaEnabled
        ? transaction(pool, async (client) => ({
            snapshot: await mediaSnapshot(client, binding, batchId),
            images: await currentImageSelections(client, batchId),
          }))
        : undefined,
    ])
    // Match only exists for `/7` batches; an earlier one keeps the Inventory step.
    const match =
      processingConfig && processingSnapshot?.pipeline === 'match'
        ? await readBatchMatch(pool, processingConfig, batchId).catch(unreadProcessing)
        : undefined
    return projectRecords({
      capture: snapshot,
      processing: processingSnapshot,
      lotGroups: media ? lotLocationGroups(media.snapshot.evidence) : null,
      ...(match ? { match } : {}),
      partImageLots: (media?.images ?? [])
        .filter((selection) => selection.images.some((image) => image.role === 'part_image'))
        .map((selection) => selection.lotId),
      datasheetSubjects: media ? datasheetSubjects(media.snapshot) : [],
    })
  }
}

/** Processing that cannot be read leaves origins as the operator's, not a failure. */
function unreadProcessing(error: unknown): undefined {
  if (error instanceof ProcessingError) {
    return undefined
  }
  throw error
}

/** Lots and Parts with a PDF selected as their Part attachment: a confirmed datasheet. */
function datasheetSubjects(media: MediaSnapshotDto) {
  const pdfs = new Set(
    media.evidence.flatMap((evidence) =>
      evidence.versions
        .filter((version) => version.media_type === 'application/pdf')
        .map((version) => version.id),
    ),
  )
  return media.attachments
    .filter(
      (selection) =>
        selection.mode === 'selected' &&
        selection.destination === 'part_attachment' &&
        selection.version_id !== null &&
        pdfs.has(selection.version_id),
    )
    .map((selection) => selection.subject_id)
}
