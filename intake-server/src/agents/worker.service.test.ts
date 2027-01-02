import { testId } from '@invimport/contracts/testing'
import type { Pool, PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { fakeTables } from '#test/support/fake-tables.ts'
import { acquireAgentSupervisor, lockAgentSupervisor } from './worker.service.ts'

const CONFIG = FAKE_BINDING as unknown as ProcessingConfig
const STARTED = '1795592604243857'

/** A database whose supervisor lock may be `taken`, and whose fenced writes may still run. */
function world() {
  const state = {
    taken: false,
    /** What waiting for the writes in flight ends in, once `during` has run. */
    fence: null as Error | null,
    during: () => {},
    /** The slots a worker before this one still holds. */
    held: [] as unknown[][],
  }
  const waits: unknown[] = []
  const fake = fakeTables({}, [
    // `tryLockProcess`
    { match: 'SELECT pg_try_advisory_lock', reply: () => [{ acquired: !state.taken }] },
    // `selectOwnBackend`
    { match: 'FROM pg_stat_activity activity', reply: () => [{ pid: 41_207, started: STARTED }] },
    {
      match: /^SELECT set_config\('lock_timeout'/,
      reply: ([wait]) => {
        waits.push(wait)
        return []
      },
    },
    { match: /^SELECT set_config/, reply: () => [] },
    // `lockFence`
    {
      match: 'SELECT pg_advisory_xact_lock',
      reply: () => {
        state.during()
        if (state.fence) {
          throw state.fence
        }
        return []
      },
    },
    // `selectHeldSlots`
    { match: /from "agent_slot"/, reply: () => state.held },
  ])
  const connections: PoolClient[] = []
  const pool = {
    connect: async () => {
      const client = await fake.pool.connect()
      connections.push(client)
      return client
    },
  } as unknown as Pool
  const discarded = () => fake.releases.map((release) => release.discarded)
  return { ...fake, connections, pool, discarded, state, waits }
}

describe('worker.service', () => {
  test('a supervisor keeps the connection its lock is on, and says who it is', async () => {
    const { discarded, pool, waits } = world()

    const { fence } = await lockAgentSupervisor(pool, CONFIG, { fenceWaitMs: 250 })

    assert.include(fence, { backendPid: 41_207, backendStartMicros: STARTED })
    assert.strictEqual(fence.process.lock.name, `agent-supervisor:${CONFIG.actorId}`)
    assert.deepEqual(discarded(), [])
    assert.deepEqual(waits, ['250ms'])
  })

  test('a second supervisor is refused, and its connection dropped', async () => {
    const { discarded, pool, queries, state } = world()
    state.taken = true

    await expect(lockAgentSupervisor(pool, CONFIG)).rejects.toThrow(
      'agent_supervisor_already_running',
    )

    assert.deepEqual(discarded(), [true])
    assert.lengthOf(queries, 1)
  })

  test('writes of the worker before it that do not end in time keep it from starting', async () => {
    const { discarded, pool, state } = world()
    state.fence = Object.assign(new Error('canceling statement'), { code: '55P03' })

    await expect(lockAgentSupervisor(pool, CONFIG)).rejects.toThrow(
      'agent_supervisor_writes_in_flight',
    )

    assert.deepEqual(discarded(), [true], 'which lets the lock go')
  })

  test('losing the connection while it waits is reported as the lock lost', async () => {
    const { connections, pool, state } = world()
    const lost = new Error('Connection terminated unexpectedly')
    state.fence = lost
    state.during = () => {
      connections[0]!.emit('error', lost)
    }

    await expect(lockAgentSupervisor(pool, CONFIG)).rejects.toMatchObject({
      message: 'agent_supervisor_lock_lost',
      cause: lost,
    })
  })

  test('with nothing held from before, the supervisor starts', async () => {
    const { discarded, pool } = world()

    assert.strictEqual((await acquireAgentSupervisor(pool, CONFIG, {})).fence.backendPid, 41_207)
    assert.deepEqual(discarded(), [])
  })

  test('a slot whose turn may still be running keeps it from starting', async () => {
    const { discarded, pool, state } = world()
    // A turn whose child ran on this host, which nothing can confirm gone
    state.held = [
      [testId('a', 1), '3', 'host', null, FAKE_BINDING.targetId, FAKE_BINDING.targetContextId],
    ]

    await expect(acquireAgentSupervisor(pool, CONFIG, {})).rejects.toThrow(
      'agent_reap_confirmation_required',
    )

    assert.deepEqual(discarded(), [true])
  })
})
