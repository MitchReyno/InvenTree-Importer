import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import type { ObservedDefault } from './credential-holds.repository.ts'
import { observeDefault } from './credential-default.service.ts'

const KIND = { provider: 'claude', authentication: 'subscription' } as const
const EPOCH = 'a1'.repeat(16)
const OTHER_EPOCH = 'b2'.repeat(16)
const VERSION = 'c3'.repeat(16)

/** Observes a default over `stored`, checks it was offered as the first, and answers what replaced it. */
async function observed(
  stored: ObservedDefault | undefined,
  fact: { epoch: string; generation: number },
  order: bigint,
  inserted = false,
) {
  const written: unknown[][] = []
  const offered: unknown[][] = []
  const { pool } = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
    {
      match: 'INSERT INTO agent_credential_observed_default',
      reply: (values) => {
        offered.push([...values])
        return { rows: [], rowCount: inserted ? 1 : 0 }
      },
    },
    { match: 'FOR UPDATE', reply: () => (stored ? [stored] : []) },
    {
      match: 'UPDATE agent_credential_observed_default',
      reply: (values) => {
        written.push([...values])
        return []
      },
    },
  ])
  await observeDefault(pool as unknown as Pool, KIND, { version_id: VERSION, ...fact }, order)
  assert.deepEqual(offered, [
    [KIND.provider, KIND.authentication, VERSION, fact.epoch, fact.generation, order],
  ])
  return written
}

const stored: ObservedDefault = { epoch: EPOCH, generation: '9', request_order: '5' }

describe('credential-default.service', () => {
  test('the first default seen is inserted, and nothing is replaced', async () => {
    assert.deepEqual(await observed(undefined, { epoch: EPOCH, generation: 1 }, 1n, true), [])
  })

  test('within an epoch the higher generation wins, whichever request saw it', async () => {
    assert.deepEqual(await observed(stored, { epoch: EPOCH, generation: 10 }, 4n), [
      ['claude', 'subscription', VERSION, EPOCH, 10, 5n],
    ])
    assert.deepEqual(await observed(stored, { epoch: EPOCH, generation: 8 }, 6n), [])
  })

  test('the same generation is written again only for a later request', async () => {
    assert.deepEqual(await observed(stored, { epoch: EPOCH, generation: 9 }, 6n), [
      ['claude', 'subscription', VERSION, EPOCH, 9, 6n],
    ])
    assert.deepEqual(await observed(stored, { epoch: EPOCH, generation: 9 }, 5n), [])
  })

  test('across epochs the later request wins, whatever its generation', async () => {
    assert.deepEqual(await observed(stored, { epoch: OTHER_EPOCH, generation: 1 }, 6n), [
      ['claude', 'subscription', VERSION, OTHER_EPOCH, 1, 6n],
    ])
    assert.deepEqual(await observed(stored, { epoch: OTHER_EPOCH, generation: 99 }, 5n), [])
  })

  test('a row that was neither inserted nor found is a fault', async () => {
    await expect(observed(undefined, { epoch: EPOCH, generation: 1 }, 1n)).rejects.toThrow(
      'observed_default_missing',
    )
  })
})
