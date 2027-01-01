import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  amendmentsStand,
  identityProposals,
  mergeIdentity,
  operatorFields,
  searchKeysOf,
} from './identity.service.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'
import { namesCompany, operatorKeys } from './keys.ts'
import { selectRequestBytes } from './searches.repository.ts'
import { withoutStaleAmendments } from './stale-amendments.service.ts'
import {
  decodeIdentity,
  decodeRequest,
  keysMayBeExamines,
  madeFromOperatorKeys,
  operatorKeysOf,
  type MatchRow,
} from './state.service.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/** The keys the lot's latest request searched with. */
async function requestedKeys(client: PoolClient, row: MatchRow) {
  const latest = await selectRequestBytes(client, row.lotId, row.searchGeneration.toString())
  return latest.rows[0] ? decodeRequest(latest.rows[0].request_bytes).keys : []
}

/** Whether the lot's latest request searched with what these keys and its findings give now. */
async function searchedWith(
  client: PoolClient,
  row: MatchRow,
  identity: MatchIdentityDto,
  keys: readonly MatchKeyDto[],
) {
  const now = await searchKeysOf(client, identity, keys)
  return canonicalRecord(now.keys) === canonicalRecord(await requestedKeys(client, row))
}

/**
 * The operator's identifiers for their lot now. A lot a decision bound to an existing Part, or
 * moved to a new one, keeps the ones it was searched with: its target changed, not what it is.
 */
export async function operatorKeysNow(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow | undefined,
) {
  const part = snapshot.parts.find((candidate) => candidate.id === lot.part_subject_id)
  if (row && part?.choice.mode === 'set') {
    const identity = decodeIdentity(row)
    return identity.kind === 'operator'
      ? operatorKeysOf(client, row.lotId, identity)
      : // TODO(#1325): these include its match notes' keys.
        requestedKeys(client, row)
  }
  return (await keptIdentifiers(client, snapshot, lot, row)) ?? operatorKeys(snapshot, lot)
}

/**
 * The operator identity's next revision: the same while the operator's keys stay the same, without
 * Research's stale amendments. A new one keeps the others only if they still describe the lot.
 */
export async function operatorIdentity(
  client: PoolClient,
  row: MatchRow | undefined,
  keys: readonly MatchKeyDto[],
): Promise<{
  identity: MatchIdentityDto
  changed: boolean
  /** Theirs alone, when a new revision keeps Research's amendments: its request records them. */
  operatorKeys?: readonly MatchKeyDto[]
}> {
  const identity = row && decodeIdentity(row)
  if (identity?.kind !== 'operator') {
    return { identity: { kind: 'operator', revision: '1' }, changed: true }
  }
  const current = await withoutStaleAmendments(client, identity)
  // TODO(#1325): the merge doesn't protect such a lot yet, so its findings go with any changed key.
  const examined = await keysMayBeExamines(client, row!)
  const same = examined
    ? await searchedWith(client, row!, identity, keys)
    : await madeFromOperatorKeys(client, row!.lotId, identity, keys)
  if (same) {
    return { identity: current, changed: current !== identity }
  }
  const revision = (BigInt(identity.revision) + 1n).toString()
  const held = await operatorKeysOf(client, row!.lotId, identity)
  const kept = !examined && (current.amendments?.length || current.notes?.length)
  if (kept && amendmentsStand(await identityProposals(client, current), held, keys)) {
    const revised = { ...current, kind: 'operator' as const, revision }
    return { identity: revised, changed: true, operatorKeys: keys }
  }
  return { identity: { kind: 'operator', revision }, changed: true }
}

/**
 * The operator's keys no amendment may put another value over. None on a lot Examine ever
 * identified, as those Match stores can then be Examine's or ones the operator took back.
 */
async function heldKeys(client: PoolClient, row: MatchRow, own: readonly MatchKeyDto[]) {
  const held = own.filter(namesCompany)
  return held.length && (await keysMayBeExamines(client, row)) ? [] : held
}

/** The identifiers the lot's draft confirms now. A bare name isn't one. */
function draftedKeys(snapshot: CaptureSnapshotDto | undefined, lotId: string) {
  const lot = snapshot?.lots.find((candidate) => candidate.id === lotId)
  return snapshot && lot ? operatorKeys(snapshot, lot).filter(namesCompany) : []
}

/**
 * A lot's merged identity, with the operator's own keys. While the identity is Examine's, those
 * are on its draft alone, which `snapshot` has.
 */
export async function mergedIdentityOf(
  client: PoolClient,
  row: MatchRow,
  identity: MatchIdentityDto,
  own: readonly MatchKeyDto[],
  snapshot?: CaptureSnapshotDto,
) {
  const baseId = identity.kind === 'examine' ? identity.proposal_id : undefined
  const held =
    identity.kind === 'examine'
      ? draftedKeys(snapshot, row.lotId)
      : await heldKeys(client, row, own)
  return mergeIdentity(await identityProposals(client, identity), baseId, own, held)
}

/** The merged identity the operator is shown: their own identifiers are those naming a company. */
export async function shownIdentity(
  client: PoolClient,
  row: MatchRow,
  snapshot?: CaptureSnapshotDto,
) {
  const identity = decodeIdentity(row)
  const own = (await operatorKeysOf(client, row.lotId, identity)).filter(namesCompany)
  // TODO(#1325): keys from a lot whose photos left can be Examine's, which have no InvenTree ID.
  const examined = own.length > 0 && (await keysMayBeExamines(client, row))
  const theirs = own.filter(
    (key) => !examined || (key.kind === 'mpn' && key.manufacturer_pk !== undefined),
  )
  return mergedIdentityOf(client, row, identity, theirs, snapshot)
}

/**
 * What an amendment is judged against: the lot's merged identity, with the identifiers the operator
 * confirmed as theirs, whatever the identity's origin and whatever earlier amendments merged over
 * them.
 */
export async function judgedFields(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  row: MatchRow,
) {
  const identity = decodeIdentity(row)
  const own = await operatorKeysOf(client, row.lotId, identity)
  const merged = await mergedIdentityOf(client, row, identity, own, snapshot)
  const theirs = [...(await heldKeys(client, row, own)), ...draftedKeys(snapshot, row.lotId)]
  return [...merged, ...operatorFields(theirs.filter(namesCompany))]
}
