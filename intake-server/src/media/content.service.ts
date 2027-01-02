import { prepareMediaTransaction } from './transaction.ts'
import type { Pool } from 'pg'
import { scopedBatchInTransaction } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { transaction } from '#/db/database.ts'
import { selectVersionDigest, selectVersionRemoved } from './evidence.repository.ts'
import {
  selectObservationRegion,
  selectPreview,
  selectPreviewDigest,
  selectPreviewPage,
  selectRendition,
  selectSessionPhotoView,
} from './previews.repository.ts'
import {
  selectProposalFigureRender,
  selectProposalImageRender,
  selectQuestionFigureRender,
} from './figure-renders/figure-renders.repository.ts'
import { observationCropRevision, type MediaRenditionSize } from '@invimport/contracts/media'
import type { BlobStore } from './blobs/blob-store.service.ts'
import { validate, type SessionPhotoViewDto } from '@invimport/contracts'
import { photoViewCache, regionCropCache } from './region-crops.ts'
import { requirePresentVersion } from './removal/removal.service.ts'

/** Object authorization precedes every private-byte read; hashes are never capabilities. */
export function mediaContent(pool: Pool, binding: CaptureBinding, store: BlobStore) {
  async function lookup(batchId: string, resourceId: string, kind: 'version' | 'preview') {
    const digest = await transaction(pool, async (client) => {
      await prepareMediaTransaction(client)
      await scopedBatchInTransaction(client, binding, batchId)
      const rows =
        kind === 'version'
          ? await selectVersionDigest(client, batchId, resourceId)
          : await selectPreviewDigest(client, batchId, resourceId)
      if (!rows.length) {
        fail('not_found', 404)
      }
      if (kind === 'version') {
        await requirePresentVersion(client, batchId, resourceId)
      }
      return rows[0].digest.toString('hex')
    })
    // Immutable retained version/preview references keep this exact blob ineligible for GC.
    return store.read(digest)
  }

  /**
   * A photo view of a session in this batch of the caller's account, with its version's page
   * preview; not found when the version was removed or the view isn't the session's.
   */
  async function photoViewSource(
    batchId: string,
    view: { jobId: string; attemptId: string; seq: string },
  ) {
    return transaction(pool, async (client) => {
      await prepareMediaTransaction(client)
      await scopedBatchInTransaction(client, binding, batchId)
      const rows = await selectSessionPhotoView(client, binding, batchId, view)
      if (!rows.rows[0]) {
        fail('not_found', 404)
      }
      validate('SessionPhotoView', rows.rows[0].payload)
      const recorded = rows.rows[0].payload as SessionPhotoViewDto
      const removed = await selectVersionRemoved(client, batchId, recorded.version_id)
      const pages = await selectPreviewPage(client, batchId, recorded.version_id, recorded.page)
      if (removed.rows[0]?.removed !== false || !pages.rows[0]) {
        fail('not_found', 404)
      }
      return { recorded, preview: pages.rows[0] }
    })
  }

  return {
    original(batchId: string, versionId: string) {
      return lookup(batchId, versionId, 'version')
    },

    /**
     * Authorized handle for a page preview at a display size, without reading the blob bytes.
     * Enforces scope, removal rules and rendition fallback identically to `preview`; callers
     * can only verify or read the exact authorized digest via the returned closures.
     */
    async previewMeta(batchId: string, previewId: string, size: MediaRenditionSize | 'full') {
      const found = await transaction(pool, async (client) => {
        await prepareMediaTransaction(client)
        await scopedBatchInTransaction(client, binding, batchId)
        const pages = await selectPreview(client, batchId, previewId)
        if (!pages.length) {
          fail('not_found', 404)
        }
        // A removed item keeps only its thumbnail, for Deleted files and the delete dialog.
        if (size !== 'thumb') {
          await requirePresentVersion(client, batchId, pages[0].versionId)
        }
        if (size !== 'full') {
          const sized = await selectRendition(client, previewId, size)
          if (sized.length) {
            return { digest: sized[0].digest.toString('hex'), rendition: true }
          }
        }
        return { digest: pages[0].digest.toString('hex'), rendition: false }
      })
      return {
        digest: found.digest,
        rendition: found.rendition,
        verify: () => store.verify(found.digest),
        readBytes: () => store.read(found.digest),
      }
    },

    /**
     * A page preview at a display size. A size without a rendition, before backfill or for a
     * small page, is served by the full page; `rendition` says which bytes were returned.
     */
    async preview(batchId: string, previewId: string, size: MediaRenditionSize | 'full') {
      const found = await this.previewMeta(batchId, previewId, size)
      return {
        digest: found.digest,
        rendition: found.rendition,
        bytes: await found.readBytes(),
      }
    },

    /**
     * A recorded photo view recut from the same page preview, at a display size of what was
     * delivered, or at the delivered size as PNG. The delivered image was encoded once more, so
     * this is a reconstruction of it.
     */
    async photoViewCrop(
      batchId: string,
      view: { jobId: string; attemptId: string; seq: string },
      cacheDir: string,
      size: MediaRenditionSize | 'full' = 'full',
    ) {
      const { recorded, preview } = await photoViewSource(batchId, view)

      const page = () => lookup(batchId, preview.id, 'preview')

      const region = recorded.region
      if (
        region &&
        (region.x + region.width > preview.width || region.y + region.height > preview.height)
      ) {
        // The page was re-rendered at another size; the recorded region no longer applies.
        fail('region_preview_mismatch', 409)
      }

      const cut = async () =>
        region
          ? (
              await regionCropCache(cacheDir).crop(
                { versionId: recorded.version_id, page: recorded.page },
                {
                  kind: 'pixels',
                  ...region,
                  source_width: preview.width,
                  source_height: preview.height,
                },
                page,
              )
            ).bytes
          : await page()

      return photoViewCache(cacheDir).image(
        {
          versionId: recorded.version_id,
          page: recorded.page,
          region,
          pageSize: { width: preview.width, height: preview.height },
          delivered: recorded.delivered,
        },
        cut,
        size,
      )
    },

    /**
     * A question figure's rendered view or thumbnail, under the session history's scope: the
     * question must belong to this batch's job and actor. A removed photo or an unknown figure is
     * not found; a render still queued, one that failed or one no longer kept is a conflict
     * naming which.
     */
    async questionFigure(
      batchId: string,
      figure: { jobId: string; questionId: string; index: number },
      size: 'view' | 'thumb',
    ) {
      const digest = await transaction(pool, async (client) => {
        await prepareMediaTransaction(client)
        await scopedBatchInTransaction(client, binding, batchId)
        const rows = await selectQuestionFigureRender(client, binding, batchId, figure, size)
        const found = rows.rows[0]
        if (!found || found.removed) {
          fail('not_found', 404)
        }
        if (found!.state === 'queued') {
          fail('figure_preparing', 409)
        }
        // A view whose request is gone keeps no recipe to render from, so it is not made again.
        if (found!.state === 'failed' || found!.state === null) {
          fail('figure_render_failed', 409)
        }
        return found!.digest!
      })
      return { bytes: await store.read(digest), mediaType: 'image/webp' as const }
    },

    /** The app's rendering of an Images proposal's crop, under the batch's scope. */
    async proposalImage(
      batchId: string,
      crop: { proposalId: string; index: number },
      size: 'view' | 'thumb',
    ) {
      const digest = await transaction(pool, async (client) => {
        await prepareMediaTransaction(client)
        await scopedBatchInTransaction(client, binding, batchId)
        const rows = await selectProposalImageRender(client, batchId, crop, size)
        const found = rows.rows[0]
        if (!found || found.removed) {
          fail('not_found', 404)
        }
        if (found!.state === 'queued') {
          fail('figure_preparing', 409)
        }
        if (found!.state === 'failed' || found!.state === null) {
          fail('figure_render_failed', 409)
        }
        return found!.digest!
      })
      return { bytes: await store.read(digest), mediaType: 'image/webp' as const }
    },

    /** The app's rendering of a field question's figure, under the batch's scope. */
    async proposalFigure(
      batchId: string,
      figure: { proposalId: string; field: string; index: number },
      size: 'view' | 'thumb',
    ) {
      const digest = await transaction(pool, async (client) => {
        await prepareMediaTransaction(client)
        await scopedBatchInTransaction(client, binding, batchId)
        const rows = await selectProposalFigureRender(client, batchId, figure, size)
        const found = rows.rows[0]
        if (!found || found.removed) {
          fail('not_found', 404)
        }
        if (found!.state === 'queued') {
          fail('figure_preparing', 409)
        }
        if (found!.state === 'failed' || found!.state === null) {
          fail('figure_render_failed', 409)
        }
        return found!.digest!
      })
      return { bytes: await store.read(digest), mediaType: 'image/webp' as const }
    },

    /**
     * An observation's region at a display size. A `rev` naming a region other than the current
     * one is refused, so a page never shows a stale crop under a new revision or vice versa.
     */
    async observationCrop(
      batchId: string,
      observationId: string,
      cacheDir: string,
      size: MediaRenditionSize | 'full' = 'full',
      rev?: string,
    ) {
      const found = await transaction(pool, async (client) => {
        await prepareMediaTransaction(client)
        await scopedBatchInTransaction(client, binding, batchId)
        const rows = await selectObservationRegion(client, batchId, observationId)
        const observation = rows.rows[0]
        if (observation) {
          await requirePresentVersion(client, batchId, observation.version_id)
        }
        return observation
      })
      if (!found || found.region.kind !== 'pixels' || !found.preview_id) {
        fail('not_found', 404)
      }
      if (
        rev !== undefined &&
        rev !== observationCropRevision(found.version_id, found.page, found.region)
      ) {
        fail('region_revision_conflict', 409)
      }
      const previewId = found.preview_id
      return regionCropCache(cacheDir).crop(
        { versionId: found.version_id, page: found.page },
        found.region,
        () => lookup(batchId, previewId, 'preview'),
        size,
      )
    },
  }
}
