import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { setBatchPause } from '#/agents/pause.service.ts'
import { transaction } from '#/db/database.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { processingFixture } from '#test/support/processing.ts'
import { leadSession, type FixtureProfile } from '#test/support/sessions.ts'
import { selectSessionsAwaitingSlot, type QueuedEntry } from './session-starts.repository.ts'
import { startableSessions } from './session-starts.service.ts'
import { startRules } from './start-rules.ts'

useSystemClock()

const AGENT = { provider: 'claude', authentication: 'subscription', model: 'haiku' } as const
const VM: FixtureProfile = { id: 'shared-vm-agent/4', agent: AGENT, settingsRevision: '1' }
const HOST: FixtureProfile = { id: 'native-agent/3', agent: AGENT, settingsRevision: '1' }

describe('the queued sessions a worker may start', () => {
  async function queue(t: TestHooks) {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const { config, db, runner } = fixture
    return {
      fixture,
      /** A queued lead of its own batch, queued after every earlier one. */
      async lead(profile?: FixtureProfile, handlerVersion?: string) {
        const capture = await fixture.seedCapture()
        const session = await leadSession(fixture, capture, {
          state: 'queued',
          profile,
          handlerVersion,
        })
        return { attempt: session.attempt, batch: capture.batch.id }
      },
      async read(as: ProcessingConfig = config, aside: QueuedEntry[] = [], limit?: number) {
        const sessions = await startableSessions(runner.pool, as, aside, limit)
        return sessions.map((session) => session.attemptId)
      },
      waiting: (as: ProcessingConfig = config, aside: QueuedEntry[] = []) =>
        transaction(runner.pool, async (client) => {
          const rows = await selectSessionsAwaitingSlot(client, startRules(as, aside))
          return rows[0].waiting
        }),
      run: (statement: string, attempt: string) => db.pool.query(statement, [attempt]),
    }
  }

  test('another profile’s older sessions take no place in the scan, and hold no slot back', async (t) => {
    const { fixture, lead, read, waiting } = await queue(t)
    const vm = [(await lead(VM)).attempt, (await lead(VM)).attempt]
    const host = (await lead(HOST)).attempt
    const mine = (await lead()).attempt
    const served = (profileId: ProcessingConfig['profileId']) => ({ ...fixture.config, profileId })

    assert.deepEqual(await read(undefined, [], 2), [host, mine])
    assert.strictEqual(await waiting(), 2)
    assert.deepEqual(await read(served('shared-vm-agent/4'), [], 3), vm)
    assert.strictEqual(await waiting(served('shared-vm-agent/4')), 2)
  })

  test('a first turn of another handler version is left out, and a later turn is not', async (t) => {
    const { lead, read, run, waiting } = await queue(t)
    const old = (await lead(undefined, 'processing/4')).attempt
    const mine = (await lead()).attempt

    assert.deepEqual(await read(), [mine])
    assert.strictEqual(await waiting(), 1)

    await run('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', old)
    assert.deepEqual(await read(), [old, mine])
  })

  test('a session set aside is left out until it is queued again', async (t) => {
    const { fixture, lead, read, run, waiting } = await queue(t)
    const stuck = (await lead()).attempt
    const mine = (await lead()).attempt
    const [entry] = await startableSessions(fixture.runner.pool, fixture.config)
    assert.strictEqual(entry.attemptId, stuck)

    assert.deepEqual(await read(undefined, [entry], 1), [mine])
    assert.strictEqual(await waiting(undefined, [entry]), 1)

    await run('UPDATE agent_session SET queued_since=now() WHERE attempt_id=$1', stuck)
    assert.deepEqual(await read(undefined, [entry]), [mine, stuck])
  })

  test('paused, archived, cancelled and replaced work, and another account’s, is left out', async (t) => {
    const { fixture, lead, read, run } = await queue(t)
    const paused = await lead()
    const archived = await lead()
    const cancelled = await lead()
    const replaced = await lead()
    const mine = await lead()
    await setBatchPause(fixture.api.pool, fixture.config, paused.batch, true)
    await run('UPDATE capture_batch SET archived=true WHERE id=$1', archived.batch)
    await run("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", cancelled.attempt)
    await run("UPDATE processing_attempt SET state='superseded' WHERE id=$1", replaced.attempt)

    assert.deepEqual(await read(), [mine.attempt])
    assert.deepEqual(await read({ ...fixture.config, targetId: fixture.config.actorId }), [])

    await setBatchPause(fixture.api.pool, fixture.config, paused.batch, false)
    assert.deepEqual(await read(), [paused.attempt, mine.attempt])
  })

  test('a lot group is one session, however many lots share it, and leads come before lots', async (t) => {
    const batch = await formedBatch(t, {
      profileId: 'shared-vm-agent/4',
      note: '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel',
      lotsPerSession: { research: 5, images: 5 },
    })
    const { fixture, batchId } = batch
    const groups = await fixture.db.pool.query<{ id: string; lots: number }>(
      `SELECT a.id, count(*)::int AS lots
       FROM processing_attempt a JOIN processing_job j ON j.current_attempt_id=a.id
       JOIN agent_session s ON s.attempt_id=a.id
       WHERE a.batch_id=$1 AND a.state='queued' GROUP BY a.id,s.queued_since ORDER BY s.queued_since,a.id`,
      [batchId],
    )
    assert.deepEqual(
      groups.rows.map((row) => row.lots),
      [3, 3],
    )
    const lead = await leadSession(fixture, await fixture.seedCapture(), {
      state: 'queued',
      profile: VM,
    })

    const sessions = await startableSessions(fixture.runner.pool, fixture.config)

    assert.deepEqual(
      sessions.map((session) => session.attemptId),
      [lead.attempt, ...groups.rows.map((row) => row.id)],
    )
  })
})
