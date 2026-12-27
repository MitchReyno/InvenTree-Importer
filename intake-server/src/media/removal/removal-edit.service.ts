import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { evidenceRemoved, evidenceRestored } from '#/processing/currentness.service.ts'
import { activeMediaGroups } from '#/media/context.service.ts'
import {
  selectApprovalPinOfEvidence,
  selectBatchEvidenceIds,
  selectOriginalVersions,
} from '#/media/evidence.repository.ts'
import {
  insertAttachmentSelection,
  insertMembership,
  selectLatestMemberships,
} from '#/media/groups.repository.ts'
import { isLeadEvidence } from '#/media/lead-evidence.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import { clearRemovedImages } from '#/media/image-selections/image-selection-edit.service.ts'
import { currentRemovals, retainRemoval, selectionsOfVersions } from './removal.service.ts'

interface RemovalChange {
  batchId: string
  revision: string
  evidenceIds: readonly string[]
}

async function requireBatchEvidence(client: PoolClient, batchId: string, ids: readonly string[]) {
  const rows = await selectBatchEvidenceIds(client, batchId, [...ids])
  if (rows.length !== ids.length) {
    fail('not_found', 404)
  }
}

/** An approval that used a version of the item keeps it as the record of what was added. */
async function requireUnpinned(client: PoolClient, batchId: string, ids: readonly string[]) {
  const pinned = await selectApprovalPinOfEvidence(client, batchId, [...ids])
  if (pinned.rowCount) {
    fail('media_removal_refused', 409)
  }
}

/** Lots the items feed, through subject links or active observations, before removal. */
function affectedLots(snapshot: MediaSnapshotDto, ids: ReadonlySet<string>, lotIds: Set<string>) {
  return [
    ...new Set(
      snapshot.evidence
        .filter((item) => ids.has(item.id))
        .flatMap((item) => item.linked_subject_ids.filter((subjectId) => lotIds.has(subjectId))),
    ),
  ].sort()
}

/**
 * Records the removal of present items, clears attachment selections of their versions and the
 * confirmed images cropped from them, and marks what relied on them stale. Bytes, history and notes stay; reads leave the items out.
 */
export async function removeEvidence(
  client: PoolClient,
  binding: CaptureBinding,
  lotIds: Set<string>,
  change: RemovalChange,
) {
  await requireBatchEvidence(client, change.batchId, change.evidenceIds)
  const states = await currentRemovals(client, change.batchId)
  if (change.evidenceIds.some((id) => states.get(id)?.removed === true)) {
    fail('media_evidence_removed', 409)
  }
  await requireUnpinned(client, change.batchId, change.evidenceIds)
  const before = await mediaSnapshot(client, binding, change.batchId)
  const ids = new Set(change.evidenceIds)
  const versionIds = new Set(
    before.evidence
      .filter((item) => ids.has(item.id))
      .flatMap((item) => item.versions.map((v) => v.id)),
  )
  for (const evidenceId of [...ids].sort()) {
    await retainRemoval(client, binding, change.batchId, change.revision, evidenceId, true)
  }
  // A new preparation must not silently drop a chosen attachment, so the choice is cleared.
  for (const selection of selectionsOfVersions(before.attachments, versionIds)) {
    await insertAttachmentSelection(client, {
      id: randomUUID(),
      batchId: change.batchId,
      subjectId: selection.subject_id,
      subjectKind: selection.destination === 'part_attachment' ? 'part' : 'lot',
      mode: 'unset',
      versionId: null,
      destination: selection.destination,
      revision: change.revision,
      actorId: binding.actorId,
    })
  }
  // Confirmed images cropped from them leave the lots' current images in the same way.
  await clearRemovedImages(client, binding, {
    batchId: change.batchId,
    revision: change.revision,
    evidenceIds: ids,
  })
  await evidenceRemoved(client, {
    batchId: change.batchId,
    evidenceIds: [...ids].sort(),
    lotIds: affectedLots(before, ids, lotIds),
    leadEvidenceIds: leadEvidenceIds(before, ids),
    revision: change.revision,
  })
}

/** Of `ids`, the items that are the Examine lead's own. */
function leadEvidenceIds({ evidence }: MediaSnapshotDto, ids: ReadonlySet<string>) {
  return evidence.filter((item) => ids.has(item.id) && isLeadEvidence(item)).map(({ id }) => id)
}

/** The group an item was in, if it is still active; otherwise it returns ungrouped. */
async function restoreGrouping(client: PoolClient, binding: CaptureBinding, change: RemovalChange) {
  const active = new Set((await activeMediaGroups(client, change.batchId)).map((group) => group.id))
  const memberships = await selectLatestMemberships(client, change.batchId, [...change.evidenceIds])
  for (const membership of memberships) {
    if (membership.groupId !== null && !active.has(membership.groupId)) {
      await insertMembership(client, {
        id: randomUUID(),
        batchId: change.batchId,
        evidenceId: membership.evidenceId,
        groupId: null,
        revision: change.revision,
        actorId: binding.actorId,
      })
    }
  }
}

/**
 * Restores removed items as a new event. Stale proposals stay stale; the Examine lead receives
 * each restored original that is its own or that it knows of, as new evidence. A cleared
 * attachment selection or image stays cleared.
 */
export async function restoreEvidence(
  client: PoolClient,
  binding: CaptureBinding,
  change: RemovalChange,
) {
  await requireBatchEvidence(client, change.batchId, change.evidenceIds)
  const states = await currentRemovals(client, change.batchId)
  if (change.evidenceIds.some((id) => states.get(id)?.removed !== true)) {
    fail('media_evidence_not_removed', 409)
  }
  for (const evidenceId of [...change.evidenceIds].sort()) {
    await retainRemoval(client, binding, change.batchId, change.revision, evidenceId, false)
  }
  await restoreGrouping(client, binding, change)
  const restored = await mediaSnapshot(client, binding, change.batchId)
  await evidenceRestored(client, {
    batchId: change.batchId,
    versions: await selectOriginalVersions(client, change.batchId, [...change.evidenceIds]),
    leadEvidenceIds: leadEvidenceIds(restored, new Set(change.evidenceIds)),
    revision: change.revision,
  })
}
