import type { PoolClient } from 'pg'
import { and, asc, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { captureEvidenceObservations, captureLotEvidenceObservations } from '#/capture/schema.ts'
import type { RetainedVersion } from './pins.repository.ts'
import { versionRemovedSql } from './removal/removals.repository.ts'
import {
  mediaBlobs,
  mediaDecodeCommands,
  mediaDecodeResults,
  mediaEvidence,
  mediaEvidenceNotes,
  mediaVersions,
} from './schema.ts'

export function countBatchEvidence(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: count() })
      .from(mediaEvidence)
      .where(eq(mediaEvidence.batchId, batchId)),
  )
}

export function insertEvidence(client: PoolClient, evidence: typeof mediaEvidence.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaEvidence).values(evidence))
}

export function insertVersion(client: PoolClient, version: typeof mediaVersions.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaVersions).values(version))
}

export function selectPinnedVersionFacts(
  client: PoolClient,
  batchId: string,
  versionIds: string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        versionId: mediaVersions.id,
        evidenceId: mediaVersions.evidenceId,
        kind: mediaVersions.kind,
        digest: mediaVersions.blobDigest,
        byteSize: mediaBlobs.byteSize,
        mediaType: mediaVersions.mediaType,
        recipeBytes: mediaVersions.recipeBytes,
        recipeDigest: mediaVersions.recipeDigest,
      })
      .from(mediaVersions)
      .innerJoin(mediaBlobs, eq(mediaVersions.blobDigest, mediaBlobs.digest))
      .where(and(eq(mediaVersions.batchId, batchId), inArray(mediaVersions.id, versionIds)))
      .orderBy(asc(mediaVersions.id)),
  )
}

export function selectReadyVersions(client: PoolClient, batchId: string, versionIds: string[]) {
  return client.query<RetainedVersion>(
    `SELECT v.id,v.evidence_id,v.kind,v.blob_digest,b.byte_size,v.media_type,
            v.source_version_id,v.recipe_digest
     FROM public.media_version v JOIN public.media_blob b ON b.digest=v.blob_digest
     JOIN public.media_decode_command c ON
       (v.kind='original' AND c.version_id=v.id AND c.derivation_id IS NULL)
       OR (v.kind='derived' AND c.derivation_id=v.id)
     JOIN public.media_decode_result r ON r.command_id=c.id AND r.state='ready'
     WHERE v.batch_id=$1 AND v.id=ANY($2::uuid[])`,
    [batchId, versionIds],
  )
}

export function selectRetainedImageVersion(
  client: PoolClient,
  batchId: string,
  evidenceId: string,
  versionId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaVersions.id })
      .from(mediaVersions)
      .where(
        and(
          eq(mediaVersions.batchId, batchId),
          eq(mediaVersions.evidenceId, evidenceId),
          eq(mediaVersions.id, versionId),
          inArray(mediaVersions.mediaType, ['image/png', 'image/jpeg']),
        ),
      ),
  )
}

export function insertEvidenceNote(
  client: PoolClient,
  note: typeof mediaEvidenceNotes.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaEvidenceNotes).values(note))
}

/** Each evidence item's newest note. */
export function selectLatestEvidenceNotes(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaEvidenceNotes.evidenceId])
      .from(mediaEvidenceNotes)
      .where(eq(mediaEvidenceNotes.batchId, batchId))
      .orderBy(asc(mediaEvidenceNotes.evidenceId), desc(mediaEvidenceNotes.revision)),
  )
}

export function selectVersionEvidence(client: PoolClient, batchId: string, versionId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ evidenceId: mediaVersions.evidenceId })
      .from(mediaVersions)
      .where(and(eq(mediaVersions.batchId, batchId), eq(mediaVersions.id, versionId))),
  )
}

export function selectNoteIds(client: PoolClient, batchId: string, evidenceIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidenceNotes.id })
      .from(mediaEvidenceNotes)
      .where(
        and(
          eq(mediaEvidenceNotes.batchId, batchId),
          inArray(mediaEvidenceNotes.evidenceId, evidenceIds),
        ),
      ),
  )
}

export function selectBatchEvidenceIds(client: PoolClient, batchId: string, ids: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id })
      .from(mediaEvidence)
      .where(and(eq(mediaEvidence.batchId, batchId), inArray(mediaEvidence.id, ids))),
  )
}

/** An approval pin on any version of the items, if one exists. */
export function selectApprovalPinOfEvidence(
  client: PoolClient,
  batchId: string,
  evidenceIds: string[],
) {
  return client.query(
    `SELECT 1 FROM public.media_approval_pin p
     JOIN public.media_version v ON v.id=p.version_id AND v.batch_id=p.batch_id
     WHERE p.batch_id=$1 AND v.evidence_id = ANY($2::uuid[]) LIMIT 1`,
    [batchId, evidenceIds],
  )
}

export function selectOriginalVersions(client: PoolClient, batchId: string, evidenceIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ evidenceId: mediaVersions.evidenceId, versionId: mediaVersions.id })
      .from(mediaVersions)
      .where(
        and(
          eq(mediaVersions.batchId, batchId),
          eq(mediaVersions.kind, 'original'),
          inArray(mediaVersions.evidenceId, evidenceIds),
        ),
      )
      .orderBy(asc(mediaVersions.evidenceId), asc(mediaVersions.createdAt)),
  )
}

export function selectEvidenceId(client: PoolClient, batchId: string, evidenceId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id })
      .from(mediaEvidence)
      .where(and(eq(mediaEvidence.batchId, batchId), eq(mediaEvidence.id, evidenceId))),
  )
}

export function selectBatchEvidence(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id, label: mediaEvidence.label })
      .from(mediaEvidence)
      .where(eq(mediaEvidence.batchId, batchId))
      .orderBy(asc(mediaEvidence.createdAt), asc(mediaEvidence.id)),
  )
}

export function selectBatchVersions(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: mediaVersions.id,
        evidence_id: mediaVersions.evidenceId,
        kind: mediaVersions.kind,
        blob_digest: mediaVersions.blobDigest,
        media_type: mediaVersions.mediaType,
        recipe_bytes: mediaVersions.recipeBytes,
        recipe_digest: mediaVersions.recipeDigest,
        byte_size: mediaBlobs.byteSize,
        state: mediaDecodeResults.state,
        decoder_build: mediaDecodeResults.decoderBuild,
      })
      .from(mediaVersions)
      .innerJoin(mediaBlobs, eq(mediaBlobs.digest, mediaVersions.blobDigest))
      .leftJoin(
        mediaDecodeCommands,
        or(
          and(
            eq(mediaVersions.kind, 'original'),
            eq(mediaDecodeCommands.versionId, mediaVersions.id),
            isNull(mediaDecodeCommands.derivationId),
          ),
          and(
            eq(mediaVersions.kind, 'derived'),
            eq(mediaDecodeCommands.derivationId, mediaVersions.id),
          ),
        ),
      )
      .leftJoin(mediaDecodeResults, eq(mediaDecodeResults.commandId, mediaDecodeCommands.id))
      .where(eq(mediaVersions.batchId, batchId))
      .orderBy(asc(mediaVersions.createdAt), asc(mediaVersions.id)),
  )
}

/** Joined read: lots that active Capture observations link to each item's versions. */
export function selectObservationLinks(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinct({
        evidence_id: mediaVersions.evidenceId,
        subject_id: captureLotEvidenceObservations.lotId,
      })
      .from(captureLotEvidenceObservations)
      .innerJoin(
        captureEvidenceObservations,
        eq(captureEvidenceObservations.id, captureLotEvidenceObservations.evidenceObservationId),
      )
      .innerJoin(mediaVersions, eq(mediaVersions.id, captureEvidenceObservations.evidenceVersionId))
      .where(
        and(
          eq(captureLotEvidenceObservations.batchId, batchId),
          eq(captureLotEvidenceObservations.status, 'active'),
          eq(captureEvidenceObservations.status, 'active'),
        ),
      )
      .orderBy(asc(mediaVersions.evidenceId), asc(captureLotEvidenceObservations.lotId)),
  )
}

/** The media type of each present item's original. */
export function selectOriginalMediaTypes(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ mediaType: mediaVersions.mediaType })
      .from(mediaEvidence)
      .innerJoin(
        mediaVersions,
        and(eq(mediaVersions.evidenceId, mediaEvidence.id), eq(mediaVersions.kind, 'original')),
      )
      .where(
        and(
          eq(mediaEvidence.batchId, batchId),
          sql.raw(`NOT ${versionRemovedSql('media_version')}`),
        ),
      ),
  )
}

export function selectVersionDigest(client: PoolClient, batchId: string, versionId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ digest: mediaVersions.blobDigest })
      .from(mediaVersions)
      .where(and(eq(mediaVersions.id, versionId), eq(mediaVersions.batchId, batchId))),
  )
}

/** Whether the version's evidence item is removed now. */
export function selectVersionRemoved(client: PoolClient, batchId: string, versionId: string) {
  return client.query<{ removed: boolean }>(
    `SELECT ${versionRemovedSql('v')} AS removed FROM public.media_version v
          WHERE v.batch_id=$1 AND v.id=$2`,
    [batchId, versionId],
  )
}

/** The batch's evidence version, if it exists. */
export function selectEvidenceVersion(client: PoolClient, batchId: string, versionId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({ id: mediaVersions.id })
      .from(mediaVersions)
      .where(and(eq(mediaVersions.batchId, batchId), eq(mediaVersions.id, versionId))),
  )
}

/** Labels of these evidence items, wherever they live. */
export function selectEvidenceLabels(client: PoolClient, evidenceIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id, label: mediaEvidence.label })
      .from(mediaEvidence)
      .where(inArray(mediaEvidence.id, evidenceIds)),
  )
}

/** Labels of these evidence items of the batch. */
export function selectBatchEvidenceLabels(
  client: PoolClient,
  batchId: string,
  evidenceIds: string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id, label: mediaEvidence.label })
      .from(mediaEvidence)
      .where(and(eq(mediaEvidence.batchId, batchId), inArray(mediaEvidence.id, evidenceIds))),
  )
}

/** The batch's removed versions. */
export function selectBatchRemovedVersions(client: PoolClient, batchId: string) {
  return client.query<{ id: string }>(
    `SELECT v.id FROM public.media_version v WHERE v.batch_id=$1 AND ${versionRemovedSql('v')}`,
    [batchId],
  )
}

/** Labels of these evidence items of the batch. */
export function selectEvidenceLabelRows(
  client: PoolClient,
  batchId: string,
  evidenceIds: string[],
) {
  return client.query<{ id: string; label: string }>(
    'SELECT id,label FROM public.media_evidence WHERE batch_id=$1 AND id=ANY($2::uuid[])',
    [batchId, evidenceIds],
  )
}

/** A figure's source version, whether it is removed, and its page's preview size. */
export function selectFigureSource(
  client: PoolClient,
  batchId: string,
  versionId: string,
  page: number,
) {
  return client.query<FigureSourceRow>(
    `SELECT v.id, v.evidence_id, encode(v.blob_digest,'hex') AS sha256,
       ${versionRemovedSql('v')} AS removed,
       p.width AS preview_width, p.height AS preview_height
     FROM public.media_version v
     LEFT JOIN public.media_preview p ON p.version_id=v.id AND p.page=$3
     WHERE v.batch_id=$1 AND v.id=$2`,
    [batchId, versionId, page],
  )
}

/** A version of the evidence item, with its digest and media type. */
export function selectEvidenceVersionSource(
  client: PoolClient,
  batchId: string,
  versionId: string,
  evidenceId: string,
) {
  return client.query<{ sha256: string; media_type: string }>(
    "SELECT encode(blob_digest,'hex') AS sha256, media_type FROM media_version WHERE batch_id=$1 AND id=$2 AND evidence_id=$3",
    [batchId, versionId, evidenceId],
  )
}

/** An evidence item's label and latest note. */
export function selectEvidenceDescription(client: PoolClient, batchId: string, evidenceId: string) {
  return client.query<{ label: string; note: string | null }>(
    `SELECT e.label,
         (SELECT n.text FROM public.media_evidence_note n WHERE n.evidence_id=e.id
          ORDER BY n.revision DESC LIMIT 1) AS note
       FROM public.media_evidence e WHERE e.batch_id=$1 AND e.id=$2`,
    [batchId, evidenceId],
  )
}

/** These versions of the batch, with their evidence and digest. */
export function selectVersionDigests(client: PoolClient, batchId: string, versionIds: string[]) {
  return client.query<{ id: string; evidence_id: string; sha256: string }>(
    `SELECT id, evidence_id, encode(blob_digest,'hex') AS sha256 FROM public.media_version
             WHERE batch_id=$1 AND id = ANY($2::uuid[])`,
    [batchId, versionIds],
  )
}

/** Every version of the batch with its evidence item's label. */
export function selectVersionLabels(client: PoolClient, batchId: string) {
  return client.query<{ version_id: string; evidence_id: string; label: string }>(
    `SELECT v.id AS version_id, v.evidence_id, e.label
       FROM public.media_version v JOIN public.media_evidence e ON e.id=v.evidence_id
      WHERE v.batch_id=$1`,
    [batchId],
  )
}

/** Every version of the batch with its evidence and digest. */
export function selectBatchVersionDigests(client: PoolClient, batchId: string) {
  return client.query<{ versionId: string; evidenceId: string; digest: string }>(
    `SELECT id AS "versionId", evidence_id AS "evidenceId", encode(blob_digest,'hex') AS digest
       FROM public.media_version WHERE batch_id=$1`,
    [batchId],
  )
}

/** These evidence notes of the batch. */
export function selectEvidenceNotes(client: PoolClient, batchId: string, noteIds: string[]) {
  return client.query<{ id: string; evidence_id: string; text: string }>(
    `SELECT id, evidence_id, text FROM public.media_evidence_note
      WHERE batch_id=$1 AND id = ANY($2::uuid[])`,
    [batchId, noteIds],
  )
}

/** A version's page for the image tools: its preview, preview size and whether it is removed. */
export function selectToolPage(
  client: PoolClient,
  batchId: string,
  versionId: string,
  page: number,
) {
  return client.query<ToolPageRow>(
    `SELECT v.evidence_id, v.kind, encode(v.blob_digest,'hex') AS version_digest,
       ${versionRemovedSql('v')} AS removed,
       p.width, p.height, encode(p.blob_digest,'hex') AS preview_digest,
       b.byte_size::text AS preview_bytes
     FROM public.media_version v
     LEFT JOIN public.media_preview p ON p.version_id=v.id AND p.page=$3
     LEFT JOIN public.media_blob b ON b.digest=p.blob_digest
     WHERE v.batch_id=$1 AND v.id=$2`,
    [batchId, versionId, page],
  )
}

/** Every version of the batch with its evidence and blob digest. */
export function selectBatchVersionBlobs(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        versionId: mediaVersions.id,
        evidenceId: mediaVersions.evidenceId,
        blobDigest: mediaVersions.blobDigest,
      })
      .from(mediaVersions)
      .where(eq(mediaVersions.batchId, batchId)),
  )
}

export interface FigureSourceRow {
  id: string
  evidence_id: string
  sha256: string
  removed: boolean
  preview_width: number | null
  preview_height: number | null
}

export interface ToolPageRow {
  evidence_id: string
  kind: 'original' | 'derived'
  version_digest: string
  removed: boolean
  width: number | null
  height: number | null
  preview_digest: string | null
  preview_bytes: string | null
}
