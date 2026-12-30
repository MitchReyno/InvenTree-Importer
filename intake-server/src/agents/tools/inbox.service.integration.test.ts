import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import type { Pool, PoolClient } from 'pg'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import {
  choiceStep,
  ask,
  question,
  answer,
  sessionChanges,
  ackLog,
  full,
} from '#test/support/answered-questions.ts'
import { leadSession } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { acknowledgeSessionInbox, submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { callOnce, withSessions } from '#test/support/session-questions.ts'

useSystemClock()

type Query = (...given: unknown[]) => Promise<unknown>

/** The pool, but the next connection it gives after `drop()` is lost once its COMMIT has run. */
function droppingCommits(pool: Pool) {
  let drops = 0
  const connect = async () => {
    const client = await pool.connect()
    if (drops > 0) {
      drops -= 1
      const query = client.query.bind(client) as Query
      // `transaction` destroys a client whose work failed, so no later user sees this one.
      const lost: Query = async (...given) => {
        const answer = await query(...given)
        if (given[0] === 'COMMIT') {
          throw new Error('Connection terminated unexpectedly')
        }
        return answer
      }
      client.query = lost as PoolClient['query']
    }
    return client
  }
  const dropping = new Proxy(pool, {
    get: (target, key) => {
      const value = key === 'connect' ? connect : Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { pool: dropping, drop: () => (drops += 1) }
}

describe('acknowledging a steered turn’s items', () => {
  test('a steered turn acknowledges its delivered items, logs the advance and tells open readers', async () => {
    const { runSessionTurn } = await import('#/agents/session/session-runner.service.ts')
    await withSessions(async ({ fixture, capture, url }) => {
      const lead = await leadSession(fixture, capture)
      const token = await transaction(fixture.runner.pool, (client) =>
        issueSessionCapability(client, lead.attempt),
      )
      const asked = await callOnce(url, token, 'ask', ask(capture.packetA.id, [choiceStep]))
      await answer(fixture, capture, lead, asked.id!, {
        schema_version: 'bench-intake-answer/2',
        steps: [{ step_id: 'labels', value: { kind: 'choice', option_id: 'verified' } }],
      })
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='queued',turn_count=1 WHERE attempt_id=$1",
        [lead.attempt],
      )
      await fixture.db.pool.query("UPDATE processing_attempt SET state='queued' WHERE id=$1", [
        lead.attempt,
      ])
      // Settling moves the attempt and job, so the turn publishes Processing's hint.
      const before = await sessionChanges(fixture, capture.batch.id, 'processing_changed')
      const settled = await runSessionTurn(
        {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: {
            codexExecutable: 'unused',
            claudeExecutable: 'unused',
            stateRoot: '/tmp',
            env: {},
          },
          toolUrl: url,
          drivers: {
            'synthetic-session/1': async (turn) => {
              for (let next = await turn.nextDelivery!(); next; next = await turn.nextDelivery!()) {
                turn.onDelivered!(next.seq)
              }
            },
          },
        },
        lead.attempt,
        new AbortController().signal,
      )
      assert.notStrictEqual(settled, 'failed')
      assert.ok((await sessionChanges(fixture, capture.batch.id, 'processing_changed')) > before)
      const log = await ackLog(fixture, lead.job)
      assert.strictEqual(log.length, 1)
      const read = full(await question(fixture, capture.batch.id, asked.id!))
      assert.deepEqual(read.values[0].text, 'Contents verified')
      assert.deepEqual(read.delivery, { state: 'read', read_at: log[0].acked_at.toISOString() })
    })
  })

  test('an item whose read lost its connection after the commit is given once, by the next read', async (t) => {
    const own = ownedResources(t)
    const stateRoot = await mkdtemp(join(tmpdir(), 'inbox-lost-commit-'))
    own(() => rm(stateRoot, { recursive: true, force: true }))
    const { runSessionTurn } = await import('#/agents/session/session-runner.service.ts')
    await withSessions(async ({ fixture, capture, url }) => {
      const lead = await leadSession(fixture, capture)
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='queued' WHERE attempt_id=$1",
        [lead.attempt],
      )
      await fixture.db.pool.query("UPDATE processing_attempt SET state='queued' WHERE id=$1", [
        lead.attempt,
      ])
      const dropping = droppingCommits(fixture.runner.pool)
      const given: string[] = []
      const releases = async (item: string) =>
        (
          await fixture.db.pool.query(
            'SELECT 1 FROM agent_session_inbox_release WHERE item_id=$1',
            [item],
          )
        ).rowCount
      const submit = (key: string) =>
        submitSessionInbox(fixture.api.pool, {
          binding: fixture.config,
          batchId: capture.batch.id,
          lineageId: lead.job,
          actorId: fixture.config.actorId,
          idempotencyKey: `chat:${key}`,
          kind: 'chat',
          payload: { text: key },
          // Named for this session, so giving it records a release.
          attemptId: lead.attempt,
        })
      const settled = await ownedTask(own, (signal) =>
        runSessionTurn(
          {
            pool: dropping.pool,
            config: fixture.config,
            host: {
              codexExecutable: 'unused',
              claudeExecutable: 'unused',
              stateRoot,
              env: {},
            },
            toolUrl: url,
            drivers: {
              'synthetic-session/1': async (turn) => {
                const items: string[] = []
                for (const key of ['first', 'second']) {
                  items.push((await submit(key)).item_id)
                }
                for (const item of items) {
                  dropping.drop()
                  assert.isUndefined(await turn.nextDelivery())
                  assert.strictEqual(await releases(item), 1, 'the lost read had committed')
                  const next = await turn.nextDelivery()
                  assert.include(next?.text, item)
                  assert.strictEqual(await releases(item), 1)
                  given.push(item)
                  turn.onDelivered(next!.seq)
                }
                assert.isUndefined(await turn.nextDelivery())

                // The agent reads an item for itself between a failed read and the next.
                const { seq } = await submit('third')
                dropping.drop()
                assert.isUndefined(await turn.nextDelivery())
                await transaction(fixture.runner.pool, (client) =>
                  acknowledgeSessionInbox(client, lead.job, lead.attempt, BigInt(seq)),
                )
                assert.isUndefined(await turn.nextDelivery())
              },
            },
          },
          lead.attempt,
          signal,
        ),
      )
      assert.lengthOf(given, 2)
      assert.notStrictEqual(settled, 'failed')
      assert.notStrictEqual(settled, 'interrupted')
    })
  })
})
