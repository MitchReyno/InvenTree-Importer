import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { lotValues, type LatestFacts, type LotValues } from './lot-values.ts'
import { unseal } from './model.ts'
import { selectLatestLotFacts } from './proposals.repository.ts'

/** Each lot's latest facts record, for the lots that have one. */
export async function latestFacts(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
): Promise<ReadonlyMap<string, LatestFacts>> {
  if (!lotIds.length) {
    return new Map()
  }
  const rows = await selectLatestLotFacts(client, batchId, lotIds)
  return new Map(
    rows.rows.map((row) => {
      const value = unseal(row.value_bytes, row.value_digest)
      const { subject_id } = value as { subject_id: string }
      return [subject_id, { id: row.id, messageId: row.message_id, value }]
    }),
  )
}

/** The facts in force of each of these lots. The caller holds the capture lock, or only reads. */
export async function valuesInForce(
  client: PoolClient,
  capture: CaptureSnapshotDto,
  lotIds: readonly string[],
): Promise<ReadonlyMap<string, LotValues>> {
  const latest = await latestFacts(client, capture.id, lotIds)
  return new Map(lotIds.map((lotId) => [lotId, lotValues(capture, lotId, latest.get(lotId))]))
}
