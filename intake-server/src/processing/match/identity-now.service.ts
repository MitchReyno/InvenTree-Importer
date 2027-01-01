import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { stableIdentityOf } from '#/processing/stable-identity.service.ts'
import {
  correctedIdentity,
  correctionStands,
  examineSearch,
  operatorSearch,
} from './correction.service.ts'
import { searchKeysOf } from './identity.service.ts'
import { operatorLot } from './keys.ts'
import { operatorIdentity, operatorKeysNow } from './operator-identity.service.ts'
import { withoutStaleAmendments } from './stale-amendments.service.ts'
import { decodeIdentity, lockMatch, requestSearch, type MatchRow } from './state.service.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/**
 * What an Examine lot the operator corrected is searched with now: their correction or, once they
 * have withdrawn it, Examine's identity. With none current it stays the operator's, with no
 * identifiers, so what Research finds is kept and Match asks. Undefined for a lot they never
 * corrected.
 */
async function correctionNow(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow,
) {
  if (await correctionStands(client, snapshot, lot, row)) {
    return correctedIdentity(client, snapshot, lot, row)
  }
  // TODO(#1325): a lot whose photos came back, still on an empty draft, waits for Examine.
  const part = snapshot.parts.find((item) => item.id === lot.part_subject_id)
  const waits = row.binding.operator && part?.choice.mode !== 'create'
  if (
    decodeIdentity(row).kind !== 'operator' ||
    waits ||
    (await stableIdentityOf(client, snapshot.id, lot.id)).length
  ) {
    return undefined
  }
  return operatorSearch(client, row, [])
}

/**
 * What Match searches a lot with now: Examine's stable identity, or, for a lot the operator added
 * without evidence or corrected, the identifiers they confirmed. None for a lot Examine hasn't identified.
 */
export async function identityNow(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lotId: string,
  row: MatchRow | undefined,
): Promise<
  | (Awaited<ReturnType<typeof searchKeysOf>> & Awaited<ReturnType<typeof operatorIdentity>>)
  | undefined
> {
  const lot = snapshot.lots.find((candidate) => candidate.id === lotId && !candidate.retired)
  if (!lot) {
    return undefined
  }
  // An operator's correction of an Examine lot stands over Examine's identity.
  const corrected = row && !operatorLot(lot) && (await correctionNow(client, snapshot, lot, row))
  if (corrected) {
    return corrected
  }
  if (operatorLot(lot)) {
    const keys = await operatorKeysNow(client, snapshot, lot, row)
    const next = await operatorIdentity(client, row, keys)
    // The amendments merged into an unchanged operator identity add their keys.
    return { ...next, ...(await searchKeysOf(client, next.identity, keys)) }
  }
  const [stable] = await stableIdentityOf(client, snapshot.id, lotId)
  if (!stable) {
    return undefined
  }
  // Research's amendments and notes stay merged while Examine's identity is the same one, but for
  // an amendment that went stale.
  const known = row ? decodeIdentity(row) : undefined
  const identity =
    known?.kind === 'examine' && known.proposal_id === stable
      ? await withoutStaleAmendments(client, known)
      : { kind: 'examine' as const, proposal_id: stable }
  return { ...(await examineSearch(client, snapshot, lot, identity)), changed: true }
}

/**
 * After an operator's Capture edit of a batch, an Examine lot's correction follows its draft: with
 * other identifiers left it is searched with those, and with none it is withdrawn (`identityNow`),
 * so its outcome is no longer in force. Only a lot still on a new Part is followed, whether or not
 * its draft is filled in. Caller holds the capture lock, in the edit's transaction.
 */
export async function followCorrections(client: PoolClient, after: CaptureSnapshotDto) {
  const examineLots = after.lots
    .filter((lot) => !lot.retired && !operatorLot(lot))
    .sort((a, b) => a.id.localeCompare(b.id))
  for (const lot of examineLots) {
    const row = await lockMatch(client, lot.id)
    if (!row || decodeIdentity(row).kind !== 'operator') {
      continue
    }
    // A lot moved off its draft (to an existing Part by a decision, say) is Match's binding to
    // follow; only a draft's identifiers can be withdrawn under the correction.
    const part = after.parts.find((item) => item.id === lot.part_subject_id)
    if (!part || part.choice.mode === 'set') {
      continue
    }
    const next = await identityNow(client, after, lot.id, row)
    if (!next?.changed) {
      continue
    }
    await requestSearch(client, {
      batchId: after.id,
      lotId: lot.id,
      identity: next.identity,
      keys: next.keys,
      coreKeys: next.coreKeys,
      operatorKeys: next.operatorKeys,
      reason: 'operator',
    })
  }
}
