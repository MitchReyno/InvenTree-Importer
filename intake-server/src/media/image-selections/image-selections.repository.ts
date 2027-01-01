import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { mediaImageSelectionItems, mediaImageSelections } from '#/media/schema.ts'
import type { DecodeState, ImageRole } from './image-selection-model.ts'

export interface CurrentImageRow {
  lot_id: string
  revision: string
  role: ImageRole | null
  position: number | null
  derivation_id: string | null
  evidence_id: string | null
  recipe_bytes: Buffer | null
  recipe_digest: Buffer | null
  state: DecodeState | null
}

/** A lot that cleared its images has one row with no image. */
export interface ChosenImageRow {
  lot_id: string
  role: ImageRole | null
  version_id: string | null
  digest: Buffer | null
}

const CURRENT_IMAGE_SELECTIONS_SQL = `
  WITH latest AS (
    SELECT DISTINCT ON (s.subject_id) s.id, s.batch_id, s.subject_id, s.revision
    FROM public.media_image_selection s
    WHERE s.batch_id = $1
    ORDER BY s.subject_id, s.revision DESC
  )
  SELECT l.subject_id AS lot_id,
         l.revision::text AS revision,
         i.role,
         i.position,
         i.derivation_id,
         d.evidence_id,
         d.recipe_bytes,
         d.recipe_digest,
         r.state
  FROM latest l
  LEFT JOIN public.media_image_selection_item i
    ON i.batch_id = l.batch_id AND i.selection_id = l.id
  LEFT JOIN public.media_derivation d
    ON d.batch_id = i.batch_id AND d.id = i.derivation_id
  LEFT JOIN public.media_decode_command c
    ON c.derivation_id = d.id
  LEFT JOIN public.media_decode_result r
    ON r.command_id = c.id
  ORDER BY l.subject_id, i.position`

export function selectCurrentImageSelections(client: PoolClient, batchId: string) {
  return client.query<CurrentImageRow>(CURRENT_IMAGE_SELECTIONS_SQL, [batchId])
}

/** Each lot's chosen images with their bytes' digest, null until the crop is made. */
export function selectChosenImages(client: PoolClient, batchId: string) {
  return client.query<ChosenImageRow>(
    `SELECT l.subject_id AS lot_id, i.role, i.derivation_id AS version_id, v.blob_digest AS digest
     FROM (
       SELECT DISTINCT ON (s.subject_id) s.id, s.batch_id, s.subject_id
       FROM public.media_image_selection s
       WHERE s.batch_id = $1
       ORDER BY s.subject_id, s.revision DESC
     ) l
     LEFT JOIN public.media_image_selection_item i
       ON i.batch_id = l.batch_id AND i.selection_id = l.id
     LEFT JOIN public.media_version v
       ON v.batch_id = i.batch_id AND v.id = i.derivation_id
     ORDER BY l.subject_id, i.position`,
    [batchId],
  )
}

export function insertImageSelection(
  client: PoolClient,
  selection: typeof mediaImageSelections.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaImageSelections).values(selection))
}

export function insertImageSelectionItems(
  client: PoolClient,
  items: (typeof mediaImageSelectionItems.$inferInsert)[],
) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaImageSelectionItems).values(items))
}
