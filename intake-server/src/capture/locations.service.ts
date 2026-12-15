import type { PoolClient } from 'pg'

import type {
  CaptureAssignedLocationChangeDto,
  CaptureGroupLocationDto,
} from '@invimport/contracts'

import { activeMediaGroups } from '#/media/context.service.ts'

import { fail } from './model.ts'
import { selectReferencedObservation } from './observations.repository.ts'
import { insertGroupLocation, selectLatestGroupLocations } from './selections.repository.ts'

type Owner = { id: string; actor_id: string; target_id: string; target_context_id: string }

/** Latest set/clear assignment of each active group; removed or retired assignments are omitted. */
export async function readGroupLocations(
  client: PoolClient,
  batchId: string,
): Promise<CaptureGroupLocationDto[]> {
  const rows = await selectLatestGroupLocations(client, batchId)
  if (!rows.length) {
    return []
  }
  const active = new Set((await activeMediaGroups(client, batchId)).map((group) => group.id))
  return rows.flatMap((row) => {
    const location = row.value as CaptureAssignedLocationChangeDto
    return location.mode === 'unset' || !active.has(row.group_id)
      ? []
      : [{ group_id: row.group_id, version: row.version.toString(), location }]
  })
}

/** Retains one group assignment; the group must be active and a set reference observed here. */
export async function applyGroupLocation(
  client: PoolClient,
  batch: Owner,
  groupId: string,
  location: CaptureAssignedLocationChangeDto,
  version: string,
) {
  const active = await activeMediaGroups(client, batch.id)
  if (!active.some((group) => group.id === groupId)) {
    fail('group_not_found', 404)
  }
  let observationId: string | null = null
  if (location.mode === 'set') {
    const ref = location.value
    if (ref.model !== 'location' || ref.target_context_id !== batch.target_context_id) {
      fail('invalid_reference')
    }
    const found = await selectReferencedObservation(client, {
      batchId: batch.id,
      observationId: ref.observation_id,
      targetId: batch.target_id,
      targetContextId: ref.target_context_id,
      model: 'location',
      pk: ref.pk,
    })
    if (!found.length) {
      fail('invalid_reference')
    }
    observationId = ref.observation_id
  }
  await insertGroupLocation(client, {
    batchId: batch.id,
    groupId,
    version,
    value: location,
    observationId,
    actorId: batch.actor_id,
  })
}
