import { assert, describe, expect, test } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import { qualificationWorld } from '#test/support/qualification-world.ts'
import { AppRefusal, type AppApi } from './app-api.ts'
import { approve, command, filesEnded, finished, isSettled, openBatch } from './batch.ts'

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

  const sent = (requests: { path: string }[], route: RegExp) =>
    requests.filter(({ path }) => route.test(path)).length

  test('an edit that lands between the read and the send has it sent again, once', async (t) => {
    const races = { on: /\/edits$/, times: 1 }
    const { tools, simulated } = qualificationWorld(t, { races })
    const batch = await openBatch(tools.app, { title: 'One', location: '4' })
    assert.strictEqual(batch.lotIds.length, 1)
    // A Part, the location, a lot and its quantity, with the first sent twice.
    assert.strictEqual(sent(simulated.requests, /\/edits$/), 5)
  })

  test('an edit under a preparation has the lots reviewed again too', async (t) => {
    const races = { on: /\/preparations$/, times: 1 }
    const { tools, simulated } = qualificationWorld(t, { races })
    const batch = await openBatch(tools.app, { title: 'One', location: '4' })
    await approve(tools.app, batch)
    const steps = simulated.requests.map(({ path }) => path.split('/').at(-1))
    assert.deepEqual(steps.slice(-5), [
      'reviews',
      'preparations',
      'reviews',
      'preparations',
      'approvals',
    ])
  })

  test('a batch that never holds still fails with the app’s answer', async (t) => {
    const races = { on: /\/edits$/, times: Infinity }
    const { tools, simulated } = qualificationWorld(t, { races })
    await expect(openBatch(tools.app, { title: 'One', location: '4' })).rejects.toThrow(
      'revision_conflict',
    )
    assert.strictEqual(sent(simulated.requests, /\/edits$/), 5)
  })

  test('an approval or a run’s command is never sent twice', async (t) => {
    const { tools, simulated } = qualificationWorld(t)
    const batch = await openBatch(tools.app, { title: 'One', location: '4' })
    const refused: string[] = []
    const app: AppApi = {
      ...tools.app,
      async send(path, body, method) {
        if (/\/(approvals|start)$/.test(path)) {
          refused.push(path.split('/').at(-1)!)
          throw new AppRefusal(path, 412, '{"code":"revision_conflict"}')
        }
        return tools.app.send(path, body, method)
      },
    }
    await expect(approve(app, batch)).rejects.toThrow('revision_conflict')
    const runId = await approve(tools.app, batch)
    await expect(command(app, runId, 'start')).rejects.toThrow('revision_conflict')
    assert.deepEqual(refused, ['approvals', 'start'])
    assert.strictEqual(sent(simulated.requests, /\/start$/), 0)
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
