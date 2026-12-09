import type { PoolClient } from 'pg'
import { canonicalRecord } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { fail } from '#/capture/model.ts'

export interface MatchReadReceipt {
  id: string
  sequence: number
  intent: string
  outcome: string
  result: string
}

export function matchReadDigest(receipts: readonly MatchReadReceipt[]) {
  return sha256(canonicalRecord(receipts)).toString('hex')
}

/** Reconstruct the evidence that each passed validation used, including an explicitly empty journal. */
export async function matchValidationDigest(
  client: PoolClient,
  batchId: string,
  commandId: string,
) {
  const validations = await client.query<{
    lot_id: string
    kind: string
    result: string
    search_generation: string
    identity_revision: string
    outcome_revision: string
    keys: string
    local: string
    findings: string
    local_valid: boolean
    findings_bytes: Buffer
  }>(
    `SELECT lot_id,kind,result,search_generation::text,identity_revision::text,outcome_revision::text,
        encode(keys_digest,'hex') AS keys, encode(local_digest,'hex') AS local, local_digest=sha256(local_bytes) AS local_valid,
        encode(findings_digest,'hex') AS findings, findings_bytes
      FROM manual_match_validation WHERE batch_id=$1 AND prepare_command_id=$2 ORDER BY lot_id`,
    [batchId, commandId],
  )
  const reads = await client.query<MatchReadReceipt & { lot_id: string; valid: boolean }>(
    `SELECT i.lot_id,i.id,i.sequence,encode(i.intent_digest,'hex') AS intent,r.outcome,
            encode(r.receipt_digest,'hex') AS result,
            (i.intent_digest=sha256(i.intent_bytes) AND r.receipt_digest=sha256(r.receipt_bytes)) AS valid
     FROM manual_list_read_intent i LEFT JOIN manual_list_read_result r ON r.intent_id=i.id
     WHERE i.batch_id=$1 AND i.prepare_command_id=$2 ORDER BY i.lot_id,i.sequence`,
    [batchId, commandId],
  )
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
    const expected = JSON.parse(findings_bytes.toString('utf8')).read_digest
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
