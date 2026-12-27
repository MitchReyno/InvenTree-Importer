import type { MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeExecutor, journalCreate, RUN, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { LOT, PROPOSAL } from '#test/support/match-results.ts'
import { competingLots, contributionApprovals } from './local-reads.service.ts'
import type { MatchRequest } from './state.service.ts'

useSystemClock()

const [BATCH, OTHER_BATCH, OTHER_LOT] = [testId('c', 2), testId('c', 1), testId('a', 2)]
const config = {
  actorId: testId('9', 1),
  targetId: testId('9', 2),
  targetContextId: testId('9', 3),
} as ProcessingConfig

/** The target the plans of these runs are for. */
const targetConfig = { ...config, targetId: STOCK_PLAN.targetId }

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
          contribution_key: testId('f', 1),
          claimed: false,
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

  test('an approval of the lot’s contribution says what became of its stock', async () => {
    const [line, other] = STOCK_PLAN.operations
    const approval = { runId: RUN.runId, batchId: OTHER_BATCH }
    const read = async (
      certainty: 'confirmed' | 'unknown' | null,
      { readable = true, remotePk }: { readable?: boolean; remotePk?: string } = {},
    ) => {
      const run = fakeExecutor({
        routes: [
          // `selectContributionApprovals`
          {
            match: 'FROM public.capture_lot l',
            reply: () => [
              {
                run_id: RUN.runId,
                operation_key: line!.operationKey,
                batch_id: OTHER_BATCH,
                contribution_key: line!.contributionKey,
                readable,
              },
            ],
          },
        ],
      })
      // The other line's item is never the lot's.
      journalCreate(run.tables, other!.operationKey, { id: testId('d', 1), remotePk: '9' })
      if (certainty) {
        journalCreate(run.tables, line!.operationKey, { id: testId('d', 2), certainty, remotePk })
      }
      return contributionApprovals(run.client, targetConfig, LOT)
    }

    assert.deepEqual(await read('confirmed'), [
      { ...approval, readable: true, confirmedStock: ['7101'], uncertain: false },
    ])
    assert.deepEqual(await read('unknown'), [
      { ...approval, readable: true, confirmedStock: [], uncertain: true },
    ])
    // An item whose check differed isn't confirmed as the lot's.
    assert.deepEqual(await read('unknown', { remotePk: '7101' }), [
      { ...approval, readable: true, confirmedStock: [], uncertain: true },
    ])
    assert.deepEqual(await read('unknown', { readable: false }), [{ ...approval, readable: false }])
    assert.deepEqual(await read(null), [
      { ...approval, readable: true, confirmedStock: [], uncertain: false },
    ])
  })

  test('a lot its settled round never made is approved by none, and competes again', async () => {
    let creates = 0
    const rows: Record<string, unknown>[] = []
    const { client, apply, plan } = await newRecordsRun(
      { version: 5, makes: 'stock' },
      ([method, kind]) => {
        const sent = method === 'sendSupported' && kind === 'create_stock'
        creates += Number(sent)
        return sent && creates === 2
          ? caseNamed('stock_create_currency_unsupported').response
          : undefined
      },
      {
        routes: [
          { match: 'FROM public.capture_lot l', reply: () => rows },
          { match: 'FROM public.processing_match m', reply: () => rows },
        ],
      },
    )
    await apply()
    const planConfig = { ...config, targetId: plan.targetId }
    const [made, refused] = plan.operations.map(({ operationKey, contributionKey }) => ({
      run_id: RUN.runId,
      operation_key: operationKey,
      batch_id: OTHER_BATCH,
      contribution_key: contributionKey,
      readable: true,
    }))
    const key = mpn('LM317T', 'TI')
    const lot = {
      batch_id: OTHER_BATCH,
      title: 'Other batch',
      label: 'Reel',
      request_bytes: Buffer.from(canonicalRecord(request([key]))),
    }

    const approvedBy = async (row: object) => {
      rows.splice(0, rows.length, { ...row })
      return (await contributionApprovals(client, planConfig, LOT)).map(({ runId }) => runId)
    }
    assert.deepEqual(await approvedBy(made!), [RUN.runId])
    assert.deepEqual(await approvedBy(refused!), [])

    rows.splice(
      0,
      rows.length,
      { ...lot, lot_id: LOT, claimed: true, contribution_key: made!.contribution_key },
      { ...lot, lot_id: OTHER_LOT, claimed: true, contribution_key: refused!.contribution_key },
    )
    const found = await competingLots(client, planConfig, request([key]))
    assert(found !== 'incomplete')
    assert.deepEqual(
      found.map(({ lotId }) => lotId),
      [OTHER_LOT],
    )
  })
})
