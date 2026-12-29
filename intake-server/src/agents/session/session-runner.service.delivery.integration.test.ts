import { mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import type { TestHooks } from '@invimport/test-kit'
import { until } from '@invimport/test-kit/io'
import type { Pool, PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { withSessions } from '#test/support/session-questions.ts'
import { leadSession } from '#test/support/sessions.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { runSessionTurn, type SessionDriver } from './session-runner.service.ts'

useSystemClock()

type Query = (...given: unknown[]) => Promise<unknown>

/**
 * The pool, whose reads of an attempt's state alone fail with the codes in `failures`, in turn. A
 * delivery reads the state too, but only once its transaction has begun.
 */
function failingStateReads(pool: Pool, failures: string[]) {
  const connect = async () => {
    const client = await pool.connect()
    // Any wrapper this connection's last user was given.
    Reflect.deleteProperty(client, 'query')
    const query = client.query.bind(client) as Query
    let first = true
    const failing: Query = (...given) => {
      const text = (given[0] as { text?: string }).text ?? String(given[0])
      const alone = first && text.startsWith('select "state" from "processing_attempt"')
      first = false
      const code = alone ? failures.shift() : undefined
      return code
        ? Promise.reject(Object.assign(new Error('database said no'), { code }))
        : query(...given)
    }
    client.query = failing as PoolClient['query']
    return client
  }
  return new Proxy(pool, {
    get: (target, key) => {
      const value: unknown = key === 'connect' ? connect : Reflect.get(target, key, target)
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  })
}

/** A queued lead session with three chat messages waiting, and what runs its turns. */
async function withQueuedLead(
  t: TestHooks,
  work: (lead: {
    sequences: bigint[]
    turn: (driver: SessionDriver, pool?: (pool: Pool) => Pool) => Promise<string>
    cancel: () => Promise<unknown>
    acked: () => Promise<bigint>
    failures: () => Promise<{ code: string; causes: { code: string }[] }[]>
  }) => Promise<void>,
) {
  const own = ownedResources(t)
  const stateRoot = await mkdtemp(join(tmpdir(), 'turn-delivery-'))
  own(() => rm(stateRoot, { recursive: true, force: true }))
  await withSessions(async ({ fixture, capture, url }) => {
    const lead = await leadSession(fixture, capture)
    const { pool } = fixture.db
    const batchId = capture.batch.id
    await pool.query("UPDATE agent_session SET session_state='queued' WHERE attempt_id=$1", [
      lead.attempt,
    ])
    await pool.query("UPDATE processing_attempt SET state='queued' WHERE id=$1", [lead.attempt])
    const sequences: bigint[] = []
    for (const text of ['first', 'second', 'third']) {
      const { seq } = await submitSessionInbox(fixture.api.pool, {
        binding: fixture.config,
        batchId,
        lineageId: lead.job,
        actorId: fixture.config.actorId,
        idempotencyKey: `chat:${text}`,
        kind: 'chat',
        payload: { text },
        attemptId: lead.attempt,
      })
      sequences.push(BigInt(seq))
    }
    await work({
      sequences,
      turn: (driver, wrapped = (given) => given) =>
        ownedTask(own, (signal) =>
          runSessionTurn(
            {
              pool: wrapped(fixture.runner.pool),
              config: fixture.config,
              host: {
                codexExecutable: 'unused',
                claudeExecutable: 'unused',
                stateRoot,
                env: {},
              },
              toolUrl: url,
              drivers: { 'synthetic-session/1': driver },
            },
            lead.attempt,
            signal,
          ),
        ),
      cancel: async () => {
        const { rows } = await pool.query<{ revision: string }>(
          'SELECT revision::text FROM processing_job WHERE id=$1',
          [lead.job],
        )
        return cancelProcessing(fixture.api.pool, fixture.config, batchId, lead.job, randomUUID(), {
          expected_revision: rows[0]!.revision,
          attempt_id: lead.attempt,
        })
      },
      acked: async () => {
        const { rows } = await pool.query<{ acked_seq: string }>(
          'SELECT acked_seq::text FROM agent_session_cursor WHERE session_lineage_id=$1',
          [lead.job],
        )
        return BigInt(rows[0]?.acked_seq ?? 0)
      },
      failures: async () => {
        const { rows } = await pool.query<{
          diagnostic: { code: string; causes: { code: string }[] }
        }>('SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1', [lead.attempt])
        return rows.map(({ diagnostic }) => diagnostic)
      },
    })
  })
}

async function logged(logs: { records: { event?: unknown }[] }, wanted: string) {
  await until(
    wanted,
    () => logs.records.some(({ event }) => event === wanted),
    (seen) => seen,
  )
}

describe('session-runner deliveries', () => {
  test('a finished turn acknowledges up to a refused item, which the next turn is given', async (t) => {
    await withQueuedLead(t, async ({ sequences, turn, acked }) => {
      const settled = await turn(async (given) => {
        for (const taken of [true, false, true]) {
          const next = await given.nextDelivery()
          if (taken) {
            given.onDelivered(next!.seq)
          }
        }
      })
      assert.strictEqual(settled, 'queued')
      assert.strictEqual(await acked(), sequences[0])

      const texts: string[] = []
      await turn(async (given) => {
        for (let next = await given.nextDelivery(); next; next = await given.nextDelivery()) {
          texts.push(next.text)
          given.onDelivered(next.seq)
        }
      })
      assert.lengthOf(texts, 2)
      assert.include(texts[0], 'second')
      assert.include(texts[1], 'third')
      assert.strictEqual(await acked(), sequences[2])
    })
  })

  test('a cancelled turn whose state can’t be read is given and acknowledges nothing more', async (t) => {
    const logs = captureLogs(t)
    await withQueuedLead(t, async ({ turn, cancel, acked, failures }) => {
      const after: unknown[] = []
      const unreadable = Array.from({ length: 100 }, () => '57014')
      const settled = await turn(
        async (given, context) => {
          given.onDelivered((await given.nextDelivery())!.seq)
          await logged(logs, 'session_attempt_read_retrying')
          await cancel()
          after.push(await given.nextDelivery())
          context.signal.throwIfAborted()
        },
        (pool) => failingStateReads(pool, unreadable),
      )
      assert.deepEqual(after, [undefined])
      assert.strictEqual(settled, 'cancelled')
      assert.strictEqual(await acked(), 0n)
      assert.deepEqual(
        (await failures()).map(({ code }) => code),
        ['agent_cancelled'],
      )
    })
  })

  test('a turn that succeeds after its cancel acknowledges nothing', async (t) => {
    await withQueuedLead(t, async ({ turn, cancel, acked }) => {
      const settled = await turn(async (given) => {
        given.onDelivered((await given.nextDelivery())!.seq)
        await cancel()
      })
      assert.strictEqual(settled, 'cancelled')
      assert.strictEqual(await acked(), 0n)
    })
  })

  test('one failed read of the attempt’s state leaves the turn running', async (t) => {
    const logs = captureLogs(t)
    await withQueuedLead(t, async ({ turn, failures }) => {
      const settled = await turn(
        () => logged(logs, 'session_attempt_read_recovered'),
        (pool) => failingStateReads(pool, ['57014']),
      )
      assert.notStrictEqual(settled, 'interrupted')
      assert.deepEqual(await failures(), [])
    })
  })

  test('a state read refused for good stops the turn, and its failure keeps a cause', async (t) => {
    const logs = captureLogs(t)
    await withQueuedLead(t, async ({ turn, failures }) => {
      const settled = await turn(
        async (_given, context) => {
          await logged(logs, 'session_attempt_unreadable')
          context.signal.throwIfAborted()
        },
        (pool) => failingStateReads(pool, ['42501']),
      )
      assert.strictEqual(settled, 'interrupted')
      const [failure] = await failures()
      assert.strictEqual(failure?.code, 'agent_cancelled')
      assert.lengthOf(failure?.causes ?? [], 1)
    })
  })
})
