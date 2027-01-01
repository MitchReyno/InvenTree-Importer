import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchIdentityDto } from '@invimport/contracts'
import { stableIdentityOf } from '#/processing/stable-identity.service.ts'
import { correctionNow } from './correction.service.ts'
import { searchKeysOf } from './identity.service.ts'
import { operatorLot } from './keys.ts'
import { operatorIdentity, operatorKeysNow } from './operator-identity.service.ts'
import { withoutStaleAmendments } from './stale-amendments.service.ts'
import { decodeIdentity, type MatchRow } from './state.service.ts'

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
  const identity: MatchIdentityDto =
    known?.kind === 'examine' && known.proposal_id === stable
      ? await withoutStaleAmendments(client, known)
      : { kind: 'examine', proposal_id: stable }
  return { identity, ...(await searchKeysOf(client, identity)), changed: true }
}
