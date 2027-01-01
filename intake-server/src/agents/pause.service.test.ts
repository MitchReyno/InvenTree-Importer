import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { fakeTables, type Row } from '#test/support/fake-tables.ts'
import {
  pausedAmong,
  pausedBatches,
  pausedBatchIds,
  setAllPause,
  setBatchPause,
} from './pause.service.ts'

const BATCHES = [1, 2, 3].map((n) => testId('b', n)) as [string, string, string]
const [FIRST, SECOND, THIRD] = BATCHES
const OTHERS = testId('b', 9)

/** Three live batches of the operator, whose streams sort the other way, and one of another's. */
async function world() {
  const batch = (id: string, n: number, change: Row = {}): Row => ({
    id,
    actor_id: FAKE_BINDING.actorId,
    target_id: FAKE_BINDING.targetId,
    target_context_id: FAKE_BINDING.targetContextId,
    stream_id: testId('5', 9 - n),
    title: `Batch ${n}`,
    archived: false,
    ...change,
  })
  const batches = [
    ...BATCHES.map((id, index) => batch(id, index + 1)),
    batch(OTHERS, 4, { actor_id: testId('9', 9) }),
  ]
  const fake = fakeTables(
    {
      capture_batch: batches,
      agent_batch_pause: [],
      ui_stream: batches.map(({ stream_id }) => ({ id: stream_id, head: '0' })),
      ui_event: [],
    },
    [],
    { keys: { agent_batch_pause: ['batch_id'], ui_event: ['stream_id', 'sequence'] } },
  )
  const paused = () => fake.tables.agent_batch_pause!.map(({ batch_id }) => batch_id)
  const told = () => fake.tables.ui_event!.map(({ stream_id }) => stream_id)
  const archive = (id: string) => {
    batches.find((row) => row.id === id)!.archived = true
  }
  return { ...fake, archive, client: await fake.pool.connect(), paused, told }
}

describe('pause.service', () => {
  test('pausing a batch twice is the same as once, and each change is told', async () => {
    const { paused, pool, told } = await world()
    const set = (value: boolean) => setBatchPause(pool, FAKE_BINDING, FIRST, value)

    assert.deepEqual(await set(true), { batch_id: FIRST, paused: true })
    await set(true)
    assert.deepEqual(paused(), [FIRST])

    assert.deepEqual(await set(false), { batch_id: FIRST, paused: false })
    await set(false)
    assert.deepEqual(paused(), [])
    assert.lengthOf(told(), 4)
  })

  test('another operator’s batch cannot be paused', async () => {
    const { paused, pool } = await world()

    await expect(setBatchPause(pool, FAKE_BINDING, OTHERS, true)).rejects.toMatchObject({
      code: 'not_found',
      statusCode: 404,
    })
    assert.deepEqual(paused(), [])
  })

  test('Pause all takes every live batch, and tells their streams in stream order', async () => {
    const { archive, paused, pool, told } = await world()
    archive(SECOND)

    const result = await setAllPause(pool, FAKE_BINDING, true)

    assert.deepEqual(result, { paused: true, batch_ids: [FIRST, THIRD] })
    assert.deepEqual(paused(), [FIRST, THIRD])
    assert.deepEqual(told(), [testId('5', 6), testId('5', 8)])
  })

  test('Resume all leaves another operator’s pause, and an archived batch’s', async () => {
    const { archive, paused, pool, tables } = await world()
    await setAllPause(pool, FAKE_BINDING, true)
    tables.agent_batch_pause!.push({ batch_id: OTHERS, actor_id: testId('9', 9) })
    archive(SECOND)

    await setAllPause(pool, FAKE_BINDING, false)

    assert.deepEqual(paused(), [SECOND, OTHERS])
  })

  test('more batches than one change may take pauses none of them', async () => {
    const { paused, pool } = await world()

    await expect(setAllPause(pool, FAKE_BINDING, true, 2)).rejects.toMatchObject({
      code: 'pause_scope_too_large',
      statusCode: 409,
    })
    assert.deepEqual(paused(), [])
    assert.lengthOf((await setAllPause(pool, FAKE_BINDING, true, 3)).batch_ids, 3)
  })

  test('an account with no live batches has nothing to pause', async () => {
    const { archive, pool, queries } = await world()
    BATCHES.forEach(archive)

    assert.deepEqual(await setAllPause(pool, FAKE_BINDING, true), { paused: true, batch_ids: [] })
    assert.isFalse(queries.some(({ text }) => /^(insert|delete)/.test(text)))
  })

  test('the lists name live paused batches, the open one first, and say when there are more', async () => {
    const { archive, client, pool } = await world()
    await setAllPause(pool, FAKE_BINDING, true)
    archive(THIRD)

    assert.deepEqual(await pausedBatchIds(client, FAKE_BINDING), {
      ids: [FIRST, SECOND],
      truncated: false,
    })
    assert.deepEqual(await pausedBatches(client, FAKE_BINDING, 2, SECOND), {
      batches: [
        { batch_id: SECOND, title: 'Batch 2' },
        { batch_id: FIRST, title: 'Batch 1' },
      ],
      truncated: false,
    })
    assert.deepEqual(await pausedBatches(client, FAKE_BINDING, 1), {
      batches: [{ batch_id: FIRST, title: 'Batch 1' }],
      truncated: true,
    })
  })

  test('which of some batches are paused counts archived ones too', async () => {
    const { archive, client, pool, queries } = await world()
    await setBatchPause(pool, FAKE_BINDING, SECOND, true)
    archive(SECOND)
    const from = queries.length

    assert.deepEqual(await pausedAmong(client, []), new Set())
    assert.lengthOf(queries.slice(from), 0, 'nothing asked for, nothing read')
    assert.deepEqual(await pausedAmong(client, [FIRST, SECOND]), new Set([SECOND]))
  })
})
