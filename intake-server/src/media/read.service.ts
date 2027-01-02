import { DecodeError } from '@invimport/contracts/json'
import { activeMediaGroups, enrichMediaNotes } from './context.service.ts'
import { prepareMediaTransaction } from './transaction.ts'
import type { PoolClient } from 'pg'
import { validate, type MediaRemovalImpactDto, type MediaSnapshotDto } from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'
import { captureInTransaction, scopedBatchInTransaction } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { selectMediaRevision } from './batches.repository.ts'
import {
  selectBatchEvidence,
  selectBatchVersions,
  selectObservationLinks,
  selectOriginalMediaTypes,
} from './evidence.repository.ts'
import { selectBatchPreviews, selectFirstThumbnail } from './previews.repository.ts'
import {
  selectLatestAttachmentSelections,
  selectLatestLinks,
  selectMembershipRows,
} from './groups.repository.ts'
import { selectBatchDerivations } from './decode.repository.ts'
import { selectApprovalTimes, selectEvidenceApprovalPins } from './pins.repository.ts'
import { projectMediaSnapshot, type MediaRows } from './projection.ts'
import { currentRemovals } from './removal/removal.service.ts'
import { currentImageSelections } from './image-selections/image-selections.service.ts'
import { combinedRemovalImpact, removalImpacts } from './removal/removal-impact.ts'
import { loadReviewContext } from '#/capture/review-context.service.ts'

async function readMediaRows(client: PoolClient, batchId: string): Promise<MediaRows> {
  const revision = await selectMediaRevision(client, batchId)
  const evidence = await selectBatchEvidence(client, batchId)
  const versions = await selectBatchVersions(client, batchId)
  const previews = await selectBatchPreviews(client, batchId)
  const groups = await activeMediaGroups(client, batchId)
  const membership = await selectMembershipRows(client, batchId)
  const links = await selectLatestLinks(client, batchId)
  const observationLinks = await selectObservationLinks(client, batchId)
  const attachments = await selectLatestAttachmentSelections(client, batchId)
  const derivations = await selectBatchDerivations(client, batchId)
  const removals = [...(await currentRemovals(client, batchId)).values()].map((state) => ({
    evidence_id: state.evidenceId,
    removed: state.removed,
    revision: state.revision,
    created_at: state.createdAt,
  }))
  return {
    revision: revision[0]?.revision ?? '1',
    removals,
    evidence,
    versions,
    previews,
    groups,
    membership,
    links,
    observation_links: observationLinks,
    attachments,
    derivations,
  }
}

/** Approvals that pinned a version of each item, with when they were approved. */
async function approvalPins(client: PoolClient, batchId: string) {
  const pins = await selectEvidenceApprovalPins(client, batchId)
  // Only a deployment that approved media holds pins, and it can read its runs.
  if (!pins.rows.length) {
    return new Map<string, { approval_id: string; approved_at: string }>()
  }
  const approvals = await selectApprovalTimes(client, [
    ...new Set(pins.rows.map((row) => row.approval_id)),
  ])
  const approvedAt = new Map(approvals.rows.map((row) => [row.approval_id, row.approved_at]))
  // A pin is written in its approval's transaction, beside the run that names the approval.
  if (approvedAt.size !== new Set(pins.rows.map((row) => row.approval_id)).size) {
    throw new DecodeError('media_pin_without_run')
  }
  const byEvidence = new Map<string, { approval_id: string; approved_at: string }>()
  // The earliest approval names the item; any one of them refuses the removal.
  const ordered = [...pins.rows].sort(
    (left, right) =>
      approvedAt.get(left.approval_id)!.getTime() - approvedAt.get(right.approval_id)!.getTime(),
  )
  for (const row of ordered) {
    if (!byEvidence.has(row.evidence_id)) {
      byEvidence.set(row.evidence_id, {
        approval_id: row.approval_id,
        approved_at: approvedAt.get(row.approval_id)!.toISOString(),
      })
    }
  }
  return byEvidence
}

/**
 * Authorization precedes relational reads; schema validation checks the complete projection.
 * Every evidence consumer reads this, so removed items are already left out of `evidence`.
 */
export async function mediaSnapshot(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
): Promise<MediaSnapshotDto> {
  await prepareMediaTransaction(client)
  await scopedBatchInTransaction(client, binding, batchId)
  return projectedMedia(client, batchId)
}

/** The batch's media, for a caller that has checked its scope. */
async function projectedMedia(client: PoolClient, batchId: string): Promise<MediaSnapshotDto> {
  const snapshot = await enrichMediaNotes(
    client,
    projectMediaSnapshot(batchId, await readMediaRows(client, batchId)),
  )
  validate('MediaSnapshot', snapshot)
  return snapshot
}

/** The batch's media and the Capture facts it bears on, for what removing an item would change. */
async function mediaWithCapture(client: PoolClient, binding: CaptureBinding, batchId: string) {
  await prepareMediaTransaction(client)
  const { snapshot: capture } = await captureInTransaction(client, binding, batchId)
  return { snapshot: await projectedMedia(client, batchId), capture }
}

/**
 * The operator's snapshot: each item also says which approval used it and what removing it
 * would change, for the delete dialog and its refusal state.
 */
export async function operatorMediaSnapshot(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
): Promise<MediaSnapshotDto> {
  const { snapshot: projected, capture } = await mediaWithCapture(client, binding, batchId)
  const pins = await approvalPins(client, batchId)
  const context = await loadReviewContext(client, batchId)
  // TODO(#1844): no page reads these; the delete dialog reads `mediaRemovalImpact`.
  const impacts = removalImpacts({
    capture,
    predecessors: context.predecessors,
    evidence: projected.evidence,
    attachments: projected.attachments,
  })
  const snapshot = {
    ...projected,
    evidence: projected.evidence.map((item) => {
      const pinnedBy = pins.get(item.id)
      return { ...item, ...(pinnedBy ? { pinned_by: pinnedBy } : {}), ...impacts.get(item.id) }
    }),
  }
  validate('MediaSnapshot', snapshot)
  return snapshot
}

/**
 * What removing these present items together would change: a bulk delete can leave a lot without
 * evidence that no single item's own impact names.
 */
export async function mediaRemovalImpact(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  evidenceIds: readonly string[],
): Promise<MediaRemovalImpactDto> {
  const { snapshot, capture } = await mediaWithCapture(client, binding, batchId)
  const present = new Set(snapshot.evidence.map((item) => item.id))
  const removed = new Set(snapshot.removed?.map((item) => item.id) ?? [])
  if (evidenceIds.some((id) => removed.has(id))) {
    fail('media_evidence_removed', 409)
  }
  if (evidenceIds.some((id) => !present.has(id))) {
    fail('not_found', 404)
  }
  const context = await loadReviewContext(client, batchId)
  const impact = combinedRemovalImpact(
    {
      capture,
      predecessors: context.predecessors,
      evidence: snapshot.evidence,
      attachments: snapshot.attachments,
    },
    new Set(evidenceIds),
  )
  const active = new Set(capture.lots.filter((lot) => !lot.retired).map((lot) => lot.id))
  const images = await currentImageSelections(client, batchId)
  const result = {
    evidence_ids: [...evidenceIds].sort(),
    ...impact,
    cleared_image_lot_ids: images
      .filter(
        ({ lotId, images: confirmed }) =>
          active.has(lotId) && confirmed.some((image) => evidenceIds.includes(image.evidenceId)),
      )
      .map(({ lotId }) => lotId)
      .sort(),
  }
  validate('MediaRemovalImpact', result)
  return result
}

/** A batch's evidence files by what their original holds: photos, documents and anything else. */
export async function inboxEvidenceCounts(client: PoolClient, batchId: string) {
  const rows = await selectOriginalMediaTypes(client, batchId)
  const photos = rows.filter((row) => row.mediaType.startsWith('image/')).length
  const documents = rows.filter((row) => row.mediaType === 'application/pdf').length
  return { photos, documents, other: rows.length - photos - documents }
}

/** First decoded original page for an already scoped batch, inside the caller's read transaction. */
export async function inboxThumbnail(client: PoolClient, batchId: string) {
  const [page] = await selectFirstThumbnail(client, batchId)
  return page ? { ...page, sizes: imageSizes(page.width, page.height) } : null
}
