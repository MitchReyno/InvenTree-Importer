import { randomUUID } from 'node:crypto'

import type { PoolClient } from 'pg'

import type { MediaSnapshotDto } from '@invimport/contracts'

import { latestInstructions } from '#/capture/review-context.service.ts'

import {
  insertEvidenceNote,
  selectLatestEvidenceNotes,
  selectRetainedImageVersion,
} from './evidence.repository.ts'
import { insertGroupHistory, selectGroups, selectLatestGroupHistory } from './groups.repository.ts'

/** Media-owned check that a same-batch retained version is a PNG/JPEG usable as a logo image. */
export async function retainedImageVersion(
  client: PoolClient,
  batchId: string,
  evidenceId: string,
  versionId: string,
): Promise<boolean> {
  const rows = await selectRetainedImageVersion(client, batchId, evidenceId, versionId)
  return rows.length === 1
}

export async function activeMediaGroups(client: PoolClient, batchId: string) {
  const groups = await selectGroups(client, batchId)
  const history = await selectLatestGroupHistory(client, batchId)
  return groups.flatMap((group) => {
    const current = history.find((row) => row.groupId === group.id)
    return current?.retired ? [] : [{ id: group.id, label: current?.label ?? group.label }]
  })
}

export async function retainGroupHistory(
  client: PoolClient,
  batchId: string,
  actorId: string,
  groupId: string,
  revision: string,
  label: string,
  retired: boolean,
) {
  await insertGroupHistory(client, {
    id: randomUUID(),
    batchId,
    actorId,
    groupId,
    revision,
    label,
    retired,
  })
}

export async function retainEvidenceNote(
  client: PoolClient,
  batchId: string,
  actorId: string,
  evidenceId: string,
  revision: string,
  text: string,
) {
  await insertEvidenceNote(client, {
    id: randomUUID(),
    batchId,
    actorId,
    evidenceId,
    revision,
    text,
  })
}

export async function enrichMediaNotes(client: PoolClient, snapshot: MediaSnapshotDto) {
  const notes = await selectLatestEvidenceNotes(client, snapshot.batch_id)
  const instructions = await latestInstructions(client, snapshot.batch_id)
  const groups = snapshot.groups.map((group) => {
    const instruction = instructions.find((row) => row.groupId === group.id)
    return instruction
      ? {
          ...group,
          note: {
            id: instruction.id,
            version: instruction.version,
            text: instruction.text,
            actor_id: instruction.actorId,
            created_at: instruction.createdAt,
          },
        }
      : group
  })
  const evidence = snapshot.evidence.map((item) => {
    const note = notes.find((row) => row.evidenceId === item.id)
    return note
      ? {
          ...item,
          note: {
            id: note.id,
            version: note.revision,
            text: note.text,
            actor_id: note.actorId,
            created_at: note.createdAt.toISOString(),
          },
        }
      : item
  })
  return { ...snapshot, groups, evidence }
}
