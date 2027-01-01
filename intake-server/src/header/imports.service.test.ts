import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { journalCreate, RUN } from '#test/support/fake-executor.ts'
import { BATCH, dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { importHeaderWork } from './imports.service.ts'

useSystemClock()

/** The header's import work, seen from `batchId` or from no batch. */
function header(state: string) {
  const { client, config, tables } = fakeManualRun({ dispatches: [dispatchRow({ state })] })
  const finish = () => {
    journalCreate(tables, testId('c', 1), { id: testId('9', 1) })
    journalCreate(tables, testId('c', 2), { id: testId('9', 2), remotePk: '7102' })
  }
  return { finish, tables, work: (batchId?: string) => importHeaderWork(client, config, batchId) }
}

describe('imports.service', () => {
  test('a run is listed with how far its approval, dispatch and stock have got', async () => {
    const { work } = header('running')

    assert.deepEqual(await work(), {
      work: [
        {
          kind: 'import',
          id: RUN.runId,
          batch_id: BATCH,
          stage: 'inventory',
          state: 'running',
          steps: [
            { name: 'approval', state: 'confirmed' },
            { name: 'dispatch', state: 'running' },
            { name: 'inventory', state: 'none' },
          ],
          steps_complete: false,
        },
      ],
      truncated: false,
    })
  })

  test('a run nobody has queued says that is what it needs', async () => {
    const { client, config } = fakeManualRun({ dispatches: [] })

    const { work } = await importHeaderWork(client, config)
    assert.deepInclude(work[0], { state: 'queued', round_need: 'queue' })
  })

  test('a finished run is listed only on its own batch', async () => {
    const { finish, work } = header('finished')
    finish()

    assert.lengthOf((await work()).work, 0)
    assert.lengthOf((await work(testId('7', 9))).work, 0)
    assert.lengthOf((await work(BATCH)).work, 1)
  })

  test('a run whose preparation can’t be read is left out, and the list says it is partial', async (t) => {
    captureLogs(t)
    const { tables, work } = header('running')
    tables.manual_preparation![0]!.preview_bytes = Buffer.from('{}')

    assert.deepEqual(await work(), { work: [], truncated: true })
  })

  test('so is one whose approved plan matches its digest but is no plan this build reads', async (t) => {
    captureLogs(t)
    const { tables, work } = header('running')
    const [preparation] = tables.manual_preparation!
    const plan = Buffer.from(
      canonical({ ...JSON.parse(String(preparation!.plan_bytes)), build: '' }),
    )
    Object.assign(preparation!, { plan_bytes: plan, plan_digest: sha256(plan) })

    assert.deepEqual(await work(), { work: [], truncated: true })
  })
})
