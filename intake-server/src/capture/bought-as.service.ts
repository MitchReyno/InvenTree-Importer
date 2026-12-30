import type { PoolClient } from 'pg'
import {
  sameBoughtAsBasis,
  type BoughtAsBasisDto,
  type BoughtAsDto,
  type ChooseBoughtAsChangeDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { insertBoughtAs, selectLatestBoughtAs, type BoughtAsRow } from './bought-as.repository.ts'
import { lotTargets } from './existing-part-choices.service.ts'
import { fail } from './model.ts'
import { readReferenceDrafts } from './settings-intent.service.ts'

export interface KeptBoughtAs {
  basis: BoughtAsBasisDto
  choice: BoughtAsDto
}

function choiceOf(row: BoughtAsRow): BoughtAsDto | null {
  if (row.supplier_part_pk !== null) {
    return { pk: row.supplier_part_pk }
  }
  if (row.number !== null) {
    return { number: row.number }
  }
  return row.no_number ? { no_number: true } : null
}

const basisOf = (row: BoughtAsRow): BoughtAsBasisDto => ({
  part: row.part_pk === null ? { part_subject_id: row.part_subject_id! } : { pk: row.part_pk },
  supplier:
    row.supplier_pk === null ? { draft_id: row.supplier_draft_id! } : { pk: row.supplier_pk },
  numbers: row.numbers,
})

/** By lot, what the operator last said it was bought as, whether or not that still counts. */
export async function keptBoughtAs(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
): Promise<Map<string, KeptBoughtAs>> {
  const { rows } = await selectLatestBoughtAs(client, batchId, lotIds)
  return new Map(
    rows.flatMap((row) => {
      const choice = choiceOf(row)
      return choice ? [[row.lot_id, { basis: basisOf(row), choice }]] : []
    }),
  )
}

/** The choice kept for a lot, while it still counts for what the lot is now. */
export function countingBoughtAs(kept: KeptBoughtAs | undefined, now: BoughtAsBasisDto) {
  return kept && sameBoughtAsBasis(kept.basis, now) ? kept.choice : undefined
}

/** Whether the lot still uses that existing Part, or still none for a new one. */
async function usesPart(
  client: PoolClient,
  batchId: string,
  lotId: string,
  part: BoughtAsBasisDto['part'],
) {
  const target = (await lotTargets(client, batchId, [lotId])).get(lotId)
  return target === ('pk' in part ? part.pk : undefined)
}

/**
 * Keeps which supplier part a lot was bought as, or takes that back. What else it was said for is
 * the page's word: preparation works it out again, and a choice for something else doesn't count.
 */
export async function chooseBoughtAs(
  client: PoolClient,
  { batchId, actorId }: { batchId: string; actorId: string },
  { lot_id: lotId, basis, choice, base }: ChooseBoughtAsChangeDto,
  revision: string,
) {
  const { part, supplier, numbers } = basis
  const kept = (await keptBoughtAs(client, batchId, [lotId])).get(lotId)
  const saved = countingBoughtAs(kept, basis) ?? null
  const unchanged = [base, choice].some((shown) => canonical(shown) === canonical(saved))
  if (!unchanged || !(await usesPart(client, batchId, lotId, part))) {
    fail('record_field_changed', 409)
  }
  if ('draft_id' in supplier) {
    const drafts = await readReferenceDrafts(client, batchId)
    if (!drafts.some((item) => item.draft_id === supplier.draft_id && item.kind === 'company')) {
      fail('company_draft_unavailable', 409)
    }
  }
  await insertBoughtAs(client, {
    batchId,
    lot_id: lotId,
    part_pk: 'pk' in part ? part.pk : null,
    part_subject_id: 'pk' in part ? null : part.part_subject_id,
    supplier_pk: 'pk' in supplier ? supplier.pk : null,
    supplier_draft_id: 'pk' in supplier ? null : supplier.draft_id,
    numbers,
    supplier_part_pk: choice && 'pk' in choice ? choice.pk : null,
    number: choice && 'number' in choice ? choice.number : null,
    no_number: choice && 'no_number' in choice ? true : null,
    revision,
    actorId,
  })
}
