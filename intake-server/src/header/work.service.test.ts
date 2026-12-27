import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { fakeProcessingRead } from '#test/support/fake-processing-read.ts'
import { headerWork, type HeaderReadConfig } from './work.service.ts'

useSystemClock()

/** The header of an account with one batch at work, and as many paused as `paused` names. */
async function world(paused: string[] = []) {
  const state = { context: FAKE_BINDING.targetContextId }
  const fake = await fakeProcessingRead({
    routes: [
      // `selectTargetContext`
      { match: /^select "current_context_id" from "target"/, reply: () => [[state.context]] },
      // `selectPausedBatches`
      {
        match: /from "agent_batch_pause" inner join "capture_batch"/,
        reply: (values) => paused.slice(0, Number(values.at(-1))).map((id) => [id, 'Paused']),
      },
      // `selectHeaderRuns`: nothing was imported
      { match: /^select "manual_run"\."id"/, reply: () => [] },
      // `selectWaitingBatches`: only the batch at work has a lot waiting
      { match: 'bool_or(w.asks) AS asks', reply: () => [] },
      // `selectDoubtfulBatches`: nothing Examine read is in doubt
      { match: 'WITH record AS MATERIALIZED', reply: () => [] },
    ],
  })
  const header = (batchId?: string) =>
    headerWork(fake.pool, fake.config as HeaderReadConfig, batchId)
  return { ...fake, header, state }
}

describe('work.service', () => {
  test('is the account’s work, sessions and batches as of one moment', async () => {
    const { attempt, header, queries } = await world()
    const from = queries.length

    const seen = await header(BATCH)

    assert.deepInclude(seen, {
      actor_id: FAKE_BINDING.actorId,
      target_id: FAKE_BINDING.targetId,
      match_batches: [BATCH],
      paused_batches: [],
      paused_truncated: false,
      work_truncated: false,
      sessions_truncated: false,
    })
    assert.notProperty(seen, 'waiting_truncated')
    assert.deepEqual(
      seen.work.map(({ id }) => id),
      LOTS.slice(0, 2).map(({ job }) => job),
    )
    assert.deepEqual(
      seen.active_sessions.map(({ attempt_id }) => attempt_id),
      [attempt],
    )
    assert.lengthOf(seen.batch_steps!, 1)
    assert.include(queries[from + 1]!.text, 'REPEATABLE READ READ ONLY')
  })

  test('a batch of an earlier version is not listed as Match’s', async () => {
    const { config, pool } = await world()
    const earlier = { ...config, profileId: 'shared-vm-agent/1' } as unknown as HeaderReadConfig

    const { match_batches } = await headerWork(pool, earlier, BATCH)

    assert.deepEqual(match_batches, [])
  })

  test('names the paused batches, and counts one that is open too only once', async () => {
    const { facts, header } = await world([BATCH])
    facts.paused = true

    const { batch_steps, paused_batches, paused_truncated } = await header(BATCH)

    assert.deepEqual(paused_batches, [{ batch_id: BATCH, title: 'Paused' }])
    assert.isFalse(paused_truncated)
    assert.deepEqual(
      batch_steps!.map(({ batch_id, paused }) => [batch_id, paused]),
      [[BATCH, true]],
    )
  })

  test('is refused once the server it was opened for is another', async () => {
    const { header, state } = await world()
    state.context = testId('b', 9)

    await expect(header()).rejects.toMatchObject({
      code: 'target_context_changed',
      statusCode: 409,
    })
  })
})
