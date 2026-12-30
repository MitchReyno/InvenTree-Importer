import type { PoolClient } from 'pg'
import { canonicalRecord } from '@invimport/contracts/json'
import { decodeStored, sha256 } from '#/digest.ts'
import { fail } from '#/capture/model.ts'
import type { MatchReadReceipt } from '#/review/model.ts'
import { selectListReadReceipts, selectValidationManifest } from './match-validations.repository.ts'

export type { MatchReadReceipt }

export function matchReadDigest(receipts: readonly MatchReadReceipt[]) {
  return sha256(canonicalRecord(receipts)).toString('hex')
}

/** Reconstruct the evidence that each passed validation used, including an explicitly empty journal. */
export async function matchValidationDigest(
  client: PoolClient,
  batchId: string,
  commandId: string,
) {
  const validations = await selectValidationManifest(client, batchId, commandId)
  const reads = await selectListReadReceipts(client, batchId, commandId)
  const byLot = new Map<string, MatchReadReceipt[]>()
  for (const { lot_id, valid, ...receipt } of reads.rows) {
    const receipts = byLot.get(lot_id) ?? []
    if (!valid || receipt.sequence !== receipts.length + 1 || receipt.outcome === 'unavailable') {
      fail('retained_preparation_corrupt', 409)
    }
    receipts.push(receipt)
    byLot.set(lot_id, receipts)
  }
  const manifest = validations.rows.map(({ findings_bytes, local_valid, ...validation }) => {
    if (
      !local_valid ||
      validation.result !== 'passed' ||
      sha256(findings_bytes).toString('hex') !== validation.findings
    ) {
      fail('retained_preparation_corrupt', 409)
    }
    const expected = decodeStored(() => JSON.parse(findings_bytes.toString('utf8')).read_digest)
    if (expected !== matchReadDigest(byLot.get(validation.lot_id) ?? [])) {
      fail('retained_preparation_corrupt', 409)
    }
    byLot.delete(validation.lot_id)
    return validation
  })
  if (byLot.size) {
    fail('retained_preparation_corrupt', 409)
  }
  return sha256(canonicalRecord({ batchId, commandId, manifest }))
}
