import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchKeyDto } from '@invimport/contracts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import { identityProposals } from '#/processing/match/identity.service.ts'
import { amendmentKeys, examineKeys, noteKeys } from '#/processing/match/keys.ts'
import { decodeIdentity, operatorKeysOf, readMatch } from '#/processing/match/state.service.ts'
import type { ManualMaterial } from '#/review/model.ts'
import type { LotNumbers, OrderRequest } from './order-facts.ts'
import { givenNumbers, lotNumbers } from './order-numbers.ts'

/** What was read from a lot and what Research found, apart, though Match searches them as one. */
async function identifiedKeys(
  client: PoolClient,
  lotId: string,
): Promise<{ read: MatchKeyDto[]; researched: MatchKeyDto[] }> {
  const row = await readMatch(client, lotId)
  if (!row) {
    return { read: [], researched: [] }
  }
  const identity = decodeIdentity(row)
  const { base, amendments, notes } = await identityProposals(client, identity)
  return {
    read: base ? examineKeys(base) : await operatorKeysOf(client, lotId, identity),
    // Only supplier numbers matter here, which no maker's name changes.
    researched: [
      ...amendments.flatMap(({ value }) => amendmentKeys(value, undefined)),
      ...notes.flatMap(({ value }) => noteKeys(value.match_notes, undefined)),
    ],
  }
}

function sharesPart(snapshot: CaptureSnapshotDto, partSubjectId: string) {
  const using = snapshot.lots.filter(
    (lot) => lot.part_subject_id === partSubjectId && !lot.retired && !lot.excluded,
  )
  return using.length > 1
}

/** By lot, the part numbers each lot on the order has for its supplier. */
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
  for (const { lotId, partSubjectId } of lots.filter(({ onOrder }) => onOrder)) {
    const part = parts.find(({ subjectId }) => subjectId === partSubjectId)
    const given = givenNumbers(part, partChanges.get(lotId)?.companies ?? [])
    const shared = part !== undefined && sharesPart(snapshot, partSubjectId)
    numbers[lotId] = lotNumbers({ given, shared, ...(await identifiedKeys(client, lotId)) }, ask)
  }
  return numbers
}
