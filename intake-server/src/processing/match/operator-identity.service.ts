import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import {
  amendmentsStand,
  identityProposals,
  mergeIdentity,
  operatorFields,
} from './identity.service.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'
import { namesCompany, operatorKeys } from './keys.ts'
import { searchedForExamine, selectRequestBytes } from './searches.repository.ts'
import { withoutStaleAmendments } from './stale-amendments.service.ts'
import {
  decodeIdentity,
  decodeRequest,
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
  if (await madeFromOperatorKeys(client, row!.lotId, identity, keys)) {
    if (current === identity) {
      return { identity, changed: false }
    }
    const exposed = await exposesEarlier(client, row!.lotId, identity, current, keys)
    const { amendments: _earlier, ...without } = current
    return { identity: exposed ? without : current, changed: true }
  }
  const revision = (BigInt(identity.revision) + 1n).toString()
  const held = await operatorKeysOf(client, row!.lotId, identity)
  const kept = current.amendments?.length || current.notes?.length
  if (kept && amendmentsStand(await identityProposals(client, current), held, keys)) {
    const revised = { ...current, kind: 'operator' as const, revision }
    return { identity: revised, changed: true, operatorKeys: keys }
  }
  return { identity: { kind: 'operator', revision }, changed: true }
}

/**
 * Whether a stale reading was all that kept an earlier one's MPN or maker from overriding the
 * operator's. The merge does that on every lot but those Examine ever identified.
 */
async function exposesEarlier(
  client: PoolClient,
  lotId: string,
  before: MatchIdentityDto,
  after: MatchIdentityDto,
  keys: readonly MatchKeyDto[],
) {
  const stood = async (identity: MatchIdentityDto) =>
    amendmentsStand(await identityProposals(client, identity), keys, keys)

  // TODO(#1325): goes once the merge protects such a lot too.
  return (await searchedForExamine(client, lotId)) && (await stood(before)) && !(await stood(after))
}

/**
 * The operator's keys no amendment may put another value over. None on a lot Examine ever
 * identified, as those Match stores can then be Examine's or ones the operator took back.
 */
async function heldKeys(client: PoolClient, lotId: string, own: readonly MatchKeyDto[]) {
  const held = own.filter(namesCompany)
  // TODO(#1325): Examine's, taken when the lot's photos left.
  // TODO(#1829): a correction's that the operator withdrew, while an amendment gives the same.
  return held.length && (await searchedForExamine(client, lotId)) ? [] : held
}

/** A lot's merged identity, with the operator's own keys. */
export async function mergedIdentityOf(
  client: PoolClient,
  lotId: string,
  identity: MatchIdentityDto,
  own: readonly MatchKeyDto[],
) {
  const baseId = identity.kind === 'examine' ? identity.proposal_id : undefined
  const held = await heldKeys(client, lotId, own)
  return mergeIdentity(await identityProposals(client, identity), baseId, own, held)
}

/** The merged identity the operator is shown: their own identifiers are those naming a company. */
export async function shownIdentity(client: PoolClient, row: MatchRow) {
  const identity = decodeIdentity(row)
  const own = (await operatorKeysOf(client, row.lotId, identity)).filter(namesCompany)
  // TODO(#1325): keys from a lot whose photos left can be Examine's, which have no InvenTree ID.
  const inherited = own.length > 0 && row.binding.operator
  const examined = inherited && (await searchedForExamine(client, row.lotId))
  const theirs = own.filter(
    (key) => !examined || (key.kind === 'mpn' && key.manufacturer_pk !== undefined),
  )
  return mergedIdentityOf(client, row.lotId, identity, theirs)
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
  const merged = await mergedIdentityOf(client, row.lotId, identity, own)
  // A lot Examine identified has the operator's on its draft alone. A bare name isn't confirmed.
  const lot = snapshot.lots.find((candidate) => candidate.id === row.lotId)
  const theirs = [
    ...(await heldKeys(client, row.lotId, own)),
    ...(lot ? operatorKeys(snapshot, lot) : []),
  ]
  return [...merged, ...operatorFields(theirs.filter(namesCompany))]
}
