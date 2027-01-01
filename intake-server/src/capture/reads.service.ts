import type { PoolClient } from 'pg'
import {
  lockLiveScopedBatches,
  lockScopedBatch,
  selectBatchRevision,
  selectBatchStream,
  selectBatchTitles,
  selectScopedBatchRow,
  selectSourceBatch,
  shareBatch,
  shareBatchArchived,
  shareBatchArchivedForSend,
  shareBatchRow,
  shareBatchStream,
  shareLiveBatches,
  shareScopedBatch,
} from './batch.repository.ts'
import {
  selectBatchObservation,
  selectChangedObservation,
  selectCorrections,
  selectObservationsWithLot,
  selectUnkeptCorrections,
} from './evidence-observations.repository.ts'
import {
  selectCurrentInstructions,
  selectInstructedBatchIds,
  selectInstructionTimes,
} from './instructions.repository.ts'
import {
  selectActiveLotMember,
  selectActiveLotsOf,
  selectActiveLotsOfObservation,
  selectActiveNamedMembers,
} from './lot-evidence.repository.ts'
import {
  selectAnyRetirement,
  selectLineage,
  selectLotRetirement,
  selectRetiredLotIds,
  selectReexamineReasons,
} from './lot-history.repository.ts'
import {
  lockLotRow,
  lockObservationSetVersion,
  selectBatchLot,
  selectExcludedLotIds,
  selectLotParts,
  selectLots,
  selectMovedLot,
  selectObservationSetVersion,
} from './lots.repository.ts'
import { selectObservationLabels, selectTemplateLabels } from './observations.repository.ts'
import { canReadExecutorRuns } from './privileges.repository.ts'
import {
  selectDraftVersions,
  selectConfirmationTimes,
  selectLatestFillConfirmations,
} from './selections.repository.ts'
import { selectSubjectDisplay, selectSubjectIds } from './subjects.repository.ts'

// Capture's reads and row locks for other modules, which call them on their own client.

type Scope = { actorId: string; targetId: string; targetContextId: string }

/** Whether there can be rounds: a deployment that can't read their history has approved none. */
export async function readsExecutorRuns(client: PoolClient) {
  const { rows } = await canReadExecutorRuns(client)
  return rows[0]?.executor === true
}

export function batchStream(client: PoolClient, batchId: string) {
  return selectBatchStream(client, batchId)
}

/** Takes the batch row's share lock, first in the global lock order, and returns its stream. */
export function lockBatchStreamShared(client: PoolClient, batchId: string) {
  return shareBatchStream(client, batchId)
}

/** Takes the batch row's share lock, ordering this against a concurrent archive. */
export function lockBatchShared(client: PoolClient, batchId: string) {
  return shareBatchRow(client, batchId)
}

/** Takes the batch row's share lock with a plain statement. */
export function lockBatchRowShared(client: PoolClient, batchId: string) {
  return shareBatch(client, batchId)
}

/** Takes the batch row's share lock and returns whether it is archived. */
export function lockBatchArchivedShared(client: PoolClient, batchId: string) {
  return shareBatchArchived(client, batchId)
}

/** The send gate's share lock on the batch row, returning whether it is archived. */
export function lockBatchArchivedSharedForSend(client: PoolClient, batchId: string) {
  return shareBatchArchivedForSend(client, batchId)
}

/** Takes the scoped batch's share lock; it returns the stream and whether it is archived. */
export function lockScopedBatchShared(client: PoolClient, scope: Scope, batchId: string) {
  return shareScopedBatch(client, scope, batchId)
}

/** Takes these live batches' share locks in ID order. */
export function lockLiveBatchesShared(client: PoolClient, batchIds: string[]) {
  return shareLiveBatches(client, batchIds)
}

/** Locks the scoped batch exclusively. */
export function lockScopedBatchForUpdate(client: PoolClient, scope: Scope, batchId: string) {
  return lockScopedBatch(client, scope, batchId)
}

/** Locks up to `limit` of the scope's live batches exclusively, in ID order. */
export function lockLiveBatchesForUpdate(client: PoolClient, scope: Scope, limit: number) {
  return lockLiveScopedBatches(client, scope, limit)
}

export function batchTitles(client: PoolClient, scope: Scope, batchIds: readonly string[]) {
  return selectBatchTitles(client, scope, batchIds)
}

export function sourceBatch(
  client: PoolClient,
  actorId: string,
  plan: { sourceId: string; targetId: string; contextId: string },
) {
  return selectSourceBatch(client, actorId, plan)
}

export function scopedBatchExists(client: PoolClient, scope: Scope, batchId: string) {
  return selectScopedBatchRow(client, scope, batchId)
}

export function batchRevision(client: PoolClient, batchId: string) {
  return selectBatchRevision(client, batchId)
}

export function currentInstructions(client: PoolClient, batchId: string) {
  return selectCurrentInstructions(client, batchId)
}

export function instructedBatchIds(client: PoolClient, scope: Scope) {
  return selectInstructedBatchIds(client, scope)
}

export function instructionTimes(client: PoolClient, batchId: string, ids: Set<string>) {
  return selectInstructionTimes(client, batchId, ids)
}

export function subjectIds(client: PoolClient, batchId: string) {
  return selectSubjectIds(client, batchId)
}

export function subjectDisplay(
  client: PoolClient,
  scope: Scope,
  batchIds: string[],
  subjectIdList: string[],
) {
  return selectSubjectDisplay(client, scope, batchIds, subjectIdList)
}

export function observationSetVersion(client: PoolClient, lotId: string) {
  return selectObservationSetVersion(client, lotId)
}

/** Locks the lot for update and returns its observation-set version. */
export function lockLotObservationSet(client: PoolClient, lotId: string) {
  return lockObservationSetVersion(client, lotId)
}

/** Locks the lot row for update, with the other Capture heads. */
export function lockLot(client: PoolClient, lotId: string) {
  return lockLotRow(client, lotId)
}

export function lotInBatch(client: PoolClient, lotId: string, batchId: string) {
  return selectBatchLot(client, lotId, batchId)
}

export function movedLot(client: PoolClient, lots: string[], versions: string[]) {
  return selectMovedLot(client, lots, versions)
}

export function lotParts(client: PoolClient, batchId: string, lotIds: string[]) {
  return selectLotParts(client, batchId, lotIds)
}

export function anyLotRetired(client: PoolClient, lotIds: string[]) {
  return selectAnyRetirement(client, lotIds)
}

export function retiredLots(client: PoolClient, batchId: string) {
  return selectRetiredLotIds(client, batchId)
}

/** The lots each split or merged lot went into, by its ID. */
export async function lotSuccessors(client: PoolClient, batchId: string) {
  const successors = new Map<string, string[]>()
  for (const { predecessorLotId: from, successorLotId } of await selectLineage(client, batchId)) {
    successors.set(from, [...(successors.get(from) ?? []), successorLotId])
  }
  return successors
}

/** The key each of the batch's lots is approved by, by its ID. */
export async function contributionKeys(client: PoolClient, batchId: string) {
  const lots = await selectLots(client, batchId)
  return new Map(lots.map((lot) => [lot.id, lot.contribution_key]))
}

export function excludedLots(client: PoolClient, batchId: string) {
  return selectExcludedLotIds(client, batchId)
}

export function lotRetirement(client: PoolClient, lotId: string) {
  return selectLotRetirement(client, lotId)
}

export function reexamineReasons<Event extends string>(client: PoolClient, batchId: string) {
  return selectReexamineReasons<Event>(client, batchId)
}

export function activeLotMember(
  client: PoolClient,
  observationId: string,
  batchId: string,
  lotId: string,
) {
  return selectActiveLotMember(client, observationId, batchId, lotId)
}

export function activeNamedMembers(
  client: PoolClient,
  batchId: string,
  lotId: string,
  named: string[],
) {
  return selectActiveNamedMembers(client, batchId, lotId, named)
}

export function activeLotsOf(client: PoolClient, observations: string[]) {
  return selectActiveLotsOf(client, observations)
}

export function activeLotsOfObservation(client: PoolClient, observationId: string) {
  return selectActiveLotsOfObservation(client, observationId)
}

export function observationInBatch(client: PoolClient, observationId: string, batchId: string) {
  return selectBatchObservation(client, observationId, batchId)
}

export function changedObservation(client: PoolClient, ids: string[], revisions: string[]) {
  return selectChangedObservation(client, ids, revisions)
}

export function observationsWithLot(client: PoolClient, batchId: string, ids: Set<string>) {
  return selectObservationsWithLot(client, batchId, ids)
}

export function readingCorrections(client: PoolClient, batchId: string) {
  return selectCorrections(client, batchId)
}

export function unkeptCorrections(client: PoolClient, batchId: string) {
  return selectUnkeptCorrections(client, batchId)
}

export function latestFillConfirmations(client: PoolClient, batchId: string, lotIds: string[]) {
  return selectLatestFillConfirmations(client, batchId, lotIds)
}

export function templateLabels(client: PoolClient, batchId: string, templates: readonly string[]) {
  return selectTemplateLabels(client, batchId, templates)
}

export function observationLabels(client: PoolClient, batchId: string, ids: readonly string[]) {
  return selectObservationLabels(client, batchId, ids)
}

/** When each value and company part was last confirmed, by `lot:part:template` or `lot:part:role`. */
export async function confirmationTimes(client: PoolClient, batchId: string, lotIds: string[]) {
  const { rows } = await selectConfirmationTimes(client, batchId, lotIds)
  return new Map(rows.map((row) => [`${row.lot_id}:${row.part_pk}:${row.field}`, row.confirmed_at]))
}

/** What each saved version of this Part's draft named it and numbered it, cleared since or not. */
export function partDraftVersions(client: PoolClient, batchId: string, partSubjectId: string) {
  return selectDraftVersions(client, batchId, partSubjectId)
}
