import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import {
  amendmentsStand,
  identityProposals,
  mergeIdentity,
  operatorFields,
  overridesGiven,
} from './identity.service.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'
import { namesCompany, operatorKeys } from './keys.ts'
import { selectRequestBytes } from './searches.repository.ts'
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
    // With a later reading gone, an earlier one can be the last to name the part.
    const { amendments: _overriding, ...without } = current
    const overrides = overridesGiven(await identityProposals(client, current), keys)
    return { identity: overrides ? without : current, changed: true }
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
 * The identifiers the operator confirmed, whoever's identity the lot has: those its empty new Part
 * keeps, or its draft's MPN with the company they chose. A bare name isn't a confirmed identifier.
 */
async function confirmedKeysOf(client: PoolClient, snapshot: CaptureSnapshotDto, row: MatchRow) {
  const lot = snapshot.lots.find((candidate) => candidate.id === row.lotId)
  if (!lot) {
    return []
  }
  const kept = await keptIdentifiers(client, snapshot, lot, row)
  if (kept) {
    return kept.filter(namesCompany)
  }
  // TODO(#1831): an MPN whose manufacturer is a draft isn't counted, nor any on an existing Part.
  return operatorKeys(snapshot, lot).filter(
    (key) => key.kind === 'mpn' && key.manufacturer_pk !== undefined,
  )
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
  const baseId = identity.kind === 'examine' ? identity.proposal_id : undefined
  const operator = await operatorKeysOf(client, row.lotId, identity)
  const merged = mergeIdentity(await identityProposals(client, identity), baseId, operator)
  return [...merged, ...operatorFields(await confirmedKeysOf(client, snapshot, row))]
}
