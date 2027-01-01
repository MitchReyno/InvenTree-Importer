import type { PoolClient } from 'pg'
import { allAnswered } from '#/db/database.ts'
import type { CaptureEvidenceObservationDto } from '@invimport/contracts'
import { selectVisibleEvidenceObservations } from './evidence-observations.repository.ts'
import { selectMemberships } from './lot-evidence.repository.ts'

export interface EvidenceObservationRead {
  observations: CaptureEvidenceObservationDto[]
  /** Active members per lot, in observation order. */
  activeByLot: Map<string, string[]>
}

/**
 * Evidence observations of a batch with their lot membership, for the capture snapshot. Those on
 * removed evidence are left out, so Review and its counts stop using them.
 */
export async function readEvidenceObservations(
  client: PoolClient,
  batchId: string,
): Promise<EvidenceObservationRead> {
  const [rows, allMembers] = await allAnswered([
    selectVisibleEvidenceObservations(client, batchId),
    selectMemberships(client, batchId),
  ])
  const visible = new Set(rows.map((row) => row.id))
  const members = allMembers.filter((member) => visible.has(member.observationId))
  const activeByLot = new Map<string, string[]>()
  const lotOf = new Map<string, string>()
  const suggested = new Map<string, string[]>()
  for (const member of members) {
    if (member.status === 'active') {
      lotOf.set(member.observationId, member.lotId)
      activeByLot.set(member.lotId, [
        ...(activeByLot.get(member.lotId) ?? []),
        member.observationId,
      ])
    } else {
      suggested.set(member.observationId, [
        ...(suggested.get(member.observationId) ?? []),
        member.lotId,
      ])
    }
  }

  // The observation a group is shown under: the one its marks name or, when that is on removed
  // evidence, the oldest still shown.
  const heads = new Map<string, string>()
  for (const { id, sameItemAs } of rows) {
    if (sameItemAs && !heads.has(sameItemAs)) {
      heads.set(sameItemAs, visible.has(sameItemAs) ? sameItemAs : id)
    }
  }

  // A mark counts only while both observations are active in the same lot, or both in none.
  const sameItem = (row: (typeof rows)[number]) => {
    const head = row.sameItemAs && heads.get(row.sameItemAs)
    return head && head !== row.id && lotOf.get(head) === lotOf.get(row.id)
      ? { same_item_as: head }
      : {}
  }

  return {
    activeByLot,
    observations: rows.map((row) => ({
      id: row.id,
      evidence_version_id: row.evidenceVersionId,
      page: row.page,
      region: row.region as CaptureEvidenceObservationDto['region'],
      readings: row.readings as CaptureEvidenceObservationDto['readings'],
      visible_count: row.visibleCount,
      status: row.status,
      supersedes_observation_id: row.supersedesObservationId,
      origin: row.origin,
      agent_session_id: row.agentSessionId,
      operator_edited: row.operatorEdited,
      revision: row.revision.toString(),
      lot_id: lotOf.get(row.id) ?? null,
      suggested_lot_ids: suggested.get(row.id) ?? [],
      ...sameItem(row),
    })),
  }
}
