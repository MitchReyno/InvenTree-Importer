import type { Pool, PoolClient } from 'pg'
import {
  MAX_HELD_SUPPLIER_PARTS,
  type CaptureSnapshotDto,
  type LotBoughtAsDto,
} from '@invimport/contracts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { companyPartChoices, snapshotTargets } from '#/capture/existing-part-choices.service.ts'
import { fail } from '#/capture/model.ts'
import { requireCurrentTargetContext } from '#/capture/target-context.service.ts'
import { readTransaction } from '#/db/read-transaction.ts'
import { claimsReader } from '#/execution/claims.service.ts'
import type { OrderReader } from '#/inventory/order-reads.ts'
import { deploymentBinding, type ManualConfig } from '#/review/authority.service.ts'
import { knownCompanies, knownPartBindings } from '#/review/effects-plan.service.ts'
import { materializeWithMedia } from '#/review/media/media-material.service.ts'
import { lotBoughtAs, type AskedLot, type HeldParts } from './lot-bought-as.ts'
import type { OrderAsk, RequestedLot } from './order-facts.ts'
import { othersNumbers } from './order-numbers.ts'
import { askedRound } from './order-preparation.service.ts'

/** What a preparation of this lot alone would ask of the order, or null for a lot on none. */
async function askedForLot(
  client: PoolClient,
  config: ManualConfig,
  batchId: string,
  lotId: string,
): Promise<AskedLot | null> {
  const { snapshot, sourceId, originalSourceKey } = await captureInTransaction(
    client,
    config,
    batchId,
  )
  if (!snapshot.lots.some(({ id, retired }) => id === lotId && !retired)) {
    fail('subject_not_found', 404)
  }
  const source = { targetId: config.targetId, sourceId, originalSourceKey }
  const claims = claimsReader(client)
  const material = await materializeWithMedia(client, config, snapshot, [lotId], false)
  const parts = await knownPartBindings(client, source, material, claims)
  const { companies } = await knownCompanies(client, source, material, parts, claims)
  const binding = await deploymentBinding(client, config)
  const scope = { source, snapshot, material, parts, companies, capability: binding?.capability }
  const round = await askedRound(client, claims, scope)
  const ask = round?.request.ask
  const lot = round?.request.lots.find(({ onOrder }) => onOrder)
  const numbers = round?.numbers[lotId]
  if (!ask || !lot || !numbers) {
    return null
  }
  const others = othersNumbers(await othersOfPart(client, snapshot, lot), ask)
  return { ask, lot, numbers, others, parts, companies }
}

/** What other lots of the lot's Part would add to it, unless they are left out of the batch. */
async function othersOfPart(
  client: PoolClient,
  { id: batchId, lots, parts }: Pick<CaptureSnapshotDto, 'id' | 'lots' | 'parts'>,
  { lotId, part }: RequestedLot,
) {
  const others = lots.filter(({ id, retired, excluded }) => id !== lotId && !retired && !excluded)
  const targets = snapshotTargets(
    { lots, parts },
    others.map(({ id }) => id),
  )
  const sharing = new Map([...targets].filter(([, target]) => target === part))
  const choices = await companyPartChoices(client, batchId, sharing)
  return choices.flatMap(({ role, choice }) => (role === 'supplier' ? [choice] : []))
}

/** The Part's supplier parts from the order's supplier, or null when InvenTree didn't show them. */
export async function heldParts(
  reader: OrderReader,
  { part }: Pick<RequestedLot, 'part'>,
  { supplierPk }: Pick<OrderAsk, 'supplierPk'>,
): Promise<HeldParts | null> {
  if (part === null || supplierPk === null) {
    return { purchaseable: true, supplierParts: [] }
  }
  // InvenTree refuses to list the supplier parts of a Part it doesn't buy.
  const flags = await reader.part(part)
  if (flags.kind !== 'found') {
    return null
  }
  const { purchaseable } = flags.value
  if (!purchaseable) {
    return { purchaseable, supplierParts: [] }
  }
  const page = { limit: MAX_HELD_SUPPLIER_PARTS, offset: 0 }
  const read = { kind: 'list_supplier_parts', part, supplier: supplierPk, ...page } as const
  const listed = await reader.supplierParts(read)
  const whole = listed.kind === 'found' && listed.rows.length === listed.count
  return whole ? { purchaseable, supplierParts: listed.rows } : null
}

/**
 * Which supplier part a lot on the batch's order would go on as it stands, and those it could,
 * decided as a preparation of every lot of its Part does.
 */
export async function readLotBoughtAs(
  pool: Pool,
  config: ManualConfig,
  reader: OrderReader | undefined,
  batchId: string,
  lotId: string,
): Promise<LotBoughtAsDto> {
  const asked = await readTransaction(pool, (client) => askedForLot(client, config, batchId, lotId))
  if (!asked) {
    return { state: 'not_ordered' }
  }
  if (!reader) {
    return { state: 'unavailable' }
  }
  await requireCurrentTargetContext(pool, config)
  const held = await heldParts(reader, asked.lot, asked.ask)
  await requireCurrentTargetContext(pool, config)
  return held ? lotBoughtAs(asked, held) : { state: 'unavailable' }
}
