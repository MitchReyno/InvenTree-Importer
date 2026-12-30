import { eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { versionRemovedSql } from '#/media/removal/removals.repository.ts'
import { NEWEST_FOR_LOT } from './lot-order.ts'
import type { CropRow } from './model.ts'
import { processingProposals } from './schema.ts'

export function insertProposal(client: PoolClient, row: typeof processingProposals.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingProposals).values(row))
}

export function insertProposalMatch(
  client: PoolClient,
  proposalId: string,
  proposalSubjectId: string,
  outcome: string,
  toString: string,
) {
  return client.query(
    `INSERT INTO public.processing_proposal_match(proposal_id,lot_id,outcome_revision,identity_revision,binding)
     VALUES ($1,$2,$3,$4,public.processing_match_binding($2))`,
    [proposalId, proposalSubjectId, outcome, toString],
  )
}

export function insertProposalImage(
  client: PoolClient,
  proposalId: string,
  index: number,
  batchId: string,
  imageRecipeSourceVersionId: string,
  imageRecipePage: number,
  figureRecipeDigest: NonSharedBuffer,
) {
  return client.query(
    `INSERT INTO public.processing_proposal_image(
         proposal_id, image_index, batch_id, version_id, page, recipe_digest)
       VALUES($1,$2,$3,$4,$5,$6)`,
    [proposalId, index, batchId, imageRecipeSourceVersionId, imageRecipePage, figureRecipeDigest],
  )
}

/** One field-question figure of an Examine record. */
export interface ProposalFigureRow {
  proposalId: string
  field: string
  index: number
  batchId: string
  versionId: string
  page: number
  recipeDigest: NonSharedBuffer
}

export function insertProposalFigure(client: PoolClient, row: ProposalFigureRow) {
  return client.query(
    `INSERT INTO public.processing_proposal_figure(
         proposal_id, field, figure_index, batch_id, version_id, page, recipe_digest)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [row.proposalId, row.field, row.index, row.batchId, row.versionId, row.page, row.recipeDigest],
  )
}

/** Each stored field-question figure of a batch, with its render's state and its page's size. */
export function selectBatchProposalFigures(client: PoolClient, batchId: string) {
  return client.query<{
    proposal_id: string
    field: string
    figure_index: number
    render_state: 'queued' | 'ready' | 'failed' | null
    removed: boolean
    document: boolean
    label: string | null
    page_width: number
    page_height: number
  }>(
    `SELECT f.proposal_id, f.field, f.figure_index, r.state AS render_state,
       ${versionRemovedSql('v')} AS removed, v.media_type='application/pdf' AS document, e.label,
       p.width AS page_width, p.height AS page_height
       FROM public.processing_proposal_figure f
       JOIN public.media_version v ON v.batch_id=f.batch_id AND v.id=f.version_id
       JOIN public.media_evidence e ON e.id=v.evidence_id
       JOIN public.media_preview p ON p.version_id=f.version_id AND p.page=f.page
       LEFT JOIN public.processing_figure_render r
         ON r.purpose='view' AND r.recipe_digest=f.recipe_digest
      WHERE f.batch_id=$1`,
    [batchId],
  )
}

/**
 * A lot's batch with its binding, and whether any of its Examine identities gave an undetermined
 * MPN or manufacturer, or a Low candidate or maker: only such a lot's identity can hold its stages.
 */
// TODO(#1390): decodes every proposal in the database, as no condition limits it to a batch.
export function selectDoubtfulIdentityBatch(client: PoolClient, lotId: string) {
  return client.query<{
    batch_id: string
    actor_id: string
    target_id: string
    target_context_id: string
    undetermined: boolean
    low: boolean
  }>(
    `SELECT j.batch_id, b.actor_id, b.target_id, b.target_context_id,
         bool_or(value.v ? 'undetermined') AS undetermined,
         bool_or(value.v->'maker'->>'confidence'='low'
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(value.v->'candidates') c
                       WHERE c->>'confidence'='low')) AS low
       FROM public.processing_proposal p
       JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
       JOIN public.capture_batch b ON b.id=j.batch_id
      CROSS JOIN LATERAL (SELECT convert_from(p.value_bytes,'UTF8')::jsonb AS v) value
      WHERE value.v->>'schema_version'='examine-identity/2'
        AND (value.v->>'subject_id')::uuid=$1
      GROUP BY j.batch_id, b.actor_id, b.target_id, b.target_context_id`,
    [lotId],
  )
}

/**
 * The scope's live batches, apart from `openBatchId`, with a current Examine record that gave a Low
 * or undetermined value of these fields, each with its stream's head. Every batch with an open field
 * question is among them, and so is one whose question was answered or whose lot is gone: only the
 * field model tells them apart. A record counts whichever of the lead's sessions published it.
 */
export async function selectDoubtfulBatches(
  client: PoolClient,
  scope: { actorId: string; targetId: string; targetContextId: string },
  fields: readonly string[],
  openBatchId: string | null,
) {
  // TODO(#1665): bytes that aren't JSON fail this for every batch.
  const result = await client.query<{ batch_id: string; head: string }>(
    `WITH record AS MATERIALIZED (
       SELECT b.id AS batch_id, e.head, p.value_bytes
       FROM public.capture_batch b
       JOIN public.ui_stream e ON e.id=b.stream_id
       JOIN public.processing_job j ON j.batch_id=b.id AND j.stage='examine'
       JOIN public.processing_attempt a ON a.job_id=j.id
       JOIN public.processing_proposal p ON p.attempt_id=a.id
       WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
         AND b.id IS DISTINCT FROM $5::uuid
         AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     ), value AS MATERIALIZED (
       SELECT batch_id, head, convert_from(value_bytes,'UTF8')::jsonb AS v FROM record
     )
     SELECT DISTINCT batch_id, head::text AS head FROM value
     WHERE CASE v->>'schema_version'
         WHEN 'examine-facts/1' THEN EXISTS (
           SELECT 1 FROM unnest($4::text[]) AS field(name)
           WHERE v->field.name->>'confidence'='low' OR v->field.name ? 'determined')
         WHEN 'examine-identity/2' THEN v ? 'undetermined' OR v->'maker'->>'confidence'='low'
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v->'candidates') c
                      WHERE c->>'confidence'='low' AND c ?| $4::text[])
         ELSE false END
     ORDER BY batch_id`,
    [scope.actorId, scope.targetId, scope.targetContextId, [...fields], openBatchId],
  )
  return result.rows
}

export function selectProposalsWithStale(client: PoolClient, proposalIds: readonly string[]) {
  return client.query<{
    id: string
    value_bytes: Buffer
    value_digest: Buffer
    stale: boolean
  }>(
    `SELECT p.id,p.value_bytes,p.value_digest,
       EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id) AS stale
     FROM public.processing_proposal p WHERE p.id=ANY($1::uuid[]) ORDER BY p.id`,
    [[...proposalIds]],
  )
}

export function selectProposalKinds(client: PoolClient, ids: readonly string[]) {
  return client.query<{ id: string; kind: string }>(
    `SELECT p.id, convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version' AS kind
     FROM public.processing_proposal p WHERE p.id = ANY($1::uuid[])`,
    [[...ids]],
  )
}

/**
 * Each lot's latest facts record from the lead, current or stale, by the lead's attempt number and
 * then message sequence.
 */
export function selectLatestLotFacts(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
) {
  return client.query<{
    id: string
    message_id: string
    value_bytes: Buffer
    value_digest: Buffer
  }>(
    `SELECT DISTINCT ON (v.subject_id) p.id, p.message_id, p.value_bytes, p.value_digest
     FROM public.processing_job j
     JOIN public.processing_attempt a ON a.job_id=j.id
     JOIN public.processing_proposal p ON p.attempt_id=a.id
     JOIN public.processing_message m ON m.id=p.message_id
     CROSS JOIN LATERAL (
       SELECT convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id' AS subject_id,
              convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version' AS version) v
     WHERE j.batch_id=$1 AND j.stage='examine' AND v.version='examine-facts/1'
       AND v.subject_id = ANY($2::text[])
     ORDER BY v.subject_id, a.number DESC, m.sequence DESC`,
    [batchId, [...lotIds]],
  )
}

export function selectBatchProposalImages(client: PoolClient, batchId: string) {
  return client.query<CropRow>(
    `SELECT i.proposal_id, i.image_index, r.state AS render_state,
       ${versionRemovedSql('v')} AS removed, v.media_type='application/pdf' AS document,
       e.id AS evidence_id, e.label
       FROM public.processing_proposal_image i
       JOIN public.media_version v ON v.batch_id=i.batch_id AND v.id=i.version_id
       JOIN public.media_evidence e ON e.id=v.evidence_id
       LEFT JOIN public.processing_figure_render r
         ON r.purpose='view' AND r.recipe_digest=i.recipe_digest
      WHERE i.batch_id=$1`,
    [batchId],
  )
}

/** Whether the newest stage output the attempt published for the lot still holds. */
export function selectInForceLotProposal(client: PoolClient, attemptId: string, lotId: string) {
  return client.query(
    `SELECT 1 FROM (
       SELECT p.id FROM public.processing_proposal p
       JOIN public.processing_message msg ON msg.id=p.message_id
       WHERE p.attempt_id=$1
         AND convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text
         AND convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version' = ANY($3::text[])
       ORDER BY msg.sequence DESC, p.id DESC LIMIT 1) newest
     WHERE NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=newest.id)
       AND EXISTS (SELECT 1 FROM public.processing_proposal_match pm
                   JOIN public.processing_match m ON m.lot_id=pm.lot_id
                   WHERE pm.proposal_id=newest.id AND pm.outcome_revision=m.outcome_revision
                     AND pm.identity_revision=m.identity_revision
                     AND public.processing_match_binding(pm.lot_id) IS NOT DISTINCT FROM pm.binding)`,
    [attemptId, lotId, ['research/1', 'images/1']],
  )
}

export function selectProposalSealedValue(client: PoolClient, proposalId: string) {
  return client.query<{ value_bytes: Buffer; value_digest: Buffer }>(
    'SELECT value_bytes,value_digest FROM public.processing_proposal WHERE id=$1',
    [proposalId],
  )
}

export function selectProposalMatchOfLot(
  client: PoolClient,
  proposalIds: readonly string[],
  lotId: string,
) {
  return client.query(
    'SELECT 1 FROM public.processing_proposal_match WHERE proposal_id = ANY($1::uuid[]) AND lot_id=$2',
    [[...proposalIds], lotId],
  )
}

export function selectProposalValueBytes(client: PoolClient, id: string) {
  return client.query<{ value_bytes: Buffer }>(
    'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
    [id],
  )
}

export function selectProposalAttemptId(client: PoolClient, proposalId: string) {
  return client.query<{ attempt_id: string }>(
    'SELECT attempt_id FROM public.processing_proposal WHERE id=$1',
    [proposalId],
  )
}

interface LotProposalRow {
  id: string
  value_bytes: Buffer
  value_digest: Buffer
  stale: boolean
}

/** The lot's proposals under this outcome and identity, newest first, the stale ones marked. */
export function selectLotProposals(
  client: PoolClient,
  lotId: string,
  facts: { outcome_revision: string; identity_revision: string },
) {
  return client.query<LotProposalRow>(
    `SELECT p.id, p.value_bytes, p.value_digest,
       st.proposal_id IS NOT NULL OR public.processing_match_binding(pm.lot_id) IS DISTINCT FROM pm.binding AS stale
     FROM public.processing_proposal p
     JOIN public.processing_proposal_match pm ON pm.proposal_id = p.id
     JOIN public.processing_message m ON m.id = p.message_id
     LEFT JOIN public.processing_attempt a ON a.id = p.attempt_id
     LEFT JOIN public.processing_attempt_lot member
       ON member.attempt_id = a.id AND member.job_id = public.processing_proposal_job(p.id)
     LEFT JOIN public.processing_proposal_stale st ON st.proposal_id = p.id
     WHERE pm.lot_id = $1 AND pm.outcome_revision = $2 AND pm.identity_revision = $3
     ORDER BY ${NEWEST_FOR_LOT}`,
    [lotId, facts.outcome_revision, facts.identity_revision],
  )
}

/** A lot's proposals under its outcome and identity as Match has them now, as above. */
export function selectCurrentLotProposals(client: PoolClient, lotId: string) {
  return client.query<LotProposalRow>(
    `SELECT p.id, p.value_bytes, p.value_digest,
       st.proposal_id IS NOT NULL OR public.processing_match_binding(pm.lot_id) IS DISTINCT FROM pm.binding AS stale
     FROM public.processing_proposal p
     JOIN public.processing_proposal_match pm ON pm.proposal_id = p.id
     JOIN public.processing_match current ON current.lot_id = pm.lot_id
       AND current.outcome_revision = pm.outcome_revision
       AND current.identity_revision = pm.identity_revision
     JOIN public.processing_message m ON m.id = p.message_id
     LEFT JOIN public.processing_attempt a ON a.id = p.attempt_id
     LEFT JOIN public.processing_attempt_lot member
       ON member.attempt_id = a.id AND member.job_id = public.processing_proposal_job(p.id)
     LEFT JOIN public.processing_proposal_stale st ON st.proposal_id = p.id
     WHERE pm.lot_id = $1
     ORDER BY ${NEWEST_FOR_LOT}`,
    [lotId],
  )
}

/** How many proposals an attempt has published. */
export function countAttemptProposals(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: sql<number>`count(*)::int` })
      .from(processingProposals)
      .where(eq(processingProposals.attemptId, attemptId)),
  )
}

/** Whether this role may read proposals: deployments without Processing grant it nothing. */
export function selectProposalsVisible(client: PoolClient) {
  return client.query<{ visible: boolean }>(
    "SELECT has_table_privilege('public.processing_proposal', 'SELECT') AS visible",
  )
}
