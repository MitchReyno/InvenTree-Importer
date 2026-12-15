import type { PoolClient } from 'pg'
import { versionRemovedSql } from '#/media/removal/removals.repository.ts'
import type { FigureRow } from '#/processing/model.ts'

export function insertQuestionReplacement(
  client: PoolClient,
  jobId: string,
  questionId: string,
  replacedBy: string,
) {
  return client.query(
    `INSERT INTO public.processing_question_replacement(job_id,question_id,replaced_by)
     VALUES($1,$2,$3)`,
    [jobId, questionId, replacedBy],
  )
}

export function insertQuestionFigure(
  client: PoolClient,
  questionId: string,
  index: number,
  principalBatchId: string,
  itemRecipeSourceVersionId: string,
  itemRecipePage: number,
  figureRecipeDigest: NonSharedBuffer,
) {
  return client.query(
    `INSERT INTO public.processing_question_figure(
         question_id, figure_index, batch_id, version_id, page, recipe_digest)
       VALUES($1,$2,$3,$4,$5,$6)`,
    [
      questionId,
      index,
      principalBatchId,
      itemRecipeSourceVersionId,
      itemRecipePage,
      figureRecipeDigest,
    ],
  )
}

export function insertQuestionBasis(
  client: PoolClient,
  questionId: string,
  batchId: string,
  map: string[],
  basisConflict: string | null,
) {
  return client.query(
    `INSERT INTO public.processing_question_basis(question_id,batch_id,evidence_version_ids,conflict)
     VALUES ($1,$2,$3::uuid[],$4)`,
    [questionId, batchId, map, basisConflict],
  )
}

export function selectQuestionReplacements(client: PoolClient, jobIds: readonly string[]) {
  return client.query<{ question_id: string; replaced_by: string }>(
    `SELECT question_id, replaced_by FROM public.processing_question_replacement
      WHERE job_id=ANY($1::uuid[])`,
    [[...jobIds]],
  )
}

export function selectQuestionFigures(client: PoolClient, chunk: string[]) {
  return client.query<FigureRow>(
    `SELECT f.question_id, f.figure_index, r.state AS render_state,
         ${versionRemovedSql('v')} AS removed, v.media_type='application/pdf' AS document, e.label,
         p.width AS page_width, p.height AS page_height
       FROM public.processing_question_figure f
       JOIN public.media_version v ON v.batch_id=f.batch_id AND v.id=f.version_id
       JOIN public.media_evidence e ON e.id=v.evidence_id
       JOIN public.media_preview p ON p.version_id=f.version_id AND p.page=f.page
       LEFT JOIN public.processing_figure_render r
         ON r.purpose='view' AND r.recipe_digest=f.recipe_digest
       WHERE f.question_id = ANY($1::uuid[])`,
    [chunk],
  )
}
