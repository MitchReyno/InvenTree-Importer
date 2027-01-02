import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { journalCreate, RUN } from '#test/support/fake-executor.ts'
import { BATCH, dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { inboxRounds, manualService } from './manual.service.ts'

const [FIRST, SECOND] = [testId('c', 1), testId('c', 2)]

function service(world?: Parameters<typeof fakeManualRun>[0]) {
  const run = fakeManualRun(world)
  const finish = () => {
    journalCreate(run.tables, FIRST, { id: testId('9', 1) })
    journalCreate(run.tables, SECOND, { id: testId('9', 2), remotePk: '7102' })
  }
  return { ...run, finish, manual: manualService(run.pool, run.config, undefined, undefined) }
}

// TODO(#1167): the workspace and tree join other modules' reads, so PostgreSQL tests cover them.
describe('manual.service', () => {
  test('activity lists the operator’s unfinished runs in this target', async () => {
    const { config, finish, manual, pool } = service({
      dispatches: [dispatchRow({ state: 'running' })],
    })
    const run = { batch_id: BATCH, run_id: RUN.runId, state: 'running' }

    assert.deepEqual(await manual.activity(), { runs: [run], truncated: false })
    for (const change of [
      { actorId: testId('a', 9) },
      { targetId: testId('b', 9) },
      { targetContextId: testId('b', 9) },
    ]) {
      const other = manualService(pool, { ...config, ...change }, undefined, undefined)
      assert.deepEqual(await other.activity(), { runs: [], truncated: false })
    }

    finish()
    assert.deepEqual(await manual.activity(), { runs: [], truncated: false })
  })

  test('reads never write, and share one snapshot', async () => {
    const { manual, queries } = service()

    await manual.run(RUN.runId)
    await manual.activity()

    assert.isFalse(queries.some(({ text }) => /^(insert|update|delete)/i.test(text)))
    const opened = queries.filter(({ text }) => text.startsWith('SET TRANSACTION'))
    assert.lengthOf(opened, 2)
    assert.isTrue(opened.every(({ text }) => text.endsWith('REPEATABLE READ READ ONLY')))
  })

  test('a command goes to the run it names', async () => {
    const { dispatches, manual } = service()

    await manual.command(RUN.runId, 'key', { expected_run_revision: '1' }, 'start')

    assert.lengthOf(dispatches(), 1)
    await expect(
      manual.command(testId('a', 9), 'key', { expected_run_revision: '1' }, 'start'),
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  test('the inbox shows a batch’s latest round and what it made', async () => {
    const { client, config, finish } = service()
    finish()

    assert.deepEqual(await inboxRounds(client, config, BATCH), {
      latest_round: {
        run_id: RUN.runId,
        round_number: '1',
        state: 'settled_complete',
        confirmed_stock: 2,
      },
    })
    assert.deepEqual(await inboxRounds(client, config, testId('7', 9)), { latest_round: null })
  })

  test('the inbox says a round nobody has queued waits for that', async () => {
    const { client, config } = service()

    const { latest_round: latest, round_need: need } = await inboxRounds(client, config, BATCH)
    assert.strictEqual(latest?.state, 'queued')
    assert.strictEqual(need, 'queue')
  })
})
