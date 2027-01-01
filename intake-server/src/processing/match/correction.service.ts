import type { PoolClient } from 'pg'
import {
  confirmedSearched,
  type CaptureSnapshotDto,
  type MatchIdentityDto,
  type MatchKeyDto,
  type MergedIdentityFieldDto,
} from '@invimport/contracts'
import { identityProposals, mergeIdentity, searchKeysOf } from './identity.service.ts'
import { stableIdentityOf } from '#/processing/stable-identity.service.ts'
import { companiesAgree, mpnKey, namesCompany, operatorKeys, operatorLot } from './keys.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'
import {
  decodeIdentity,
  decodeRequest,
  lockMatch,
  operatorKeysOf,
  readMatch,
  requestSearch,
  madeFromOperatorKeys,
  requestKeysDigest,
  keysDigest,
  type MatchRow,
} from './state.service.ts'
import { selectRequestBytes } from './searches.repository.ts'
import { withoutStaleAmendments } from './stale-amendments.service.ts'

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
 * Part or one a New Part decision made, those the correction was searched with. A bare name
 * corrects nothing, nor does a lot last searched without evidence: its keys may be ones Examine
 * gave before the evidence left it.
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
  if (held && row.binding.operator) {
    // TODO(#1325): a correction is dropped here too once its lot's photos leave and come back.
    return []
  }
  return held?.filter(namesCompany) ?? confirmedIdentifiers(snapshot, lot)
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
 * operator's, its revision advancing only when the confirmed identifiers change, without Research's
 * stale amendments.
 */
export async function correctedIdentity(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow,
) {
  const confirmed = await correctionKeys(client, snapshot, lot, row)
  const known = decodeIdentity(row)
  /** What the operator said is as it was, whatever became of the amendments to it. */
  const unrevised =
    known.kind === 'operator' && (await madeFromOperatorKeys(client, row.lotId, known, confirmed))
  const identity: MatchIdentityDto = unrevised
    ? await withoutStaleAmendments(client, known)
    : {
        kind: 'operator',
        revision: known.kind === 'operator' ? (BigInt(known.revision) + 1n).toString() : '1',
      }
  return {
    identity,
    changed: identity !== known,
    unrevised,
    ...(await searchKeysOf(client, identity, confirmed)),
  }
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
        reason: 'operator',
      })
      corrected.push(lot.id)
    }
  }
  return corrected
}

/**
 * After an operator's Capture edit of a batch, an Examine lot's operator correction whose draft
 * confirms nothing any more lapses, so its outcome is no longer in force: the lot returns to
 * Examine's identity at a new revision, or, with no current Examine identity, is searched with
 * nothing so Match asks. One that still confirms something was followed by
 * `recordIdentityCorrections`, which runs first. Only a lot still on a new Part is followed,
 * whether or not its draft is filled in. Caller holds the capture lock, in the edit's transaction.
 */
export async function followCorrections(client: PoolClient, after: CaptureSnapshotDto) {
  const examineLots = after.lots
    .filter((lot) => !lot.retired && !operatorLot(lot))
    .sort((a, b) => a.id.localeCompare(b.id))
  for (const lot of examineLots) {
    const row = await lockMatch(client, lot.id)
    const known = row ? decodeIdentity(row) : undefined
    if (!row || known?.kind !== 'operator') {
      continue
    }
    // A lot moved off its draft (to an existing Part by a decision, say) is Match's binding to
    // follow; only a draft's identifiers can be withdrawn under the correction.
    const part = after.parts.find((item) => item.id === lot.part_subject_id)
    if (!part || part.choice.mode === 'set') {
      continue
    }
    if (await correctionStands(client, after, lot, row)) {
      continue
    }
    const lapsed = await lapsedIdentity(client, after.id, lot.id, known.revision)
    if (
      lapsed.identity.kind === 'operator' &&
      (await requestKeysDigest(client, row.lotId, row.searchGeneration))?.equals(keysDigest([]))
    ) {
      continue
    }
    await requestSearch(client, {
      batchId: after.id,
      lotId: lot.id,
      ...lapsed,
      reason: 'operator',
    })
  }
}

/** What a lot whose correction lapsed is searched with: Examine's identity, else nothing. */
async function lapsedIdentity(
  client: PoolClient,
  batchId: string,
  lotId: string,
  correctionRevision: string,
) {
  const [stable] = await stableIdentityOf(client, batchId, lotId)
  if (stable) {
    const identity: MatchIdentityDto = { kind: 'examine', proposal_id: stable }
    return { identity, ...(await searchKeysOf(client, identity)) }
  }
  const identity: MatchIdentityDto = {
    kind: 'operator',
    revision: (BigInt(correctionRevision) + 1n).toString(),
  }
  return { identity, keys: [], coreKeys: [] }
}
