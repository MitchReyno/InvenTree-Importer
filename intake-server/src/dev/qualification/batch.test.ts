import { assert, describe, test } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import { qualificationWorld } from '#test/support/qualification-world.ts'
import { filesEnded, finished, isSettled, openBatch } from './batch.ts'

describe('batch', () => {
  test('its lots are counted 1, 2, 3 on one Part at the location', async (t) => {
    const { tools, simulated } = qualificationWorld(t)
    const batch = await openBatch(tools.app, { title: 'Three', location: '4', lots: 3 })
    assert.strictEqual(new Set(batch.lotIds).size, 3)
    const changes = simulated.requests
      .filter(({ path }) => path.endsWith('/edits'))
      .map(({ body }) => (body as { change: Record<string, unknown> }).change)
    assert.deepEqual(
      changes.flatMap(({ quantity }) => (quantity ? [quantity] : [])),
      ['1', '2', '3'].map((value) => ({ mode: 'set', value })),
    )
    assert.isTrue(
      changes.every(({ part_subject_id: part = batch.partId }) => part === batch.partId),
    )
  })

  test('a run is over once it has settled, its dispatch has ended and its files have', async (t) => {
    const settled = { state: 'settled_complete', dispatch_state: 'finished' } as ManualRunDto
    assert.isTrue(isSettled(settled))
    assert.isFalse(isSettled({ ...settled, dispatch_state: 'running' }))
    assert.isFalse(isSettled({ ...settled, state: 'running' }))
    assert.isFalse(filesEnded(settled))

    const { tools } = qualificationWorld(t)
    const replies = [
      { ...settled, dispatch_state: 'running' },
      settled,
      { ...settled, record_files: { state: 'sending' } },
      { ...settled, record_files: { state: 'ended' } },
    ]
    const app = { ...tools.app, get: async () => replies.shift() as never }
    assert.strictEqual((await finished(app, 'run')).record_files?.state, 'ended')
    assert.deepEqual(replies, [])
  })
})
