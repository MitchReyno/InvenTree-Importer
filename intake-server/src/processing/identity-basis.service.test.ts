import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { brokenBases, notCurrent, onBrokenBasis } from './identity-basis.service.ts'

const BATCH = testId('b', 1)
const [BASE, AMENDED, RESEARCH] = [testId('6', 1), testId('6', 2), testId('6', 3)]

/** Two proposals resting on `BASE`, whose kept lot moved on; one of them is also stale itself. */
async function basis() {
  const { pool, queries } = fakePool([
    // `selectFailingProposals`, whose third parameter counts a proposal's own stale row
    {
      match: /\$1::uuid.*\$2::uuid\[\].*\$3::boolean/s,
      reply: ([, , withStale]) => [
        { root: RESEARCH, id: BASE },
        { root: AMENDED, id: BASE },
        ...(withStale ? [{ root: RESEARCH, id: RESEARCH }] : []),
      ],
    },
  ])
  return { client: await pool.connect(), asked: () => queries.map(({ values }) => values) }
}

describe('identity-basis.service', () => {
  test('the proposals of a batch, or those named, that rest on a broken basis', async () => {
    const { client, asked } = await basis()
    const resting = new Set([RESEARCH, AMENDED])

    assert.deepEqual(await onBrokenBasis(client, { batchId: BATCH }), resting)
    assert.deepEqual(await onBrokenBasis(client, { proposalIds: [RESEARCH] }), resting)
    assert.deepEqual(
      await onBrokenBasis(client, { batchId: BATCH, proposalIds: [RESEARCH] }),
      resting,
    )

    assert.deepEqual(asked(), [
      [BATCH, null, false],
      [null, [RESEARCH], false],
      [BATCH, [RESEARCH], false],
    ])
  })

  test('a proposal with a stale row of its own is not current either', async () => {
    const { client, asked } = await basis()

    assert.deepEqual(await notCurrent(client, [RESEARCH, AMENDED]), new Set([RESEARCH, AMENDED]))

    assert.deepEqual(asked(), [[null, [RESEARCH, AMENDED], true]])
  })

  test('each broken basis is named once', async () => {
    const { client, asked } = await basis()

    assert.deepEqual(await brokenBases(client, [RESEARCH, AMENDED]), [BASE])

    assert.deepEqual(asked(), [[null, [RESEARCH, AMENDED], false]])
  })
})
