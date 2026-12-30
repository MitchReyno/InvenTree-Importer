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
import { claimsReader, type Claim } from '#/execution/claims.service.ts'
import type { OrderReader } from '#/inventory/order-reads.ts'
import { deploymentBinding, type ManualConfig } from '#/review/authority.service.ts'
import { knownCompanies, knownPartBindings } from '#/review/effects-plan.service.ts'
import { materializeWithMedia } from '#/review/media/media-material.service.ts'
import { lotBoughtAs, type AskedLot, type HeldParts } from './lot-bought-as.ts'
import type { OrderAsk, RequestedLot } from './order-facts.ts'
import { NEW_PART } from './lot-supplier-part.ts'
import { othersNumbers } from './order-numbers.ts'
import { askedRound } from './order-preparation.service.ts'
import { readPart } from './order-reading.service.ts'

/**
 * Whether InvenTree got the lot, which then has nothing left to add to its Part. A lot whose round
 * is approved, running or stopped may still add its supplier part.
 */
export const isAdded = (chain: { live: Pick<Claim, 'outcome'> | null } | undefined) =>
  chain?.live != null && ['made', 'kept', 'gone'].includes(chain.live.outcome)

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
  const chains = await claims.lots(
    config.targetId,
    snapshot.lots.map((item) => item.contribution_key),
  )
  const added = snapshot.lots.filter((item) => isAdded(chains.get(item.contribution_key)))
  const others = await othersOfPart(client, snapshot, lot, new Set(added))
  return { ask, lot, numbers, others: othersNumbers(others, ask), parts, companies }
}

/** What other lots of the lot's Part would still add to it, unless they are left out of the batch. */
async function othersOfPart(
  client: PoolClient,
  { id: batchId, lots, parts }: Pick<CaptureSnapshotDto, 'id' | 'lots' | 'parts'>,
  { lotId, part }: RequestedLot,
  added: ReadonlySet<CaptureSnapshotDto['lots'][number]>,
) {
  const others = lots.filter(
    (item) => item.id !== lotId && !item.retired && !item.excluded && !added.has(item),
  )
  const targets = snapshotTargets(
    { lots, parts },
    others.map(({ id }) => id),
  )
  const sharing = new Map([...targets].filter(([, target]) => target === part))
  const choices = await companyPartChoices(client, batchId, sharing)
  return choices.flatMap(({ role, choice }) => (role === 'supplier' ? [choice] : []))
}

/** What a preparation would read of the lot's Part, or null when InvenTree didn't show it all. */
export async function heldParts(
  reader: OrderReader,
  { part }: Pick<RequestedLot, 'part'>,
  { supplierPk }: Pick<OrderAsk, 'supplierPk'>,
): Promise<HeldParts | null> {
  if (part === null) {
    return NEW_PART
  }
  const page = { limit: MAX_HELD_SUPPLIER_PARTS, offset: 0 }
  const reads = {
    async part(pk: string) {
      const read = await reader.part(pk)
      return read.kind === 'found' ? read.value : null
    },
    async supplierParts(of: string, supplier: string) {
      const read = { kind: 'list_supplier_parts', part: of, supplier, ...page } as const
      const listed = await reader.supplierParts(read)
      return listed.kind === 'found' && listed.rows.length === listed.count ? listed.rows : null
    },
  }
  return readPart(reads, part, supplierPk)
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
