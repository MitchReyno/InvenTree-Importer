import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { EvidenceRegionDto } from '@invimport/contracts'
import type { MediaRenditionSize } from '@invimport/contracts/media'
import type { CaptureBinding } from '#/capture/model.ts'
import {
  mediaDecodeResults,
  mediaEvidence,
  mediaPreviewRenditions,
  mediaPreviews,
  mediaVersions,
} from './schema.ts'
import { versionRemovedSql } from './removal/removals.repository.ts'

export function selectBatchPreviews(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: mediaPreviews.id,
        version_id: mediaPreviews.versionId,
        page: mediaPreviews.page,
        width: mediaPreviews.width,
        height: mediaPreviews.height,
      })
      .from(mediaPreviews)
      .where(eq(mediaPreviews.batchId, batchId))
      .orderBy(asc(mediaPreviews.page)),
  )
}

/** The first ready preview of the earliest present item's original. */
export function selectFirstThumbnail(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        preview_id: mediaPreviews.id,
        label: mediaEvidence.label,
        width: mediaPreviews.width,
        height: mediaPreviews.height,
      })
      .from(mediaEvidence)
      .innerJoin(
        mediaVersions,
        and(eq(mediaVersions.evidenceId, mediaEvidence.id), eq(mediaVersions.kind, 'original')),
      )
      .innerJoin(mediaPreviews, eq(mediaPreviews.versionId, mediaVersions.id))
      .innerJoin(
        mediaDecodeResults,
        and(
          eq(mediaDecodeResults.commandId, mediaPreviews.commandId),
          eq(mediaDecodeResults.state, 'ready'),
        ),
      )
      .where(
        and(
          eq(mediaEvidence.batchId, batchId),
          sql.raw(`NOT ${versionRemovedSql('media_version')}`),
        ),
      )
      .orderBy(mediaEvidence.createdAt, mediaEvidence.id, mediaPreviews.page, mediaPreviews.id)
      .limit(1),
  )
}

export function selectPreviewDigest(client: PoolClient, batchId: string, previewId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ digest: mediaPreviews.blobDigest })
      .from(mediaPreviews)
      .where(and(eq(mediaPreviews.id, previewId), eq(mediaPreviews.batchId, batchId))),
  )
}

export function selectPreviewPage(
  client: PoolClient,
  batchId: string,
  versionId: string,
  page: number,
) {
  return client.query<{ id: string; width: number; height: number }>(
    `SELECT id, width, height FROM public.media_preview
          WHERE batch_id=$1 AND version_id=$2 AND page=$3`,
    [batchId, versionId, page],
  )
}

export function selectPreview(client: PoolClient, batchId: string, previewId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ digest: mediaPreviews.blobDigest, versionId: mediaPreviews.versionId })
      .from(mediaPreviews)
      .where(and(eq(mediaPreviews.id, previewId), eq(mediaPreviews.batchId, batchId))),
  )
}

export function selectRendition(client: PoolClient, previewId: string, size: MediaRenditionSize) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ digest: mediaPreviewRenditions.blobDigest })
      .from(mediaPreviewRenditions)
      .where(
        and(eq(mediaPreviewRenditions.previewId, previewId), eq(mediaPreviewRenditions.size, size)),
      ),
  )
}

/** Joined read: a photo view a session of this batch's job recorded, under the caller's account. */
export function selectSessionPhotoView(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  view: { jobId: string; attemptId: string; seq: string },
) {
  return client.query<{ payload: unknown }>(
    `SELECT o.payload FROM public.agent_session_outbox o
           JOIN public.agent_session s ON s.attempt_id=o.session_id
           JOIN public.processing_attempt a ON a.id=o.session_id
           JOIN public.processing_job j ON j.id=a.job_id
           JOIN public.command c ON c.id=a.command_id
          WHERE o.session_id=$1 AND o.seq=$2 AND o.kind='photo_view'
            AND s.session_lineage_id=$3 AND j.id=$3 AND j.batch_id=$4
            AND c.actor_id=$5 AND c.target_id=$6 AND c.target_context_id=$7`,
    [
      view.attemptId,
      view.seq,
      view.jobId,
      batchId,
      binding.actorId,
      binding.targetId,
      binding.targetContextId,
    ],
  )
}

/** Joined read: a Capture observation's region with the preview of its page. */
export function selectObservationRegion(
  client: PoolClient,
  batchId: string,
  observationId: string,
) {
  return client.query<{
    version_id: string
    page: number
    region: EvidenceRegionDto
    preview_id: string | null
  }>(
    `SELECT o.evidence_version_id AS version_id,o.page,o.region,
             (SELECT p.id FROM public.media_preview p
              WHERE p.batch_id=o.batch_id AND p.version_id=o.evidence_version_id AND p.page=o.page) AS preview_id
           FROM public.capture_evidence_observation o WHERE o.batch_id=$1 AND o.id=$2`,
    [batchId, observationId],
  )
}

export function insertPreview(client: PoolClient, preview: typeof mediaPreviews.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaPreviews).values(preview))
}

export function insertRendition(
  client: PoolClient,
  rendition: typeof mediaPreviewRenditions.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(mediaPreviewRenditions).values(rendition),
  )
}

/** Keeps a rendition already published for the page and size. */
export async function insertRenditionIfAbsent(
  client: PoolClient,
  rendition: {
    previewId: string
    batchId: string
    size: string
    width: number
    height: number
    blobDigest: Buffer
  },
) {
  await client.query(
    `INSERT INTO public.media_preview_rendition(preview_id, batch_id, size, width, height, blob_digest)
         VALUES($1, $2, $3, $4, $5, $6) ON CONFLICT (preview_id, size) DO NOTHING`,
    [
      rendition.previewId,
      rendition.batchId,
      rendition.size,
      rendition.width,
      rendition.height,
      rendition.blobDigest,
    ],
  )
}

/** A page's preview, by version and page. */
export async function selectPagePreview(pool: Pool, versionId: string, page: number) {
  const rows = await pool.query<{ digest: string; width: number; height: number }>(
    `SELECT encode(blob_digest,'hex') AS digest, width, height FROM public.media_preview
     WHERE version_id=$1 AND page=$2`,
    [versionId, page],
  )
  return rows.rows[0]
}

/** The page sizes of an evidence version's previews, by page. */
export function selectEvidencePreviews(client: PoolClient, batchId: string, versionId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        page: mediaPreviews.page,
        width: mediaPreviews.width,
        height: mediaPreviews.height,
      })
      .from(mediaPreviews)
      .where(and(eq(mediaPreviews.batchId, batchId), eq(mediaPreviews.versionId, versionId)))
      .orderBy(asc(mediaPreviews.page)),
  )
}

/** A version's page previews, by page. */
export function selectVersionPreviewPages(client: PoolClient, batchId: string, versionId: string) {
  return client.query<{
    id: string
    page: number
    width: number
    height: number
    digest: string
  }>(
    `SELECT id,page,width,height,encode(blob_digest,'hex') AS digest FROM public.media_preview
       WHERE batch_id=$1 AND version_id=$2 ORDER BY page`,
    [batchId, versionId],
  )
}
