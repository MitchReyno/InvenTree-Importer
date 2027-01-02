import { mediaRevisionText } from '#/media/reads.service.ts'
import type { Pool, PoolClient } from 'pg'
import {
  validate,
  type ProcessingImageCropDto,
  type ProcessingImagesProposalDto,
  type ProcessingImagesReviewDto,
  type StageProposalDto,
} from '@invimport/contracts'
import { viewSizes } from '@invimport/contracts/media'
import { transaction } from '#/db/database.ts'
import { imageSelections } from '#/media/image-selections/image-selections.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { fail, failDamaged, unseal } from './model.ts'
import { proposalCurrentnessFacts } from './read.service.ts'
import { scopedBatchExists } from '#/capture/reads.service.ts'
import { selectImagesProposals } from './attempts/attempts.repository.ts'
import { selectBatchProposalImages } from './proposals.repository.ts'
import { CropRow, ImagesProposalRow } from './model.ts'

type ImagesProposalValue = Extract<StageProposalDto, { schema_version: 'images/1' }>

/** The batch, if it is in this API's actor, target and context scope; refused otherwise. */
async function requireScopedBatch(client: PoolClient, config: ProcessingConfig, batchId: string) {
  const rows = await scopedBatchExists(client, config, batchId)
  if (!rows.rowCount) {
    fail('not_found', 404)
  }
}

/** The batch's media revision; a batch with no media yet is at its first. */
async function mediaRevision(client: PoolClient, batchId: string) {
  const rows = await mediaRevisionText(client, batchId)
  return rows.rows[0]?.revision ?? '1'
}

/**
 * Every `images/1` the batch's Images sessions published, each lot's job newest first: by its
 * attempt, then by the attempt's outbox sequence, which publication assigns in order.
 */
async function imagesProposalRows(client: PoolClient, batchId: string) {
  const rows = await selectImagesProposals(client, batchId)
  return rows.rows
}

/** How each stored crop's rendering stands, by proposal and then by crop index. */
async function cropStates(client: PoolClient, batchId: string) {
  const rows = await selectBatchProposalImages(client, batchId)
  const states = new Map<string, Map<number, CropRow>>()
  for (const row of rows.rows) {
    const crops = states.get(row.proposal_id) ?? new Map<number, CropRow>()
    crops.set(row.image_index, row)
    states.set(row.proposal_id, crops)
  }
  return states
}

function cropState(row: CropRow): ProcessingImageCropDto['state'] {
  if (row.removed) {
    return 'removed'
  }
  if (row.render_state === 'queued') {
    return 'preparing'
  }
  if (row.render_state === 'ready') {
    return 'ready'
  }
  // A render whose request is gone keeps no recipe to render from, so it reads as failed.
  return 'failed'
}

function decodedImagesProposal(row: ImagesProposalRow): ImagesProposalValue {
  const value = unseal(row.value_bytes, row.value_digest)
  validate('StageProposal', value)
  const proposal = value as StageProposalDto
  if (proposal.schema_version !== 'images/1') {
    failDamaged('retained_proposal_binding_invalid')
  }
  return proposal as ImagesProposalValue
}

function reviewedProposal(
  row: ImagesProposalRow,
  crops: Map<number, CropRow>,
  stale: boolean,
): ProcessingImagesProposalDto {
  const proposal = decodedImagesProposal(row)
  return {
    proposal_id: row.id,
    job_id: row.job_id,
    attempt_id: row.attempt_id,
    lot_id: proposal.subject_id,
    summary: proposal.summary,
    created_at: row.created_at.toISOString(),
    stale,
    crops: proposal.images.map((image, index) => {
      const crop = crops.get(index + 1) ?? failDamaged('retained_proposal_binding_invalid')
      return {
        index: index + 1,
        role: image.role,
        recipe: image.recipe,
        flags: image.flags ?? [],
        state: cropState(crop),
        evidence_id: crop.evidence_id,
        evidence_label: crop.label,
        document: crop.document,
        sizes: viewSizes(image.recipe),
      }
    }),
  }
}

/**
 * The Images step's review: each `images/1` with its crops and how their renderings stand, and
 * each lot's confirmed images, read together in one snapshot.
 */
export async function readImagesReview(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
): Promise<ProcessingImagesReviewDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await requireScopedBatch(client, config, batchId)
    const rows = await imagesProposalRows(client, batchId)
    const crops = await cropStates(client, batchId)
    const facts = await proposalCurrentnessFacts(
      client,
      batchId,
      rows.map((row) => row.id),
    )
    const proposals = rows.map((row) =>
      reviewedProposal(row, crops.get(row.id) ?? new Map(), Boolean(facts.get(row.id)?.stale)),
    )
    const review = {
      media_revision: await mediaRevision(client, batchId),
      proposals,
      selections: await imageSelections(client, batchId),
    }
    validate('ProcessingImagesReview', review)
    return review
  })
}
