import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, ManualEffectDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { BoughtAsRow } from '#/capture/bought-as.repository.ts'
import type { ClaimOutcome, ClaimsReader } from '#/execution/claims.service.ts'
import { orderSpecDigest, orderStepKey } from '#/execution/effects/purchase-order-plan.ts'
import { ORDER_BATCH_DRAFT, orderBatch, orderBatchLot } from './order-batch.ts'

export const RUN = testId('e', 1)
export const INTENT = testId('e', 2)
const SPEC = { supplier: { pk: '72' }, number: null, date: null }

export interface MadeRound {
  outcome?: ClaimOutcome
  live?: boolean
  pk?: string
  specDigest?: string
}

/** The claims of one order's rounds, oldest first, as `claimsReader` gives them. */
export function chain(rounds: MadeRound[], draftId = ORDER_BATCH_DRAFT) {
  const claims = rounds.map(({ outcome = 'made', live = true, pk = '12', specDigest }) => ({
    row: { specDigest: Buffer.from(specDigest ?? orderSpecDigest(SPEC), 'hex') },
    runId: RUN,
    operationKey: orderStepKey(draftId, 'create_order'),
    live,
    outcome,
    state: {
      certainty: outcome === 'made' || outcome === 'gone' ? 'confirmed' : 'unknown',
      createIntentId: INTENT,
      remotePks: ['made', 'gone', 'kept'].includes(outcome) ? [pk] : [],
      recordDeleted: outcome === 'gone',
      verification: null,
      conflict: null,
    },
    plan: {},
  }))
  const last = claims.at(-1)!
  return { claims, last, live: last.live ? last : null }
}

export type Chains = Record<string, ReturnType<typeof chain>>

export const ORDERED_LOTS = [1, 2].map((n) => orderBatchLot(n))
const effect = (n: number) => ({ lot_id: testId('1', n), part_id: '29' }) as ManualEffectDto

/** What preparation reads a batch's order from: its first lot selected, and these claims on orders. */
export function askedScope(
  snapshot: CaptureSnapshotDto = orderBatch({}, { lots: ORDERED_LOTS }),
  orders: Chains = {},
  {
    added = [],
    capability = 'owned-fake-effects/5',
    boughtAs = [],
  }: { added?: string[]; capability?: string; boughtAs?: BoughtAsRow[] } = {},
) {
  const { pool, queries } = fakePool([
    { match: 'FROM public.capture_bought_as', reply: () => boughtAs },
    { match: 'from "capture_', reply: () => [] },
    { match: 'from "processing_match"', reply: () => [] },
  ])
  const claims = {
    orders: async () => new Map(Object.entries(orders)),
    record: async (_source: unknown, draftId: string) => orders[draftId] ?? null,
    lots: async () => new Map(added.map((key) => [key, { live: {} }])),
  } as unknown as ClaimsReader
  const scope = {
    source: { targetId: testId('b', 2), originalSourceKey: snapshot.source_id },
    snapshot,
    material: { effects: [effect(1)], selected: [testId('1', 1)], partChanges: new Map() },
    parts: [],
    companies: [],
    capability,
  }
  return { client: pool as unknown as PoolClient, claims, scope, queries }
}
