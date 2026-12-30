import type { Pool, PoolClient } from 'pg'
import { MAX_HELD_SUPPLIER_PARTS, type LotBoughtAsDto } from '@invimport/contracts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { fail } from '#/capture/model.ts'
import { requireCurrentTargetContext } from '#/capture/target-context.service.ts'
import { readTransaction } from '#/db/read-transaction.ts'
import { claimsReader } from '#/execution/claims.service.ts'
import type { HeldSupplierPart, OrderReader } from '#/inventory/order-reads.ts'
import { deploymentBinding, type ManualConfig } from '#/review/authority.service.ts'
import { knownCompanies, knownPartBindings } from '#/review/effects-plan.service.ts'
import { materializeWithMedia } from '#/review/media/media-material.service.ts'
import { lotBoughtAs, type AskedLot } from './lot-bought-as.ts'
import type { OrderAsk, RequestedLot } from './order-facts.ts'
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
  return ask && lot && numbers ? { ask, lot, numbers, parts, companies } : null
}

/** The Part's supplier parts from the order's supplier, or null when InvenTree didn't show them. */
export async function heldParts(
  reader: OrderReader,
  { part }: Pick<RequestedLot, 'part'>,
  { supplierPk }: Pick<OrderAsk, 'supplierPk'>,
): Promise<HeldSupplierPart[] | null> {
  if (part === null || supplierPk === null) {
    return []
  }
  // InvenTree refuses to list the supplier parts of a Part it doesn't buy.
  const flags = await reader.part(part)
  if (flags.kind !== 'found') {
    return null
  }
  if (!flags.value.purchaseable) {
    return []
  }
  const page = { limit: MAX_HELD_SUPPLIER_PARTS, offset: 0 }
  const read = { kind: 'list_supplier_parts', part, supplier: supplierPk, ...page } as const
  const listed = await reader.supplierParts(read)
  return listed.kind === 'found' && listed.rows.length === listed.count ? listed.rows : null
}

/**
 * Which supplier part a lot on the batch's order would go on as it stands, and those it could,
 * decided as preparation does. A confirmed number of another lot isn't among them.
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
  const supplierParts = await heldParts(reader, asked.lot, asked.ask)
  await requireCurrentTargetContext(pool, config)
  return supplierParts ? lotBoughtAs(asked, supplierParts) : { state: 'unavailable' }
}
