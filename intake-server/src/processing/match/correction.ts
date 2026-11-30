import type { PoolClient } from 'pg'
import { canonicalRecord } from '@invimport/contracts/json'
import type {
  CaptureSnapshotDto,
  MatchIdentityDto,
  MatchKeyDto,
  MergedIdentityFieldDto,
} from '@invimport/contracts'
import { identityProposals, keysOfIdentity, mergeIdentity, searchKeysOf } from './identity.ts'
import { companiesAgree, mpnKey, operatorKeys, operatorLot } from './keys.ts'
import {
  decodeIdentity,
  decodeRequest,
  lockMatch,
  readMatch,
  requestSearch,
  type MatchRow,
} from './state.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/**
 * The identifiers the operator confirmed on an Examine lot's draft Part: an MPN with the company
 * they chose, and a SKU with its supplier. A draft's bare name confirms nothing.
 */
export function confirmedIdentifiers(snapshot: CaptureSnapshotDto, lot: Lot): MatchKeyDto[] {
  return operatorKeys(snapshot, lot).filter(
    (key) =>
      (key.kind === 'mpn' && key.manufacturer_pk !== undefined) ||
      (key.kind === 'sku' && key.supplier_pk !== undefined),
  )
}

/**
 * Whether every identifier the operator confirmed is already the merged identity's: the same MPN
 * with an agreeing maker, and a SKU it names. Anything else, another value or one the identity
 * lacks, is the operator saying what the lot is.
 */
function agrees(confirmed: readonly MatchKeyDto[], merged: readonly MergedIdentityFieldDto[]) {
  const mpn = merged.find((field) => field.field === 'mpn')
  const maker = merged.find((field) => field.field === 'manufacturer')
  const skus = merged.filter((field) => field.field === 'alias' && field.kind === 'sku')
  return confirmed.every((key) => {
    if (key.kind === 'mpn') {
      const samePart = mpn !== undefined && mpnKey(key.mpn) === mpnKey(mpn.value)
      const sameMaker =
        maker === undefined ||
        key.manufacturer === undefined ||
        companiesAgree(key.manufacturer, maker.value)
      return samePart && sameMaker
    }
    if (key.kind === 'sku') {
      return skus.some((field) => mpnKey(field.value) === mpnKey(key.sku))
    }
    return true
  })
}

/**
 * Whether a confirmed identifier says otherwise than the merged identity: another MPN or maker,
 * or a SKU where the identity names others. A field the identity lacks isn't a contradiction:
 * Match keeps Examine's identity and protects the confirmed value by asking instead.
 */
function contradicts(confirmed: readonly MatchKeyDto[], merged: readonly MergedIdentityFieldDto[]) {
  const mpn = merged.find((field) => field.field === 'mpn')
  const maker = merged.find((field) => field.field === 'manufacturer')
  const skus = merged.filter((field) => field.field === 'alias' && field.kind === 'sku')
  return confirmed.some((key) => {
    if (key.kind === 'mpn') {
      const otherPart = mpn !== undefined && mpnKey(key.mpn) !== mpnKey(mpn.value)
      const otherMaker =
        maker !== undefined &&
        key.manufacturer !== undefined &&
        !companiesAgree(key.manufacturer, maker.value)
      return otherPart || otherMaker
    }
    if (key.kind === 'sku') {
      return skus.length > 0 && !skus.some((field) => mpnKey(field.value) === mpnKey(key.sku))
    }
    return false
  })
}

/**
 * Whether Match's latest search already searched every confirmed identifier as strongly as the
 * operator confirmed it: an MPN with an agreeing maker, and a SKU. A maker the operator adds to a
 * weak MPN, or a SKU never searched, changes the keys a search uses, so it isn't covered.
 */
export function confirmedSearched(
  confirmed: readonly MatchKeyDto[],
  searched: readonly MatchKeyDto[],
) {
  return confirmed.every((key) => {
    if (key.kind === 'mpn') {
      return searched.some(
        (other) =>
          other.kind === 'mpn' &&
          mpnKey(other.mpn) === mpnKey(key.mpn) &&
          (key.manufacturer === undefined ||
            (other.manufacturer !== undefined &&
              companiesAgree(key.manufacturer, other.manufacturer))),
      )
    }
    if (key.kind === 'sku') {
      return searched.some((other) => other.kind === 'sku' && mpnKey(other.sku) === mpnKey(key.sku))
    }
    return true
  })
}

/** The lot's merged identity as Match has it now, when that is Examine's. */
async function examineMerged(client: PoolClient, row: MatchRow) {
  const identity = decodeIdentity(row)
  return identity.kind === 'examine'
    ? mergeIdentity(await identityProposals(client, identity), identity.proposal_id)
    : undefined
}

/**
 * Whether the operator's draft confirms nothing an Examine lot's merged identity doesn't already
 * say and Match didn't already search with (a draft with no identifiers confirms nothing), so
 * confirming it corrects nothing and leaves Examine's identity standing.
 */
export async function confirmsMergedIdentity(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
) {
  // Only a draft can confirm identifiers; choosing an existing Part changes what the lot is.
  const part = snapshot.parts.find((item) => item.id === lot.part_subject_id)
  if (part?.choice.mode !== 'create' || operatorLot(lot)) {
    return false
  }
  const row = await readMatch(client, lot.id)
  const merged = row ? await examineMerged(client, row) : undefined
  if (!row || merged === undefined) {
    return false
  }
  const confirmed = confirmedIdentifiers(snapshot, lot)
  return agrees(confirmed, merged) && confirmedSearched(confirmed, await requestedKeys(client, row))
}

/** Whether an Examine lot's identity is an operator correction that still stands. */
export function correctionStands(
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow | undefined,
): boolean {
  if (!row || operatorLot(lot)) {
    return false
  }
  return decodeIdentity(row).kind === 'operator' && confirmedIdentifiers(snapshot, lot).length > 0
}

/**
 * The identity a search request carries for an Examine lot whose correction stands: the
 * operator's, its revision advancing only when the confirmed identifiers change.
 */
export async function correctedIdentity(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow,
) {
  const confirmed = confirmedIdentifiers(snapshot, lot)
  const known = decodeIdentity(row)
  const before = known.kind === 'operator' ? await keysOfIdentity(client, known, confirmed) : []
  const previous = await requestedKeys(client, row)
  const same = JSON.stringify(sortedKeys(before)) === JSON.stringify(sortedKeys(previous))
  const identity: MatchIdentityDto =
    known.kind === 'operator' && same
      ? known
      : {
          kind: 'operator',
          revision: known.kind === 'operator' ? (BigInt(known.revision) + 1n).toString() : '1',
        }
  return {
    identity,
    changed: identity !== known,
    ...(await searchKeysOf(client, identity, confirmed)),
  }
}

/** A key set as text, whatever order its keys and their fields were built in. */
function sortedKeys(keys: readonly MatchKeyDto[]) {
  return keys.map((key) => canonicalRecord(key)).sort()
}

/** The keys the lot's latest request searched with. */
async function requestedKeys(client: PoolClient, row: MatchRow): Promise<MatchKeyDto[]> {
  const latest = await client.query<{ request_bytes: Buffer }>(
    'SELECT request_bytes FROM public.processing_match_search WHERE lot_id=$1 AND generation=$2',
    [row.lotId, row.searchGeneration.toString()],
  )
  return latest.rows[0] ? decodeRequest(latest.rows[0].request_bytes).keys : []
}

/**
 * After an operator's Capture edit of a `/7` batch: when the identifiers a draft Part confirms
 * contradict the merged identity of any Examine lot on it, or add a key its search didn't use,
 * every Examine lot on that Part subject records an operator identity correction. Each lot's
 * identity becomes the operator's, its revision advances, and a new interactive search is
 * committed, which the API's sweep runs after commit. A correction that stands follows later edits of those identifiers. Caller holds the
 * capture lock, in the edit's transaction.
 */
export async function recordIdentityCorrections(client: PoolClient, after: CaptureSnapshotDto) {
  const corrected: string[] = []
  const examineLots = after.lots.filter((item) => item.retired !== true && !operatorLot(item))
  const subjects = [
    ...new Set(examineLots.flatMap((lot) => (lot.part_subject_id ? [lot.part_subject_id] : []))),
  ]
  for (const subject of subjects.sort()) {
    const lots = examineLots
      .filter((lot) => lot.part_subject_id === subject)
      .sort((a, b) => a.id.localeCompare(b.id))
    const confirmed = confirmedIdentifiers(after, lots[0])
    if (!confirmed.length) {
      continue
    }
    const rows = new Map<string, MatchRow>()
    for (const lot of lots) {
      const row = await lockMatch(client, lot.id)
      if (row) {
        rows.set(lot.id, row)
      }
    }
    // One lot's identity the confirmation contradicts corrects every lot on the Part; a lot whose
    // search the confirmed identifiers would change is corrected itself. A correction that
    // stands follows them.
    let contradicted = false
    const unsearched = new Set<string>()
    for (const [lotId, row] of rows) {
      const merged = await examineMerged(client, row)
      if (merged === undefined || contradicts(confirmed, merged)) {
        contradicted = true
      }
      if (!confirmedSearched(confirmed, await requestedKeys(client, row))) {
        unsearched.add(lotId)
      }
    }
    for (const lot of lots) {
      const row = rows.get(lot.id)
      if (!row || !(contradicted || unsearched.has(lot.id))) {
        continue
      }
      const next = await correctedIdentity(client, after, lot, row)
      if (!next.changed) {
        continue
      }
      await requestSearch(client, {
        batchId: after.id,
        lotId: lot.id,
        identity: next.identity,
        keys: next.keys,
        coreKeys: next.coreKeys,
        reason: 'operator',
      })
      corrected.push(lot.id)
    }
  }
  return corrected
}
