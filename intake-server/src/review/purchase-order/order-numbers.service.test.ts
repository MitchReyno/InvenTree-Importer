import type { PoolClient } from 'pg'
import type { MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { part } from '#test/support/effects-run-plan.ts'
import { fakeTables } from '#test/support/fake-tables.ts'
import { orderBatch, orderBatchLot } from '#test/support/order-batch.ts'
import { ORDER_SUPPLIER } from '#test/support/order-plan.ts'
import { orderInput, requestedLot } from '#test/support/order-round.ts'
import { orderNumbers } from './order-numbers.service.ts'

const [LOT, PART] = [testId('1', 1), testId('3', 1)]
const FOUND = testId('c', 2)
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value ?? null))

const photo = {
  kind: 'media_version',
  evidence_id: testId('9', 1),
  version_id: testId('9', 2),
  sha256: 'b'.repeat(64),
}
const alias = (kind: string, value: string) => ({
  kind,
  value,
  sources: [photo],
  confidence: 'high',
})

/** What Research found the lot to be sold as. */
const amendment = {
  schema_version: 'research-identity/1',
  subject_id: LOT,
  summary: 'Two part numbers were on the page.',
  sources: [photo],
  relies_on: { fields: ['identity'], sources: [photo] },
  resolution: 'resolved',
  aliases: [alias('sku', 'M-144'), alias('distributor_code', '595-144')],
}

/** The numbers of lot 1, on a new Part Mouser sells as `N-1`, given what is known of the lot. */
async function numbers({
  identity,
  keys = [],
  lots = [orderBatchLot(1)],
  onOrder = true,
}: {
  identity?: MatchIdentityDto
  keys?: MatchKeyDto[]
  lots?: ReturnType<typeof orderBatchLot>[]
  onOrder?: boolean
} = {}) {
  const row = {
    lot_id: LOT,
    batch_id: testId('a', 1),
    search_generation: 1n,
    settled_generation: 1n,
    outcome_revision: 0n,
    state: 'searching',
    waits: [],
    identity_bytes: bytes(identity),
    binding: {},
    question_id: null,
    updated_at: new Date(0),
    identity_revision: 1n,
    identity_content_digest: null,
  }
  const request = {
    schema_version: 'bench-intake-match-request/1',
    batch_id: row.batch_id,
    lot_id: LOT,
    generation: '1',
    identity,
    keys,
    reason: 'operator',
  }
  const { pool } = fakeTables({ processing_match: identity ? [row] : [] }, [
    {
      match: 'FROM public.processing_match_search',
      reply: () => [{ request_bytes: bytes(request) }],
    },
    { match: 'value_bytes', reply: () => [{ value_bytes: bytes(amendment) }] },
  ])
  const lot = requestedLot(1, { lotId: LOT, partSubjectId: PART, onOrder })
  const { request: asked } = orderInput({ lots: [lot] })
  const made = part(PART, 'New Part', null)
  const spec = { ...made.spec, supplier: { company: { pk: ORDER_SUPPLIER }, sku: 'N-1' } }
  const snapshot = orderBatch({}, { lots })
  return orderNumbers(
    pool as unknown as PoolClient,
    asked,
    snapshot,
    [{ ...made, spec } as typeof made],
    new Map(),
  )
}

describe('order-numbers.service', () => {
  test('a lot nothing was read from has only what Records gives its Part', async () => {
    assert.deepEqual(await numbers(), { [LOT]: { confirmed: ['N-1'], read: [], researched: [] } })
  })

  test('a Part two lots share gives neither its number, unless one was left out', async () => {
    const shared = (fields = {}) => [
      orderBatchLot(1),
      orderBatchLot(2, { part_subject_id: PART, ...fields }),
    ]
    assert.isEmpty((await numbers({ lots: shared() }))[LOT]!.confirmed)
    const excluded = { reason: 'Broken', at: '2026-12-01T00:00:00.000Z' }
    assert.deepEqual((await numbers({ lots: shared({ excluded }) }))[LOT]!.confirmed, ['N-1'])
  })

  test('what the operator said, and what Research found, are kept apart', async () => {
    const identity = { kind: 'operator' as const, revision: '1', amendments: [FOUND] }
    const { read, researched } = (await numbers({ identity, keys: [{ kind: 'sku', sku: 'T-1' }] }))[
      LOT
    ]!
    assert.deepEqual([read, researched], [['T-1'], ['M-144', '595-144']])
  })

  test('a lot from another supplier is asked nothing of', async () => {
    assert.isEmpty(await numbers({ onOrder: false }))
  })
})
