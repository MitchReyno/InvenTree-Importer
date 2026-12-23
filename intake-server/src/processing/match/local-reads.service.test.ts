import type { MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { LOT, PROPOSAL } from '#test/support/match-results.ts'
import { competingLots, contributionApprovals } from './local-reads.service.ts'
import type { MatchRequest } from './state.service.ts'

const [BATCH, OTHER_BATCH, OTHER_LOT] = [testId('c', 2), testId('c', 1), testId('a', 2)]
const config = {
  actorId: testId('9', 1),
  targetId: testId('9', 2),
  targetContextId: testId('9', 3),
} as ProcessingConfig

const request = (keys: MatchKeyDto[], change: Partial<MatchRequest> = {}): MatchRequest => ({
  schema_version: 'bench-intake-match-request/1',
  batch_id: BATCH,
  lot_id: LOT,
  generation: '1',
  identity: { kind: 'examine', proposal_id: PROPOSAL },
  keys,
  reason: 'examine',
  ...change,
})

/** The lots found competing when each of `theirs` is another batch's lot's search keys. */
async function competing(ours: MatchKeyDto[], ...theirs: MatchKeyDto[][]) {
  const { pool, queries } = fakePool([
    // `selectCompetingLots`
    {
      match: 'FROM public.processing_match m',
      reply: () =>
        theirs.map((keys) => ({
          batch_id: OTHER_BATCH,
          title: 'Other batch',
          lot_id: OTHER_LOT,
          label: 'Reel',
          request_bytes: Buffer.from(
            canonicalRecord(request(keys, { batch_id: OTHER_BATCH, lot_id: OTHER_LOT })),
          ),
        })),
    },
  ])
  const found = await competingLots(await pool.connect(), config, request(ours))
  return { found, queries }
}
const mpn = (value: string, manufacturer?: string, manufacturer_pk?: string): MatchKeyDto => ({
  kind: 'mpn',
  mpn: value,
  ...(manufacturer ? { manufacturer } : {}),
  ...(manufacturer_pk ? { manufacturer_pk } : {}),
})

describe('local-reads.service', () => {
  describe('another batch’s lot competes', () => {
    test('when it shares a key that names one Part, saying which', async () => {
      const key = mpn('RC0603FR-0710KL', 'Yageo')

      const { found, queries } = await competing(
        [key],
        [mpn('rc0603fr-0710kl', 'YAGEO')],
        [mpn('LM317T', 'Yageo')],
      )

      assert.deepEqual(found, [
        {
          batchId: OTHER_BATCH,
          batchTitle: 'Other batch',
          lotId: OTHER_LOT,
          lotLabel: 'Reel',
          matched: [{ key, reason: 'mpn_and_manufacturer' }],
        },
      ])
      assert.deepEqual(
        [...queries[0]!.values],
        [BATCH, config.actorId, config.targetId, config.targetContextId, 10_001],
      )
    })

    test('by maker record where both have one, and by name otherwise', async () => {
      const shares = async (ours: MatchKeyDto, theirs: MatchKeyDto) =>
        (await competing([ours], [theirs])).found.length === 1

      assert.isTrue(await shares(mpn('X1', 'Yageo', '6'), mpn('X1', 'Phycomp', '6')))
      assert.isFalse(await shares(mpn('X1', 'Yageo', '6'), mpn('X1', 'Yageo', '7')))
      assert.isTrue(await shares(mpn('X1', 'Yageo', '6'), mpn('X1', 'Yageo')))
      assert.isFalse(await shares(mpn('X1', 'Yageo', '6'), mpn('X1', 'Vishay')))
    })

    test('by each kind of strong key, only against the same kind', async () => {
      const kinds: [MatchKeyDto, MatchKeyDto, string][] = [
        [
          { kind: 'type', type: '2N3055', manufacturer: 'RCA' },
          { kind: 'type', type: '2n3055', manufacturer: 'rca' },
          'type_and_manufacturer',
        ],
        [
          { kind: 'nsn', nsn: '5961-00-123-4567' },
          { kind: 'nsn', nsn: '5961-00-123-4567' },
          'nsn_stock_tag',
        ],
        [{ kind: 'ipn', ipn: 'RES-0144' }, { kind: 'ipn', ipn: 'res-0144' }, 'ipn'],
        [{ kind: 'sku', sku: '311-10KHRCT' }, { kind: 'sku', sku: '311-10khrct' }, 'sku'],
      ]
      for (const [key, theirs, reason] of kinds) {
        const others = kinds.filter(([other]) => other.kind !== key.kind).map(([other]) => other)

        const { found } = await competing([key], others, [theirs])

        assert(found !== 'incomplete')
        assert.deepEqual(
          found.map(({ matched }) => matched),
          [[{ key, reason }]],
          key.kind,
        )
      }
    })
  })

  test('with no strong key of its own, a lot is compared with none', async () => {
    const weak = mpn('RC0603FR-0710KL')

    const { found, queries } = await competing([weak], [weak])

    assert.deepEqual(found, [])
    assert.lengthOf(queries, 0)
  })

  test('more lots than one search compares leaves it incomplete', async () => {
    const other = [mpn('LM317T', 'TI')]
    const lots = (count: number) => Array.from({ length: count }, () => other)

    assert.isArray((await competing(other, ...lots(10_000))).found)
    assert.strictEqual((await competing(other, ...lots(10_001))).found, 'incomplete')
  })

  test('an approval of the lot’s contribution lists its confirmed stock once', async () => {
    const run = { run_id: testId('d', 1), batch_id: OTHER_BATCH, readable: true, uncertain: false }
    const { pool, queries } = fakePool([
      // `selectContributionApprovals`
      {
        match: 'FROM public.capture_lot l',
        reply: () => [
          { ...run, confirmed: ['9', '12', '9'] },
          { ...run, readable: false, uncertain: true, confirmed: null },
        ],
      },
    ])

    const found = await contributionApprovals(await pool.connect(), config, LOT)

    const approval = { runId: run.run_id, batchId: OTHER_BATCH }
    assert.deepEqual(found, [
      { ...approval, readable: true, confirmedStock: ['12', '9'], uncertain: false },
      { ...approval, readable: false, confirmedStock: [], uncertain: true },
    ])
    assert.deepEqual(
      [...queries[0]!.values],
      [LOT, config.actorId, config.targetContextId, config.targetId],
    )
  })
})
