import type { Pool } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { EffectsPlan } from './effects-plan.ts'
import { tagsFactsFor } from './tags-facts.service.ts'

const RUN = testId('a', 1)
const TAGS = testId('a', 2)
const OTHER = testId('a', 3)
const plan = {
  effects: [
    { kind: 'link_stock_barcode', operationKey: OTHER, dependencies: ['stock'] },
    { kind: 'stock_tags', operationKey: TAGS, dependencies: ['stock', OTHER] },
  ],
} as unknown as EffectsPlan

type Intent = { key?: string; kind?: string; certainty?: string | null }

/** The step's facts once `intents` have been journalled in this order, from sequence 1. */
async function facts(
  intents: Intent[],
  receipts: { sequence: number; outcome: string; key?: string }[] = [],
) {
  const { pool } = fakePool([
    {
      match: /from "executor_supported_intent"/,
      reply: () =>
        intents.map((intent, index) => [
          testId('c', index + 1),
          intent.key ?? TAGS,
          intent.kind ?? 'create',
          index + 1,
          Buffer.from('{}'),
          null,
          intent.certainty === undefined ? 'unknown' : intent.certainty,
          null,
          null,
        ]),
    },
    {
      match: /from "executor_supported_assessment"/,
      reply: () =>
        receipts.map(({ sequence, outcome, key }) => [
          key ?? TAGS,
          testId('c', sequence),
          outcome,
          sequence,
        ]),
    },
  ])
  return (await tagsFactsFor(pool as unknown as Pool, RUN, plan)).get(TAGS)
}

describe('tags-facts.service', () => {
  test('a step never tried has nothing to recover', async () => {
    assert.deepEqual(await facts([]), {
      latestSend: null,
      receipt: null,
      dependencies: ['stock', OTHER],
    })
  })

  test('an update counts unless it is proved never to have left; reads and other steps never do', async () => {
    assert.strictEqual((await facts([{}, { certainty: 'none' }]))?.latestSend, 1)
    assert.strictEqual((await facts([{}, { certainty: null }]))?.latestSend, 2)
    assert.strictEqual((await facts([{}, { kind: 'verify' }, { key: OTHER }]))?.latestSend, 1)
  })

  test('the step’s own latest read-back is kept', async () => {
    const found = await facts(
      [{}],
      [
        { sequence: 2, outcome: 'unavailable' },
        { sequence: 3, outcome: 'missing_or_changed' },
        { sequence: 4, outcome: 'matches', key: OTHER },
      ],
    )
    assert.deepEqual(found?.receipt, { sequence: 3, outcome: 'missing_or_changed' })
  })

  test('a plan with no tags reads nothing', async () => {
    const { pool } = fakePool([])
    const none = await tagsFactsFor(pool as unknown as Pool, RUN, {
      effects: [],
    } as unknown as EffectsPlan)
    assert.strictEqual(none.size, 0)
  })
})
