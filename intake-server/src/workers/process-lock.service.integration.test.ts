import type { Pool } from 'pg'
import { describe, expect, onTestFinished, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  lockExclusiveProcess,
  requireProcessFence,
  type ExclusiveProcess,
  type FencedWrite,
  type ProcessFence,
} from './process-lock.service.ts'

useSystemClock()

const process = (name: string): ExclusiveProcess => ({
  lock: { name, seed: 9_001 },
  fence: { name: `${name}-fence`, seed: 9_002 },
  refusals: {
    alreadyRunning: 'already_running',
    writesInFlight: 'writes_in_flight',
    identityUnavailable: 'identity_unavailable',
  },
  lost: () => new Error('lock_lost'),
})

async function owned() {
  const db = await isolatedDatabase({ migrate: false })
  onTestFinished(() => db.dispose())
  const take = async (name: string, waitMs?: number) => {
    const lock = await lockExclusiveProcess(db.pool, process(name), waitMs)
    let held = true
    const release = () => {
      if (held) {
        held = false
        lock.owner.release(true)
      }
    }
    onTestFinished(release)
    return { ...lock, release }
  }
  return { ...db, take }
}

const write = (pool: Pool, fence: ProcessFence, kind: FencedWrite, work = async () => {}) =>
  transaction(pool, async (client) => {
    await requireProcessFence(client, fence, kind)
    await work()
  })

/** Ends the lock's connection at the server, which the process isn't told of. */
const end = (pool: Pool, { backendPid }: ProcessFence) =>
  pool.query('SELECT pg_terminate_backend($1, 5000)', [backendPid])

describe('process-lock.service', () => {
  test('a second process of the same name is refused, and one of another isn’t', async () => {
    const { take } = await owned()
    const first = await take('a')

    await expect(take('a')).rejects.toThrow('already_running')
    await take('b')

    first.release()
    await expect.poll(() => take('a').then(() => 'taken', String)).toBe('taken')
  })

  test('a process without its lock may settle only until another takes it', async () => {
    const { pool, take } = await owned()
    const { fence } = await take('a')
    await write(pool, fence, 'ownership')

    await end(pool, fence)
    await expect(write(pool, fence, 'ownership')).rejects.toThrow('lock_lost')
    await write(pool, fence, 'settlement')

    const next = await take('a')
    await expect(write(pool, fence, 'settlement')).rejects.toThrow('lock_lost')
    await write(pool, next.fence, 'ownership')
  })

  test('a new process waits for a write in flight, and refuses once it has waited enough', async () => {
    const { pool, take } = await owned()
    const { fence } = await take('a')
    await write(pool, fence, 'ownership', async () => {
      await end(pool, fence)
      await expect(take('a', 50)).rejects.toThrow('writes_in_flight')
    })

    await take('a', 50)
  })
})
