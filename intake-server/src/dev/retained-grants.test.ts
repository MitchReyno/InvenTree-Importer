import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { grantRetainedRunner } from './retained-grants.ts'
import type { DevState } from './state.ts'

const url = (role: string) => `postgresql://intake_${role}:secret@127.0.0.1/intake_dev`

/** The roles `state` has granted to it. */
async function granted(state: object) {
  const roles = new Set<string>()
  const { pool } = fakePool([
    {
      match: /^GRANT /,
      reply: (_values, text) => {
        roles.add(/ TO (\S+)$/.exec(text)![1]!)
        return []
      },
    },
    { match: 'to_regclass', reply: ([relation]) => [{ relation }] },
  ])
  await grantRetainedRunner(pool, state as DevState)
  return [...roles]
}

describe('retained-grants', () => {
  test('a retained runner’s two logins are granted again', async () => {
    const runnerConfig = { runnerDatabaseUrl: url('runner'), applyDatabaseUrl: url('apply') }

    assert.deepEqual(await granted({ version: 1, runnerConfig }), ['intake_runner', 'intake_apply'])
  })

  test('a state with no runner of its own grants nothing', async () => {
    assert.deepEqual(await granted({ version: 2 }), [])
    assert.deepEqual(await granted({ version: 3 }), [])
  })
})
