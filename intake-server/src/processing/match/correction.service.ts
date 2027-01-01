import type { PoolClient } from 'pg'
import {
  confirmedSearched,
  type CaptureSnapshotDto,
  type MatchKeyDto,
  type MergedIdentityFieldDto,
} from '@invimport/contracts'
import { identityProposals, mergeIdentity, searchKeysOf } from './identity.service.ts'
import { identityNow } from './identity-now.service.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'
import { operatorIdentity } from './operator-identity.service.ts'
import { stableIdentityOf } from '#/processing/stable-identity.service.ts'
import { companiesAgree, mpnKey, namesCompany, operatorKeys, operatorLot } from './keys.ts'
import {
  decodeIdentity,
  decodeRequest,
  lockMatch,
  operatorKeysOf,
  readMatch,
  requestSearch,
  type MatchRow,
} from './state.service.ts'
import { selectRequestBytes } from './searches.repository.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/**
 * The identifiers the operator confirmed on an Examine lot's draft Part: an MPN with the
 * manufacturer they chose or drafted, and a SKU with its supplier, likewise. A draft's bare name
 * confirms nothing.
 */
export function confirmedIdentifiers(snapshot: CaptureSnapshotDto, lot: Lot): MatchKeyDto[] {
  return operatorKeys(snapshot, lot).filter(namesCompany)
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

/**
 * The identifiers an Examine lot's correction rests on: those its draft confirms or, on an existing
 * Part or the empty draft of a New Part decision, those the correction was searched with. A lot last
 * searched without evidence corrected nothing: its keys may be ones Examine gave before the
 * evidence left it.
 */
async function correctionKeys(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow,
) {
  const part = snapshot.parts.find((item) => item.id === lot.part_subject_id)
  const held =
    part?.choice.mode === 'set'
      ? await operatorKeysOf(client, row.lotId, decodeIdentity(row))
      : await keptIdentifiers(client, snapshot, lot, row)
  if (held) {
    return row.binding.operator ? [] : held.filter(namesCompany)
  }
  return confirmedIdentifiers(snapshot, lot)
}

/** Whether an Examine lot's identity is an operator correction that still stands. */
export async function correctionStands(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow | undefined,
): Promise<boolean> {
  if (!row || operatorLot(lot) || decodeIdentity(row).kind !== 'operator') {
    return false
  }
  return (await correctionKeys(client, snapshot, lot, row)).length > 0
}

/**
 * The identity a search request carries for an Examine lot whose correction stands: the
 * operator's, by the rule of a lot they added (`operatorIdentity`).
 */
export async function correctedIdentity(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow,
) {
  return operatorSearch(client, row, await correctionKeys(client, snapshot, lot, row))
}

/** The operator's identity of a lot with these identifiers, and what it is searched with. */
async function operatorSearch(client: PoolClient, row: MatchRow, keys: readonly MatchKeyDto[]) {
  const next = await operatorIdentity(client, row, keys)
  return { ...next, ...(await searchKeysOf(client, next.identity, keys)) }
}

/**
 * What an Examine lot the operator corrected is searched with now: their correction or, once they
 * have withdrawn it, Examine's identity. With none current it stays the operator's, with no
 * identifiers, so what Research finds is kept and Match asks. Undefined for a lot they never
 * corrected.
 */
export async function correctionNow(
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

/** The keys the lot's latest request searched with. */
async function requestedKeys(client: PoolClient, row: MatchRow): Promise<MatchKeyDto[]> {
  const latest = await selectRequestBytes(client, row.lotId, row.searchGeneration.toString())
  return latest.rows[0] ? decodeRequest(latest.rows[0].request_bytes).keys : []
}

/**
 * After an operator's Capture edit of a batch: when the identifiers a draft Part confirms
 * contradict the merged identity of any Examine lot on it, or add a key its search didn't use,
 * every Examine lot on that Part subject records an operator identity correction. Each lot's
 * identity becomes the operator's, its revision advances, and a new interactive search is
 * committed, which the API's sweep runs after commit. A correction that stands follows later edits of those identifiers. Caller holds the
 * capture lock, in the edit's transaction.
 */
export async function recordIdentityCorrections(client: PoolClient, after: CaptureSnapshotDto) {
  const corrected: string[] = []
  const examineLots = after.lots.filter((item) => !item.retired && !operatorLot(item))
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
        operatorKeys: next.operatorKeys,
        reason: 'operator',
      })
      corrected.push(lot.id)
    }
  }
  return corrected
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
