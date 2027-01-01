import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { DecodeError } from '@invimport/contracts/json'
import { prepareMediaTransaction } from './transaction.ts'
import type { PoolClient } from 'pg'
import { scopedBatchInTransaction } from '#/capture/capture.service.ts'
import { CaptureError } from '#/capture/model.ts'
import { lockMediaRevision } from './batches.service.ts'
import { lockBlob } from './blobs/blob-locks.service.ts'
import {
  insertApprovalPin,
  selectApprovalPinVersions,
  type RetainedVersion,
} from './pins.repository.ts'
import { selectUsableVersions } from './evidence.repository.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { removedVersionIds } from './removal/removal.service.ts'
import { sourceBatch } from '#/capture/reads.service.ts'

function versionMatches(expected: MediaPlanEvidence, retained: RetainedVersion) {
  const sameIdentity =
    retained.id === expected.versionId &&
    retained.evidence_id === expected.evidenceId &&
    retained.kind === expected.kind
  const sameBytes =
    retained.blob_digest.toString('hex') === expected.blobDigest &&
    retained.byte_size === expected.byteSize &&
    retained.media_type === expected.mediaType
  const sameRecipe = (retained.recipe_digest?.toString('hex') ?? null) === expected.recipeDigest
  const expectedSource = expected.kind === 'original' ? null : expected.originalVersionId
  return sameIdentity && sameBytes && sameRecipe && retained.source_version_id === expectedSource
}

/** Acquire capture/media/digest locks before reserving the v2 run's immutable journal. */
export async function lockApprovedMedia(
  client: PoolClient,
  actorId: string,
  plan: Pick<EffectsPlan, 'sourceId' | 'targetId' | 'contextId' | 'originalSourceKey' | 'evidence'>,
) {
  await prepareMediaTransaction(client)
  const batch = await sourceBatch(client, actorId, plan)
  const batchId = batch.rows[0]?.id
  if (!batchId) {
    throw new Error('media_source_authority_missing')
  }
  await scopedBatchInTransaction(
    client,
    { actorId, targetId: plan.targetId, targetContextId: plan.contextId },
    batchId,
    true,
  )
  await lockMediaRevision(client, batchId)
  for (const digest of [...new Set(plan.evidence.map((version) => version.blobDigest))].sort()) {
    await lockBlob(client, digest)
  }
  const versions = await selectUsableVersions(
    client,
    batchId,
    plan.evidence.map((version) => version.versionId),
  )
  if (versions.rows.length !== plan.evidence.length) {
    throw new Error('approved_media_not_ready')
  }
  // Approval refuses removed evidence first; this keeps a pin from ever naming one.
  const removed = await removedVersionIds(
    client,
    batchId,
    plan.evidence.map((version) => version.versionId),
  )
  if (removed.size) {
    throw new CaptureError(409, 'approval_evidence_removed')
  }
  for (const expected of plan.evidence) {
    const retained = versions.rows.find((version) => version.id === expected.versionId)
    if (!retained || !versionMatches(expected, retained)) {
      throw new Error('approved_media_binding_mismatch')
    }
  }
  return batchId
}

export async function retainApprovedMediaPins(
  client: PoolClient,
  approvalId: string,
  batchId: string,
  plan: Pick<EffectsPlan, 'sourceId' | 'targetId' | 'contextId' | 'originalSourceKey' | 'evidence'>,
) {
  for (const version of plan.evidence) {
    await insertApprovalPin(client, {
      approvalId,
      batchId,
      sourceId: plan.sourceId,
      targetId: plan.targetId,
      originalKey: plan.originalSourceKey,
      versionId: version.versionId,
      blobDigest: Buffer.from(version.blobDigest, 'hex'),
    })
  }
}

/** Missing pins are lost authority, never permission to reconstruct scope from current selections. */
export async function requireApprovedMediaPins(
  client: Pick<PoolClient, 'query'>,
  approvalId: string,
  plan: Pick<EffectsPlan, 'sourceId' | 'targetId' | 'contextId' | 'originalSourceKey' | 'evidence'>,
) {
  const result = await selectApprovalPinVersions(client, approvalId)
  if (result.rows.length !== plan.evidence.length) {
    throw new DecodeError('approved_media_pin_missing')
  }
  for (const expected of plan.evidence) {
    const retained = result.rows.find((version) => version.id === expected.versionId)
    if (!retained || !versionMatches(expected, retained)) {
      throw new DecodeError('approved_media_pin_changed')
    }
  }
}
