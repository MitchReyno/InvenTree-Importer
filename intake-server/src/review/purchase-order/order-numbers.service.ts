import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchKeyDto } from '@invimport/contracts'
import { countingBoughtAs, keptBoughtAs } from '#/capture/bought-as.service.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import { identityProposals } from '#/processing/match/identity.service.ts'
import { examineKeys } from '#/processing/match/keys.ts'
import { decodeIdentity, operatorKeysOf, readMatch } from '#/processing/match/state.service.ts'
import type { ManualMaterial } from '#/review/model.ts'
import type { LotNumbers, OrderRequest } from './order-facts.ts'
import { boughtAsBasis, givenNumbers, lotNumbers } from './order-numbers.ts'

/** What was read from a lot. Research's finds are left out: nothing says whose numbers they are. */
async function readKeys(client: PoolClient, lotId: string): Promise<MatchKeyDto[]> {
  const row = await readMatch(client, lotId)
  if (!row) {
    return []
  }
  const identity = decodeIdentity(row)
  const { base } = await identityProposals(client, identity)
  return base ? examineKeys(base) : await operatorKeysOf(client, lotId, identity)
}

function sharesPart(snapshot: CaptureSnapshotDto, partSubjectId: string) {
  const using = snapshot.lots.filter(
    (lot) => lot.part_subject_id === partSubjectId && !lot.retired && !lot.excluded,
  )
  return using.length > 1
}

/** By lot, its part numbers for the order's supplier, and what it was said to be bought as. */
export async function orderNumbers(
  client: PoolClient,
  { ask, lots }: OrderRequest,
  snapshot: CaptureSnapshotDto,
  parts: readonly PartBinding[],
  partChanges: ManualMaterial['partChanges'],
): Promise<Record<string, LotNumbers>> {
  const numbers: Record<string, LotNumbers> = {}
  if (!ask) {
    return numbers
  }
  const ordered = lots.filter(({ onOrder }) => onOrder)
  const lotIds = ordered.map(({ lotId }) => lotId)
  const kept = await keptBoughtAs(client, snapshot.id, lotIds)
  for (const lot of ordered) {
    const { lotId, partSubjectId } = lot
    const part = parts.find(({ subjectId }) => subjectId === partSubjectId)
    const given = givenNumbers(part, partChanges.get(lotId)?.companies ?? [])
    const shared = part !== undefined && sharesPart(snapshot, partSubjectId)
    const own = lotNumbers({ given, shared, read: await readKeys(client, lotId) }, ask)
    const chosen = countingBoughtAs(kept.get(lotId), boughtAsBasis(lot, parts, own, ask))
    numbers[lotId] = { ...own, ...(chosen ? { chosen } : {}) }
  }
  return numbers
}
